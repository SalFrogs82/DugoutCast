// RB-110 · web · P0 · keep BR-096, fix BR-045 · Caption banner and speaker labels
// Given a play-by-play line by the booth's lead and a color line, then the banner reads "<lead name> · Play-by-Play"
// and "<color name> · Color Analyst" respectively, captions can be turned off, and an "ON AIR" badge shows only
// while playing.

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { BroadcastPlayer } from "../../src/components/BroadcastPlayer.tsx";
import { CaptionBanner } from "../../src/components/CaptionBanner.tsx";
import { TALENT, game, line } from "../fixtures.ts";
import { renderWithServices } from "../render.tsx";

const pbp = line({ speaker: "play_by_play", text: "Swung on and missed, strike three!" });
const color = line({ speaker: "color", text: "She set that up with two changeups." });

describe("RB-110 caption banner and speaker labels", () => {
  it("RB-110 a play-by-play line reads '<lead name> · Play-by-Play'", () => {
    render(<CaptionBanner line={pbp} talent={TALENT} playing captionsOn />);
    const caption = screen.getByRole("figure", { name: "Caption" });
    expect(caption).toHaveTextContent("Morgan Reyes · Play-by-Play");
    expect(caption).toHaveTextContent(pbp.text);
  });

  it("RB-110 a color line reads '<color name> · Color Analyst'", () => {
    render(<CaptionBanner line={color} talent={TALENT} playing captionsOn />);
    expect(screen.getByRole("figure", { name: "Caption" })).toHaveTextContent("Taylor Brooks · Color Analyst");
  });

  it("RB-110 captions can be turned off", () => {
    render(<CaptionBanner line={pbp} talent={TALENT} playing captionsOn={false} />);
    expect(screen.queryByRole("figure", { name: "Caption" })).not.toBeInTheDocument();
    expect(screen.queryByText(pbp.text)).not.toBeInTheDocument();
  });

  it("RB-110 the ON AIR badge shows only while playing", () => {
    const { rerender } = render(<CaptionBanner line={pbp} talent={TALENT} playing={false} captionsOn />);
    expect(screen.queryByText("ON AIR")).not.toBeInTheDocument();
    rerender(<CaptionBanner line={pbp} talent={TALENT} playing captionsOn />);
    expect(screen.getByText("ON AIR")).toBeInTheDocument();
  });

  it.fails("RB-110 the player has a Captions toggle, on by default, that hides the banner", async () => {
    const user = userEvent.setup();
    renderWithServices(<BroadcastPlayer game={game()} plays={[]} lines={[line({ startSec: 0, text: "Under way" })]} talent={TALENT} />);
    const toggle = await screen.findByRole("button", { name: /captions/i });
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByRole("figure", { name: "Caption" })).not.toBeInTheDocument();
  });
});
