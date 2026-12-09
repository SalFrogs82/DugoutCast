// game.commentate: per half-inning (bounded pool): digest -> write (script.v1, guarded, attempt budget 3) -> fill slots
// -> validate (backstop) -> budget, with one rewrite before a cut (RB-041) -> voice each line (voice.v1, guarded,
// budget 2) -> measure -> fit or rewrite once (RB-052) -> schedule (RB-042); replaces the half-inning's lines in one
// transaction and bumps its generation (RB-063), then stores one audio file per (line, generation).
// A half-inning whose script fails after its attempts gets no lines and a review item; no fallback text (RB-046).
//
// Lines are voiced and fitted before they are saved (their slot times depend on the measured audio), so the guard
// sees them under draft line keys (db/ports.ts isSavedLineId): the stage holds each line to its budget itself and
// records the calls a line took in its `attempts` column.

import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BudgetExceededError } from "../../ai/guard.ts";
import { buildScriptRequest, SCRIPT_PROMPT_VERSION, type PlayBudget, type ScriptRequest } from "../../ai/prompts/script.v1.ts";
import { buildVoiceRequest, VOICE_PROMPT_VERSION } from "../../ai/prompts/voice.v1.ts";
import { VoiceNotConfiguredError, type Voice } from "../../ai/ports.ts";
import { DailyQuotaError, publicMessage } from "../../ai/retry.ts";
import { parseModelOutput, scriptSchema } from "../../ai/schemas.ts";
import { boothFor, type Booth } from "../../domain/booth.ts";
import { ATTEMPT_BUDGETS, UnknownPriceError } from "../../domain/cost.ts";
import { groupHalfInnings, type HalfInning } from "../../domain/engine/replay.ts";
import { cutToFit, maxWords, wordCount } from "../../domain/script/budget.ts";
import { gameSoFar } from "../../domain/script/digest.ts";
import { LINE_PAD_SEC, MIN_COLOR_GAP_SEC, scheduleHalfInning } from "../../domain/script/schedule.ts";
import { fillSlots } from "../../domain/script/slots.ts";
import { buildAllowList, checkCoverage, isCallable, validateTemplate } from "../../domain/script/validate.ts";
import { BASE_WORDS_PER_SEC, styleById, type AnnouncerStyle } from "../../domain/styles.ts";
import type { GameSetup, Play, ReviewItem, Speaker } from "../../domain/types.ts";
import type { CommentaryLineInput, GameRecord } from "../../db/ports.ts";
import { decodeTtsAudio, fitLine, MAX_SPEED_UP, UnsupportedAudioError } from "../../media/audio.ts";
import { TRACK_SAMPLE_RATE } from "../../media/track.ts";
import { gamePrefix } from "../../storage/port.ts";
import type { StageContext } from "../context.ts";
import { loadGameFor, stillIn } from "../guard.ts";
import { advance, pauseUntilTomorrow } from "../pipeline.ts";
import { boundedPool, progress } from "../progress.ts";
import { QUEUES, type GameJobData } from "../queue.ts";
import { COST_CEILING_REASON, replaceReviewItems } from "./analyze.ts";

/** A call is a call, not a speech: the longest play-by-play line, whatever the gap to the next play. */
export const PBP_MAX_WORDS = 18;
export const COLOR_MAX_WORDS = 24;
const PBP_MIN_WORDS = 2;
/** A typical call, used to decide whether a color line could fit after it. */
const TYPICAL_PBP_WORDS = 8;
const VOICE_POOL = 4;

export const HALF_FAILED_REASON = "The commentary for this half-inning could not be written";

/** Thrown inside a half-inning when spending must stop for the whole stage (cost ceiling, daily limit or quota). */
class StopStage extends Error {
  override readonly cause: BudgetExceededError | DailyQuotaError;
  constructor(cause: BudgetExceededError | DailyQuotaError) {
    super(cause.message);
    this.name = "StopStage";
    this.cause = cause;
  }
}

function stopOn(e: unknown): void {
  if (e instanceof UnknownPriceError || e instanceof VoiceNotConfiguredError) throw e; // configuration error: fail the job, never loop
  if (e instanceof DailyQuotaError) throw new StopStage(e);
  if (e instanceof BudgetExceededError && e.reason !== "attempt_budget") throw new StopStage(e);
}

