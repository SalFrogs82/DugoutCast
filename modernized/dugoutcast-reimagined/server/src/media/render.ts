// Broadcast MP4 (RB-054, CAP-10): -c:v copy from the playback copy, field audio ducked by >= 10 dB (default 12 dB,
// 150 ms ramps) while commentary is speaking, using the known line times; commentary mixed on top.
// NOT IMPLEMENTED YET: RB-054 is pending (it.fails in test/acceptance/E-voice-render.test.ts).

import { NotImplementedError } from "../errors.ts";

export interface RenderInput {
  playbackPath: string;
  commentaryTrackPath: string;
  lineTimes: readonly { startSec: number; endSec: number }[];
  outputPath: string;
  duckDb?: number;
  rampMs?: number;
  ffmpegPath?: string;
  signal?: AbortSignal;
  onProgress?: (fraction: number) => void;
}

export async function renderBroadcast(_input: RenderInput): Promise<void> {
  throw new NotImplementedError("render: broadcast MP4 (RB-054)");
}
