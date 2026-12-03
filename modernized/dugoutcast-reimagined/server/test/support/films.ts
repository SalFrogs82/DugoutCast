// Tiny generated films (FFmpeg lavfi testsrc2 + sine) for media tests; written to a temp dir, never committed.

import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { run } from "../../src/media/ffmpeg.ts";

export async function makeFilm(dir: string, name: string, opts: { durationSec: number; width?: number; height?: number; rotation?: number; fps?: number }): Promise<string> {
  const w = opts.width ?? 320;
  const h = opts.height ?? 180;
  const out = join(dir, name);
  const plain = opts.rotation ? join(dir, `plain-${name}`) : out;
  await run("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `testsrc2=size=${w}x${h}:rate=${opts.fps ?? 10}:duration=${opts.durationSec}`,
    "-f", "lavfi", "-i", `sine=frequency=440:sample_rate=48000:duration=${opts.durationSec}`,
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-shortest",
    plain,
  ]);
  if (opts.rotation) {
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-display_rotation", String(opts.rotation), "-i", plain, "-c", "copy", out]);
  }
  return out;
}

/** A "video" that is really a PDF (RB-003). */
export async function makeFakePdf(dir: string, name = "game.mp4"): Promise<string> {
  const out = join(dir, name);
  await writeFile(out, "%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n");
  return out;
}

export async function ffprobeJson(path: string): Promise<{
  format: { duration: string; format_name: string };
  streams: { codec_type: string; codec_name: string; width?: number; height?: number; side_data_list?: { rotation?: number }[] }[];
}> {
  const { stdout } = await run("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", path]);
  return JSON.parse(stdout.toString("utf8"));
}

/** Mean loudness (dBFS, FFmpeg volumedetect) of a file's audio between `fromSec` and `fromSec + durationSec`. */
export async function meanVolumeDb(path: string, fromSec: number, durationSec: number): Promise<number> {
  const { stderr } = await run("ffmpeg", ["-hide_banner", "-nostdin", "-ss", String(fromSec), "-t", String(durationSec), "-i", path, "-af", "volumedetect", "-f", "null", "-"]);
  const m = /mean_volume:\s*(-?[\d.]+|-inf) dB/.exec(stderr);
  if (!m) throw new Error("volumedetect printed no mean volume");
  return m[1] === "-inf" ? -Infinity : Number(m[1]);
}
