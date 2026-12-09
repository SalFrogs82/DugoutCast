// Analysis window planning (RB-010) and mapping model timestamps onto the film (RB-011).

export interface PlannedWindow {
  idx: number;
  startSec: number;
  endSec: number;
}

/**
 * Windows start at `startAt` and every `W - O` seconds; each ends at min(start + W, D); the last ends exactly at D.
 * D = 1000, W = 480, O = 20 -> [0,480] [460,940] [920,1000].
 */
export function planWindows(durationSec: number, windowSec = 480, overlapSec = 20, startAt = 0): PlannedWindow[] {
  if (!(durationSec > 0)) throw new RangeError("durationSec must be > 0");
  if (!(windowSec > 0) || !(overlapSec >= 0) || overlapSec >= windowSec) {
    throw new RangeError("window must be > 0 and overlap must be in [0, window)");
  }
  const step = windowSec - overlapSec;
  const first = Math.min(Math.max(0, startAt), durationSec);
  const out: PlannedWindow[] = [];
  let start = first;
  while (start < durationSec || out.length === 0) {
    const end = Math.min(start + windowSec, durationSec);
    out.push({ idx: out.length, startSec: round3(start), endSec: round3(end) });
    if (start + windowSec >= durationSec) break;
    start += step;
  }
  return out;
}

/**
 * The model reports seconds from the window start (one decimal). Returns the absolute film time, or null
 * when it falls outside the window (the caller discards the event and counts it in diagnostics).
 */
export function toAbsolute(window: { startSec: number; endSec: number }, relativeSec: number): number | null {
  if (!Number.isFinite(relativeSec) || relativeSec < 0) return null;
  const abs = Math.round((window.startSec + relativeSec) * 10) / 10;
  if (abs < window.startSec || abs > window.endSec) return null;
  return abs;
}

/** Parses "MM:SS", "M:SS", "H:MM:SS" (optionally with fractional seconds). Returns seconds, or null if malformed. */
export function parseClock(text: string): number | null {
  const m = /^\s*(?:(\d+):)?(\d{1,2}):(\d{2}(?:\.\d+)?)\s*$/.exec(text);
  if (!m) return null;
  const h = m[1] ? Number(m[1]) : 0;
  const min = Number(m[2]);
  const sec = Number(m[3]);
  if (sec >= 60 || (m[1] !== undefined && min >= 60)) return null;
  return h * 3600 + min * 60 + sec;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
