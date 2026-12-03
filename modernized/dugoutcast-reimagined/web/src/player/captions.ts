// RB-100 (keeps BR-054, fixes BR-055): which caption shows at time t.
//
// Lines are sorted by start time whatever order they arrived in (BR-055: a line appended later took over the
// caption). Each line lasts until the next line starts or CAPTION_MAX_SEC after its own start, whichever is sooner.
// Lines 1, 4, 6, 8, 11 s: at 6.9 s the 6 s line shows; at 0.5 s and at 15.5 s nothing shows.

export const CAPTION_MAX_SEC = 4;

export interface Timed {
  startSec: number;
}

/** Stable sort by start time (equal starts keep their arrival order). Does not mutate the input. */
export function sortByStart<L extends Timed>(lines: readonly L[]): L[] {
  return lines
    .map((line, i) => ({ line, i }))
    .sort((a, b) => a.line.startSec - b.line.startSec || a.i - b.i)
    .map((x) => x.line);
}

export interface CaptionTrack<L extends Timed> {
  readonly lines: readonly L[];
  /** The line showing at time t, or null. O(log n): called on every timeupdate. */
  at(t: number): L | null;
}

export function createCaptionTrack<L extends Timed>(
  lines: readonly L[],
  maxSec: number = CAPTION_MAX_SEC,
): CaptionTrack<L> {
  const sorted = sortByStart(lines);
  return {
    lines: sorted,
    at(t: number): L | null {
      // Last index whose start is at or before t.
      let lo = 0;
      let hi = sorted.length - 1;
      let found = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (sorted[mid]!.startSec <= t) {
          found = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      if (found < 0) return null;
      const line = sorted[found]!;
      const next = sorted[found + 1];
      const end = Math.min(next ? next.startSec : Number.POSITIVE_INFINITY, line.startSec + maxSec);
      return t < end ? line : null;
    },
  };
}

export function activeLineAt<L extends Timed>(lines: readonly L[], t: number, maxSec: number = CAPTION_MAX_SEC): L | null {
  return createCaptionTrack(lines, maxSec).at(t);
}