interface Draft {
  key: string;
  unitKey: string;
  play: Play;
  nextPlaySec: number;
  speaker: Speaker;
  template: string;
  text: string;
  energy: number;
  maxWords: number;
  rewritten: boolean;
  calls: number;
  voiceCalls: number;
  wav: Uint8Array | null;
  durationSec: number;
}

/** Everything needed to ask for and check one half-inning's script; shared with scripts/compare-writers.ts. */
export interface HalfPlan {
  setup: GameSetup;
  style: AnnouncerStyle;
  booth: Booth;
  half: HalfInning;
  allPlays: readonly Play[];
  halves: readonly HalfInning[];
  callable: readonly Play[];
  budgets: readonly PlayBudget[];
  nextPlaySec: ReadonlyMap<string, number>;
  allow: ReadonlySet<string>;
}

interface HalfInputs extends HalfPlan {
  ctx: StageContext;
  game: GameRecord;
  workDir: string;
}

/** A script line that passed every check, with its slots filled. */
export interface CheckedLine {
  play: Play;
  speaker: Speaker;
  template: string;
  text: string;
  energy: number;
  maxWords: number;
}

type HalfOutcome = { kind: "done" } | { kind: "failed"; error: string } | { kind: "superseded" };

/** Words for each callable play's call, and for an optional color line when the gap leaves room (RB-041, RB-042). */
export function playBudgets(callable: readonly Play[], nextPlaySec: ReadonlyMap<string, number>, tempo: number): PlayBudget[] {
  const pbpWps = BASE_WORDS_PER_SEC.play_by_play;
  return callable.map((p) => {
    const next = nextPlaySec.get(p.id) ?? p.tStartSec;
    const words = Math.min(PBP_MAX_WORDS, Math.max(PBP_MIN_WORDS, maxWords(p.tStartSec, next, pbpWps, tempo)));
    const room = next - (p.tStartSec + Math.min(words, TYPICAL_PBP_WORDS) / (pbpWps * tempo));
    const colorMaxWords = room >= MIN_COLOR_GAP_SEC ? Math.min(COLOR_MAX_WORDS, maxWords(0, room - 2 * LINE_PAD_SEC, BASE_WORDS_PER_SEC.color, tempo)) : 0;
    return { playId: p.id, maxWords: words, colorMaxWords };
  });
}

/**
 * Plays of a half-inning that belong to its leadoff plate appearance (for the "{batter}" fallback phrase). None when
 * the film picks the half up after it began, with outs or runners already there (RB-032); an extra inning's
 * tiebreaker runner on second (RB-027) does not count.
 */
export function leadoffPlays(callable: readonly Play[], scheduledInnings: number): Set<string> {
  const out = new Set<string>();
  const start = callable[0]?.stateBefore;
  if (start) {
    const tiebreakerOnly = start.inning > scheduledInnings && start.bases.first === null && start.bases.third === null;
    const runners = start.bases.first !== null || start.bases.third !== null || (start.bases.second !== null && !tiebreakerOnly);
    if (start.outs > 0 || runners) return out;
  }
  for (const p of callable) {
    out.add(p.id);
    const before = p.stateBefore;
    const after = p.stateAfter;
    const countReset = after && after.balls === 0 && after.strikes === 0 && before && (before.balls > 0 || before.strikes > 0);
    if (p.kind === "ball_in_play" || countReset || p.pitchResult === "hit_by_pitch") break;
  }
  return out;
}

/** The game's half-innings with their callable plays, word budgets and allow-list, in order. */
export function planHalfInnings(setup: GameSetup, plays: readonly Play[], filmEndSec: number): HalfPlan[] {
  const halves = groupHalfInnings(plays);
  const style = styleById(setup.announcerStyle);
  const booth = boothFor(setup);
  const nextPlaySec = nextPlayTimes(plays.filter(isCallable), filmEndSec);
  const allow = buildAllowList(setup);
  const byId = new Map(plays.map((p) => [p.id, p]));
  return halves.map((half) => {
    const callable = half.playIds.map((id) => byId.get(id)!).filter(isCallable);
    return { setup, style, booth, half, allPlays: plays, halves, callable, budgets: playBudgets(callable, nextPlaySec, style.tempo), nextPlaySec, allow };
  });
}

