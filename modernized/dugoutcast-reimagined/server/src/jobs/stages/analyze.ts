// game.analyze: all windows of a game through a bounded pool, one checkpoint row per window; finished windows are
// skipped on a re-run or POST /retry (RB-017, RB-063, RB-069). Model output is validated and never patched (RB-014);
// times are mapped onto the film and out-of-window events are counted (RB-011). Spend is guarded (RB-070).

import { BudgetExceededError } from "../../ai/guard.ts";
import { buildObserveRequest } from "../../ai/prompts/observe.v1.ts";
import { DailyQuotaError, publicMessage } from "../../ai/retry.ts";
import { UnknownPriceError } from "../../domain/cost.ts";
import { observationSchema, parseModelOutput, type Observation, type ObservedEvent } from "../../ai/schemas.ts";
import type { AnalysisWindow, ReviewItem, ScorebugReading } from "../../domain/types.ts";
import { toAbsolute } from "../../domain/windows.ts";
import type { GameRecord } from "../../db/ports.ts";
import type { StageContext } from "../context.ts";
import { loadGameFor, stillIn } from "../guard.ts";
import { advance, failGame, pauseUntilTomorrow } from "../pipeline.ts";
import { boundedPool, progress } from "../progress.ts";
import { QUEUES, type GameJobData } from "../queue.ts";

export const MAX_FAILED_WINDOW_SHARE = 0.25;
export const COST_CEILING_REASON = "cost ceiling reached";
export const TOO_MANY_FAILED_MESSAGE = "Too much of this film could not be analysed. Try again later, or upload a clearer film.";

export interface StoredEvent extends ObservedEvent {
  eventIdx: number;
  tAbs: number;
  tEndAbs: number;
}

export interface StoredObservation {
  model: string;
  promptVersion: string;
  events: StoredEvent[];
  scoreboard: ScorebugReading[];
}

/** Maps window-relative seconds onto the film; drops (and counts) anything outside the window (RB-011). */
export function mapObservation(obs: Observation, window: { startSec: number; endSec: number }): { events: StoredEvent[]; scoreboard: ScorebugReading[]; discarded: number } {
  let discarded = 0;
  const events: StoredEvent[] = [];
  obs.events.forEach((e, eventIdx) => {
    const tAbs = toAbsolute(window, e.t);
    if (tAbs === null) {
      discarded++;
      return;
    }
    const tEndAbs = e.t_end !== null ? toAbsolute(window, e.t_end) ?? window.endSec : tAbs;
    events.push({ ...e, eventIdx, tAbs, tEndAbs: Math.max(tAbs, tEndAbs) });
  });
  const scoreboard: ScorebugReading[] = [];
  for (const r of obs.scoreboard) {
    const tSec = toAbsolute(window, r.t);
    if (tSec === null) {
      discarded++;
      continue;
    }
    scoreboard.push({
      tSec,
      inning: r.inning,
      half: r.half,
      outs: r.outs,
      balls: r.balls,
      strikes: r.strikes,
      score: r.score_home !== null && r.score_away !== null ? { home: r.score_home, away: r.score_away } : null,
    });
  }
  return { events, scoreboard, discarded };
}

export type AnalysisOutcome =
  | { kind: "ok"; reviewItems: [] }
  | { kind: "needs_review"; reviewItems: ReviewItem[] }
  | { kind: "failed"; reason: string };

/** RB-017: windows fail independently; the failed ranges go on the game; more than 25 % failed fails the game. */
export function analysisOutcome(windows: readonly Pick<AnalysisWindow, "status" | "startSec" | "endSec">[]): AnalysisOutcome {
  const failed = windows.filter((w) => w.status === "failed");
  if (failed.length === 0) return { kind: "ok", reviewItems: [] };
  if (failed.length / windows.length > MAX_FAILED_WINDOW_SHARE) return { kind: "failed", reason: TOO_MANY_FAILED_MESSAGE };
  return {
    kind: "needs_review",
    reviewItems: failed.map((w) => ({ stage: "analyze", fromSec: w.startSec, toSec: w.endSec, reason: "This part of the film could not be analysed" })),
  };
}

export function replaceReviewItems(existing: readonly ReviewItem[], stage: ReviewItem["stage"], items: readonly ReviewItem[]): ReviewItem[] {
  return [...existing.filter((i) => i.stage !== stage || i.reason === COST_CEILING_REASON), ...items];
}

// UnknownPriceError is a configuration error: no attempt was counted, so retrying it here would loop forever.
type WindowResult = "done" | "failed" | "superseded" | BudgetExceededError | DailyQuotaError | UnknownPriceError;

