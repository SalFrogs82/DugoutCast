// Allowed game status transitions (REIMAGINED_ARCHITECTURE.md "Game status transitions").
// `status` changes only through jobs/pipeline.ts, which calls assertTransition first.

import { GAME_STATUSES, type GameStatus } from "./types.ts";

const FINAL: readonly GameStatus[] = ["ready", "needs_review", "failed"];

const TABLE: Record<GameStatus, readonly GameStatus[]> = {
  draft: ["uploading"],
  uploading: ["queued", "draft"],
  queued: ["ingesting"],
  ingesting: ["analyzing"],
  analyzing: ["scoring", "needs_review"],
  scoring: ["commentating"],
  commentating: ["assembling", "needs_review"],
  assembling: ["ready", "needs_review"],
  ready: ["commentating"],
  needs_review: ["queued", "commentating"],
  failed: ["queued"],
};

export class InvalidTransitionError extends Error {
  readonly from: GameStatus;
  readonly to: GameStatus;
  constructor(from: GameStatus, to: GameStatus) {
    super(`Game status cannot change from ${from} to ${to}`);
    this.name = "InvalidTransitionError";
    this.from = from;
    this.to = to;
  }
}

export function allowedNext(from: GameStatus): GameStatus[] {
  const next = new Set<GameStatus>(TABLE[from]);
  // "any non-final -> failed": a stage error after its retries, or the watchdog (RB-003, RB-004, RB-017, RB-071).
  if (!FINAL.includes(from)) next.add("failed");
  return GAME_STATUSES.filter((s) => next.has(s));
}

export function canTransition(from: GameStatus, to: GameStatus): boolean {
  return allowedNext(from).includes(to);
}

export function assertTransition(from: GameStatus, to: GameStatus): void {
  if (!canTransition(from, to)) throw new InvalidTransitionError(from, to);
}

/** `POST /retry` is allowed only from these (RB-069). */
export function isRetryable(status: GameStatus): boolean {
  return status === "failed" || status === "needs_review";
}