export function scriptRequestFor(plan: HalfPlan, rewrite?: Parameters<typeof buildScriptRequest>[0]["rewrite"]): ScriptRequest {
  return buildScriptRequest({
    setup: plan.setup,
    style: plan.style,
    booth: plan.booth,
    half: plan.half,
    plays: plan.callable,
    budgets: plan.budgets,
    gameSoFar: gameSoFar(plan.halves, plan.allPlays, plan.setup, plan.half.key),
    rewrite,
  });
}

/** Checks one model script against the half-inning and fills its slots; returns the lines, or what was wrong. */
export function checkScript(plan: HalfPlan, lines: readonly { speaker: Speaker; play_id: string | null; text: string; energy: number }[]): CheckedLine[] | string {
  const byId = new Map(plan.callable.map((p) => [p.id, p]));
  const budgetById = new Map(plan.budgets.map((b) => [b.playId, b]));
  const leadoff = leadoffPlays(plan.callable, plan.setup.scheduledInnings);
  const kept = lines.filter((l) => l.play_id !== null && byId.has(l.play_id));
  const coverage = checkCoverage([...byId.keys()], kept.map((l) => ({ speaker: l.speaker, playId: l.play_id })));
  if (coverage.length) return `script did not call every play once (${coverage.map((i) => i.kind).join(", ")})`;

  const checked: CheckedLine[] = [];
  const colorDone = new Set<string>();
  for (const l of kept) {
    const play = byId.get(l.play_id!)!;
    const budget = budgetById.get(play.id)!;
    if (l.speaker === "color" && (budget.colorMaxWords === 0 || colorDone.has(play.id))) continue;
    const issues = validateTemplate(l.text, plan.allow);
    if (issues.length) return `line rejected by the backstop (${issues.map((i) => i.kind).join(", ")})`;
    const filled = fillSlots(l.text, { setup: plan.setup, play, leadoff: leadoff.has(play.id) });
    if (filled.unknownSlots.length) return "line has slots that could not be filled";
    if (l.speaker === "color") colorDone.add(play.id);
    checked.push({ play, speaker: l.speaker, template: l.text, text: filled.text, energy: l.energy, maxWords: l.speaker === "play_by_play" ? budget.maxWords : budget.colorMaxWords });
  }
  return checked;
}

function draftsFromScript(inp: HalfInputs, lines: Parameters<typeof checkScript>[1]): Draft[] | string {
  const checked = checkScript(inp, lines);
  if (typeof checked === "string") return checked;
  return checked.map((c) => {
    const key = `${c.speaker === "play_by_play" ? "p" : "c"}:${c.play.id}`;
    return {
      ...c,
      key,
      unitKey: `line:draft:${inp.half.key}:${key}`,
      nextPlaySec: inp.nextPlaySec.get(c.play.id) ?? c.play.tEndSec,
      rewritten: false,
      calls: 0,
      voiceCalls: 0,
      wav: null,
      durationSec: 0,
    };
  });
}

/** The half-inning's script, regenerated within its attempt budget until it passes every check (RB-040, RB-045). */
async function writeScript(inp: HalfInputs): Promise<{ drafts: Draft[]; model: string } | HalfOutcome> {
  const { ctx, game, half } = inp;
  const request = scriptRequestFor(inp);
  let lastError: string | null = null;
  for (;;) {
    if (!(await stillIn(ctx.repos, game.id, ["commentating"]))) return { kind: "superseded" };
    try {
      const call = await ctx.guard.call(
        { gameId: game.id, stage: "commentate", unit: { kind: "half_inning", key: `half:${half.key}` }, model: ctx.ai.writer.model, promptVersion: request.promptVersion, signal: ctx.signal },
        (signal) => ctx.ai.writer.writeHalfInning({ request, signal }),
      );
      const parsed = parseModelOutput(scriptSchema, call.output);
      if (!parsed.ok) {
        lastError = parsed.error;
        continue;
      }
      const drafts = draftsFromScript(inp, parsed.value.lines);
      if (typeof drafts === "string") {
        lastError = drafts;
        continue;
      }
      return { drafts, model: call.model };
    } catch (e) {
      stopOn(e);
      if (e instanceof BudgetExceededError) return { kind: "failed", error: lastError ?? "The model did not return a usable script" };
      lastError = publicMessage(e);
    }
  }
}

