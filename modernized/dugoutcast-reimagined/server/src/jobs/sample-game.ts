// A scripted sample game for comparing script writers before any real film has been processed
// (scripts/compare-writers.ts --sample). It is written as the video model would report it (pitches and balls in
// play, with times and batters) and scored by the same engine, so both writers get exactly the requests a real game
// of this shape would produce. Teams and players are invented; no real people, no legacy demo data.
//
// The story: the Hawks score first, the Eagles answer with a two-run homer, the Hawks take the lead on a
// bases-loaded triple in the 4th, the Eagles go back ahead in the 5th, a two-run homer puts the Hawks up 6-5 in the
// 6th, and the Eagles win 7-6 on a walk-off single in the bottom of the 7th.

import { scoreGame, type ScoredGame } from "../domain/engine/replay.ts";
import type { GameSetup, Outcome, PitchResult, Play, RosterEntry, RunnerMove } from "../domain/types.ts";

export interface SampleGame extends ScoredGame {
  setup: GameSetup;
  filmEndSec: number;
}

/** One plate appearance: its pitches, then the ball in play if it did not end on the count. */
interface PlateAppearance {
  pitches: string;
  inPlay?: Outcome | undefined;
  moves?: RunnerMove[] | undefined;
}

const PITCH: Record<string, PitchResult> = { b: "ball", c: "called_strike", s: "swinging_strike", f: "foul", h: "hit_by_pitch" };

const EAGLES: RosterEntry[] = [
  { jersey: "2", name: "Maya Torres", position: "CF" },
  { jersey: "5", name: "Ava Brooks", position: "SS" },
  { jersey: "7", name: "Jordan Lee", position: "C" },
  { jersey: "9", name: "Sophie Kim", position: "1B" },
  { jersey: "11", name: "Riley Chen", position: "3B" },
  { jersey: "14", name: "Hannah Price", position: "LF" },
  { jersey: "17", name: "Emma Walsh", position: "2B" },
  { jersey: "21", name: "Lily Novak", position: "RF" },
  { jersey: "24", name: "Grace Okafor", position: "P" },
];

const HAWKS: RosterEntry[] = [
  { jersey: "1", name: "Zoe Martin", position: "SS" },
  { jersey: "3", name: "Kayla Reed", position: "2B" },
  { jersey: "6", name: "Nora Fischer", position: "C" },
  { jersey: "8", name: "Bella Cruz", position: "1B" },
  { jersey: "10", name: "Paige Holt", position: "P" },
  { jersey: "12", name: "Tessa Grant", position: "3B" },
  { jersey: "15", name: "Mia Lopez", position: "LF" },
  { jersey: "19", name: "Ella Ward", position: "CF" },
  { jersey: "22", name: "Chloe Diaz", position: "RF" },
];

const pa = (pitches: string, inPlay?: Outcome, moves?: RunnerMove[]): PlateAppearance => ({ pitches, inPlay, moves });

