// Behavior contract section C (and RB-031 from section H): the game-state engine. Pure code, no model.

import { afterEach, describe, expect, it } from "vitest";
import { GameSetupSchema } from "../../src/api/contract.ts";
import { applyPlay } from "../../src/domain/engine/rules.ts";
import { scoreGame } from "../../src/domain/engine/replay.ts";
import { contextFromSetup, initialState } from "../../src/domain/engine/state.ts";
import type { GameSetup, GameState, Play, ScorebugReading } from "../../src/domain/types.ts";
import { leadoffPlays } from "../../src/jobs/stages/commentate.ts";
import { createHarness, SETUP, type Harness } from "../support/harness.ts";
import { bip, pitch, play, sequence } from "../support/plays.ts";

const ctx = contextFromSetup({ scheduledInnings: 7, tiebreakerRunner: true });

function state(p: Omit<Partial<GameState>, "bases"> & { bases?: Partial<GameState["bases"]> }): GameState {
  const s = initialState();
  return { ...s, ...p, bases: { ...s.bases, ...(p.bases ?? {}) }, score: { ...s.score, ...(p.score ?? {}) } };
}

/** Re-times plays at a fixed spacing so a long game fits a known timeline. */
function retime(plays: Play[], t0: number, step: number): Play[] {
  return plays.map((p, i) => ({ ...p, tStartSec: t0 + i * step, tEndSec: t0 + i * step + 1 }));
}

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe("C. Game-state engine", () => {
  it("RB-020 ball four with a runner on first is a walk: batter to first, runner forced to second, count reset, outs unchanged", () => {
    const r = applyPlay(state({ balls: 3, strikes: 1, outs: 1, bases: { first: "12" } }), pitch(0, "ball", { batterJersey: "7" }), ctx);
    expect(r.state.bases).toEqual({ first: "7", second: "12", third: null });
    expect([r.state.balls, r.state.strikes, r.state.outs]).toEqual([0, 0, 1]);
    expect(r.paOutcome).toBe("walk");
  });

  it("RB-020 a bases-loaded walk scores the runner from third for the batting team", () => {
    const top = applyPlay(state({ balls: 3, bases: { first: "1", second: "2", third: "3" } }), pitch(0, "ball"), ctx);
    expect(top.state.score).toEqual({ home: 0, away: 1 });
    const bottom = applyPlay(state({ half: "bottom", balls: 3, bases: { first: "1", second: "2", third: "3" } }), pitch(0, "ball"), ctx);
    expect(bottom.state.score).toEqual({ home: 1, away: 0 });
  });

  it("RB-021 strike three on a 1-2 count with 1 out is a strikeout: 2 outs, count reset, runners stay", () => {
    for (const result of ["swinging_strike", "called_strike"] as const) {
      const r = applyPlay(state({ balls: 1, strikes: 2, outs: 1, bases: { second: "4" } }), pitch(0, result), ctx);
      expect(r.state.outs).toBe(2);
      expect([r.state.balls, r.state.strikes]).toEqual([0, 0]);
      expect(r.state.bases).toEqual({ first: null, second: "4", third: null });
      expect(r.paOutcome).toBe("strikeout");
    }
  });

  it("RB-022 a foul adds a strike below two strikes and changes nothing at two; a caught foul tip or a two-strike bunt foul is strike three", () => {
    expect(applyPlay(state({ strikes: 1 }), pitch(0, "foul"), ctx).state.strikes).toBe(2);
    const two = applyPlay(state({ balls: 2, strikes: 2 }), pitch(0, "foul"), ctx).state;
    expect([two.balls, two.strikes, two.outs]).toEqual([2, 2, 0]);
    const tip = applyPlay(state({ strikes: 2 }), pitch(0, "foul_tip"), ctx);
    expect(tip.state.outs).toBe(1);
    expect(tip.paOutcome).toBe("strikeout");
    const bunt = applyPlay(state({ strikes: 2 }), pitch(0, "foul", { buntAttempt: true }), ctx);
    expect(bunt.state.outs).toBe(1);
    expect(bunt.paOutcome).toBe("strikeout");
  });

  it("RB-023 hit by pitch with runners on first and third: batter to first, runner forced to second, runner on third stays, count reset", () => {
    const r = applyPlay(state({ strikes: 1, bases: { first: "1", third: "3" } }), pitch(0, "hit_by_pitch", { batterJersey: "7" }), ctx);
    expect(r.state.bases).toEqual({ first: "7", second: "1", third: "3" });
    expect(r.state.score).toEqual({ home: 0, away: 0 });
    expect([r.state.balls, r.state.strikes]).toEqual([0, 0]);
  });

  it("RB-024 the third out ends the half: bottom of the 4th, 0 outs, 0-0, bases empty, and no run scores when the batter is out before first", () => {
    const before = state({ inning: 4, half: "top", outs: 2, bases: { second: "2", third: "3" }, score: { away: 1, home: 1 } });
    const r = applyPlay(before, bip(0, "groundout", { runs: 1, outsOnPlay: 1, runnerMoves: [{ from: "third", to: "home" }, { from: "batter", to: "out" }] }), ctx);
    expect(r.halfEnded).toBe(true);
    expect(r.state).toMatchObject({ inning: 4, half: "bottom", outs: 0, balls: 0, strikes: 0, bases: { first: null, second: null, third: null } });
    expect(r.state.score).toEqual({ away: 1, home: 1 });

    const force = applyPlay(
      state({ inning: 2, outs: 2, bases: { first: "1", third: "3" } }),
      bip(0, "fielders_choice", { runs: 1, outsOnPlay: 1, runnerMoves: [{ from: "third", to: "home" }, { from: "first", to: "out" }, { from: "batter", to: "first" }] }),
      ctx,
    );
    expect(force.state.score.away).toBe(0);

    const after = applyPlay(state({ inning: 4, half: "bottom", outs: 2 }), bip(0, "flyout", { outsOnPlay: 1 }), ctx);
    expect(after.state).toMatchObject({ inning: 5, half: "top", outs: 0 });
  });

  it("RB-025 runs go to the batting team: bottom of the 3rd, away 2 home 1, two runs make it away 2 home 3", () => {
    const before = state({ inning: 3, half: "bottom", bases: { second: "2", third: "3" }, score: { away: 2, home: 1 } });
    const r = applyPlay(before, bip(0, "double", { runs: 2, runnerMoves: [{ from: "third", to: "home" }, { from: "second", to: "home" }, { from: "batter", to: "second" }] }), ctx);
    expect(r.state.score).toEqual({ away: 2, home: 3 });
  });

  it("RB-026 the game ends after the top of the 7th with the home team ahead, or at a walk-off play; otherwise it is not called complete", () => {
    const topSeven = applyPlay(state({ inning: 7, half: "top", outs: 2, score: { home: 3, away: 1 } }), bip(0, "groundout", { outsOnPlay: 1 }), ctx);
    expect(topSeven.gameEnded).toBe(true);
    expect(topSeven.state.final).toBe(true);
    expect(topSeven.state.half).not.toBe("bottom");

    const walkOff = applyPlay(
      state({ inning: 7, half: "bottom", outs: 1, bases: { third: "3" }, score: { home: 2, away: 2 } }),
      bip(0, "single", { runs: 1, runnerMoves: [{ from: "third", to: "home" }, { from: "batter", to: "first" }] }),
      ctx,
    );
    expect(walkOff.gameEnded).toBe(true);
    expect(walkOff.state.score).toEqual({ home: 3, away: 2 });

    const extra = applyPlay(state({ inning: 9, half: "bottom", score: { home: 4, away: 4 } }), bip(0, "home_run", { runs: 1 }), ctx);
    expect(extra.gameEnded).toBe(true);

    const short = scoreGame([pitch(10, "ball"), bip(20, "single")], SETUP, []);
    expect(short.ended).toBe(false);
    expect(short.finalState).toEqual(short.plays[short.plays.length - 1]!.stateAfter);
  });

  it("RB-026 plays detected after the game ended are kept and flagged after_game_end", () => {
    // Home leads 1-0 after the top of the 7th ends the game; two more plays follow on the film.
    const halves = ["ooo", "hooo", ...Array.from({ length: 11 }, () => "ooo")].join("");
    const plays = [...retime(sequence(0, halves), 10, 10), pitch(10_000, "ball"), bip(10_010, "single")];
    const scored = scoreGame(plays, SETUP, []);
    expect(scored.ended).toBe(true);
    const tail = scored.plays.slice(-2);
    for (const p of tail) expect(p.flags).toContain("after_game_end");
    expect(scored.plays).toHaveLength(plays.length);
  });

  it("RB-027 a tied game after the 7th starts each extra half-inning with a runner on second; with the option off bases start empty", () => {
    const on = applyPlay(state({ inning: 7, half: "bottom", outs: 2, score: { home: 2, away: 2 } }), bip(0, "groundout", { outsOnPlay: 1 }), ctx);
    expect(on.state).toMatchObject({ inning: 8, half: "top" });
    expect(on.state.bases.second).not.toBeNull();
    const bottomEight = applyPlay(state({ inning: 8, half: "top", outs: 2, score: { home: 2, away: 2 } }), bip(0, "groundout", { outsOnPlay: 1 }), ctx);
    expect(bottomEight.state.bases.second).not.toBeNull();
    const offCtx = contextFromSetup({ scheduledInnings: 7, tiebreakerRunner: false });
    const off = applyPlay(state({ inning: 7, half: "bottom", outs: 2, score: { home: 2, away: 2 } }), bip(0, "groundout", { outsOnPlay: 1 }), offCtx);
    expect(off.state.bases).toEqual({ first: null, second: null, third: null });
  });

  it("RB-028 reported runner moves are applied to the bases", () => {
    const r = applyPlay(
      state({ bases: { first: "12" } }),
      bip(0, "single", { batterJersey: "7", runnerMoves: [{ from: "first", to: "third" }, { from: "batter", to: "first" }] }),
      ctx,
    );
    expect(r.state.bases).toEqual({ first: "7", second: null, third: "12" });
    expect(r.flags).not.toContain("inconsistent");
  });

  it("RB-028 impossible moves keep the reported outs and runs, place runners most-advanced-wins, and flag the play inconsistent", () => {
    const twoOnThird = applyPlay(
      state({ bases: { first: "12", second: "5" } }),
      bip(0, "single", { batterJersey: "7", runs: 0, outsOnPlay: 0, runnerMoves: [{ from: "first", to: "third" }, { from: "second", to: "third" }, { from: "batter", to: "first" }] }),
      ctx,
    );
    expect(twoOnThird.flags).toContain("inconsistent");
    expect(twoOnThird.state.outs).toBe(0);
    expect(twoOnThird.state.score).toEqual({ home: 0, away: 0 });
    expect(twoOnThird.state.bases.third).toBe("5");
    expect(twoOnThird.state.bases.second).toBe("12");

    const fromEmpty = applyPlay(state({}), bip(0, "single", { runs: 1, outsOnPlay: 0, runnerMoves: [{ from: "second", to: "home" }, { from: "batter", to: "first" }] }), ctx);
    expect(fromEmpty.flags).toContain("inconsistent");
    expect(fromEmpty.state.score.away).toBe(1);
  });

  it("RB-029 the on-screen scoreboard wins: later states follow it, and the first play after the last agreeing reading is flagged scorebug_mismatch", () => {
    const halves = ["hooo", "ooo", "hooo", "hooo", "hooo", "ooo", "ooo", "o"].join("");
    const plays = retime(sequence(0, halves), 40, 40); // last play (bottom 4th, 1st out) at 40 + 25 * 40 = 1040 s
    const later = bip(1210, "groundout", { outsOnPlay: 1, runs: 0 });
    const scorebug: ScorebugReading[] = [
      { tSec: 205, inning: 1, half: "bottom", outs: 0, score: { away: 1, home: 0 } }, // agrees (after the top of the 1st)
      { tSec: 1200, inning: 4, half: "bottom", outs: 1, score: { away: 3, home: 2 } }, // disagrees: derived home 1
    ];
    const scored = scoreGame([...plays, later], SETUP, scorebug);
    const atTwelveHundred = scored.plays.filter((p) => p.tStartSec <= 1200).at(-1)!;
    expect(atTwelveHundred.stateAfter!.score).toEqual({ away: 3, home: 1 });
    const last = scored.plays.at(-1)!;
    expect(last.stateBefore).toMatchObject({ inning: 4, half: "bottom", outs: 1, score: { away: 3, home: 2 } });
    expect(last.stateAfter).toMatchObject({ inning: 4, half: "bottom", outs: 2, score: { away: 3, home: 2 } });
    const firstAfterAgreeing = scored.plays.find((p) => p.tStartSec > 205)!;
    expect(firstAfterAgreeing.flags).toContain("scorebug_mismatch");
    expect(scored.plays.filter((p) => p.flags.includes("scorebug_mismatch"))).toHaveLength(1);
  });

  it("RB-030 GET /plays returns every play with structured stateBefore and stateAfter, ordered by time", async () => {
    h = await createHarness();
    const id = await h.createGame();
    const scored = scoreGame([pitch(30, "ball"), pitch(10, "called_strike"), bip(50, "single", { batterJersey: "7" })], SETUP, []);
    await h.repos.upsertPlays(id, [...scored.plays].reverse());
    const res = await h.request("GET", `/api/games/${id}/plays`);
    expect(res.statusCode).toBe(200);
    const body = res.json() as { tStartSec: number; stateBefore: GameState; stateAfter: GameState }[];
    expect(body.map((p) => p.tStartSec)).toEqual([10, 30, 50]);
    for (const p of body) {
      for (const s of [p.stateBefore, p.stateAfter]) {
        expect(typeof s.inning).toBe("number");
        expect(["top", "bottom"]).toContain(s.half);
        for (const k of ["outs", "balls", "strikes"] as const) expect(typeof s[k]).toBe("number");
        expect(Object.keys(s.bases).sort()).toEqual(["first", "second", "third"]);
        expect(typeof s.score.home).toBe("number");
        expect(typeof s.score.away).toBe("number");
      }
    }
    expect(body[2]!.stateAfter.bases.first).toBe("7");
  });

  it("RB-031 an owner-entered line score corrects the half-inning, recomputes what follows, flags the scoring play and lists the half for review", () => {
    const setup = { ...SETUP, lineScore: { away: [0, 2, 0, 1], home: [] } };
    const plays = retime(sequence(0, ["ooo", "ooo", "hooo", "ooo", "ooo"].join("")), 10, 10);
    const scored = scoreGame(plays, setup, []);
    const topTwo = scored.plays.filter((p) => p.stateBefore!.inning === 2 && p.stateBefore!.half === "top");
    const homer = topTwo.find((p) => p.outcome === "home_run")!;
    expect(homer.flags).toContain("line_score_mismatch");
    const bottomTwo = scored.plays.filter((p) => p.stateBefore!.inning === 2 && p.stateBefore!.half === "bottom");
    expect(bottomTwo[0]!.stateBefore!.score).toEqual({ away: 2, home: 0 });
    expect(scored.finalState.score.away).toBe(2);
    expect(scored.reviewItems).toContainEqual(expect.objectContaining({ stage: "score", reason: expect.stringContaining("top of the 2nd") }));
  });

  it("RB-031 a final score alone corrects only the final state and adds one review item when it differs", () => {
    const plays = retime(sequence(0, ["hooo", "ooo"].join("")), 10, 10);
    const same = scoreGame(plays, { ...SETUP, finalScore: { away: 1, home: 0 } }, []);
    expect(same.reviewItems).toEqual([]);
    const differs = scoreGame(plays, { ...SETUP, finalScore: { away: 4, home: 0 } }, []);
    expect(differs.finalState.score).toEqual({ away: 4, home: 0 });
    expect(differs.reviewItems).toHaveLength(1);
    expect(differs.plays.slice(0, -1).map((p) => p.stateAfter)).toEqual(same.plays.slice(0, -1).map((p) => p.stateAfter));
  });

  // The film starts in the bottom of the 3rd: 1 out, a runner on first, home 2 away 1.
  const MID_GAME: GameSetup["startingSituation"] = {
    inning: 3,
    half: "bottom",
    outs: 1,
    score: { away: 1, home: 2 },
    runners: { first: true, second: false, third: false },
  };

  it("RB-032 a film that starts mid-game is scored from the entered situation: inning, half, outs, score and runners", () => {
    const plays = [
      bip(10, "groundout", { batterJersey: "7", outsOnPlay: 1, runs: 0, runnerMoves: [{ from: "batter", to: "out" }, { from: "first", to: "second" }] }),
      bip(40, "single", { batterJersey: "12", outsOnPlay: 0, runs: 1, runnerMoves: [{ from: "second", to: "home" }, { from: "batter", to: "first" }] }),
      bip(70, "flyout", { batterJersey: "3", outsOnPlay: 1, runs: 0, runnerMoves: [{ from: "batter", to: "out" }] }),
      ...sequence(100, "hooo"),
      ...sequence(200, "h"),
    ];
    const scored = scoreGame(plays, { ...SETUP, startingSituation: MID_GAME }, []);
    expect(scored.plays[0]!.stateBefore).toMatchObject({
      inning: 3,
      half: "bottom",
      outs: 1,
      score: { away: 1, home: 2 },
      bases: { first: "?", second: null, third: null },
    });
    expect(scored.plays.flatMap((p) => p.flags)).toEqual([]);
    expect(scored.plays[1]!.stateAfter!.score).toEqual({ away: 1, home: 3 });
    expect(scored.halfInnings.map((x) => x.key)).toEqual(["3-bottom", "4-top", "4-bottom"]);
    expect(scored.finalState.score).toEqual({ away: 2, home: 4 });
    expect(scored.reviewItems).toEqual([]);

    // The first batter on film is not the half-inning's leadoff hitter; the next half's first batter is.
    const firstHalf = scored.plays.filter((p) => p.stateBefore!.inning === 3);
    expect(leadoffPlays(firstHalf, 7).size).toBe(0);
    const topFour = scored.plays.filter((p) => p.stateBefore!.inning === 4 && p.stateBefore!.half === "top");
    expect([...leadoffPlays(topFour, 7)]).toEqual([topFour[0]!.id]);
    // An extra inning's tiebreaker runner on second still leaves the first batter as the leadoff hitter.
    const extra = { ...topFour[0]!, stateBefore: { ...topFour[0]!.stateBefore!, inning: 8, bases: { first: null, second: "?", third: null } } };
    expect([...leadoffPlays([extra], 7)]).toEqual([extra.id]);
  });

  it("RB-032 with a line score, the half the film starts in is not corrected (its earlier runs are in the entered score); later halves are", () => {
    const setup = {
      ...SETUP,
      startingSituation: { inning: 2, half: "top" as const, outs: 1, score: { away: 1, home: 0 } },
      lineScore: { away: [0, 1, 2], home: [0, 0] },
    };
    const plays = retime(sequence(0, ["oo", "ooo", "hooo"].join("")), 10, 10);
    const scored = scoreGame(plays, setup, []);
    const bottomTwo = scored.plays.find((p) => p.stateBefore!.inning === 2 && p.stateBefore!.half === "bottom")!;
    expect(bottomTwo.stateBefore!.score).toEqual({ away: 1, home: 0 });
    expect(scored.finalState.score.away).toBe(3);
    expect(scored.reviewItems).toHaveLength(1);
    expect(scored.reviewItems[0]!.reason).toContain("top of the 3rd");
  });

  it("RB-032 the starting situation is validated: outs 0-2, inning from 1, top or bottom, a score for each team", () => {
    const base = { homeTeam: "Eagles", awayTeam: "Hawks" };
    expect(GameSetupSchema.safeParse({ ...base, startingSituation: MID_GAME }).success).toBe(true);
    expect(GameSetupSchema.safeParse({ ...base, startingSituation: { ...MID_GAME, outs: 3 } }).success).toBe(false);
    expect(GameSetupSchema.safeParse({ ...base, startingSituation: { ...MID_GAME, inning: 0 } }).success).toBe(false);
    expect(GameSetupSchema.safeParse({ ...base, startingSituation: { ...MID_GAME, half: "middle" } }).success).toBe(false);
    expect(GameSetupSchema.safeParse({ ...base, startingSituation: { inning: 3, half: "top", outs: 0 } }).success).toBe(false);
    // Without one, scoring starts at the top of the 1st as before.
    expect(scoreGame(sequence(0, "o"), SETUP, []).plays[0]!.stateBefore).toEqual(initialState());
  });

  it("RB-033 a break between innings while the score keeping still has outs to go is listed for review once, counting later breaks that don't line up", () => {
    // Real game: bottom of the 3rd with 1 out when the film starts. Nobody entered the situation.
    const plays = [
      ...sequence(0, "oo"),
      play({ tStartSec: 20, kind: "inning_break" }),
      ...sequence(60, "ooo"),
      play({ tStartSec: 90, kind: "inning_break" }),
      ...sequence(130, "ooo"),
      play({ tStartSec: 160, kind: "inning_break" }),
    ];
    const lost = scoreGame(plays, SETUP, []);
    expect(lost.reviewItems).toHaveLength(1);
    const item = lost.reviewItems[0]!;
    expect(item).toMatchObject({ stage: "score", fromSec: 20 });
    expect(item.reason).toContain("top of the 1st");
    expect(item.reason).toContain("2 outs");
    expect(item.reason).toContain("2 later");

    expect(scoreGame(plays, { ...SETUP, startingSituation: { ...MID_GAME, runners: undefined } }, []).reviewItems).toEqual([]);

    // A break timed a moment before the third out it follows still lines up.
    const early = [...sequence(0, "oo"), play({ tStartSec: 19, kind: "inning_break" }), ...sequence(20, "o"), ...sequence(60, "o")];
    expect(scoreGame(early, SETUP, []).reviewItems).toEqual([]);
  });

  it("RB-033 plays that move a runner from a base the score keeping had empty are listed for review, one item per half-inning", () => {
    const plays = [
      bip(10, "single", { runs: 1, outsOnPlay: 0, runnerMoves: [{ from: "second", to: "home" }, { from: "batter", to: "first" }] }),
      bip(20, "single", { runs: 1, outsOnPlay: 0, runnerMoves: [{ from: "third", to: "home" }, { from: "first", to: "second" }, { from: "batter", to: "first" }] }),
      ...sequence(30, "ooo"),
      ...sequence(60, "ooo"),
    ];
    const scored = scoreGame(plays, SETUP, []);
    expect(scored.reviewItems).toHaveLength(1);
    const item = scored.reviewItems[0]!;
    expect(item).toMatchObject({ stage: "score", fromSec: 10, toSec: 21 });
    expect(item.reason).toContain("top of the 1st");
    expect(item.reason).toContain("2 plays");
    // The film's first half-inning, with no situation entered: the item says how to fix a mid-game start.
    expect(item.reason).toContain("starts mid-game");

    // With the runners entered, the same plays line up.
    const entered = scoreGame(plays, { ...SETUP, startingSituation: { inning: 1, half: "top", outs: 0, score: { away: 0, home: 0 }, runners: { first: false, second: true, third: true } } }, []);
    expect(entered.reviewItems).toEqual([]);
  });
});
