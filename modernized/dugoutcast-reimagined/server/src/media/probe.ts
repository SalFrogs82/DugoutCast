// FFprobe decides what an uploaded file really is (RB-003) and how long it is (RB-004).

import { run } from "./ffmpeg.ts";

export interface ProbeResult {
  durationSec: number;
  container: string;
  video: { codec: string; width: number; height: number; rotation: number; fps: number | null } | null;
  audio: { codec: string; sampleRate: number | null; channels: number | null } | null;
}

export class UnreadableMediaError extends Error {
  constructor() {
    super("We couldn't read this video file");
    this.name = "UnreadableMediaError";
  }
}

export const MIN_FILM_SEC = 30;
export const MAX_FILM_SEC = 3 * 3600;

/** null when the duration is allowed, otherwise the message shown to the owner (RB-004). */
export function filmLengthProblem(durationSec: number): string | null {
  if (durationSec < MIN_FILM_SEC) return "This film is shorter than 30 seconds. Upload a film of at least 30 seconds.";
  if (durationSec > MAX_FILM_SEC) return "This film is longer than 3 hours. Upload a film of at most 3 hours.";
  return null;
}

interface FfprobeJson {
  format?: { duration?: string; format_name?: string };
  streams?: {
    codec_type?: string;
    codec_name?: string;
    width?: number;
    height?: number;
    avg_frame_rate?: string;
    sample_rate?: string;
    channels?: number;
    duration?: string;
    tags?: Record<string, string>;
    side_data_list?: { side_data_type?: string; rotation?: number }[];
  }[];
}

function parseRate(r: string | undefined): number | null {
  if (!r) return null;
  const [a, b] = r.split("/").map(Number);
  if (!a || !b) return null;
  return a / b;
}

export function parseProbe(json: FfprobeJson): ProbeResult {
  const streams = json.streams ?? [];
  const v = streams.find((s) => s.codec_type === "video" && s.codec_name && !/^(png|mjpeg|bmp)$/.test(s.codec_name));
  const a = streams.find((s) => s.codec_type === "audio");
  const duration = Number(json.format?.duration ?? v?.duration ?? NaN);
  if (!v || !Number.isFinite(duration) || duration <= 0) throw new UnreadableMediaError();
  const sideRotation = v.side_data_list?.find((d) => typeof d.rotation === "number")?.rotation;
  const tagRotation = v.tags?.rotate !== undefined ? Number(v.tags.rotate) : undefined;
  const rotation = (((Math.round(sideRotation ?? tagRotation ?? 0) % 360) + 360) % 360);
  return {
    durationSec: duration,
    container: json.format?.format_name ?? "",
    video: { codec: v.codec_name!, width: v.width ?? 0, height: v.height ?? 0, rotation, fps: parseRate(v.avg_frame_rate) },
    audio: a ? { codec: a.codec_name ?? "", sampleRate: a.sample_rate ? Number(a.sample_rate) : null, channels: a.channels ?? null } : null,
  };
}

/** Probes a local path or a (presigned) URL. Any ffprobe failure means "not a readable video". */
export async function probe(input: string, ffprobePath = "ffprobe", signal?: AbortSignal): Promise<ProbeResult> {
  let stdout: Buffer;
  try {
    ({ stdout } = await run(
      ffprobePath,
      ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", input],
      { timeoutMs: 120_000, signal },
    ));
  } catch {
    throw new UnreadableMediaError();
  }
  let json: FfprobeJson;
  try {
    json = JSON.parse(stdout.toString("utf8")) as FfprobeJson;
  } catch {
    throw new UnreadableMediaError();
  }
  return parseProbe(json);
}
