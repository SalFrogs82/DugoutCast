// Everything a stage job needs, as ports, so stages run the same against Postgres + R2 + Gemini in production and
// against in-memory repositories, the local storage driver and AI fakes in tests.

import type { Guard } from "../ai/guard.ts";
import type { AiPorts } from "../ai/ports.ts";
import type { Config } from "../config.ts";
import type { Repos, TxRunner } from "../db/ports.ts";
import type { Logger } from "../logger.ts";
import type { ProbeResult } from "../media/probe.ts";
import type { RenderInput } from "../media/render.ts";
import type { StoragePort } from "../storage/port.ts";
import type { QueuePort } from "./queue.ts";
import type { GameRecord } from "../db/ports.ts";

export interface Clip {
  path: string;
  mimeType: string;
  cleanup(): Promise<void>;
}

export interface MediaPort {
  probe(input: string, signal?: AbortSignal): Promise<ProbeResult>;
  /** Browser playback copy (RB-005) of `input` written to `output`. */
  playbackCopy(input: string, output: string, probed: ProbeResult, opts: { signal?: AbortSignal | undefined; onProgress?: (fraction: number) => void }): Promise<void>;
  /** A poster frame (JPEG) from the playback copy. */
  poster(input: string, output: string, durationSec: number, signal?: AbortSignal): Promise<void>;
  /** Cuts one analysis window from the game's original into a local low-resolution clip. */
  cutClip(game: GameRecord, window: { idx: number; startSec: number; endSec: number }, signal?: AbortSignal): Promise<Clip>;
  /** A line's WAV sped up by `tempo` (at most 1.15x) without a pitch change (RB-052). */
  speedUp(input: string, output: string, tempo: number, signal?: AbortSignal): Promise<void>;
  /** The finished commentary WAV encoded once as AAC in an M4A (RB-053). */
  encodeTrack(wavPath: string, outPath: string, signal?: AbortSignal): Promise<void>;
  /** The broadcast MP4 (RB-054). */
  renderBroadcast(input: RenderInput): Promise<void>;
}

export interface StageContext {
  config: Config;
  repos: Repos;
  tx: TxRunner;
  queue: QueuePort;
  storage: StoragePort;
  ai: AiPorts;
  guard: Guard;
  media: MediaPort;
  /** Scratch directory on the worker's volume (${DATA_DIR}/work). */
  workDir: string;
  log: Logger;
  now: () => Date;
  signal?: AbortSignal | undefined;
}
