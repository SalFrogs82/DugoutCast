// Fastpitch softball rules applied to one play at a time (RB-020 - RB-028).
// The model reports what it saw; this code decides what it means for the count, outs, bases, score,
// half-inning and game end. Windows are analysed without state, so the count always comes from here.

import type { Bases, GameState, Outcome, Play, PlayFlag, RunnerMove, RunnerFrom, RunnerTo } from "../types.ts";
import { battingSide } from "../types.ts";
import { cloneState, emptyBases, type EngineContext } from "./state.ts";

export interface PlayResult {
  state: GameState;
  flags: PlayFlag[];
  /** The half-inning ended on this play (three outs). */
  halfEnded: boolean;
  /** The game ended on this play (RB-026). */
  gameEnded: boolean;
  /** Runs credited to the batting team on this play. */
  runsScored: number;
  /** How the plate appearance ended on this play, if it did. */
  paOutcome: Outcome | null;
  /** A reported runner moved from a base the engine had empty (RB-033 lists these for review). */
  movedFromEmptyBase?: boolean;
}

export interface ApplyOptions {
  /** How the previous play ended a plate appearance; used to ignore a duplicate report of the same strikeout/walk. */
  previousPaOutcome?: Outcome | null;
  /**
   * Called with the state at the end of a half-inning (outs = 3, or the walk-off state) before the engine decides
   * whether the game is over and starts the next half. Anchors (line score, RB-031) correct the score here.
   */
  onHalfEnd?: (endOfHalf: GameState, reason: "three_outs" | "walk_off") => GameState;
}

const ORIGIN_INDEX: Record<RunnerFrom, number> = { batter: 0, first: 1, second: 2, third: 3 };
const DEST_INDEX: Record<RunnerTo, number> = { first: 1, second: 2, third: 3, home: 4, out: -1 };
const PA_FROM_COUNT = new Set<Outcome>(["strikeout", "walk", "hbp"]);
/** Third out made on the batter-runner before reaching first: no run scores on the play (RB-024). */
const BATTER_OUT_BEFORE_FIRST = new Set<Outcome>([
  "strikeout",
  "groundout",
  "flyout",
  "lineout",
  "popout",
  "sac_bunt",
  "sac_fly",
]);
/** Third out made by a force: no run scores on the play (RB-024). */
const FORCE_OUTS = new Set<Outcome>(["fielders_choice", "double_play", "triple_play"]);
const BATTED_OUTCOMES = new Set<Outcome>([
  "single",
  "double",
  "triple",
  "home_run",
  "groundout",
  "flyout",
  "lineout",
  "popout",
  "error",
  "fielders_choice",
  "sac_bunt",
  "sac_fly",
  "double_play",
  "triple_play",
  "other",
]);

export interface MoveResult {
  bases: Bases;
  runs: number;
  outs: number;
  inconsistent: boolean;
  /** Reported moves whose runner started on a base the engine had empty (skipped; RB-028, RB-033). */
  fromEmptyBase?: number;
}

/** Walk / hit-by-pitch: the batter takes first and only forced runners advance (RB-020, RB-023). */
export function forceAdvance(bases: Bases, batterId: string): MoveResult {
  if (bases.first === null) return { bases: { ...bases, first: batterId }, runs: 0, outs: 0, inconsistent: false };
  if (bases.second === null) {
    return { bases: { first: batterId, second: bases.first, third: bases.third }, runs: 0, outs: 0, inconsistent: false };
  }
  if (bases.third === null) {
    return { bases: { first: batterId, second: bases.first, third: bases.second }, runs: 0, outs: 0, inconsistent: false };
  }
  return { bases: { first: batterId, second: bases.first, third: bases.second }, runs: 1, outs: 0, inconsistent: false };
}

/**
 * Applies reported runner moves. Impossible moves (two runners end on one base, a runner moves from an empty
 * base, a runner passes another, a runner listed twice) mark the result inconsistent; runners are then placed by
 * the most-advanced-wins rule: the runner who started further along keeps a contested base and the other takes
 * the highest free base behind it (RB-028).
 */
