// Places a half-inning's lines on the timeline (RB-042): no two lines overlap; color lines go only into gaps of at
// least 6 s after the play-by-play line, and they are the first to be dropped when a gap gets too short.

import { START_LAG_SEC, lineStart } from "./budget.ts";

export const MIN_COLOR_GAP_SEC = 6;
export const LINE_PAD_SEC = 0.25;

export interface PbpCandidate {
  key: string;
  playId: string;
  playSec: number;
  /** Start of the next play (or of the next half's first play, or the end of the film). */
  nextPlaySec: number;
  durationSec: number;
}

export interface ColorCandidate {
  key: string;
  /** The play whose play-by-play line it follows. */
  afterPlayId: string;
  durationSec: number;
}

export interface ScheduledLine {
  key: string;
  speaker: "play_by_play" | "color";
  playId: string;
  startSec: number;
  endSec: number;
}

export interface ScheduleResult {
  lines: ScheduledLine[];
  droppedColor: string[];
  /** Play-by-play lines that could not start within 1.0 s of their play (the previous line ran long). */
  latePbp: string[];
}

export function scheduleHalfInning(
  pbp: readonly PbpCandidate[],
  color: readonly ColorCandidate[],
  options: { minColorGapSec?: number; padSec?: number; previousEndSec?: number | null } = {},
): ScheduleResult {
  const minGap = options.minColorGapSec ?? MIN_COLOR_GAP_SEC;
  const pad = options.padSec ?? LINE_PAD_SEC;
  const lines: ScheduledLine[] = [];
  const dropped: string[] = [];
  const late: string[] = [];
  const colorByPlay = new Map<string, ColorCandidate[]>();
  for (const c of color) {
    const list = colorByPlay.get(c.afterPlayId) ?? [];
    list.push(c);
    colorByPlay.set(c.afterPlayId, list);
  }

  let prevEnd: number | null = options.previousEndSec ?? null;
  const sorted = [...pbp].sort((a, b) => a.playSec - b.playSec);
  for (const line of sorted) {
    const start = round3(lineStart(line.playSec, prevEnd));
    if (start > line.playSec + START_LAG_SEC + 1e-9) late.push(line.key);
    const end = round3(start + line.durationSec);
    lines.push({ key: line.key, speaker: "play_by_play", playId: line.playId, startSec: start, endSec: end });
    prevEnd = end;

    const candidates = colorByPlay.get(line.playId) ?? [];
    colorByPlay.delete(line.playId);
    const gap = line.nextPlaySec - end;
    let placed = false;
    for (const c of candidates) {
      if (!placed && gap >= minGap && c.durationSec + 2 * pad <= gap) {
        const cs = round3(end + pad);
        lines.push({ key: c.key, speaker: "color", playId: line.playId, startSec: cs, endSec: round3(cs + c.durationSec) });
        prevEnd = round3(cs + c.durationSec);
        placed = true;
      } else {
        dropped.push(c.key);
      }
    }
  }
  for (const rest of colorByPlay.values()) for (const c of rest) dropped.push(c.key);
  lines.sort((a, b) => a.startSec - b.startSec);
  return { lines, droppedColor: dropped, latePbp: late };
}

export function overlaps(lines: readonly { startSec: number; endSec: number }[]): boolean {
  const s = [...lines].sort((a, b) => a.startSec - b.startSec);
  for (let i = 1; i < s.length; i++) if (s[i]!.startSec < s[i - 1]!.endSec - 1e-9) return true;
  return false;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
