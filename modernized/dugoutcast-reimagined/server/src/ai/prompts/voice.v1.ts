// voice.v1: one line per TTS call (P0), each booth role in its own voice all game, with the line's energy passed
// as delivery direction (RB-050).

import type { AnnouncerStyle, VoiceName } from "../../domain/styles.ts";
import { voiceFor } from "../../domain/styles.ts";
import type { Speaker } from "../../domain/types.ts";

export const VOICE_PROMPT_VERSION = "voice.v1";

export interface VoiceRequest {
  promptVersion: string;
  speaker: Speaker;
  voiceName: VoiceName;
  /** Delivery direction derived from energy and style; contains no user text. */
  direction: string;
  /** The filled line text to speak. */
  text: string;
  energy: number;
}

export function deliveryDirection(energy: number, style: AnnouncerStyle, speaker: Speaker): string {
  const e = Math.max(0, Math.min(1, energy)) * style.energy;
  const mood = e >= 0.9 ? "with big, rising excitement" : e >= 0.55 ? "upbeat and engaged" : "calm and conversational";
  const role = speaker === "play_by_play" ? "a softball play-by-play announcer" : "a softball color analyst";
  const pace = style.tempo > 1.05 ? "at a brisk pace" : style.tempo < 0.98 ? "at an unhurried pace" : "at a natural pace";
  return `Say this as ${role}, ${mood}, ${pace}`;
}

export function buildVoiceRequest(input: { text: string; speaker: Speaker; energy: number; style: AnnouncerStyle }): VoiceRequest {
  return {
    promptVersion: VOICE_PROMPT_VERSION,
    speaker: input.speaker,
    voiceName: voiceFor(input.style, input.speaker),
    direction: deliveryDirection(input.energy, input.style, input.speaker),
    text: input.text,
    energy: input.energy,
  };
}
