// RB-101 · web · P0 · fix BR-056, BR-059 · Commentary plays in sync by itself
// Given a ready game, when the user presses play, pauses, seeks or changes speed, then the commentary audio follows
// the film (same position, same rate); if they drift apart by more than 0.25 s the commentary is re-seeked to the
// film.

import { afterEach, describe, expect, it } from "vitest";
import { MAX_DRIFT_SEC, keepInSync, type PlaybackSync } from "../../src/player/sync.ts";
import { FakeMedia } from "../fakes/media.ts";

let sync: PlaybackSync | undefined;
afterEach(() => sync?.dispose());

function setup() {
  const film = new FakeMedia();
  const commentary = new FakeMedia();
  sync = keepInSync(film, commentary);
  return { film, commentary };
}

describe("RB-101 commentary plays in sync by itself", () => {
  it.fails("RB-101 play on the film starts the commentary at the film's position", async () => {
    const { film, commentary } = setup();
    film.currentTime = 42;
    await film.play();
    expect(commentary.paused).toBe(false);
    expect(commentary.currentTime).toBe(42);
  });

  it.fails("RB-101 pausing the film pauses the commentary", async () => {
    const { film, commentary } = setup();
    await film.play();
    film.pause();
    expect(commentary.paused).toBe(true);
  });

  it.fails("RB-101 seeking the film moves the commentary to the same position", () => {
    const { film, commentary } = setup();
    film.userSeek(3725.4);
    expect(commentary.currentTime).toBe(3725.4);
  });

  it.fails("RB-101 changing speed changes the commentary's rate too (fixes BR-059)", () => {
    const { film, commentary } = setup();
    film.userRate(1.5);
    expect(commentary.playbackRate).toBe(1.5);
  });

  it.fails("RB-101 drift over 0.25 s re-seeks the commentary to the film", async () => {
    const { film, commentary } = setup();
    await film.play();
    commentary.currentTime = 100;
    film.currentTime = 100.3;
    film.dispatchEvent(new Event("timeupdate"));
    expect(MAX_DRIFT_SEC).toBe(0.25);
    expect(commentary.currentTime).toBe(100.3);
  });

  it.fails("RB-101 drift within 0.25 s is left alone (no seek storm)", async () => {
    const { film, commentary } = setup();
    await film.play();
    commentary.currentTime = 100;
    film.currentTime = 100.2;
    film.dispatchEvent(new Event("timeupdate"));
    expect(commentary.currentTime).toBe(100);
  });
});
