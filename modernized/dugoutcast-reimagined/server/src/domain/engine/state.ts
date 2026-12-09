// Game state values and the engine's context. Initial state: inning 1, top (away bats), 0 outs, 0-0,
// bases empty, score 0-0 (AI_NATIVE_SPEC.md section C), or the situation entered for a mid-game film (RB-032).

import type { Bases, GameSetup, GameState } from "../types.ts";

export interface EngineContext {
  scheduledInnings: number;
  tiebreakerRunner: boolean;
}

export function contextFromSetup(setup: Pick<GameSetup, "scheduledInnings" | "tiebreakerRunner">): EngineContext {
  return { scheduledInnings: setup.scheduledInnings, tiebreakerRunner: setup.tiebreakerRunner };
}

export function emptyBases(): Bases {
  return { first: null, second: null, third: null };
}

export function initialState(): GameState {
  return { inning: 1, half: "top", outs: 0, balls: 0, strikes: 0, bases: emptyBases(), score: { home: 0, away: 0 } };
}

/** True when the owner entered a situation other than the top of the 1st with nothing happened yet (RB-032). */
export function startsMidGame(setup: Pick<GameSetup, "startingSituation">): boolean {
  const s = setup.startingSituation;
  if (!s) return false;
  const r = s.runners;
  return s.inning !== 1 || s.half !== "top" || s.outs !== 0 || s.score.home !== 0 || s.score.away !== 0 || Boolean(r?.first || r?.second || r?.third);
}

/**
 * The state at the film's first pitch: the entered situation (RB-032), or the top of the 1st. Runners already on
 * base are unknown players, marked "?" as the tiebreaker runner is.
 */
export function startState(setup: Pick<GameSetup, "startingSituation">): GameState {
  const s = setup.startingSituation;
  if (!s || !startsMidGame(setup)) return initialState();
  const r = s.runners;
  return {
    inning: s.inning,
    half: s.half,
    outs: s.outs,
    balls: 0,
    strikes: 0,
    bases: { first: r?.first ? "?" : null, second: r?.second ? "?" : null, third: r?.third ? "?" : null },
    score: { home: s.score.home, away: s.score.away },
  };
}

export function cloneState(s: GameState): GameState {
  const out: GameState = {
    inning: s.inning,
    half: s.half,
    outs: s.outs,
    balls: s.balls,
    strikes: s.strikes,
    bases: { ...s.bases },
    score: { ...s.score },
  };
  if (s.final) out.final = true;
  return out;
}

export function sameState(a: GameState, b: GameState): boolean {
  return (
    a.inning === b.inning &&
    a.half === b.half &&
    a.outs === b.outs &&
    a.balls === b.balls &&
    a.strikes === b.strikes &&
    a.bases.first === b.bases.first &&
    a.bases.second === b.bases.second &&
    a.bases.third === b.bases.third &&
    a.score.home === b.score.home &&
    a.score.away === b.score.away &&
    Boolean(a.final) === Boolean(b.final)
  );
}