/** Asks the model once for a shorter version of one line; falls back to cutting it at a sentence boundary (RB-041). */
async function rewriteLine(inp: HalfInputs, d: Draft, limit: number): Promise<void> {
  const { ctx, game } = inp;
  if (!d.rewritten) {
    d.rewritten = true;
    d.calls++;
    const request = scriptRequestFor(inp, { playId: d.play.id, speaker: d.speaker, previous: d.template, maxWords: limit });
    try {
      const call = await ctx.guard.call(
        { gameId: game.id, stage: "commentate", unit: { kind: "line", key: d.unitKey }, model: ctx.ai.writer.model, promptVersion: request.promptVersion, signal: ctx.signal },
        (signal) => ctx.ai.writer.writeHalfInning({ request, signal }),
      );
      const parsed = parseModelOutput(scriptSchema, call.output);
      const line = parsed.ok ? parsed.value.lines.find((l) => l.speaker === d.speaker && (l.play_id === d.play.id || parsed.value.lines.length === 1)) : undefined;
      if (line && validateTemplate(line.text, inp.allow).length === 0) {
        const filled = fillSlots(line.text, { setup: game.setup, play: d.play, leadoff: leadoffPlays(inp.callable, game.setup.scheduledInnings).has(d.play.id) });
        if (filled.unknownSlots.length === 0) {
          d.template = line.text;
          d.text = filled.text;
          d.energy = line.energy;
        }
      }
    } catch (e) {
      stopOn(e);
      // A failed rewrite falls back to the cut below.
    }
  }
  if (wordCount(d.text) > limit) d.text = cutToFit(d.text, limit).text;
}

/** The port and provider voice for a seat: the style's Gemini voice, or a picked announcer's ElevenLabs voice (RB-056).
 *  A picked announcer whose voice is not set up is a configuration error: never another voice in their seat. */
function seatVoice(ctx: StageContext, booth: Booth, speaker: Speaker): { voice: Voice; voiceName: string | undefined } {
  const seat = booth[speaker].voice;
  if (seat.provider === "gemini") return { voice: ctx.ai.voice, voiceName: undefined };
  const voiceId = ctx.config.ai.elevenlabs?.voices[seat.announcer];
  if (!voiceId || !ctx.ai.customVoice) throw new VoiceNotConfiguredError(seat.announcer);
  return { voice: ctx.ai.customVoice, voiceName: voiceId };
}

/** Voices one line within its budget (RB-050, RB-051). False when no usable audio came back. */
async function voiceLine(inp: HalfInputs, d: Draft): Promise<boolean> {
  const { ctx, game, style } = inp;
  const { voice, voiceName } = seatVoice(ctx, inp.booth, d.speaker);
  const request = buildVoiceRequest({ text: d.text, speaker: d.speaker, energy: d.energy, style, voiceName });
  while (d.voiceCalls < ATTEMPT_BUDGETS.line) {
    d.voiceCalls++;
    d.calls++;
    try {
      const call = await ctx.guard.call(
        { gameId: game.id, stage: "commentate", unit: { kind: "line", key: d.unitKey }, model: voice.model, promptVersion: VOICE_PROMPT_VERSION, signal: ctx.signal },
        (signal) => voice.synthesize({ request, signal }),
      );
      const decoded = decodeTtsAudio(call.output.audio, call.output.mimeType);
      if (decoded.channels !== 1 || decoded.sampleRate !== TRACK_SAMPLE_RATE) throw new UnsupportedAudioError(`${call.output.mimeType} (expected mono ${TRACK_SAMPLE_RATE} Hz)`);
      d.wav = decoded.wav;
      d.durationSec = decoded.durationSec;
      return true;
    } catch (e) {
      stopOn(e);
      if (e instanceof BudgetExceededError) return false;
    }
  }
  return false;
}

async function speedUp(inp: HalfInputs, d: Draft, tempo: number): Promise<void> {
  const input = join(inp.workDir, `${d.key.replace(/[^a-zA-Z0-9-]/g, "_")}.wav`);
  const output = input.replace(/\.wav$/, "-fast.wav");
  await writeFile(input, d.wav!);
  await inp.ctx.media.speedUp(input, output, tempo, inp.ctx.signal);
  d.wav = new Uint8Array(await readFile(output));
  d.durationSec = d.durationSec / tempo;
  await rm(input, { force: true });
  await rm(output, { force: true });
}

