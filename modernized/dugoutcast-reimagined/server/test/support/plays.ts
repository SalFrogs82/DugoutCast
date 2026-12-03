// Builders for model observations and engine plays. Team names come from the spec's examples (Eagles home, Hawks
// away, #7 Jordan Lee); no legacy demo data.

import type { ObservedEvent } from "../../src/ai/schemas.ts";
import type { Play } from "../../src/domain/types.ts";

export function obsEvent(p: Partial<ObservedEvent> & Pick<ObservedEvent, "t" | "kind">): ObservedEvent {
  return {
    t_end: null,
    pitch_result: p.kind === "pitch" ? "ball" : null,
    outcome: p.kind === "ball_in_play" ? "groundout" : null,
    batter_jersey: null,
    fielders: [],
    runner_moves: [],
    runs: 0,
    outs_on_play: 0,
    bunt_attempt: false,
    confidence: 0.9,
    description: "",
    ...p,
  };
}

let seq = 0;
export function play(p: Partial<Play> & Pick<Play, "tStartSec" | "kind">): Play {
  seq++;
  return {
    id: `p${seq}`,
    seq: 0,
    windowIdx: 0,
    eventIdx: seq,
    tEndSec: p.tStartSec + 1,
    pitchResult: null,
    outcome: null,
    batterJersey: null,
    fielders: [],
    runnerMoves: [],
    runs: null,
    outsOnPlay: null,
    buntAttempt: false,
    description: "",
    confidence: 0.9,
    source: "model",
    flags: [],
    ...p,
  };
}

export const pitch = (t: number, pitchResult: NonNullable<Play["pitchResult"]>, extra: Partial<Play> = {}) => play({ tStartSec: t, kind: "pitch", pitchResult, ...extra });
export const bip = (t: number, outcome: NonNullable<Play["outcome"]>, extra: Partial<Play> = {}) => play({ tStartSec: t, kind: "ball_in_play", outcome, ...extra });

/** Plays at 10 s spacing from `t0`: "o" = groundout (1 out), "h" = solo home run. */
export function sequence(t0: number, pattern: string): Play[] {
  return [...pattern].map((c, i) =>
    c === "h"
      ? bip(t0 + i * 10, "home_run", { runs: 1, outsOnPlay: 0, runnerMoves: [{ from: "batter", to: "home" }] })
      : bip(t0 + i * 10, "groundout", { runs: 0, outsOnPlay: 1, runnerMoves: [{ from: "batter", to: "out" }] }),
  );
}