export function applyMoves(bases: Bases, moves: readonly RunnerMove[], batterId: string): MoveResult {
  const occupant: (string | null)[] = [batterId, bases.first, bases.second, bases.third];
  const byOrigin = new Map<number, number>();
  let inconsistent = false;
  let fromEmptyBase = 0;

  for (const m of moves) {
    const o = ORIGIN_INDEX[m.from];
    if (byOrigin.has(o)) {
      inconsistent = true;
      continue;
    }
    if (o > 0 && occupant[o] === null) {
      inconsistent = true;
      fromEmptyBase += 1;
      continue;
    }
    const d = DEST_INDEX[m.to];
    if (d !== -1 && d < Math.max(o, 1)) inconsistent = true; // moving backwards
    byOrigin.set(o, d);
  }

  const result: (string | null)[] = [null, null, null, null];
  const finalPos = new Map<number, number>(); // origin -> final position (1..3 base, 4 home, -1 out, -2 removed)
  for (const o of [3, 2, 1]) {
    if (occupant[o] !== null && !byOrigin.has(o)) {
      result[o] = occupant[o]!;
      finalPos.set(o, o);
    }
  }
  let runs = 0;
  let outs = 0;
  for (const o of [3, 2, 1, 0]) {
    const d = byOrigin.get(o);
    if (d === undefined) continue;
    const who = occupant[o]!;
    if (d === 4) {
      runs += 1;
      finalPos.set(o, 4);
      continue;
    }
    if (d === -1) {
      outs += 1;
      finalPos.set(o, -1);
      continue;
    }
    if (result[d] === null) {
      result[d] = who;
      finalPos.set(o, d);
      continue;
    }
    inconsistent = true;
    let placed = -2;
    for (let b = d - 1; b >= Math.max(1, o); b--) {
      if (result[b] === null) {
        result[b] = who;
        placed = b;
        break;
      }
    }
    finalPos.set(o, placed);
  }

  // Passing: a trailing runner may not finish ahead of a runner who started in front of them.
  const live = [...finalPos.entries()].filter(([, p]) => p >= 1);
  for (const [oa, pa] of live) {
    for (const [ob, pb] of live) {
      if (oa > ob && pb > pa && !(pa === 4 && pb === 4)) inconsistent = true;
    }
  }

  return { bases: { first: result[1] ?? null, second: result[2] ?? null, third: result[3] ?? null }, runs, outs, inconsistent, fromEmptyBase };
}

/** Where the batter ends up by default for a batted-ball outcome. */
function defaultBatterMove(outcome: Outcome): RunnerMove | null {
  switch (outcome) {
    case "single":
    case "error":
    case "fielders_choice":
      return { from: "batter", to: "first" };
    case "double":
      return { from: "batter", to: "second" };
    case "triple":
      return { from: "batter", to: "third" };
    case "home_run":
      return { from: "batter", to: "home" };
    case "groundout":
    case "flyout":
    case "lineout":
    case "popout":
    case "sac_bunt":
    case "sac_fly":
    case "double_play":
    case "triple_play":
    case "strikeout":
      return { from: "batter", to: "out" };
    default:
      return null;
  }
}

function advance(from: RunnerFrom, by: number): RunnerTo {
  const d = ORIGIN_INDEX[from] + by;
  return d >= 4 ? "home" : (["first", "second", "third"] as const)[d - 1]!;
}

/** Conservative runner moves when the model reported none for a batted ball. */
export function defaultMoves(outcome: Outcome, bases: Bases): RunnerMove[] {
  const on = (["third", "second", "first"] as const).filter((b) => bases[b] !== null);
  const moves: RunnerMove[] = [];
  const batter = defaultBatterMove(outcome);
  switch (outcome) {
    case "single":
      for (const b of on) moves.push({ from: b, to: advance(b, 1) });
      break;
    case "double":
      for (const b of on) moves.push({ from: b, to: advance(b, 2) });
      break;
    case "triple":
    case "home_run":
      for (const b of on) moves.push({ from: b, to: "home" });
      break;
    case "error": {
      const forced = forcedRunners(bases);
      for (const b of forced) moves.push({ from: b, to: advance(b, 1) });
      break;
    }
    case "fielders_choice": {
      const lead = bases.first !== null ? "first" : bases.second !== null ? "second" : bases.third !== null ? "third" : null;
      if (lead) moves.push({ from: lead, to: "out" });
      for (const b of forcedRunners(bases).filter((r) => r !== lead)) moves.push({ from: b, to: advance(b, 1) });
      break;
    }
    case "sac_fly":
      if (bases.third !== null) moves.push({ from: "third", to: "home" });
      break;
    case "sac_bunt":
      for (const b of on) moves.push({ from: b, to: advance(b, 1) });
      break;
    case "double_play": {
      const lead = bases.first !== null ? "first" : on[0];
      if (lead) moves.push({ from: lead, to: "out" });
      break;
    }
    case "triple_play":
      for (const b of on.slice(-2)) moves.push({ from: b, to: "out" });
      break;
    default:
      break;
  }
  if (batter) moves.push(batter);
  return moves;
}

