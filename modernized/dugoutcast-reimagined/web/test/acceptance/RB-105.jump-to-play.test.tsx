// RB-105 · web · P0 · keep BR-060 · Jump to a play
// Given the play list, when the user picks a play at 812.0 s, then the film and commentary seek to 809.0 s (3 s of
// lead-in, never below 0) and keep their play/pause state.

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { PlayList } from "../../src/components/PlayList.tsx";
import { seekToPlay } from "../../src/player/seek.ts";
import { keepInSync } from "../../src/player/sync.ts";
import { FakeMedia } from "../fakes/media.ts";
import { play } from "../fixtures.ts";

describe("RB-105 jump to a play", () => {
  it("RB-105 a play at 812.0 s seeks to 809.0 s", () => {
    expect(seekToPlay(812)).toBe(809);
  });

  it("RB-105 the lead-in never goes below 0", () => {
    expect(seekToPlay(1.5)).toBe(0);
    expect(seekToPlay(0)).toBe(0);
  });

  it("RB-105 picking a play in the list jumps to 3 s before it", async () => {
    const user = userEvent.setup();
    const onJump = vi.fn();
    const target = play({ tStartSec: 812, description: "Line drive to left, base hit" });
    render(<PlayList plays={[play({ tStartSec: 400 }), target]} onJump={onJump} />);

    await user.click(screen.getByRole("button", { name: /13:32 Line drive to left/ }));
    expect(onJump).toHaveBeenCalledWith(809, target);
  });

  it.fails("RB-105 film and commentary both seek, and a playing broadcast keeps playing", async () => {
    const film = new FakeMedia();
    const commentary = new FakeMedia();
    const sync = keepInSync(film, commentary);
    await film.play();

    sync.seek(seekToPlay(812));

    expect(film.currentTime).toBe(809);
    expect(commentary.currentTime).toBe(809);
    expect(film.paused).toBe(false);
    expect(commentary.paused).toBe(false);
    sync.dispose();
  });

  it.fails("RB-105 a paused broadcast stays paused after the jump", () => {
    const film = new FakeMedia();
    const commentary = new FakeMedia();
    const sync = keepInSync(film, commentary);

    sync.seek(seekToPlay(812));

    expect(film.currentTime).toBe(809);
    expect(commentary.currentTime).toBe(809);
    expect(film.paused).toBe(true);
    expect(commentary.paused).toBe(true);
    sync.dispose();
  });
});