/** RB-052: keep, speed up (at most 1.15x), or rewrite once and re-voice a play-by-play line that overruns its slot. */
async function fitPlayByPlay(inp: HalfInputs, d: Draft): Promise<void> {
  const slotSec = Math.max(0.5, d.nextPlaySec - d.play.tStartSec);
  let decision = fitLine({ durationSec: d.durationSec, slotSec, speaker: "play_by_play", rewritten: d.rewritten });
  if (decision.action === "rewrite") {
    const fits = Math.floor((wordCount(d.text) * slotSec * MAX_SPEED_UP) / d.durationSec);
    const before = d.text;
    await rewriteLine(inp, d, Math.max(PBP_MIN_WORDS, Math.min(d.maxWords, fits)));
    if (d.text !== before) {
      const { wav, durationSec } = d;
      if (!(await voiceLine(inp, d))) Object.assign(d, { wav, durationSec, text: before });
    }
    decision = fitLine({ durationSec: d.durationSec, slotSec, speaker: "play_by_play", rewritten: true });
  }
  if (decision.action === "speed_up") await speedUp(inp, d, decision.tempo);
}

async function commentateHalf(inp: HalfInputs): Promise<HalfOutcome> {
  const { ctx, game, half } = inp;
  const { repos } = ctx;
  if (inp.callable.length === 0) {
    await repos.replaceHalfInningLines(game.id, half.key, []);
    await repos.setHalfInningStatus(game.id, half.key, "done");
    return { kind: "done" };
  }

  const script = await writeScript(inp);
  if ("kind" in script) return script;
  let drafts = script.drafts;

  // Budgets (RB-041): an over-long call goes back to the model once before it is cut; an over-long color line is
  // cut at a sentence boundary or dropped.
  for (const d of drafts) {
    if (wordCount(d.text) <= d.maxWords) continue;
    if (d.speaker === "play_by_play") await rewriteLine(inp, d, d.maxWords);
    else d.text = cutToFit(d.text, d.maxWords).method === "sentence" ? cutToFit(d.text, d.maxWords).text : "";
  }
  drafts = drafts.filter((d) => d.text.trim() !== "");

  const voiced = new Map<string, boolean>();
  await boundedPool(drafts, VOICE_POOL, async (d) => {
    voiced.set(d.key, await voiceLine(inp, d));
  });
  const unvoiced = drafts.filter((d) => d.speaker === "play_by_play" && !voiced.get(d.key));
  if (unvoiced.length) return { kind: "failed", error: "Some lines could not be voiced" };
  drafts = drafts.filter((d) => voiced.get(d.key));

  for (const d of drafts) if (d.speaker === "play_by_play") await fitPlayByPlay(inp, d);

  const schedule = scheduleHalfInning(
    drafts.filter((d) => d.speaker === "play_by_play").map((d) => ({ key: d.key, playId: d.play.id, playSec: d.play.tStartSec, nextPlaySec: d.nextPlaySec, durationSec: d.durationSec })),
    drafts.filter((d) => d.speaker === "color").map((d) => ({ key: d.key, afterPlayId: d.play.id, durationSec: d.durationSec })),
  );
  const byKey = new Map(drafts.map((d) => [d.key, d]));
  const scheduled = schedule.lines.map((s) => ({ s, d: byKey.get(s.key)! }));
  const inputs: CommentaryLineInput[] = scheduled.map(({ s, d }) => ({
    playId: d.play.id,
    speaker: d.speaker,
    template: d.template,
    text: d.text,
    startSec: s.startSec,
    endSec: s.endSec,
    energy: d.energy,
    audioDurationSec: Math.round(d.durationSec * 1000) / 1000,
    attempts: d.calls,
    model: script.model,
    promptVersion: SCRIPT_PROMPT_VERSION,
  }));

  if (!(await stillIn(repos, game.id, ["commentating"]))) return { kind: "superseded" };
  const saved = await repos.replaceHalfInningLines(game.id, half.key, inputs);
  const prefix = gamePrefix(game.id);
  for (const line of saved) {
    const d = scheduled[line.slotIdx]!.d;
    const storageKey = `${prefix}lines/${line.id}-${line.generation}.wav`;
    await ctx.storage.put(storageKey, d.wav!, "audio/wav");
    await repos.upsertMedia({
      gameId: game.id,
      kind: "line_audio",
      ref: `${line.id}:${line.generation}`,
      storageKey,
      contentType: "audio/wav",
      sizeBytes: d.wav!.length,
      durationSec: line.audioDurationSec,
    });
  }
  await repos.setHalfInningStatus(game.id, half.key, "done");
  return { kind: "done" };
}