function forcedRunners(bases: Bases): ("first" | "second" | "third")[] {
  const out: ("first" | "second" | "third")[] = [];
  if (bases.first === null) return out;
  out.push("first");
  if (bases.second === null) return out;
  out.push("second");
  if (bases.third === null) return out;
  out.push("third");
  return out.reverse();
}

/** Conservative moves for a baserunning event reported without runner moves. */
export function defaultBaserunningMoves(outcome: Outcome | null, bases: Bases): RunnerMove[] {
  const stealCandidate = (): "first" | "second" | "third" | null => {
    if (bases.second !== null && bases.third === null) return "second";
    if (bases.first !== null && bases.second === null) return "first";
    if (bases.third !== null) return "third";
    return null;
  };
  switch (outcome) {
    case "stolen_base": {
      const r = stealCandidate();
      return r ? [{ from: r, to: advance(r, 1) }] : [];
    }
    case "caught_stealing": {
      const r = stealCandidate();
      return r ? [{ from: r, to: "out" }] : [];
    }
    case "wild_pitch":
    case "passed_ball":
      return (["third", "second", "first"] as const).filter((b) => bases[b] !== null).map((b) => ({ from: b, to: advance(b, 1) }));
    case "pickoff": {
      const r = bases.first !== null ? "first" : bases.second !== null ? "second" : bases.third !== null ? "third" : null;
      return r ? [{ from: r, to: "out" }] : [];
    }
    default:
      return [];
  }
}

/** Ends the half-inning: game over (RB-026), or the next half with the tiebreaker runner in extras (RB-027). */
export function endHalf(s: GameState, ctx: EngineContext): GameState {
  const scheduled = ctx.scheduledInnings;
  const over =
    (s.half === "top" && s.inning >= scheduled && s.score.home > s.score.away) ||
    (s.half === "bottom" && s.inning >= scheduled && s.score.home !== s.score.away);
  if (over) {
    return { inning: s.inning, half: s.half, outs: 0, balls: 0, strikes: 0, bases: emptyBases(), score: { ...s.score }, final: true };
  }
  const next: GameState = {
    inning: s.half === "bottom" ? s.inning + 1 : s.inning,
    half: s.half === "top" ? "bottom" : "top",
    outs: 0,
    balls: 0,
    strikes: 0,
    bases: emptyBases(),
    score: { ...s.score },
  };
  if (ctx.tiebreakerRunner && next.inning > scheduled) next.bases.second = "?";
  return next;
}

type PlayInput = Pick<
  Play,
  "kind" | "pitchResult" | "outcome" | "batterJersey" | "runnerMoves" | "runs" | "outsOnPlay" | "buntAttempt"
>;

