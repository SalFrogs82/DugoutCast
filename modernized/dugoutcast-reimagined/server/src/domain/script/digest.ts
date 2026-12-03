// "Game so far" digest per half-inning, built from the scored play log (critique M7). Given to the script model
// as data so the booth can refer back ("she struck out her first time up") without re-reading the whole game.

import type { GameSetup, Play, Score } from "../types.ts";
import { battingSide, teamName } from "../types.ts";
import { describeHalf } from "../engine/reconcile.ts";
import type { HalfInning } from "../engine/replay.ts";

export interface HalfSummary {
  key: string;
  label: string;
  battingTeam: string;
  runs: number;
  hits: number;
  walks: number;
  strikeouts: number;
  errors: number;
  scoreAfter: Score;
}

const HITS = new Set(["single", "double", "triple", "home_run"]);

export function summarizeHalf(half: HalfInning, plays: readonly Play[], setup: Pick<GameSetup, "homeTeam" | "awayTeam">): HalfSummary {
  const byId = new Map(plays.map((p) => [p.id, p]));
  const list = half.playIds.map((id) => byId.get(id)).filter((p): p is Play => Boolean(p));
  const side = battingSide(half.half);
  const first = list[0]?.stateBefore?.score ?? { home: 0, away: 0 };
  const last = list[list.length - 1]?.stateAfter?.score ?? first;
  let hits = 0;
  let walks = 0;
  let strikeouts = 0;
  let errors = 0;
  for (let i = 0; i < list.length; i++) {
    const p = list[i]!;
    if (p.outcome && HITS.has(p.outcome)) hits++;
    if (p.outcome === "error") errors++;
    const b = p.stateBefore;
    const a = p.stateAfter;
    if (p.kind === "pitch" && b && a) {
      if (p.pitchResult === "ball" && b.balls === 3) walks++;
      if ((p.pitchResult === "called_strike" || p.pitchResult === "swinging_strike" || p.pitchResult === "foul_tip") && b.strikes === 2) strikeouts++;
    }
  }
  return {
    key: half.key,
    label: describeHalf(half.inning, half.half),
    battingTeam: teamName(setup, side),
    runs: last[side] - first[side],
    hits,
    walks,
    strikeouts,
    errors,
    scoreAfter: last,
  };
}

/** Summaries of every half-inning before `uptoKey`, oldest first. */
export function gameSoFar(
  halves: readonly HalfInning[],
  plays: readonly Play[],
  setup: Pick<GameSetup, "homeTeam" | "awayTeam">,
  uptoKey: string,
): HalfSummary[] {
  const out: HalfSummary[] = [];
  for (const h of halves) {
    if (h.key === uptoKey) break;
    out.push(summarizeHalf(h, plays, setup));
  }
  return out;
}
