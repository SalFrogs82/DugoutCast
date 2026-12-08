// AI ports. The worker depends only on these; Gemini adapters (ai/gemini) and deterministic fakes (ai/fake)
// implement them. A second vendor is one adapter per port plus prompt tuning.

import type { ObserveRequest } from "./prompts/observe.v1.ts";
import type { ScriptRequest } from "./prompts/script.v1.ts";
import type { VoiceRequest } from "./prompts/voice.v1.ts";

export interface ModelUsage {
  tokensIn: number;
  tokensOut: number;
  audioSec?: number | undefined;
  /** Characters of text sent, for TTS priced per character (ElevenLabs). */
  charsIn?: number | undefined;
}

/** Raw model output plus what the ledger needs. Output is unvalidated: callers validate with ai/schemas.ts. */
export interface ModelCall<T> {
  output: T;
  model: string;
  usage: ModelUsage;
}

export interface ObserveInput {
  request: ObserveRequest;
  /** A local clip of the window (low resolution, with audio). */
  clipPath: string;
  mimeType: string;
  signal: AbortSignal;
  /** Called as soon as the provider holds a copy, so deletion (RB-065) works even if the call later fails. */
  onProviderFile?: ((providerFileId: string) => Promise<void>) | undefined;
}

export interface VideoObserver {
  readonly model: string;
  observeWindow(input: ObserveInput): Promise<ModelCall<unknown>>;
  /** Deletes a file held by the provider. Must succeed (no-op) when the file is already gone. */
  deleteFile(providerFileId: string): Promise<void>;
}

export interface ScriptWriter {
  readonly model: string;
  writeHalfInning(input: { request: ScriptRequest; signal: AbortSignal }): Promise<ModelCall<unknown>>;
}

export interface SynthesizedAudio {
  audio: Uint8Array;
  /** e.g. "audio/L16;codec=pcm;rate=24000" */
  mimeType: string;
}

export interface Voice {
  readonly model: string;
  synthesize(input: { request: VoiceRequest; signal: AbortSignal }): Promise<ModelCall<SynthesizedAudio>>;
}

export interface AiPorts {
  observer: VideoObserver;
  writer: ScriptWriter;
  voice: Voice;
  /** Voices picked announcers (RB-056), on ElevenLabs; absent when ElevenLabs is not set up. */
  customVoice?: Voice | undefined;
}

/** A picked announcer's voice is not set up (ELEVENLABS_*), so their seat cannot be voiced: a configuration error. */
export class VoiceNotConfiguredError extends Error {
  constructor(announcer: string) {
    super(`No ElevenLabs voice is set up for announcer ${announcer} (ELEVENLABS_API_KEY, ELEVENLABS_VOICES_JSON)`);
    this.name = "VoiceNotConfiguredError";
  }
}

/** A provider HTTP failure, normalised so retry.ts can classify it without knowing the SDK. */
export class ModelHttpError extends Error {
  readonly status: number;
  readonly retryAfterSec: number | null;
  readonly dailyQuota: boolean;
  constructor(message: string, status: number, opts: { retryAfterSec?: number | null; dailyQuota?: boolean } = {}) {
    super(message);
    this.name = "ModelHttpError";
    this.status = status;
    this.retryAfterSec = opts.retryAfterSec ?? null;
    this.dailyQuota = opts.dailyQuota ?? false;
  }
}