/** Start of the next callable play after each play (the next half's first play, or the end of the film). */
export function nextPlayTimes(callable: readonly Play[], filmEndSec: number): Map<string, number> {
  const sorted = [...callable].sort((a, b) => a.tStartSec - b.tStartSec);
  const out = new Map<string, number>();
  sorted.forEach((p, i) => out.set(p.id, sorted[i + 1]?.tStartSec ?? Math.max(filmEndSec, p.tEndSec)));
  return out;
}

export async function runCommentate(ctx: StageContext, data: GameJobData): Promise<void> {
  const { repos } = ctx;
  const game = await loadGameFor(repos, data.gameId, ["commentating"]);
  if (!game) return;
  if (game.pausedUntil && game.pausedUntil.getTime() > ctx.now().getTime()) return;

  // Before any model is paid for: both seats must be voiceable as picked (RB-056).
  const booth = boothFor(game.setup);
  seatVoice(ctx, booth, "play_by_play");
  seatVoice(ctx, booth, "color");

  const plays = await repos.listPlays(game.id);
  const filmEnd = game.durationSec ?? Math.max(0, ...plays.map((p) => p.tEndSec));
  const plans = planHalfInnings(game.setup, plays, filmEnd);
  const halves = plans.map((p) => p.half);
  const records = await Promise.all(halves.map((h) => repos.getHalfInning(game.id, h.key)));
  const todo = plans.filter((_, i) => records[i]?.status !== "done");
  let done = halves.length - todo.length;
  await progress(repos, game.id, "commentate", done, halves.length, "Writing the commentary");

  const workDir = join(ctx.workDir, game.id, "commentate");
  await mkdir(workDir, { recursive: true });
  const failed: { half: HalfInning; error: string }[] = [];
  let stop: BudgetExceededError | DailyQuotaError | null = null;
  let superseded = false;
  try {
    await boundedPool(todo, ctx.config.commentatePool, async (plan) => {
      if (stop || superseded) return;
      const half = plan.half;
      const inp: HalfInputs = { ...plan, ctx, game, workDir };
      let outcome: HalfOutcome;
      try {
        outcome = await commentateHalf(inp);
      } catch (e) {
        if (!(e instanceof StopStage)) throw e;
        stop ??= e.cause;
        return;
      }
      if (outcome.kind === "superseded") superseded = true;
      else if (outcome.kind === "failed") {
        // RB-046: no lines and no fallback text for a half-inning the model could not write.
        await repos.replaceHalfInningLines(game.id, half.key, []);
        await repos.setHalfInningStatus(game.id, half.key, "failed", outcome.error);
        failed.push({ half, error: outcome.error });
      } else {
        done++;
        await progress(repos, game.id, "commentate", done, halves.length, "Writing the commentary");
      }
    });
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
  if (superseded) return;

  const fresh = await loadGameFor(repos, game.id, ["commentating"]);
  if (!fresh) return;
  const stopped = stop as BudgetExceededError | DailyQuotaError | null;
  if (stopped && !(stopped instanceof BudgetExceededError && stopped.reason === "game_ceiling")) {
    await pauseUntilTomorrow(ctx, game.id, QUEUES.commentate);
    return;
  }

  const items: ReviewItem[] = failed
    .sort((a, b) => a.half.fromSec - b.half.fromSec)
    .map(({ half }) => ({ stage: "commentate", fromSec: half.fromSec, toSec: half.toSec, reason: HALF_FAILED_REASON }));
  if (stopped) {
    // Game cost ceiling: what is written is kept and assembled; the rest is listed for review.
    const after = await Promise.all(halves.map((h) => repos.getHalfInning(game.id, h.key)));
    const pending = halves.filter((_, i) => after[i]?.status !== "done" && after[i]?.status !== "failed");
    if (pending.length) items.push({ stage: "commentate", fromSec: pending[0]!.fromSec, toSec: pending[pending.length - 1]!.toSec, reason: COST_CEILING_REASON });
  }
  await advance(ctx, game.id, "commentating", "assembling", { name: QUEUES.assemble, data: { gameId: game.id } }, {
    reviewItems: replaceReviewItems(fresh.reviewItems, "commentate", items),
    pausedUntil: null,
    error: null,
  });
}