async function analyzeWindow(ctx: StageContext, game: GameRecord, w: AnalysisWindow): Promise<WindowResult> {
  const { repos } = ctx;
  const request = buildObserveRequest({
    setup: game.setup,
    window: w,
    fps: ctx.config.analysis.fps,
    mediaResolution: ctx.config.analysis.mediaResolution,
  });
  let invalid = w.diagnostics.invalidOutputs;
  let lastError: string | null = null;
  await repos.updateWindow(game.id, w.idx, { status: "running" });
  const clip = await ctx.media.cutClip(game, w, ctx.signal);
  try {
    for (;;) {
      if (!(await stillIn(repos, game.id, ["analyzing"]))) return "superseded";
      let fileId: string | null = null;
      const dropFile = async () => {
        if (!fileId) return;
        const id = fileId;
        fileId = null;
        try {
          await ctx.ai.observer.deleteFile(id);
          await repos.updateWindow(game.id, w.idx, { providerFileId: null });
        } catch (e) {
          ctx.log.warn({ gameId: game.id, stage: "analyze", window: w.idx, err: (e as Error).name }, "provider file delete failed; kept for game deletion");
        }
      };
      try {
        const call = await ctx.guard.call(
          {
            gameId: game.id,
            stage: "analyze",
            unit: { kind: "window", key: `window:${w.idx}` },
            model: ctx.ai.observer.model,
            promptVersion: request.promptVersion,
            signal: ctx.signal,
          },
          (signal) =>
            ctx.ai.observer.observeWindow({
              request,
              clipPath: clip.path,
              mimeType: clip.mimeType,
              signal,
              onProviderFile: async (id) => {
                fileId = id;
                await repos.updateWindow(game.id, w.idx, { providerFileId: id });
              },
            }),
        );
        await dropFile();
        const parsed = parseModelOutput(observationSchema, call.output);
        if (!parsed.ok) {
          invalid++;
          lastError = parsed.error;
          await repos.updateWindow(game.id, w.idx, { diagnostics: { ...w.diagnostics, invalidOutputs: invalid } });
          continue;
        }
        const mapped = mapObservation(parsed.value, w);
        const observed: StoredObservation = { model: call.model, promptVersion: request.promptVersion, events: mapped.events, scoreboard: mapped.scoreboard };
        if (!(await stillIn(repos, game.id, ["analyzing"]))) return "superseded";
        await repos.updateWindow(game.id, w.idx, {
          status: "done",
          error: null,
          observed,
          diagnostics: { discardedOutOfWindow: mapped.discarded, invalidOutputs: invalid },
        });
        return "done";
      } catch (e) {
        await dropFile();
        if (e instanceof BudgetExceededError) {
          if (e.reason === "attempt_budget") {
            await repos.updateWindow(game.id, w.idx, { status: "failed", error: lastError ?? "The model did not return a usable result" });
            return "failed";
          }
          await repos.updateWindow(game.id, w.idx, { status: "pending" });
          return e;
        }
        if (e instanceof DailyQuotaError || e instanceof UnknownPriceError) {
          await repos.updateWindow(game.id, w.idx, { status: "pending" });
          return e;
        }
        lastError = publicMessage(e);
      }
    }
  } finally {
    await clip.cleanup();
  }
}

export async function runAnalyze(ctx: StageContext, data: GameJobData): Promise<void> {
  const { repos } = ctx;
  const game = await loadGameFor(repos, data.gameId, ["analyzing"]);
  if (!game) return;
  if (game.pausedUntil && game.pausedUntil.getTime() > ctx.now().getTime()) return;

  const windows = await repos.listWindows(game.id);
  const todo = windows.filter((w) => w.status !== "done");
  let done = windows.length - todo.length;
  await progress(repos, game.id, "analyze", done, windows.length, "Watching the film");

  let stop = null as BudgetExceededError | DailyQuotaError | null;
  let misconfigured = null as UnknownPriceError | null;
  let superseded = false;
  await boundedPool(todo, ctx.config.analysis.pool, async (w) => {
    if (stop || misconfigured || superseded) return;
    const r = await analyzeWindow(ctx, game, w);
    if (r === "superseded") superseded = true;
    else if (r instanceof UnknownPriceError) misconfigured ??= r;
    else if (r instanceof BudgetExceededError || r instanceof DailyQuotaError) stop ??= r;
    else if (r === "done") {
      done++;
      await progress(repos, game.id, "analyze", done, windows.length, "Watching the film");
    }
  });
  if (superseded) return;
  // Fails the job; pg-boss retries it, and the final attempt fails the game and alerts the admins (jobs/worker.ts).
  if (misconfigured) throw misconfigured;

  const fresh = await loadGameFor(repos, game.id, ["analyzing"]);
  if (!fresh) return;

  if (stop instanceof BudgetExceededError && stop.reason === "game_ceiling") {
    const pending = (await repos.listWindows(game.id)).filter((w) => w.status !== "done");
    const from = pending[0]?.startSec ?? 0;
    const to = pending[pending.length - 1]?.endSec ?? fresh.durationSec ?? from;
    await advance(ctx, game.id, "analyzing", "needs_review", null, {
      reviewItems: [...fresh.reviewItems, { stage: "analyze", fromSec: from, toSec: to, reason: COST_CEILING_REASON }],
    });
    return;
  }
  if (stop) {
    // Daily ceiling or the provider's daily quota: pause until tomorrow, then resume where it stopped.
    await pauseUntilTomorrow(ctx, game.id, QUEUES.analyze);
    return;
  }

  const outcome = analysisOutcome(await repos.listWindows(game.id));
  if (outcome.kind === "failed") {
    await failGame(repos, game.id, "analyze", outcome.reason);
    return;
  }
  await advance(ctx, game.id, "analyzing", "scoring", { name: QUEUES.score, data: { gameId: game.id } }, {
    reviewItems: replaceReviewItems(fresh.reviewItems, "analyze", outcome.reviewItems),
    pausedUntil: null,
    error: null,
  });
}
