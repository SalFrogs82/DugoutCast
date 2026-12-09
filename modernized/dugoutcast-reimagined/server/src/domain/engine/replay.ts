// scoreGame(plays, anchors, setup): one sequential pass of the engine over the merged play log, from the top of the
// 1st or the situation entered for a mid-game film (RB-032). Every play gets stateBefore/stateAfter as structured
// values (RB-030); anchors correct the derived state (scorebug RB-029, line score / final score RB-031); plays after
// the game ended are flagged (RB-026); evidence the engine cannot follow is listed for review (RB-033).

import type { GameSetup, GameState, Half, Play, PlayFlag, ReviewItem, ScorebugReading, Score } from "../types.ts";
import { halfKey } from "../types.ts";
import { applyPlay } from "./rules.ts";
import {
  applyReading,
  correctHalfToLineScore,
  describeHalf,
  hasKnownLineScore,
  lineScoreRuns,
  readingAgrees,
} from "./reconcile.ts";
import { cloneState, contextFromSetup, sameState, startState, startsMidGame } from "./state.ts";

/** Flags the engine owns; they are recomputed on every pass so re-scoring is idempotent. */
const ENGINE_FLAGS: readonly PlayFlag[] = ["inconsistent", "scorebug_mismatch", "line_score_mismatch", "after_game_end"];

export interface HalfInning {
  key: string;
  inning: number;
  half: Half;
  fromSec: number;
  toSec: number;
  playIds: string[];
}

export interface ScoredGame {
  plays: Play[];
  finalState: GameState;
  /** True when the game reached its end by the rules (not merely the end of the film). */
  ended: boolean;
  reviewItems: ReviewItem[];
  halfInnings: HalfInning[];
}

export interface ScoreOptions {
  /**
   * Scoreboards lag the field. A reading also agrees if it matches the state before a play that started within
   * this many seconds before the reading. Phase 0 tunes it.
   */
  scorebugSettleSec?: number;
  /**
   * A break between innings may be timed a little before the third out it follows. The half-inning counts as ended
   * at the break if a play starting within this many seconds after it ends the half (RB-033). Phase 0 tunes it.
   */
  inningBreakSettleSec?: number;
}

type EngineSetup = Pick<GameSetup, "scheduledInnings" | "tiebreakerRunner" | "lineScore" | "finalScore" | "startingSituation">;

/** Plays that can change the count, the outs, the bases or the score. */
const ACTION_KINDS: ReadonlySet<Play["kind"]> = new Set(["pitch", "ball_in_play", "baserunning"]);

interface BreakMismatch {
  fromSec: number;
  toSec: number;
  inning: number;
  half: Half;
  outs: number;
}

