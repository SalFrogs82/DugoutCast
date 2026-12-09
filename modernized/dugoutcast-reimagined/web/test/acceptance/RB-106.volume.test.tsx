// RB-106 · web · P0 · keep BR-070, fix BR-071 · Two volume controls and a real mute
// Given the player, then commentary and field audio have separate volume controls; mute silences both, and nothing
// (no line, no effect) plays while muted. And this holds on iOS Safari: volume is applied through Web Audio gain
// nodes, never through the media elements' `volume` property (which iOS ignores).

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { VolumeMixer } from "../../src/components/VolumeMixer.tsx";
import { DEFAULT_LEVELS, createMixer } from "../../src/player/mixer.ts";
import { FakeAudioContext } from "../fakes/audio.ts";
import { FakeMedia, asElement } from "../fakes/media.ts";

function setup() {
  const ctx = new FakeAudioContext();
  const film = new FakeMedia();
  const commentary = new FakeMedia();
  const mixer = createMixer(ctx, { film: asElement(film), commentary: asElement(commentary) }, { commentary: 1, field: 0.5, muted: false });
  return { ctx, film, commentary, mixer };
}

describe("RB-106 two volume controls and a real mute", () => {
  it("RB-106 the player offers separate commentary and field-audio controls and one mute", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<VolumeMixer levels={DEFAULT_LEVELS} onChange={onChange} />);
    expect(screen.getByRole("slider", { name: "Commentary" })).toBeInTheDocument();
    expect(screen.getByRole("slider", { name: "Field audio" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Mute" }));
    expect(onChange).toHaveBeenCalledWith({ ...DEFAULT_LEVELS, muted: true });
  });

  it.fails("RB-106 each source gets its own gain node wired to the speakers", () => {
    const { ctx, film, commentary } = setup();
    const fieldGain = ctx.gainFor(film);
    const commentaryGain = ctx.gainFor(commentary);
    expect(fieldGain).toBeDefined();
    expect(commentaryGain).toBeDefined();
    expect(fieldGain).not.toBe(commentaryGain);
    expect(fieldGain!.connections).toContain(ctx.destination);
    expect(commentaryGain!.connections).toContain(ctx.destination);
  });

  it.fails("RB-106 each volume control changes only its own source", () => {
    const { ctx, film, commentary, mixer } = setup();
    mixer.setCommentaryVolume(0.4);
    expect(ctx.gainFor(commentary)!.gain.value).toBeCloseTo(0.4);
    expect(ctx.gainFor(film)!.gain.value).toBeCloseTo(0.5);
    mixer.setFieldVolume(0.1);
    expect(ctx.gainFor(film)!.gain.value).toBeCloseTo(0.1);
    expect(ctx.gainFor(commentary)!.gain.value).toBeCloseTo(0.4);
  });

  it.fails("RB-106 mute silences both, stays silent while sliders move, and unmute restores the levels", () => {
    const { ctx, film, commentary, mixer } = setup();
    mixer.setMuted(true);
    expect(ctx.gainFor(film)!.gain.value).toBe(0);
    expect(ctx.gainFor(commentary)!.gain.value).toBe(0);

    mixer.setCommentaryVolume(0.8); // a new line plays while muted: still nothing audible
    mixer.setFieldVolume(0.9);
    expect(ctx.gainFor(film)!.gain.value).toBe(0);
    expect(ctx.gainFor(commentary)!.gain.value).toBe(0);

    mixer.setMuted(false);
    expect(ctx.gainFor(commentary)!.gain.value).toBeCloseTo(0.8);
    expect(ctx.gainFor(film)!.gain.value).toBeCloseTo(0.9);
  });

  it.fails("RB-106 volume never goes through the media elements' volume property (iOS ignores it)", () => {
    const { film, commentary, mixer } = setup();
    mixer.setCommentaryVolume(0.3);
    mixer.setFieldVolume(0.2);
    mixer.setMuted(true);
    mixer.setMuted(false);
    expect(film.volumeWrites).toEqual([]);
    expect(commentary.volumeWrites).toEqual([]);
  });
});
