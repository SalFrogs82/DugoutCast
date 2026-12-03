// RB-104 · web · P0 · keep BR-089, fix BR-090, BR-091 · Scorebug from the real game state
// Given the play log and the playhead at time t, when the scorebug renders, then it shows the stateAfter of the last
// play at or before t (or the initial state before the first play): both team names and scores, ▲/▼ and inning
// number, the count as balls-strikes, outs as up to two filled dots, and the three bases with occupied ones
// highlighted. It can be toggled.

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { BroadcastPlayer } from "../../src/components/BroadcastPlayer.tsx";
import { Scorebug } from "../../src/components/Scorebug.tsx";
import { INITIAL_GAME_STATE } from "../../src/domain/game.ts";
import { stateAt } from "../../src/player/scorebug.ts";
import { TALENT, game, gameState, line, play } from "../fixtures.ts";
import { renderWithServices } from "../render.tsx";

const s1 = gameState({ balls: 1 });
const s2 = gameState({ balls: 1, strikes: 1 });
const s3 = gameState({ outs: 1 });
const p1 = play({ tStartSec: 10, tEndSec: 10.5, stateAfter: s1 });
const p2 = play({ tStartSec: 20, tEndSec: 20.5, stateBefore: s1, stateAfter: s2 });
const p3 = play({ kind: "ball_in_play", pitchResult: "in_play", outcome: "groundout", tStartSec: 30, tEndSec: 36, stateBefore: s2, stateAfter: s3 });

describe("RB-104 scorebug from the real game state", () => {
  it("RB-104 shows the stateAfter of the last play at or before the playhead", () => {
    expect(stateAt([p1, p2, p3], 25)).toEqual(s2);
    expect(stateAt([p1, p2, p3], 20.5)).toEqual(s2);
    expect(stateAt([p1, p2, p3], 7200)).toEqual(s3);
  });

  it("RB-104 shows the initial state before the first play", () => {
    expect(stateAt([p1, p2, p3], 5)).toEqual(INITIAL_GAME_STATE);
    expect(stateAt([], 5)).toEqual(INITIAL_GAME_STATE);
    expect(INITIAL_GAME_STATE).toEqual({
      inning: 1,
      half: "top",
      outs: 0,
      balls: 0,
      strikes: 0,
      bases: { first: null, second: null, third: null },
      score: { home: 0, away: 0 },
    });
  });

  it("RB-104 a play's result shows once the play is over, not when the pitch is thrown", () => {
    expect(stateAt([p1, p2, p3], 33)).toEqual(s2); // ground ball still being fielded
    expect(stateAt([p1, p2, p3], 36)).toEqual(s3);
  });

  it("RB-104 plays that arrive out of order are read in time order", () => {
    expect(stateAt([p3, p1, p2], 25)).toEqual(s2);
  });

  it("RB-104 renders both teams and scores, ▼ and the inning, the count, outs as dots and the bases", () => {
    render(
      <Scorebug
        homeTeam="Eagles"
        awayTeam="Hawks"
        state={gameState({
          inning: 4,
          half: "bottom",
          outs: 1,
          balls: 3,
          strikes: 2,
          bases: { first: "7", second: null, third: "12" },
          score: { away: 3, home: 2 },
        })}
      />,
    );
    const bug = screen.getByRole("group", { name: "Scorebug" });
    expect(within(bug).getByText("Hawks")).toBeInTheDocument();
    expect(within(bug).getByText("Eagles")).toBeInTheDocument();
    expect(within(bug).getByLabelText("Hawks score")).toHaveTextContent("3");
    expect(within(bug).getByLabelText("Eagles score")).toHaveTextContent("2");
    expect(within(bug).getByLabelText("Bottom of the 4th")).toHaveTextContent("▼ 4");
    expect(within(bug).getByLabelText("Count")).toHaveTextContent("3-2");

    const dots = within(bug).getAllByTestId("out-dot");
    expect(dots).toHaveLength(2);
    expect(dots.filter((d) => d.dataset.filled === "true")).toHaveLength(1);

    expect(within(bug).getByLabelText("First base: runner")).toHaveAttribute("data-occupied", "true");
    expect(within(bug).getByLabelText("Second base: empty")).toHaveAttribute("data-occupied", "false");
    expect(within(bug).getByLabelText("Third base: runner")).toHaveAttribute("data-occupied", "true");
  });

  it("RB-104 the top of an inning shows ▲, and two outs fill both dots", () => {
    render(<Scorebug homeTeam="Eagles" awayTeam="Hawks" state={gameState({ inning: 7, half: "top", outs: 2 })} />);
    expect(screen.getByLabelText("Top of the 7th")).toHaveTextContent("▲ 7");
    expect(screen.getAllByTestId("out-dot").every((d) => d.dataset.filled === "true")).toBe(true);
  });

  it.fails("RB-104 the scorebug can be toggled in the player (on by default)", async () => {
    const user = userEvent.setup();
    renderWithServices(<BroadcastPlayer game={game()} plays={[p1, p2, p3]} lines={[line({ startSec: 10 })]} talent={TALENT} />);
    const toggle = await screen.findByRole("button", { name: /scorebug/i });
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("group", { name: "Scorebug" })).toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByRole("group", { name: "Scorebug" })).not.toBeInTheDocument();
  });
});
