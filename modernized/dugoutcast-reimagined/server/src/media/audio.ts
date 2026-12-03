// TTS audio handling: decode what the model returned into a valid WAV whose measured duration equals
// samples / rate (RB-051), and decide how an overrunning line is fitted into its slot (RB-052).

import { run } from "./ffmpeg.ts";

export class UnsupportedAudioError extends Error {
  constructor(mimeType: string) {
    super(`Unsupported audio format from the TTS model: ${mimeType || "(none)"}`);
    this.name = "UnsupportedAudioError";
  }
}

export type AudioFormat =
  | { kind: "pcm_s16le"; sampleRate: number; channels: number }
  | { kind: "wav" };

/**
 * Gemini TTS labels raw 16-bit PCM as `audio/L16;codec=pcm;rate=24000`. The bytes are little-endian (as the
 * legacy app and the SDK samples treat them), so they are wrapped as PCM s16le. Anything unknown is refused.
 */
export function parseAudioMime(mimeType: string): AudioFormat | null {
  const [type, ...params] = mimeType.split(";").map((s) => s.trim().toLowerCase());
  const p = new Map(params.map((kv) => kv.split("=") as [string, string]));
  if (type === "audio/l16" || (type === "audio/pcm" && p.has("rate"))) {
    const rate = Number(p.get("rate"));
    const channels = p.has("channels") ? Number(p.get("channels")) : 1;
    if (!Number.isInteger(rate) || rate < 8000 || rate > 192_000 || !Number.isInteger(channels) || channels < 1 || channels > 2) return null;
    return { kind: "pcm_s16le", sampleRate: rate, channels };
  }
  if (type === "audio/wav" || type === "audio/x-wav" || type === "audio/wave") return { kind: "wav" };
  return null;
}

export function pcmToWav(pcm: Uint8Array, sampleRate: number, channels = 1): Uint8Array {
  const header = new ArrayBuffer(44);
  const v = new DataView(header);
  const byteRate = sampleRate * channels * 2;
  const ascii = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  ascii(0, "RIFF");
  v.setUint32(4, 36 + pcm.length, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, channels, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, byteRate, true);
  v.setUint16(32, channels * 2, true);
  v.setUint16(34, 16, true);
  ascii(36, "data");
  v.setUint32(40, pcm.length, true);
  const out = new Uint8Array(44 + pcm.length);
  out.set(new Uint8Array(header), 0);
  out.set(pcm, 44);
  return out;
}

export interface WavInfo {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  dataOffset: number;
  dataBytes: number;
  durationSec: number;
}

