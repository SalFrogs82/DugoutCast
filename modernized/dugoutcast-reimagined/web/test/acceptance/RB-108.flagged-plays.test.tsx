// RB-108 · web · P1 · new · Flagged plays are visible
// Given plays flagged `low_confidence`, `inconsistent` or `scorebug_mismatch`, when the play list renders, then each
// flagged play shows a marker with a short explanation.

import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { FLAG_EXPLANATIONS, PlayList } from "../../src/components/PlayList.tsx";
import { play } from "../fixtures.ts";

describe("RB-108 flagged plays are visible", () => {
  it("RB-108 each flagged play shows a marker with a short explanation", () => {
    const plays = [
      play({ id: "p-low", tStartSec: 100, description: "Pitch, maybe a ball", flags: ["low_confidence"] }),
      play({ id: "p-inc", tStartSec: 200, description: "Stolen base", flags: ["inconsistent"] }),
      play({ id: "p-bug", tStartSec: 300, description: "Run scores", flags: ["scorebug_mismatch"] }),
      play({ id: "p-ok", tStartSec: 400, description: "Strike looking" }),
    ];
    const { container } = render(<PlayList plays={plays} onJump={() => {}} />);
    const row = (id: string) => container.querySelector<HTMLElement>(`[data-play-id="${id}"]`)!;

    expect(within(row("p-low")).getByText(FLAG_EXPLANATIONS.low_confidence!)).toBeInTheDocument();
    expect(within(row("p-inc")).getByText(FLAG_EXPLANATIONS.inconsistent!)).toBeInTheDocument();
    expect(within(row("p-bug")).getByText(FLAG_EXPLANATIONS.scorebug_mismatch!)).toBeInTheDocument();
    expect(within(row("p-ok")).queryByRole("list", { name: "Flags" })).not.toBeInTheDocument();
  });

  it("RB-108 every flag the server sets has a plain explanation; unknown flags still show", () => {
    for (const flag of ["low_confidence", "inconsistent", "scorebug_mismatch", "line_score_mismatch", "after_game_end"]) {
      expect(FLAG_EXPLANATIONS[flag]).toMatch(/\w/);
    }
    render(<PlayList plays={[play({ flags: ["umpire_reversal"] })]} onJump={() => {}} />);
    expect(screen.getByText("umpire reversal")).toBeInTheDocument();
  });
});
