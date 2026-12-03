// RB-103 · web · P0 · fix BR-061 · Time labels
// Given 75.4 s, then the label is `1:15`; given 3725 s, then `1:02:05`; given 5 s, then `0:05`.

import { describe, expect, it } from "vitest";
import { formatRange, formatTime } from "../../src/player/time.ts";

describe("RB-103 time labels", () => {
  it("RB-103 75.4 s is 1:15 (minutes roll over; legacy showed 00:75)", () => {
    expect(formatTime(75.4)).toBe("1:15");
  });

  it("RB-103 3725 s is 1:02:05", () => {
    expect(formatTime(3725)).toBe("1:02:05");
  });

  it("RB-103 5 s is 0:05", () => {
    expect(formatTime(5)).toBe("0:05");
  });

  it("RB-103 boundaries: 0, 59.99, 60, 3599, 3600 and a 3-hour film", () => {
    expect(formatTime(0)).toBe("0:00");
    expect(formatTime(59.99)).toBe("0:59");
    expect(formatTime(60)).toBe("1:00");
    expect(formatTime(3599)).toBe("59:59");
    expect(formatTime(3600)).toBe("1:00:00");
    expect(formatTime(10_800)).toBe("3:00:00");
  });

  it("RB-103 a missing or negative time shows 0:00 instead of garbage", () => {
    expect(formatTime(Number.NaN)).toBe("0:00");
    expect(formatTime(-3)).toBe("0:00");
    expect(formatTime(Number.POSITIVE_INFINITY)).toBe("0:00");
  });

  it("RB-103 ranges use the same labels", () => {
    expect(formatRange(920, 1400)).toBe("15:20–23:20");
  });
});