/** applyPlay(state, play) -> { state, flags }: the single step of the engine. */
export function applyPlay(before: GameState, play: PlayInput, ctx: EngineContext, options: ApplyOptions = {}): PlayResult {
  if (before.final) {
    return { state: cloneState(before), flags: ["after_game_end"], halfEnded: false, gameEnded: false, runsScored: 0, paOutcome: null };
  }
  const s = cloneState(before);
  const flags = new Set<PlayFlag>();
  const batter = play.batterJersey ?? "?";
  let pa: Outcome | null = null;

  switch (play.kind) {
    case "pitch":
      switch (play.pitchResult) {
        case "ball":
          s.balls += 1;
          if (s.balls >= 4) pa = "walk";
          break;
        case "called_strike":
        case "swinging_strike":
          s.strikes += 1;
          if (s.strikes >= 3) pa = "strikeout";
          break;
        case "foul":
          if (s.strikes < 2) s.strikes += 1;
          else if (play.buntAttempt) pa = "strikeout"; // foul bunt with two strikes is strike three
          break;
        case "foul_tip":
          if (s.strikes < 2) s.strikes += 1;
          else pa = "strikeout"; // caught foul tip with two strikes is strike three
          break;
        case "hit_by_pitch":
          pa = "hbp";
          break;
        case "in_play":
          if (play.outcome && BATTED_OUTCOMES.has(play.outcome)) pa = play.outcome;
          break;
        default:
          break;
      }
      break;
    case "ball_in_play": {
      const o = play.outcome ?? "other";
      if (PA_FROM_COUNT.has(o) && options.previousPaOutcome === o) {
        // The same strikeout/walk already ended the plate appearance through the count.
        return { state: s, flags: [], halfEnded: false, gameEnded: false, runsScored: 0, paOutcome: null };
      }
      pa = o;
      break;
    }
    case "baserunning":
      break;
    default:
      return { state: s, flags: [], halfEnded: false, gameEnded: false, runsScored: 0, paOutcome: null };
  }

  const explicit = play.runnerMoves.length > 0;
  let moved: MoveResult;
  let outs: number;
  let runs: number;

  if (pa === "walk" || pa === "hbp") {
    moved = forceAdvance(s.bases, batter);
    outs = 0;
    runs = moved.runs;
  } else if (pa === "strikeout") {
    moved = applyMoves(s.bases, play.runnerMoves.filter((m) => m.from !== "batter"), batter);
    outs = Math.max(1 + moved.outs, play.outsOnPlay ?? 0);
    runs = play.runs ?? moved.runs;
    if (explicit && play.runs !== null && play.runs !== moved.runs) moved.inconsistent = true;
  } else if (pa !== null) {
    let moves: RunnerMove[];
    if (explicit) {
      moves = [...play.runnerMoves];
      const b = defaultBatterMove(pa);
      if (b && !moves.some((m) => m.from === "batter")) moves.push(b);
    } else {
      moves = defaultMoves(pa, s.bases);
    }
    moved = applyMoves(s.bases, moves, batter);
    if (!explicit && play.runs !== null && play.runs > moved.runs) pushLeadRunnersHome(moved, play.runs);
    if (explicit && play.runs !== null && play.runs !== moved.runs) moved.inconsistent = true;
    outs = play.outsOnPlay ?? moved.outs;
    runs = play.runs ?? moved.runs;
  } else if (play.kind === "baserunning" || explicit) {
    const moves = explicit
      ? play.runnerMoves.filter((m) => m.from !== "batter")
      : defaultBaserunningMoves(play.outcome, s.bases);
    moved = applyMoves(s.bases, moves, batter);
    if (!explicit && play.runs !== null && play.runs > moved.runs) pushLeadRunnersHome(moved, play.runs);
    if (explicit && play.runs !== null && play.runs !== moved.runs) moved.inconsistent = true;
    outs = play.outsOnPlay ?? moved.outs;
    runs = play.runs ?? moved.runs;
  } else {
    // A pitch that changed only the count.
    return { state: s, flags: [], halfEnded: false, gameEnded: false, runsScored: 0, paOutcome: null };
  }

  if (moved.inconsistent) flags.add("inconsistent");
  const movedFromEmptyBase = (moved.fromEmptyBase ?? 0) > 0;
  const side = battingSide(s.half);

  if (s.outs + outs >= 3) {
    const batterOut =
      (pa !== null && BATTER_OUT_BEFORE_FIRST.has(pa)) ||
      play.runnerMoves.some((m) => m.from === "batter" && m.to === "out");
    const forceOut = pa !== null && FORCE_OUTS.has(pa);
    const credited = batterOut || forceOut ? 0 : runs;
    let end: GameState = { ...s, outs: 3, balls: 0, strikes: 0, bases: emptyBases(), score: { ...s.score } };
    end.score[side] += credited;
    if (options.onHalfEnd) end = options.onHalfEnd(end, "three_outs");
    const next = endHalf(end, ctx);
    return {
      state: next,
      flags: [...flags],
      halfEnded: true,
      gameEnded: Boolean(next.final),
      runsScored: credited,
      paOutcome: pa,
      movedFromEmptyBase,
    };
  }

  s.bases = moved.bases;
  s.outs += outs;
  s.score[side] += runs;
  if (pa !== null) {
    s.balls = 0;
    s.strikes = 0;
  }
  if (s.half === "bottom" && s.inning >= ctx.scheduledInnings && s.score.home > s.score.away) {
    let end = cloneState(s);
    if (options.onHalfEnd) end = options.onHalfEnd(end, "walk_off");
    end.final = true;
    return { state: end, flags: [...flags], halfEnded: true, gameEnded: true, runsScored: runs, paOutcome: pa, movedFromEmptyBase };
  }
  return { state: s, flags: [...flags], halfEnded: false, gameEnded: false, runsScored: runs, paOutcome: pa, movedFromEmptyBase };
}

/** When the model said more runs scored than the inferred moves produce, send the lead runners home. */
function pushLeadRunnersHome(moved: MoveResult, reportedRuns: number): void {
  for (const b of ["third", "second", "first"] as const) {
    if (moved.runs >= reportedRuns) return;
    if (moved.bases[b] !== null) {
      moved.bases[b] = null;
      moved.runs += 1;
    }
  }
}
