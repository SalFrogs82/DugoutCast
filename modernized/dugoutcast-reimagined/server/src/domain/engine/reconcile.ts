// Anchors that win over inference: an on-screen scorebug (RB-029) and the owner's line score or final
// score (RB-031).

import type { GameSetup, GameState, Half, ScorebugReading, Score, TeamSide } from "../types.ts";
import { battingSide } from "../types.ts";
import { cloneState, emptyBases } from "./state.ts";

/** True when every field the reading shows matches the state (only score, outs, inning and half are compared). */
export function readingAgrees(state: GameState, r: ScorebugReading): boolean {
  if (r.inning != null && r.inning !== state.inning) return false;
  if (r.half != null && r.half !== state.half) return false;
  if (r.outs != null && r.outs <= 2 && r.outs !== state.outs) return false;
  if (r.score != null && (r.score.home !== state.score.home || r.score.away !== state.score.away)) return false;
  return true;
}

/** The scorebug's score, outs, inning and half replace the derived ones; a new half starts with bases empty. */
export function applyReading(state: GameState, r: ScorebugReading): GameState {
  const next = cloneState(state);
  if (r.inning != null) next.inning = r.inning;
  if (r.half != null) next.half = r.half;
  if (r.outs != null && r.outs <= 2) next.outs = r.outs;
  if (r.score != null) next.score = { home: r.score.home, away: r.score.away };
  if (next.inning !== state.inning || next.half !== state.half) {
    next.bases = emptyBases();
    next.balls = 0;
    next.strikes = 0;
  }
  return next;
}

/** Runs the line score gives the batting team in this half, or null when unknown. */
export function lineScoreRuns(setup: Pick<GameSetup, "lineScore">, inning: number, half: Half): number | null {
  const side: TeamSide = battingSide(half);
  const v = setup.lineScore?.[side]?.[inning - 1];
  return typeof v === "number" ? v : null;
}

export function hasKnownLineScore(setup: Pick<GameSetup, "lineScore">): boolean {
  const ls = setup.lineScore;
  if (!ls) return false;
  return [...ls.away, ...ls.home].some((v) => typeof v === "number");
}

/** Corrects the batting team's score at the end of a half so the half's runs equal the line score. */
export function correctHalfToLineScore(endOfHalf: GameState, halfStartScore: Score, expectedRuns: number): GameState {
  const side = battingSide(endOfHalf.half);
  const next = cloneState(endOfHalf);
  next.score[side] = halfStartScore[side] + expectedRuns;
  return next;
}

export function ordinal(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`;
}

export function describeHalf(inning: number, half: Half): string {
  return `${half} of the ${ordinal(inning)}`;
}
