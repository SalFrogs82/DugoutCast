// WebVTT captions (RB-055): one cue per line, HH:MM:SS.mmm timestamps, the speaker as a voice tag.

import type { Speaker } from "./types.ts";
import { BOOTH_TALENT } from "./styles.ts";

/** 3725.4 -> "01:02:05.400" */
export function formatVttTime(sec: number): string {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const rest = ms % 1000;
  return `${pad(h, 2)}:${pad(m, 2)}:${pad(s, 2)}.${pad(rest, 3)}`;
}

function pad(n: number, w: number): string {
  return String(n).padStart(w, "0");
}

function escapeCueText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\s*\n\s*/g, " ");
}

function escapeVoiceName(name: string): string {
  return name.replace(/[<>&\n]/g, " ").trim();
}

export interface CaptionLine {
  speaker: Speaker;
  text: string;
  startSec: number;
  endSec: number;
}

export function buildWebVtt(lines: readonly CaptionLine[], talent: Record<Speaker, { displayName: string }> = BOOTH_TALENT): string {
  const sorted = [...lines].sort((a, b) => a.startSec - b.startSec);
  const cues = sorted.map((l, i) => {
    const who = escapeVoiceName(talent[l.speaker].displayName);
    return `${i + 1}\n${formatVttTime(l.startSec)} --> ${formatVttTime(l.endSec)}\n<v ${who}>${escapeCueText(l.text)}`;
  });
  return `WEBVTT\n\n${cues.join("\n\n")}${cues.length ? "\n" : ""}`;
}
