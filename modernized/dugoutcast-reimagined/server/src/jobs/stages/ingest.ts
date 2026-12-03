// game.ingest: daily-ceiling pause (RB-070), probe (RB-003), length limits (RB-004), plan windows from filmStartsAt
// (RB-010); then playback and analyze are enqueued with the move to `analyzing`, in one transaction. No transcode here
// (critique H1): the playback copy runs in parallel with analysis.

import { nextUtcMidnight, startOfUtcDay } from "../../domain/cost.ts";
import { parseClock, planWindows } from "../../domain/windows.ts";
import { filmLengthProblem, UnreadableMediaError } from "../../media/probe.ts";
import type { StageContext } from "../context.ts";
import { loadGameFor } from "../guard.ts";
import { advance, failGame } from "../pipeline.ts";
import { progress } from "../progress.ts";
import { QUEUES, type GameJobData } from "../queue.ts";

export const UNREADABLE_MESSAGE = "We couldn't read this video file";
export const PAUSED_MESSAGE = "Processing is paused until tomorrow: today's AI spending limit has been reached.";

export async function runIngest(ctx: StageContext, data: GameJobData): Promise<void> {
  const { repos } = ctx;
  const game = await loadGameFor(repos, data.gameId, ["queued", "ingesting"]);
  if (!game) return;

  if (game.status === "queued") {
    const now = ctx.now();
    const spentToday = await repos.costSinceUsd(startOfUtcDay(now));
    if (spentToday >= ctx.config.ai.maxDailyUsd) {
      const until = nextUtcMidnight(now);
      await ctx.tx(async ({ repos: r, queueDb }) => {
        await r.patchGame(game.id, { pausedUntil: until, error: PAUSED_MESSAGE });
        await ctx.queue.send(QUEUES.ingest, { gameId: game.id }, { db: queueDb, startAfter: until });
      });
      return;
    }
    const ok = await advance(ctx, game.id, "queued", "ingesting", null, { pausedUntil: null, error: null, failedStage: null });
    if (!ok) return;
  }

  await progress(repos, game.id, "ingest", 0, 1, "Reading the film");
  const original = await repos.getMedia(game.id, "original");
  if (!original) {
    await failGame(repos, game.id, "ingest", UNREADABLE_MESSAGE);
    return;
  }

  let probed;
  try {
    probed = await ctx.media.probe(await ctx.storage.readableLocation(original.storageKey), ctx.signal);
  } catch (e) {
    if (e instanceof UnreadableMediaError) {
      await failGame(repos, game.id, "ingest", UNREADABLE_MESSAGE);
      return;
    }
    throw e;
  }
  const problem = filmLengthProblem(probed.durationSec);
  if (problem) {
    await failGame(repos, game.id, "ingest", problem);
    return;
  }

  const startAt = game.setup.filmStartsAt ? parseClock(game.setup.filmStartsAt) ?? 0 : 0;
  const windows = planWindows(
    probed.durationSec,
    ctx.config.analysis.windowSec,
    ctx.config.analysis.overlapSec,
    startAt < probed.durationSec ? startAt : 0,
  );
  if (!(await loadGameFor(repos, game.id, ["ingesting"]))) return;
  await repos.insertWindows(game.id, windows);
  await repos.patchGame(game.id, { durationSec: probed.durationSec });
  await progress(repos, game.id, "ingest", 1, 1, "Film read");

  await advance(ctx, game.id, "ingesting", "analyzing", [
    { name: QUEUES.playback, data: { gameId: game.id } },
    { name: QUEUES.analyze, data: { gameId: game.id } },
  ]);
}