interface EmptyBaseMoves {
  inning: number;
  half: Half;
  plays: number;
  fromSec: number;
  toSec: number;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function sortPlays<T extends Pick<Play, "tStartSec" | "windowIdx" | "eventIdx">>(plays: readonly T[]): T[] {
  return [...plays].sort((a, b) => a.tStartSec - b.tStartSec || a.windowIdx - b.windowIdx || a.eventIdx - b.eventIdx);
}

export function scoreGame(
  inputPlays: readonly Play[],
  setup: EngineSetup,
  scorebug: readonly ScorebugReading[] = [],
  options: ScoreOptions = {},
): ScoredGame {
  const ctx = contextFromSetup(setup);
  const settle = options.scorebugSettleSec ?? 5;
  const breakSettle = options.inningBreakSettleSec ?? 10;
  const readings = [...scorebug].sort((a, b) => a.tSec - b.tSec);
  const plays: Play[] = sortPlays(inputPlays).map((p, i) => ({
    ...p,
    seq: i + 1,
    flags: p.flags.filter((f) => !ENGINE_FLAGS.includes(f)),
  }));
  const reviewItems: ReviewItem[] = [];
  const lineScoreKnown = hasKnownLineScore(setup);

  let state = startState(setup);
  const midGame = startsMidGame(setup);
  const filmStartKey = halfKey(state.inning, state.half);
  let ended = false;
  let previousPa: Play["outcome"] = null;
  let readingIdx = 0;
  let lastAgreeingT = -Infinity;
  let pendingScorebugFlag = false;
  let halfStartScore: Score = { ...state.score };
  let halfStartKey = halfKey(state.inning, state.half);
  let halfFromSec: number | null = null;
  let lastScoringIdxInHalf = -1;
  // RB-033: breaks between innings seen while the engine's half still had outs to go, and runner moves from bases the
  // engine had empty, per half-inning.
  let actionsInHalf = 0;
  let pendingBreak: BreakMismatch | null = null;
  const breakMismatches: BreakMismatch[] = [];
  const emptyBaseMoves = new Map<string, EmptyBaseMoves>();

  const addFlag = (p: Play, f: PlayFlag) => {
    if (!p.flags.includes(f)) p.flags.push(f);
  };
  const noteHalf = (s: GameState) => {
    const key = halfKey(s.inning, s.half);
    if (key !== halfStartKey) {
      halfStartKey = key;
      halfStartScore = { ...s.score };
      halfFromSec = null;
      lastScoringIdxInHalf = -1;
      actionsInHalf = 0;
      pendingBreak = null;
    }
  };

  for (let i = 0; i < plays.length; i++) {
    const p = plays[i]!;

    // Scorebug readings up to this play's start (RB-029).
    while (readingIdx < readings.length && readings[readingIdx]!.tSec <= p.tStartSec) {
      const r = readings[readingIdx++]!;
      if (state.final) continue;
      const recent = plays
        .slice(0, i)
        .filter((q) => q.tStartSec >= r.tSec - settle && q.stateBefore)
        .map((q) => q.stateBefore!);
      if (readingAgrees(state, r) || recent.some((s) => readingAgrees(s, r))) {
        lastAgreeingT = r.tSec;
        continue;
      }
      state = applyReading(state, r);
      const firstAfter = plays.slice(0, i).findIndex((q) => q.tStartSec > lastAgreeingT);
      if (firstAfter >= 0) addFlag(plays[firstAfter]!, "scorebug_mismatch");
      else pendingScorebugFlag = true;
      lastAgreeingT = r.tSec;
      noteHalf(state);
    }
    if (pendingScorebugFlag) {
      addFlag(p, "scorebug_mismatch");
      pendingScorebugFlag = false;
    }

    noteHalf(state);
    if (!state.final) {
      if (p.kind === "inning_break") {
        if (actionsInHalf > 0 && !pendingBreak) {
          pendingBreak = { fromSec: p.tStartSec, toSec: p.tEndSec, inning: state.inning, half: state.half, outs: state.outs };
        }
      } else if (ACTION_KINDS.has(p.kind) && pendingBreak && p.tStartSec > pendingBreak.fromSec + breakSettle) {
        breakMismatches.push(pendingBreak);
        pendingBreak = null;
      }
    }
    if (halfFromSec === null && !state.final) halfFromSec = p.tStartSec;
    p.stateBefore = cloneState(state);
    let flagLineScoreOnThis = false;

    const result = applyPlay(state, p, ctx, {
      previousPaOutcome: previousPa,
      onHalfEnd: (end) => {
        if (!lineScoreKnown) return end;
        // The half the film starts in: runs scored before the first pitch on film are already in the entered score.
        if (midGame && halfKey(end.inning, end.half) === filmStartKey) return end;
        const expected = lineScoreRuns(setup, end.inning, end.half);
        if (expected === null) return end;
        const side = end.half === "top" ? "away" : "home";
        const derived = end.score[side] - halfStartScore[side];
        if (derived === expected) return end;
        const scoredHere = end.score[side] > state.score[side];
        const target = scoredHere ? i : lastScoringIdxInHalf;
        if (target === i || target < 0) flagLineScoreOnThis = true;
        else addFlag(plays[target]!, "line_score_mismatch");
        reviewItems.push({
          stage: "score",
          fromSec: halfFromSec ?? p.tStartSec,
          toSec: p.tEndSec,
          reason: `The line score has ${expected} run(s) in the ${describeHalf(end.inning, end.half)}; the film analysis found ${derived}.`,
        });
        return correctHalfToLineScore(end, halfStartScore, expected);
      },
    });

    for (const f of result.flags) addFlag(p, f);
    if (ACTION_KINDS.has(p.kind) && !state.final) actionsInHalf += 1;
    if (result.halfEnded) pendingBreak = null;
    if (result.movedFromEmptyBase) {
      const key = halfKey(state.inning, state.half);
      const seen = emptyBaseMoves.get(key);
      if (seen) {
        seen.plays += 1;
        seen.toSec = Math.max(seen.toSec, p.tEndSec);
      } else {
        emptyBaseMoves.set(key, { inning: state.inning, half: state.half, plays: 1, fromSec: p.tStartSec, toSec: p.tEndSec });
      }
    }
    if (flagLineScoreOnThis) addFlag(p, "line_score_mismatch");
    if (result.runsScored > 0 || (result.state.score.home + result.state.score.away > state.score.home + state.score.away)) {
      lastScoringIdxInHalf = i;
    }
    p.stateAfter = cloneState(result.state);
    if (result.paOutcome) previousPa = result.paOutcome;
    else if (p.kind === "pitch" || p.kind === "ball_in_play") previousPa = null;
    if (result.gameEnded) ended = true;
    state = result.state;
  }

  if (pendingBreak) breakMismatches.push(pendingBreak);
  const firstBreak = breakMismatches[0];
  if (firstBreak) {
    const later = breakMismatches.length - 1;
    reviewItems.push({
      stage: "score",
      fromSec: firstBreak.fromSec,
      toSec: firstBreak.toSec,
      reason:
        `The film shows a break between innings here, but the score keeping still had the ${describeHalf(firstBreak.inning, firstBreak.half)} ` +
        `going with ${plural(firstBreak.outs, "out")}, so the innings and score from here on may be off.` +
        (later > 0 ? ` ${plural(later, "later break")} between innings didn't line up either.` : "") +
        (midGame
          ? " Check the starting situation entered for the film and the plays before this point."
          : " If the film starts mid-game, enter the game situation at its first pitch; otherwise check the plays before this point."),
    });
  }
  for (const [key, m] of emptyBaseMoves) {
    reviewItems.push({
      stage: "score",
      fromSec: m.fromSec,
      toSec: m.toSec,
      reason:
        `In the ${describeHalf(m.inning, m.half)}, ${plural(m.plays, "play")} moved a runner from a base the score keeping had empty, ` +
        "so runs or outs there may be wrong." +
        (key === filmStartKey && !midGame ? " If the film starts mid-game with runners on base, enter the game situation at its first pitch." : ""),
    });
  }

  // A final score alone corrects only the final state and adds one review item if it differs (RB-031).
  if (!lineScoreKnown && setup.finalScore) {
    const fs = setup.finalScore;
    if (fs.home !== state.score.home || fs.away !== state.score.away) {
      state = { ...cloneState(state), score: { home: fs.home, away: fs.away } };
      const last = [...plays].reverse().find((q) => !q.flags.includes("after_game_end"));
      if (last?.stateAfter) last.stateAfter = { ...cloneState(last.stateAfter), score: { home: fs.home, away: fs.away } };
      reviewItems.push({
        stage: "score",
        fromSec: last?.tStartSec ?? 0,
        toSec: last?.tEndSec ?? 0,
        reason: "The final score entered in setup differs from the score derived from the film.",
      });
    }
  }

  reviewItems.sort((a, b) => a.fromSec - b.fromSec);
  return { plays, finalState: state, ended, reviewItems, halfInnings: groupHalfInnings(plays) };
}

/** Half-innings in order, by each play's stateBefore. Plays after the game ended belong to none (no commentary). */
export function groupHalfInnings(plays: readonly Play[]): HalfInning[] {
  const out: HalfInning[] = [];
  for (const p of plays) {
    if (!p.stateBefore || p.flags.includes("after_game_end")) continue;
    const key = halfKey(p.stateBefore.inning, p.stateBefore.half);
    let h = out[out.length - 1];
    if (!h || h.key !== key) {
      h = { key, inning: p.stateBefore.inning, half: p.stateBefore.half, fromSec: p.tStartSec, toSec: p.tEndSec, playIds: [] };
      out.push(h);
    }
    h.playIds.push(p.id);
    h.toSec = Math.max(h.toSec, p.tEndSec);
  }
  return out;
}

/**
 * Re-derives every state after a correction (RB-068). Replaying the whole log is cheap, so this re-scores
 * everything and reports which plays from `fromSeq` on changed state; commentary is regenerated only for
 * the half-innings those plays belong to.
 */
export function rescoreFrom(
  previous: ScoredGame,
  plays: readonly Play[],
  setup: EngineSetup,
  scorebug: readonly ScorebugReading[],
  fromSeq: number,
): { scored: ScoredGame; changedPlayIds: string[]; affectedHalfKeys: string[] } {
  const scored = scoreGame(plays, setup, scorebug);
  const before = new Map(previous.plays.map((p) => [p.id, p]));
  const changed: string[] = [];
  for (const p of scored.plays) {
    if (p.seq < fromSeq) continue;
    const old = before.get(p.id);
    if (!old || !old.stateAfter || !p.stateAfter || !sameState(old.stateAfter, p.stateAfter) || old.outcome !== p.outcome) {
      changed.push(p.id);
    }
  }
  const changedSet = new Set(changed);
  const affected = scored.halfInnings.filter((h) => h.playIds.some((id) => changedSet.has(id))).map((h) => h.key);
  return { scored, changedPlayIds: changed, affectedHalfKeys: affected };
}
