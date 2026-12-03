// RB-106 (keeps BR-070, fixes BR-071): two volume controls and a real mute, iOS-safe.
//
// Graph: film element -> MediaElementSource -> GainNode (field) -> destination
//        commentary element -> MediaElementSource -> GainNode (commentary) -> destination
// Volume is applied ONLY through the gain nodes, never through HTMLMediaElement.volume (iOS ignores it). Mute sets
// both gains to 0 and keeps them at 0 while muted, whatever the sliders do; unmute restores the slider values.
// Media elements need crossorigin="anonymous" (bucket CORS) so Web Audio can read them. The AudioContext is created
// on the first user gesture (iOS starts it suspended otherwise) and resumed on play.
//
// PENDING: one-day iOS Safari prototype first (REIMAGINED_ARCHITECTURE.md, critique H5).

import { NotImplementedError } from "../pending.ts";

export interface AudioParamLike {
  value: number;
}

export interface AudioNodeLike {
  connect(destination: unknown): unknown;
  disconnect(): void;
}

export interface GainNodeLike extends AudioNodeLike {
  readonly gain: AudioParamLike;
}

export interface AudioContextLike {
  readonly state: string;
  readonly destination: unknown;
  createMediaElementSource(element: HTMLMediaElement): AudioNodeLike;
  createGain(): GainNodeLike;
  resume(): Promise<void>;
  close(): Promise<void>;
}

export type AudioContextFactory = () => AudioContextLike;

export const browserAudioContext: AudioContextFactory = () => new AudioContext() as unknown as AudioContextLike;

export interface MixerLevels {
  /** 0..1 */
  commentary: number;
  /** 0..1, the film's own (field) audio. */
  field: number;
  muted: boolean;
}

export const DEFAULT_LEVELS: MixerLevels = { commentary: 1, field: 0.5, muted: false };

export interface Mixer {
  readonly levels: MixerLevels;
  setCommentaryVolume(v: number): void;
  setFieldVolume(v: number): void;
  setMuted(muted: boolean): void;
  /** Call from a user gesture (play button) so iOS starts audio. */
  resume(): Promise<void>;
  dispose(): void;
}

export function createMixer(
  _ctx: AudioContextLike,
  _elements: { film: HTMLMediaElement; commentary: HTMLMediaElement },
  _initial: MixerLevels = DEFAULT_LEVELS,
): Mixer {
  throw new NotImplementedError(["RB-106"], "Web Audio volume mixer");
}
