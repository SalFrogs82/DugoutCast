// voice.v1: one line per TTS call (P0), each booth role in its own voice all game, with the line's energy passed
// as delivery direction (RB-050). The voice is the style's Gemini voice, or the picked announcer's ElevenLabs voice
// (RB-056); ElevenLabs takes no free-text direction, so its adapter reads `intensity` instead.

import type { AnnouncerStyle } from "../../domain/styles.ts";
import { voiceFor } from "../../domain/styles.ts";
import type { Speaker } from "../../domain/types.ts";

export const VOICE_PROMPT_VERSION = "voice.v1";

export interface VoiceRequest {
  promptVersion: string;
  speaker: Speaker;
  /** The provider's voice: a Gemini prebuilt voice name, or an ElevenLabs voice ID for a picked announcer. */
  voiceName: string;
  /** Delivery direction derived from energy and style; contains no user text. */
  direction: string;
  /** Energy scaled by the style's energy, 0-1: how big the moment is, for providers that take no direction. */
  intensity: number;
  /** The filled line text to speak. */
  text: string;
  energy: number;
}

export function intensityOf(energy: number, style: AnnouncerStyle): number {
  return Math.max(0, Math.min(1, Math.max(0, Math.min(1, energy)) * style.energy));
}

export function deliveryDirection(energy: number, style: AnnouncerStyle, speaker: Speaker): string {
  const e = Math.max(0, Math.min(1, energy)) * style.energy;
  const mood = e >= 0.9 ? "with big, rising excitement" : e >= 0.55 ? "upbeat and engaged" : "calm and conversational";
  const role = speaker === "play_by_play" ? "a softball play-by-play announcer" : "a softball color analyst";
  const pace = style.tempo > 1.05 ? "at a brisk pace" : style.tempo < 0.98 ? "at an unhurried pace" : "at a natural pace";
  return `Say this as ${role}, ${mood}, ${pace}`;
}

/** `voiceName` overrides the style's Gemini voice (a picked announcer's ElevenLabs voice ID, RB-056). */
export function buildVoiceRequest(input: { text: string; speaker: Speaker; energy: number; style: AnnouncerStyle; voiceName?: string | undefined }): VoiceRequest {
  return {
    promptVersion: VOICE_PROMPT_VERSION,
    speaker: input.speaker,
    voiceName: input.voiceName ?? voiceFor(input.style, input.speaker),
    direction: deliveryDirection(input.energy, input.style, input.speaker),
    intensity: intensityOf(input.energy, input.style),
    text: input.text,
    energy: input.energy,
  };
}