/** Each inning's top (Hawks bat) and bottom (Eagles bat); batters follow the lineups in order. */
const INNINGS: { top: PlateAppearance[]; bottom: PlateAppearance[] }[] = [
  {
    top: [pa("bcb", "single"), pa("csfs"), pa("bc", "double", [{ from: "first", to: "home" }, { from: "batter", to: "second" }]), pa("f", "flyout"), pa("bbc", "groundout")],
    bottom: [pa("bbcbb"), pa("", "sac_bunt"), pa("bs", "home_run"), pa("cf", "popout"), pa("bcss")],
  },
  {
    top: [pa("b", "groundout"), pa("cbf", "lineout"), pa("sbcbs")],
    bottom: [pa("cb", "single"), pa("b", "fielders_choice"), pa("fbc", "double"), pa("bb", "sac_fly"), pa("c", "groundout")],
  },
  {
    top: [pa("bcbbb"), pa("f", "double_play"), pa("bb", "single"), pa("csb", "flyout")],
    bottom: [pa("ccbs"), pa("bbbsb"), pa("b", "double_play")],
  },
  {
    top: [pa("c", "single"), pa("bf", "single"), pa("bh"), pa("sfbfs"), pa("bbc", "triple"), pa("cb", "groundout"), pa("f", "flyout")],
    bottom: [pa("b", "groundout"), pa("cc", "popout"), pa("bscfc")],
  },
  {
    top: [pa("c", "lineout"), pa("bc", "single"), pa("b", "error"), pa("cf", "fielders_choice"), pa("bbf", "groundout")],
    bottom: [pa("b", "single"), pa("cb", "single"), pa("bfb", "double"), pa("c", "sac_fly"), pa("bbbb"), pa("sfc"), pa("b", "flyout")],
  },
  {
    top: [pa("cbss"), pa("bcbbfb"), pa("cb", "home_run"), pa("f", "groundout"), pa("bc", "popout")],
    bottom: [pa("b", "groundout"), pa("cb", "single"), pa("bf", "flyout"), pa("cfbs")],
  },
  {
    top: [pa("bc", "groundout"), pa("ccbbs"), pa("f", "lineout")],
    bottom: [pa("b", "single"), pa("bcbbb"), pa("bc", "double"), pa("cb", "single")],
  },
];

/** Seconds: first pitch, between pitches, after a plate appearance, and the break between half-innings. */
const FIRST_PITCH_SEC = 30;
const PITCH_GAP_SEC = 20;
const NEXT_BATTER_SEC = 15;
const HALF_BREAK_SEC = 105;
const FILM_TAIL_SEC = 60;

export function sampleGame(): SampleGame {
  const setup: GameSetup = {
    title: "Sample game: Hawks at Eagles",
    homeTeam: "Eagles",
    awayTeam: "Hawks",
    ourSide: "home",
    roster: EAGLES,
    opponentRoster: HAWKS,
    scheduledInnings: 7,
    announcerStyle: "national_tv",
    tiebreakerRunner: true,
  };
  const plays: Play[] = [];
  const next = { away: 0, home: 0 };
  let t = FIRST_PITCH_SEC;
  const add = (p: Pick<Play, "kind" | "pitchResult" | "outcome" | "batterJersey" | "runnerMoves" | "buntAttempt">, lengthSec: number) => {
    plays.push({
      id: `sample-${plays.length + 1}`,
      seq: 0,
      windowIdx: 0,
      eventIdx: plays.length,
      tStartSec: t,
      tEndSec: t + lengthSec,
      fielders: [],
      runs: null,
      outsOnPlay: null,
      description: "",
      confidence: 0.95,
      source: "model",
      flags: [],
      ...p,
    });
  };

  for (const inning of INNINGS) {
    for (const [side, lineup, appearances] of [["away", HAWKS, inning.top], ["home", EAGLES, inning.bottom]] as const) {
      for (const a of appearances) {
        const batterJersey = lineup[next[side] % lineup.length]!.jersey;
        next[side]++;
        for (const code of a.pitches) {
          add({ kind: "pitch", pitchResult: PITCH[code]!, outcome: null, batterJersey, runnerMoves: [], buntAttempt: false }, 2);
          t += PITCH_GAP_SEC;
        }
        if (a.inPlay) {
          add({ kind: "ball_in_play", pitchResult: null, outcome: a.inPlay, batterJersey, runnerMoves: a.moves ?? [], buntAttempt: a.inPlay === "sac_bunt" }, 8);
          t += PITCH_GAP_SEC;
        }
        t += NEXT_BATTER_SEC;
      }
      t += HALF_BREAK_SEC;
    }
  }

  const scored = scoreGame(plays, setup);
  return { ...scored, setup, filmEndSec: Math.max(...scored.plays.map((p) => p.tEndSec)) + FILM_TAIL_SEC };
}
