// Browser-side facts about a game that are not part of the HTTP contract: which statuses are final, which are
// playable, the order and labels of the processing stages, and the engine's initial state. Survives the planned
// replacement of api/types.ts by the server's contract import.

import type { GameState, GameStatus, TeamSide } from "../api/types.ts";

/** The progress stream closes on these (AsyncAPI fragment, RB-062). */
export const FINAL_STATUSES: readonly GameStatus[] = ["ready", "needs_review", "failed"];

/** Background work is running (or queued) for these; the watchdog fails them if stuck (RB-071). */
export const PROCESSING_STATUSES: readonly GameStatus[] = [
  "queued",
  "ingesting",
  "analyzing",
  "scoring",
  "commentating",
  "assembling",
];

/** The broadcast plays in the browser in these (`needs_review` stays playable, RB-107). */
export const PLAYABLE_STATUSES: readonly GameStatus[] = ["ready", "needs_review"];

/** `POST /retry` is allowed only from these (RB-069); anything else is 409. */
export const RETRYABLE_STATUSES: readonly GameStatus[] = ["failed", "needs_review"];

export const isFinal = (s: GameStatus): boolean => FINAL_STATUSES.includes(s);
export const isProcessing = (s: GameStatus): boolean => PROCESSING_STATUSES.includes(s);
export const isPlayable = (s: GameStatus): boolean => PLAYABLE_STATUSES.includes(s);
export const isRetryable = (s: GameStatus): boolean => RETRYABLE_STATUSES.includes(s);

/**
 * Pipeline stages in the order the worker runs them (REIMAGINED_ARCHITECTURE.md, "Jobs"), with plain labels.
 * `stage` matches StageProgress.stage / FailedEvent.stage. ASSUMPTION: the server reports these stage names.
 */
export const PIPELINE_STAGES = [
  { stage: "ingest", label: "Reading the film" },
  { stage: "playback", label: "Preparing playback" },
  { stage: "analyze", label: "Watching every pitch" },
  { stage: "score", label: "Keeping score" },
  { stage: "commentate", label: "Writing and voicing the booth" },
  { stage: "assemble", label: "Mixing the broadcast" },
] as const;

export function stageLabel(stage: string): string {
  return PIPELINE_STAGES.find((s) => s.stage === stage)?.label ?? stage;
}

/** Engine start state: inning 1, top, 0 outs, 0-0, bases empty, 0-0 (spec section C). */
export const INITIAL_GAME_STATE: GameState = Object.freeze({
  inning: 1,
  half: "top",
  outs: 0,
  balls: 0,
  strikes: 0,
  bases: Object.freeze({ first: null, second: null, third: null }),
  score: Object.freeze({ home: 0, away: 0 }),
}) as GameState;

/** The top half is the away team batting. */
export const battingSide = (state: Pick<GameState, "half">): TeamSide => (state.half === "top" ? "away" : "home");
