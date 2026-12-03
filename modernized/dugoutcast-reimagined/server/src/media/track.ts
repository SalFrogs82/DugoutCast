// One commentary track for the whole film (RB-053, critique M5): lines in order, silence between, built in Node
// chunk by chunk (a 3-hour track never sits in memory), then one AAC encode.

import { createWriteStream } from "node:fs";
import { once } from "node:events";
import { pcmToWav } from "./audio.ts";
import { run } from "./ffmpeg.ts";

export interface TrackLine {
  startSec: number;
  samples: Int16Array;
}

export const TRACK_SAMPLE_RATE = 24_000;

/** Samples [from, from + count) of the track: each line placed at round(startSec x rate), mixed with clipping. */
export function renderTrackChunk(lines: readonly TrackLine[], sampleRate: number, from: number, count: number): Int16Array {
  const out = new Int16Array(count);
  const acc = new Int32Array(count);
  let touched = false;
  for (const l of lines) {
    const start = Math.round(l.startSec * sampleRate);
    const end = start + l.samples.length;
    if (end <= from || start >= from + count) continue;
    const a = Math.max(start, from);
    const b = Math.min(end, from + count);
    for (let i = a; i < b; i++) acc[i - from]! += l.samples[i - start]!;
    touched = true;
  }
  if (touched) for (let i = 0; i < count; i++) out[i] = Math.max(-32768, Math.min(32767, acc[i]!));
  return out;
}

export function trackSampleCount(durationSec: number, sampleRate = TRACK_SAMPLE_RATE): number {
  return Math.round(durationSec * sampleRate);
}

/** Builds the whole track in memory; fine for tests and short films. */
export function buildTrackPcm(lines: readonly TrackLine[], durationSec: number, sampleRate = TRACK_SAMPLE_RATE): Int16Array {
  return renderTrackChunk(lines, sampleRate, 0, trackSampleCount(durationSec, sampleRate));
}

function int16ToBytes(a: Int16Array): Uint8Array {
  const out = new Uint8Array(a.length * 2);
  const v = new DataView(out.buffer);
  for (let i = 0; i < a.length; i++) v.setInt16(i * 2, a[i]!, true);
  return out;
}

/** Streams the track to a mono 16-bit WAV of exactly round(D x rate) samples. */
export async function writeTrackWav(lines: readonly TrackLine[], durationSec: number, path: string, sampleRate = TRACK_SAMPLE_RATE): Promise<void> {
  const total = trackSampleCount(durationSec, sampleRate);
  const ws = createWriteStream(path);
  const header = pcmToWav(new Uint8Array(0), sampleRate, 1);
  new DataView(header.buffer).setUint32(4, 36 + total * 2, true);
  new DataView(header.buffer).setUint32(40, total * 2, true);
  ws.write(header);
  const chunk = sampleRate * 10;
  const sorted = [...lines].sort((a, b) => a.startSec - b.startSec);
  for (let from = 0; from < total; from += chunk) {
    const n = Math.min(chunk, total - from);
    if (!ws.write(int16ToBytes(renderTrackChunk(sorted, sampleRate, from, n)))) await once(ws, "drain");
  }
  ws.end();
  await once(ws, "finish");
}

/** One AAC encode of the finished WAV. */
export async function encodeTrack(wavPath: string, outPath: string, opts: { ffmpegPath?: string; signal?: AbortSignal } = {}) {
  await run(
    opts.ffmpegPath ?? "ffmpeg",
    ["-hide_banner", "-nostdin", "-y", "-i", wavPath, "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", outPath],
    { timeoutMs: 30 * 60_000, signal: opts.signal },
  );
}
