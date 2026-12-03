// Game state values and the engine's context. Initial state: inning 1, top (away bats), 0 outs, 0-0,
// bases empty, score 0-0 (AI_NATIVE_SPEC.md section C).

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
