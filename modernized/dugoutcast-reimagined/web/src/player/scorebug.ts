// RB-104 (keeps BR-089, fixes BR-090, BR-091): the scorebug shows the real game state at the playhead.
//
// The state at time t is the `stateAfter` of the last play at or before t, or the engine's initial state before
// the first play. INTERPRETATION: a play counts as "at or before t" once it is over (tEndSec <= t), so the scorebug
// never shows a result (a run, an out) before the viewer has seen it happen. For a pitch, tEndSec is within a
// second of tStartSec, so the count updates with the pitch.
// The state is the server's engine output; nothing here computes softball rules.

import type { GameState, Play } from "../api/types.ts";
import { INITIAL_GAME_STATE } from "../domain/game.ts";
import { sortByStart } from "./captions.ts";

type StatefulPlay = Pick<Play, "tStartSec" | "tEndSec" | "stateAfter">;

/** When a play's stateAfter becomes visible. */
export function revealAt(play: Pick<Play, "tStartSec" | "tEndSec">): number {
  return Number.isFinite(play.tEndSec) ? Math.max(play.tStartSec, play.tEndSec) : play.tStartSec;
}

export interface StateTimeline {
  at(t: number): GameState;
}

export function createStateTimeline(
  plays: readonly StatefulPlay[],
  initial: GameState = INITIAL_GAME_STATE,
): StateTimeline {
  // Plays in time order (the server's order; RB-030). Ties keep arrival order (the engine's sequence).
  const ordered = sortByStart(plays.map((p) => ({ ...p, startSec: p.tStartSec })));
  return {
    at(t: number): GameState {
      for (let i = ordered.length - 1; i >= 0; i -= 1) {
        const p = ordered[i]!;
        if (revealAt(p) <= t) return p.stateAfter;
      }
      return initial;
    },
  };
}

export function stateAt(plays: readonly StatefulPlay[], t: number, initial: GameState = INITIAL_GAME_STATE): GameState {
  return createStateTimeline(plays, initial).at(t);
}

/** "1st", "2nd", "3rd", "4th", ... "11th", "12th", "13th", "21st". */
export function ordinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}
