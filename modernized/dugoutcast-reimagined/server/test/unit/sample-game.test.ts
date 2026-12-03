// The sample game (scripts/compare-writers.ts --sample): a scripted seven-inning game the engine scores, so the two
// script writers can be compared on identical plays before any real film has been processed. It must be a game a
// booth would want to call (lead changes, a big inning, a walk-off) and it must score cleanly, or the comparison
// would be judging the engine instead of the writers.

import { describe, expect, it } from "vitest";
import { sampleGame } from "../../src/jobs/sample-game.ts";
import { planHalfInnings } from "../../src/jobs/stages/commentate.ts";

describe("sample game", () => {
  const game = sampleGame();

  it("scores to a 7-6 walk-off in the bottom of the 7th with no inconsistent play", () => {
    expect(game.ended).toBe(true);
    expect(game.finalState).toMatchObject({ inning: 7, half: "bottom", final: true, score: { home: 7, away: 6 } });
    expect(game.plays.flatMap((p) => p.flags)).toEqual([]);
    expect(game.plays.every((p) => p.stateAfter !== undefined && p.stateAfter !== null)).toBe(true);
    // The lead changes hands: the away team leads after the 4th and the 6th, the home team after the 5th.
    const scoreAfterHalf = (inning: number, half: "top" | "bottom") =>
      game.plays.filter((p) => p.stateAfter && p.stateBefore?.inning === inning && p.stateBefore.half === half).at(-1)!.stateAfter!.score;
    expect(scoreAfterHalf(4, "bottom")).toEqual({ home: 3, away: 4 });
    expect(scoreAfterHalf(5, "bottom")).toEqual({ home: 5, away: 4 });
    expect(scoreAfterHalf(6, "bottom")).toEqual({ home: 5, away: 6 });
  });

  it("covers the plays a booth calls, every batter is on a roster, and every half-inning has plays to call", () => {
    const outcomes = new Set(game.plays.map((p) => p.outcome).filter(Boolean));
    for (const o of ["single", "double", "triple", "home_run", "double_play", "sac_fly", "sac_bunt", "error", "fielders_choice", "flyout", "groundout", "lineout", "popout"]) {
      expect(outcomes, o).toContain(o);
    }
    const pitchResults = new Set(game.plays.map((p) => p.pitchResult).filter(Boolean));
    for (const r of ["ball", "called_strike", "swinging_strike", "foul", "hit_by_pitch"]) expect(pitchResults, r).toContain(r);
    // Strikeouts and walks end the plate appearance through the count, on the pitch itself.
    const pitches = game.plays.filter((p) => p.kind === "pitch");
    const strikeouts = pitches.filter((p) => p.pitchResult !== "ball" && p.stateBefore!.strikes === 2 && p.pitchResult !== "foul" && p.pitchResult !== "hit_by_pitch");
    const walks = pitches.filter((p) => p.pitchResult === "ball" && p.stateBefore!.balls === 3);
    expect(strikeouts.length).toBeGreaterThanOrEqual(8);
    expect(walks.length).toBeGreaterThanOrEqual(5);

    const jerseys = new Set([...game.setup.roster, ...game.setup.opponentRoster].map((r) => r.jersey));
    expect(game.setup.roster).toHaveLength(9);
    expect(game.setup.opponentRoster).toHaveLength(9);
    expect(game.plays.every((p) => p.batterJersey !== null && jerseys.has(p.batterJersey))).toBe(true);

    const plans = planHalfInnings(game.setup, game.plays, game.filmEndSec);
    expect(plans).toHaveLength(14);
    expect(plans.every((p) => p.callable.length > 0)).toBe(true);
    expect(game.filmEndSec).toBeGreaterThan(Math.max(...game.plays.map((p) => p.tEndSec)));
  });

  it("is the same game every time (a fair, repeatable comparison)", () => {
    expect(sampleGame()).toEqual(game);
  });
});
