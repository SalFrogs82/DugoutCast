// Cuts one analysis window from the original (a local path, or a presigned range-readable URL) into a small,
// low-resolution clip with audio, so each window uploads, retries and is deleted independently.

import { run } from "./ffmpeg.ts";

export function clipArgs(input: string, output: string, startSec: number, endSec: number, height = 360): string[] {
  return [
    "-hide_banner", "-nostdin", "-y",
    "-ss", startSec.toFixed(3),
    "-i", input,
    "-t", (endSec - startSec).toFixed(3),
    "-map", "0:v:0", "-map", "0:a:0?",
    "-vf", `fps=10,scale=-2:${height}`,
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "30", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "48k", "-ac", "1",
    "-movflags", "+faststart",
    output,
  ];
}

export async function cutWindowClip(
  input: string,
  output: string,
  window: { startSec: number; endSec: number },
  opts: { ffmpegPath?: string; signal?: AbortSignal } = {},
): Promise<void> {
  await run(opts.ffmpegPath ?? "ffmpeg", clipArgs(input, output, window.startSec, window.endSec), {
    timeoutMs: 30 * 60_000,
    signal: opts.signal,
  });
}
