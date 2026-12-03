// RB-100 · web · P0 · keep BR-054, fix BR-055 · Which caption shows
// Given lines (sorted by start, whatever order they arrived in) starting at 1, 4, 6, 8 and 11 s, each lasting until
// the next starts or 4 s, whichever is sooner. When the playhead is at 6.9 s, then the 6 s line shows; at 0.5 s no
// line shows; at 15.5 s no line shows.

import { describe, expect, it } from "vitest";
import { activeLineAt, createCaptionTrack } from "../../src/player/captions.ts";
import { line } from "../fixtures.ts";

// Arrival order deliberately shuffled.
const lines = [8, 1, 11, 4, 6].map((s) => line({ id: `at-${s}`, startSec: s }));

describe("RB-100 which caption shows", () => {
  it("RB-100 at 6.9 s the 6 s line shows, whatever order the lines arrived in", () => {
    expect(activeLineAt(lines, 6.9)?.id).toBe("at-6");
  });

  it("RB-100 at 0.5 s, before the first line, no line shows", () => {
    expect(activeLineAt(lines, 0.5)).toBeNull();
  });

  it("RB-100 at 15.5 s no line shows (the 11 s line lasted its 4 s)", () => {
    expect(activeLineAt(lines, 15.5)).toBeNull();
  });

  it("RB-100 a line lasts until the next starts or 4 s, whichever is sooner", () => {
    const track = createCaptionTrack(lines);
    expect(track.at(1)?.id).toBe("at-1");
    expect(track.at(3.99)?.id).toBe("at-1"); // next starts at 4 (3 s later), sooner than 4 s
    expect(track.at(4)?.id).toBe("at-4");
    expect(track.at(14.99)?.id).toBe("at-11"); // 11 + 4
    expect(track.at(15)).toBeNull();

    const sparse = createCaptionTrack([line({ id: "a", startSec: 20 }), line({ id: "b", startSec: 30 })]);
    expect(sparse.at(23.9)?.id).toBe("a");
    expect(sparse.at(24)).toBeNull(); // 4 s cap before the next line
    expect(sparse.at(30)?.id).toBe("b");
  });

  it("RB-100 a line that arrives late does not take over the caption (fixes BR-055)", () => {
    const withLateLine = [...lines, line({ id: "late-at-0", startSec: 0 })];
    expect(activeLineAt(withLateLine, 8.5)?.id).toBe("at-8");
    expect(activeLineAt(withLateLine, 0.5)?.id).toBe("late-at-0");
  });

  it("RB-100 does not reorder the caller's array", () => {
    const copy = [...lines];
    activeLineAt(lines, 6.9);
    expect(lines).toEqual(copy);
  });
});
