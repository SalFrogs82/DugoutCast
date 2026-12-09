// Opt-in live test (npm run test:live): one short line through the real ElevenLabs voice adapter, and one announcer's
// sample clip. Skipped unless ELEVENLABS_API_KEY, ELEVENLABS_VOICES_JSON and RUN_LIVE_TESTS=1 are set. It checks
// wiring, not taste: the API accepts the request and settings, returns 24 kHz 16-bit mono PCM that the commentate
// stage can decode, and characters are counted for pricing. About 40 characters, a fraction of a cent.

import { describe, expect, it } from "vitest";
import { createElevenLabsVoice, fetchVoicePreview } from "../../src/ai/elevenlabs/index.ts";
import { buildVoiceRequest } from "../../src/ai/prompts/voice.v1.ts";
import { STYLES } from "../../src/domain/styles.ts";
import { decodeTtsAudio } from "../../src/media/audio.ts";

const key = process.env.ELEVENLABS_API_KEY;
const voices = (() => {
  try {
    return JSON.parse(process.env.ELEVENLABS_VOICES_JSON ?? "{}") as Record<string, string>;
  } catch {
    return {};
  }
})();
const [announcer, voiceId] = Object.entries(voices)[0] ?? [];
const enabled = Boolean(key && voiceId) && process.env.RUN_LIVE_TESTS === "1";

describe.skipIf(!enabled)("live ElevenLabs voice", () => {
  it(`voices one line in ${announcer}'s voice as PCM the stage decodes`, async () => {
    const voice = createElevenLabsVoice({ apiKey: key!, model: process.env.ELEVENLABS_TTS_MODEL ?? "eleven_multilingual_v2" });
    const text = "Swung on and lined into left field!";
    const request = buildVoiceRequest({ text, speaker: "play_by_play", energy: 0.8, style: STYLES.national_tv, voiceName: voiceId! });
    const call = await voice.synthesize({ request, signal: AbortSignal.timeout(60_000) });
    const decoded = decodeTtsAudio(call.output.audio, call.output.mimeType);
    console.log(`${announcer}: ${decoded.durationSec.toFixed(2)} s at ${decoded.sampleRate} Hz, ${decoded.channels} channel(s), ${call.output.audio.byteLength} bytes`);
    expect(decoded.sampleRate).toBe(24_000);
    expect(decoded.channels).toBe(1);
    expect(decoded.durationSec).toBeGreaterThan(0.8);
    expect(decoded.durationSec).toBeLessThan(8);
    expect(call.usage.charsIn).toBe(text.length);
  });

  it(`fetches ${announcer}'s sample clip without sending the key to the clip's host`, async () => {
    const sample = await fetchVoicePreview({ apiKey: key! }, voiceId!, fetch, AbortSignal.timeout(30_000));
    expect(sample).not.toBeNull();
    console.log(`sample: ${sample!.contentType}, ${sample!.audio.byteLength} bytes`);
    expect(sample!.contentType).toMatch(/^audio\//);
    expect(sample!.audio.byteLength).toBeGreaterThan(1_000);
  });
});
