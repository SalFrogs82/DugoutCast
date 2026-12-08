// The ElevenLabs voice adapter (RB-056) against a fake fetch: the request it sends, the PCM it returns, what the
// ledger is told, how provider errors become ModelHttpError, and the voice preview used by the setup screen.

import { describe, expect, it } from "vitest";
import { createElevenLabsVoice, fetchVoicePreview, voiceSettings } from "../../src/ai/elevenlabs/index.ts";
import { ModelHttpError } from "../../src/ai/ports.ts";
import { buildVoiceRequest } from "../../src/ai/prompts/voice.v1.ts";
import { classify } from "../../src/ai/retry.ts";
import { costUsd } from "../../src/domain/cost.ts";
import { STYLES } from "../../src/domain/styles.ts";

const CFG = { apiKey: "fake-elevenlabs-key", model: "eleven_multilingual_v2" };

interface Sent {
  url: string;
  init: RequestInit | undefined;
}

function fakeFetch(respond: (url: string) => Response) {
  const sent: Sent[] = [];
  const fetchImpl = async (url: string, init?: RequestInit) => {
    sent.push({ url, init });
    return respond(url);
  };
  return { fetchImpl, sent };
}

const pcm = (samples: number) => new Uint8Array(samples * 2).fill(1);
const request = (energy: number) =>
  buildVoiceRequest({ text: "Swing and a miss, strike three!", speaker: "play_by_play", energy, style: STYLES.national_tv, voiceName: "AbCdEf0123456789" });

describe("ElevenLabs voice", () => {
  it("asks for raw 24 kHz PCM in the picked voice, with the model and settings from the line's intensity", async () => {
    const { fetchImpl, sent } = fakeFetch(() => new Response(pcm(24_000), { status: 200, headers: { "content-type": "audio/pcm" } }));
    const voice = createElevenLabsVoice(CFG, fetchImpl);
    const call = await voice.synthesize({ request: request(1), signal: AbortSignal.timeout(5_000) });

    expect(sent).toHaveLength(1);
    const url = new URL(sent[0]!.url);
    expect(url.origin + url.pathname).toBe("https://api.elevenlabs.io/v1/text-to-speech/AbCdEf0123456789");
    expect(url.searchParams.get("output_format")).toBe("pcm_24000");
    expect(sent[0]!.init?.method).toBe("POST");
    expect((sent[0]!.init?.headers as Record<string, string>)["xi-api-key"]).toBe("fake-elevenlabs-key");
    const body = JSON.parse(String(sent[0]!.init?.body));
    expect(body).toEqual({ text: "Swing and a miss, strike three!", model_id: "eleven_multilingual_v2", voice_settings: voiceSettings(request(1).intensity) });

    expect(call.model).toBe("eleven_multilingual_v2");
    expect(call.output.mimeType).toBe("audio/L16;codec=pcm;rate=24000");
    expect(call.output.audio.length).toBe(48_000);
    expect(call.usage).toMatchObject({ tokensIn: 0, tokensOut: 0, charsIn: 31, audioSec: 1 });
  });

  it("big moments get a less stable, more expressive delivery than calm ones", () => {
    const calm = voiceSettings(0.1);
    const big = voiceSettings(1);
    expect(big.stability).toBeLessThan(calm.stability);
    expect(big.style).toBeGreaterThan(calm.style);
    for (const s of [calm, big]) {
      expect(s.stability).toBeGreaterThanOrEqual(0);
      expect(s.stability).toBeLessThanOrEqual(1);
    }
  });

  it("is priced per character: 31 characters at $0.08 per 1,000", () => {
    expect(costUsd("eleven_multilingual_v2", { tokensIn: 0, tokensOut: 0, charsIn: 31 }, { eleven_multilingual_v2: { inPerMTok: 0, outPerMTok: 0, inPerKChar: 0.08 } })).toBe(0.00248);
  });

  it("maps provider failures: used-up quota pauses the game, busy retries after Retry-After, a bad key fails fast", async () => {
    const cases: [Response, (e: ModelHttpError) => void][] = [
      [
        Response.json({ detail: { status: "quota_exceeded", message: "This request exceeds your quota." } }, { status: 401 }),
        (e) => expect(classify(e)).toEqual({ retry: false, dailyQuota: true }),
      ],
      [
        Response.json({ detail: { status: "too_many_concurrent_requests" } }, { status: 429, headers: { "retry-after": "7" } }),
        (e) => expect(classify(e)).toEqual({ retry: true, retryAfterMs: 7000 }),
      ],
      [Response.json({ detail: { status: "invalid_api_key" } }, { status: 401 }), (e) => expect(classify(e)).toEqual({ retry: false, dailyQuota: false })],
      [new Response("upstream", { status: 503 }), (e) => expect(classify(e)).toEqual({ retry: true, retryAfterMs: null })],
    ];
    for (const [res, check] of cases) {
      const { fetchImpl } = fakeFetch(() => res);
      const err = await createElevenLabsVoice(CFG, fetchImpl)
        .synthesize({ request: request(0.5), signal: AbortSignal.timeout(5_000) })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ModelHttpError);
      expect(String((err as Error).message)).not.toContain("fake-elevenlabs-key");
      check(err as ModelHttpError);
    }
  });

  it("refuses audio that is not 16-bit PCM instead of passing it on mislabelled", async () => {
    for (const res of [new Response(new Uint8Array([1, 2, 3]), { status: 200 }), new Response(pcm(100), { status: 200, headers: { "content-type": "audio/mpeg" } })]) {
      const { fetchImpl } = fakeFetch(() => res);
      const err = await createElevenLabsVoice(CFG, fetchImpl)
        .synthesize({ request: request(0.5), signal: AbortSignal.timeout(5_000) })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ModelHttpError);
      expect((err as ModelHttpError).status).toBe(502);
    }
  });

  it("fetches a voice's preview clip from the preview_url ElevenLabs gives, without sending the key there", async () => {
    const { fetchImpl, sent } = fakeFetch((url) =>
      url.startsWith("https://api.elevenlabs.io/")
        ? Response.json({ voice_id: "AbCdEf0123456789", name: "Softball man", preview_url: "https://storage.googleapis.com/eleven-public-prod/x/preview.mp3" })
        : new Response(new Uint8Array([9, 9, 9]), { status: 200, headers: { "content-type": "audio/mpeg" } }),
    );
    const clip = await fetchVoicePreview(CFG, "AbCdEf0123456789", fetchImpl, AbortSignal.timeout(5_000));
    expect(clip).toEqual({ audio: new Uint8Array([9, 9, 9]), contentType: "audio/mpeg" });
    expect(sent.map((s) => s.url)).toEqual(["https://api.elevenlabs.io/v1/voices/AbCdEf0123456789", "https://storage.googleapis.com/eleven-public-prod/x/preview.mp3"]);
    expect(sent[1]!.init?.headers).toBeUndefined();
  });

  it("gives no preview when ElevenLabs has none or points somewhere unexpected", async () => {
    for (const preview_url of [null, "http://storage.googleapis.com/x.mp3", "https://evil.example.com/x.mp3"]) {
      const { fetchImpl, sent } = fakeFetch(() => Response.json({ preview_url }));
      expect(await fetchVoicePreview(CFG, "AbCdEf0123456789", fetchImpl, AbortSignal.timeout(5_000))).toBeNull();
      expect(sent).toHaveLength(1);
    }
  });
});