export function readWavInfo(buf: Uint8Array): WavInfo {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const tag = (o: number) => String.fromCharCode(buf[o]!, buf[o + 1]!, buf[o + 2]!, buf[o + 3]!);
  if (buf.length < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new UnsupportedAudioError("audio/wav (bad header)");
  let off = 12;
  let fmt: { sampleRate: number; channels: number; bits: number; format: number } | null = null;
  while (off + 8 <= buf.length) {
    const id = tag(off);
    const size = v.getUint32(off + 4, true);
    if (id === "fmt ") {
      fmt = { format: v.getUint16(off + 8, true), channels: v.getUint16(off + 10, true), sampleRate: v.getUint32(off + 12, true), bits: v.getUint16(off + 22, true) };
    } else if (id === "data") {
      if (!fmt || fmt.format !== 1 || fmt.bits !== 16) throw new UnsupportedAudioError("audio/wav (not 16-bit PCM)");
      const dataBytes = Math.min(size, buf.length - off - 8);
      return {
        sampleRate: fmt.sampleRate,
        channels: fmt.channels,
        bitsPerSample: fmt.bits,
        dataOffset: off + 8,
        dataBytes,
        durationSec: dataBytes / (fmt.sampleRate * fmt.channels * 2),
      };
    }
    off += 8 + size + (size % 2);
  }
  throw new UnsupportedAudioError("audio/wav (no data chunk)");
}

export interface DecodedLineAudio {
  wav: Uint8Array;
  sampleRate: number;
  channels: number;
  durationSec: number;
}

/** Wraps or validates TTS output as a WAV file. Unknown formats fail the line (RB-051). */
export function decodeTtsAudio(audio: Uint8Array, mimeType: string): DecodedLineAudio {
  const fmt = parseAudioMime(mimeType);
  if (!fmt) throw new UnsupportedAudioError(mimeType);
  if (fmt.kind === "wav") {
    const info = readWavInfo(audio);
    return { wav: audio, sampleRate: info.sampleRate, channels: info.channels, durationSec: info.durationSec };
  }
  const frame = 2 * fmt.channels;
  if (audio.length === 0 || audio.length % frame !== 0) throw new UnsupportedAudioError(`${mimeType} (truncated samples)`);
  const wav = pcmToWav(audio, fmt.sampleRate, fmt.channels);
  return { wav, sampleRate: fmt.sampleRate, channels: fmt.channels, durationSec: audio.length / frame / fmt.sampleRate };
}

/** PCM samples of a mono 16-bit WAV as Int16Array (little-endian). */
export function wavSamples(wav: Uint8Array): { samples: Int16Array; sampleRate: number } {
  const info = readWavInfo(wav);
  if (info.channels !== 1) throw new UnsupportedAudioError("audio/wav (expected mono)");
  const n = info.dataBytes / 2;
  const samples = new Int16Array(n);
  const v = new DataView(wav.buffer, wav.byteOffset + info.dataOffset, info.dataBytes);
  for (let i = 0; i < n; i++) samples[i] = v.getInt16(i * 2, true);
  return { samples, sampleRate: info.sampleRate };
}

export const MAX_SPEED_UP = 1.15;

export type FitDecision =
  | { action: "keep"; tempo: 1 }
  | { action: "speed_up"; tempo: number; overrunSec: number }
  | { action: "rewrite" }
  | { action: "drop" };

/**
 * RB-052: a line that overruns its slot is sped up (at most 1.15x); a play-by-play line that still does not fit is
 * re-written shorter once; a color line that does not fit is dropped. After the one rewrite, the line is sped up
 * by the cap and any remaining overrun is reported to the scheduler (the next color line is dropped first).
 */
export function fitLine(input: { durationSec: number; slotSec: number; speaker: "play_by_play" | "color"; rewritten: boolean; maxSpeed?: number }): FitDecision {
  const cap = input.maxSpeed ?? MAX_SPEED_UP;
  if (input.durationSec <= input.slotSec + 1e-9) return { action: "keep", tempo: 1 };
  const needed = input.durationSec / input.slotSec;
  if (needed <= cap + 1e-9) return { action: "speed_up", tempo: Math.ceil(needed * 1000) / 1000, overrunSec: 0 };
  if (input.speaker === "color") return { action: "drop" };
  if (!input.rewritten) return { action: "rewrite" };
  return { action: "speed_up", tempo: cap, overrunSec: input.durationSec / cap - input.slotSec };
}

/** FFmpeg filter for a speed-up without pitch change. */
export function atempoFilter(tempo: number): string {
  return `atempo=${tempo.toFixed(3)}`;
}

/** Speeds a line up without changing its pitch (RB-052); the output keeps the input's sample rate and stays mono s16. */
export async function speedUpWav(input: string, output: string, tempo: number, opts: { ffmpegPath?: string; signal?: AbortSignal | undefined } = {}): Promise<void> {
  if (!(tempo > 1 && tempo <= MAX_SPEED_UP + 1e-9)) throw new RangeError(`speed-up tempo out of range: ${tempo}`);
  await run(
    opts.ffmpegPath ?? "ffmpeg",
    ["-hide_banner", "-nostdin", "-y", "-i", input, "-filter:a", atempoFilter(tempo), "-ac", "1", "-c:a", "pcm_s16le", "-f", "wav", "-bitexact", output],
    { timeoutMs: 120_000, signal: opts.signal },
  );
}
