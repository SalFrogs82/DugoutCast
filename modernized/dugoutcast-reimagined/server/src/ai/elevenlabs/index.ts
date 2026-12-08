// ElevenLabs voice adapter for picked announcers (RB-056), on the REST API with plain fetch. It asks for raw 16-bit
// mono PCM at 24 kHz, so decodeTtsAudio, fitLine and the track builder work unchanged. Text-to-speech takes no
// free-text direction: the line's intensity sets the voice settings instead (big moments less stable and more
// expressive); tempo stays in code. Priced per character (inPerKChar). Errors become ModelHttpError like the other
// adapters; the API key is never put in an error message, and the request text is never logged.

import { ModelHttpError, type ModelCall, type SynthesizedAudio, type Voice } from "../ports.ts";
import { parseRetryAfter } from "../retry.ts";

export interface ElevenLabsConfig {
  apiKey: string;
  model: string;
  baseUrl?: string | undefined;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

const DEFAULT_BASE_URL = "https://api.elevenlabs.io";
const SAMPLE_RATE = 24_000;
export const ELEVENLABS_PCM_MIME = `audio/L16;codec=pcm;rate=${SAMPLE_RATE}`;
/** Hosts a voice's preview_url may point at; anything else is not fetched. */
const PREVIEW_HOST = /^(storage\.googleapis\.com|([a-z0-9-]+\.)*elevenlabs\.io)$/;
const MAX_PREVIEW_BYTES = 5_000_000;

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Voice settings for a line: intensity 0 (calm) to 1 (big moment). */
export function voiceSettings(intensity: number): { stability: number; similarity_boost: number; style: number; use_speaker_boost: boolean } {
  const i = Math.max(0, Math.min(1, intensity));
  return { stability: round2(0.7 - 0.4 * i), similarity_boost: 0.75, style: round2(0.4 * i), use_speaker_boost: true };
}

async function toModelHttpError(res: Response): Promise<ModelHttpError> {
  let status = "";
  try {
    const body = (await res.json()) as { detail?: { status?: unknown } } | null;
    if (typeof body?.detail?.status === "string") status = body.detail.status;
  } catch {
    // not JSON: the HTTP status is all there is
  }
  // The plan's character allowance works like Gemini's daily quota: the game pauses instead of retrying.
  if (status === "quota_exceeded") return new ModelHttpError("ElevenLabs character quota is used up", 429, { dailyQuota: true });
  return new ModelHttpError(`ElevenLabs API error ${res.status}${status ? ` (${status})` : ""}`, res.status, {
    retryAfterSec: parseRetryAfter(res.headers.get("retry-after")),
  });
}

/** `request.voiceName` is the ElevenLabs voice ID (resolved from ELEVENLABS_VOICES_JSON by the commentate stage). */
export function createElevenLabsVoice(cfg: ElevenLabsConfig, fetchImpl: FetchLike = fetch): Voice {
  const base = cfg.baseUrl ?? DEFAULT_BASE_URL;
  return {
    model: cfg.model,
    async synthesize({ request, signal }): Promise<ModelCall<SynthesizedAudio>> {
      const res = await fetchImpl(`${base}/v1/text-to-speech/${encodeURIComponent(request.voiceName)}?output_format=pcm_${SAMPLE_RATE}`, {
        method: "POST",
        headers: { "xi-api-key": cfg.apiKey, "content-type": "application/json" },
        body: JSON.stringify({ text: request.text, model_id: cfg.model, voice_settings: voiceSettings(request.intensity) }),
        signal,
      });
      if (!res.ok) throw await toModelHttpError(res);
      const type = res.headers.get("content-type") ?? "";
      if (/mpeg|mp3|wav|ogg|opus|json|text/i.test(type)) throw new ModelHttpError("ElevenLabs returned audio in an unexpected format", 502);
      const audio = new Uint8Array(await res.arrayBuffer());
      if (audio.length < 2 || audio.length % 2 !== 0) throw new ModelHttpError("ElevenLabs returned no usable audio", 502);
      return {
        output: { audio, mimeType: ELEVENLABS_PCM_MIME },
        model: cfg.model,
        usage: { tokensIn: 0, tokensOut: 0, audioSec: audio.length / 2 / SAMPLE_RATE, charsIn: request.text.length },
      };
    },
  };
}

/** The short sample clip ElevenLabs keeps for a voice (its preview_url), for the setup screen's play button.
 *  Null when there is none or it points outside ElevenLabs' own hosts. The API key goes only to the API. */
export async function fetchVoicePreview(
  cfg: Pick<ElevenLabsConfig, "apiKey" | "baseUrl">,
  voiceId: string,
  fetchImpl: FetchLike,
  signal: AbortSignal,
): Promise<{ audio: Uint8Array; contentType: string } | null> {
  const meta = await fetchImpl(`${cfg.baseUrl ?? DEFAULT_BASE_URL}/v1/voices/${encodeURIComponent(voiceId)}`, { headers: { "xi-api-key": cfg.apiKey }, signal });
  if (!meta.ok) return null;
  const body = (await meta.json().catch(() => null)) as { preview_url?: unknown } | null;
  if (typeof body?.preview_url !== "string") return null;
  let url: URL;
  try {
    url = new URL(body.preview_url);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !PREVIEW_HOST.test(url.hostname)) return null;
  const clip = await fetchImpl(url.href, { signal });
  if (!clip.ok) return null;
  const contentType = (clip.headers.get("content-type") ?? "audio/mpeg").split(";")[0]!.trim();
  if (!contentType.startsWith("audio/")) return null;
  const audio = new Uint8Array(await clip.arrayBuffer());
  if (audio.length === 0 || audio.length > MAX_PREVIEW_BYTES) return null;
  return { audio, contentType };
}
