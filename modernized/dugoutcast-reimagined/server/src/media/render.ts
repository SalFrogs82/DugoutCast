// Broadcast MP4 (RB-054, CAP-10): -c:v copy from the playback copy, field audio ducked by >= 10 dB (default 12 dB,
// 150 ms ramps) while commentary is speaking, using the known line times; commentary mixed on top.
//
// The ducking is a gain schedule fed to FFmpeg's volume filter by asendcmd from a commands file, so a 3-hour game
// with a thousand lines never hits the argument length limit and works the same on FFmpeg 6 and 9.

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { run } from "./ffmpeg.ts";

export const DEFAULT_DUCK_DB = 12;
export const DEFAULT_RAMP_MS = 150;
/** Gain steps per ramp: about one per 25 ms, close to asendcmd's one-audio-frame granularity. */
const RAMP_STEP_MS = 25;
const MIX_RATE = 48_000;

export interface RenderInput {
  playbackPath: string;
  commentaryTrackPath: string;
  lineTimes: readonly { startSec: number; endSec: number }[];
  outputPath: string;
  duckDb?: number;
  rampMs?: number;
  /** False when the film has no audio stream: the broadcast then carries the commentary alone. */
  fieldAudio?: boolean;
  /** The film's duration, for progress. */
  durationSec?: number;
  ffmpegPath?: string;
  signal?: AbortSignal | undefined;
  onProgress?: (fraction: number) => void;
}

/** Speech intervals merged where the ramp out of one would meet the ramp into the next. */
export function duckRegions(lineTimes: readonly { startSec: number; endSec: number }[], rampSec: number): { startSec: number; endSec: number }[] {
  const sorted = [...lineTimes].filter((l) => l.endSec > l.startSec).sort((a, b) => a.startSec - b.startSec);
  const out: { startSec: number; endSec: number }[] = [];
  for (const l of sorted) {
    const last = out[out.length - 1];
    if (last && l.startSec - rampSec <= last.endSec + rampSec) last.endSec = Math.max(last.endSec, l.endSec);
    else out.push({ startSec: l.startSec, endSec: l.endSec });
  }
  return out;
}

/** Field-audio gain over time: down to -duckDb by each region's start, back to 1 one ramp after its end. */
export function duckSchedule(lineTimes: readonly { startSec: number; endSec: number }[], opts: { duckDb?: number; rampMs?: number } = {}): { tSec: number; gain: number }[] {
  const g = 10 ** (-(opts.duckDb ?? DEFAULT_DUCK_DB) / 20);
  const ramp = (opts.rampMs ?? DEFAULT_RAMP_MS) / 1000;
  const n = Math.max(1, Math.round((ramp * 1000) / RAMP_STEP_MS));
  const steps: { tSec: number; gain: number }[] = [];
  for (const r of duckRegions(lineTimes, ramp)) {
    const from = Math.max(0, r.startSec - ramp);
    const down = r.startSec - from;
    for (let k = 1; k <= n; k++) steps.push({ tSec: from + ((k - 1) * down) / n, gain: 1 - ((1 - g) * k) / n });
    for (let k = 1; k <= n; k++) steps.push({ tSec: r.endSec + (k * ramp) / n, gain: g + ((1 - g) * k) / n });
  }
  for (const s of steps) {
    s.tSec = Math.round(s.tSec * 1000) / 1000;
    if (Math.abs(s.gain - 1) < 1e-9) s.gain = 1;
    if (Math.abs(s.gain - g) < 1e-9) s.gain = g;
  }
  return steps;
}

/** Escapes a path for use as an option value inside an FFmpeg filtergraph. */
function filterPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/([:,;'[\]\\=])/g, "\\\\$1");
}

export async function renderBroadcast(input: RenderInput): Promise<void> {
  const ffmpeg = input.ffmpegPath ?? "ffmpeg";
  const fieldAudio = input.fieldAudio ?? true;
  const dir = await mkdtemp(join(dirname(input.outputPath), ".render-"));
  try {
    const stereo = `aformat=sample_fmts=fltp:sample_rates=${MIX_RATE}:channel_layouts=stereo`;
    let graph: string;
    if (fieldAudio) {
      const cmds = join(dir, "duck.cmd");
      const schedule = duckSchedule(input.lineTimes, { ...(input.duckDb !== undefined ? { duckDb: input.duckDb } : {}), ...(input.rampMs !== undefined ? { rampMs: input.rampMs } : {}) });
      await writeFile(cmds, schedule.map((s) => `${s.tSec.toFixed(3)} volume@duck volume ${s.gain.toFixed(5)};`).join("\n") + "\n");
      const duck = schedule.length ? `asendcmd=f=${filterPath(cmds)},volume@duck=volume=1:precision=float` : "anull";
      graph = `[0:a]${stereo},${duck}[field];[1:a]${stereo}[comm];[field][comm]amix=inputs=2:duration=first:normalize=0[aout]`;
    } else {
      graph = `[1:a]${stereo}[aout]`;
    }
    const args = [
      "-hide_banner", "-nostdin", "-y", "-progress", "pipe:2",
      "-i", input.playbackPath,
      "-i", input.commentaryTrackPath,
      "-filter_complex", graph,
      "-map", "0:v:0", "-c:v", "copy",
      "-map", "[aout]", "-c:a", "aac", "-b:a", "160k",
      ...(fieldAudio ? [] : ["-shortest"]),
      "-movflags", "+faststart",
      input.outputPath,
    ];
    const total = input.durationSec;
    await run(ffmpeg, args, {
      timeoutMs: 90 * 60_000,
      signal: input.signal,
      ...(input.onProgress && total ? { onProgress: (sec: number) => input.onProgress!(Math.min(1, sec / total)) } : {}),
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
