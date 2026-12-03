// The playback copy every browser can play (RB-005): H.264/AAC MP4 with fast-start. Remux (-c copy) when the
// source already is H.264 (+AAC) without rotation; otherwise transcode, which applies the rotation (FFmpeg
// auto-rotates when it re-encodes), keeps the aspect ratio and caps the long side at 1920. Plus a poster frame.

import { run } from "./ffmpeg.ts";
import type { ProbeResult } from "./probe.ts";

export type PlaybackPlan = "remux" | "transcode";

export function planPlayback(p: ProbeResult): PlaybackPlan {
  const v = p.video;
  if (!v) return "transcode";
  const mp4Family = /mp4|mov|m4a|3gp/.test(p.container);
  const audioOk = p.audio === null || p.audio.codec === "aac";
  return v.codec === "h264" && v.rotation === 0 && audioOk && mp4Family ? "remux" : "transcode";
}

const EVEN = (e: string) => `trunc(${e}/2)*2`;
/** Long side at most 1920, aspect ratio kept, even dimensions. Applied after auto-rotation. */
export const SCALE_FILTER = `scale=w='if(gte(iw,ih),${EVEN("min(1920,iw)")},-2)':h='if(gte(iw,ih),-2,${EVEN("min(1920,ih)")})'`;

export function playbackArgs(input: string, output: string, plan: PlaybackPlan): string[] {
  const common = ["-hide_banner", "-nostdin", "-y", "-i", input, "-map", "0:v:0", "-map", "0:a:0?"];
  if (plan === "remux") return [...common, "-c", "copy", "-movflags", "+faststart", "-progress", "pipe:2", "-nostats", output];
  return [
    ...common,
    "-vf", SCALE_FILTER,
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "128k", "-ac", "2", "-ar", "48000",
    "-movflags", "+faststart",
    "-progress", "pipe:2", "-nostats",
    output,
  ];
}

export async function makePlaybackCopy(
  input: string,
  output: string,
  probe: ProbeResult,
  opts: { ffmpegPath?: string; signal?: AbortSignal; onProgress?: (fraction: number) => void } = {},
): Promise<PlaybackPlan> {
  const plan = planPlayback(probe);
  await run(opts.ffmpegPath ?? "ffmpeg", playbackArgs(input, output, plan), {
    timeoutMs: 4 * 3600_000,
    signal: opts.signal,
    onProgress: (t) => opts.onProgress?.(Math.min(1, t / probe.durationSec)),
  });
  return plan;
}

export async function makePoster(input: string, output: string, durationSec: number, opts: { ffmpegPath?: string; signal?: AbortSignal } = {}) {
  const at = Math.min(5, durationSec / 2).toFixed(2);
  await run(
    opts.ffmpegPath ?? "ffmpeg",
    ["-hide_banner", "-nostdin", "-y", "-ss", at, "-i", input, "-frames:v", "1", "-vf", SCALE_FILTER, "-q:v", "3", output],
    { timeoutMs: 120_000, signal: opts.signal },
  );
}
