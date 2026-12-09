// Gemini adapters on @google/genai 3.7.0 (paid-tier project only: the films show minors). Model IDs are config
// (NFR-12). Errors are normalised to ModelHttpError so retry.ts never sees SDK types. Prompt bodies and roster
// names are never logged.

import { ApiError, GoogleGenAI, MediaResolution, FileState } from "@google/genai";
import type { AiPorts, ModelCall, ObserveInput, ScriptWriter, SynthesizedAudio, Voice, VideoObserver } from "../ports.ts";
import { ModelHttpError } from "../ports.ts";

export interface GeminiConfig {
  apiKey: string;
  videoModel: string;
  textModel: string;
  ttsModel: string;
}

const RESOLUTION: Record<"low" | "medium" | "high", MediaResolution> = {
  low: MediaResolution.MEDIA_RESOLUTION_LOW,
  medium: MediaResolution.MEDIA_RESOLUTION_MEDIUM,
  high: MediaResolution.MEDIA_RESOLUTION_HIGH,
};

export function toModelHttpError(e: unknown): unknown {
  if (e instanceof ApiError) {
    const daily = e.status === 429 && /per ?day|PerDay|daily/i.test(e.message);
    return new ModelHttpError(`Gemini API error ${e.status}`, e.status, { dailyQuota: daily });
  }
  return e;
}

/**
 * The response schema as Gemini will serve it. Gemini rejects a schema whose array length limits produce "too many
 * states for serving" (HTTP 400; seen on gemini-4-hydrogen with both shared schemas, 2026-12-02), so maxItems and
 * minItems are dropped here, for Gemini only. The limits still hold: parseModelOutput checks every response against
 * the full zod schema. Returns a copy; the shared schema is left as it is.
 */
export function geminiResponseSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(geminiResponseSchema);
  if (schema && typeof schema === "object") {
    return Object.fromEntries(
      Object.entries(schema)
        .filter(([k]) => k !== "maxItems" && k !== "minItems")
        .map(([k, v]) => [k, geminiResponseSchema(v)]),
    );
  }
  return schema;
}

function usageOf(r: { usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number } | undefined }) {
  return { tokensIn: r.usageMetadata?.promptTokenCount ?? 0, tokensOut: r.usageMetadata?.candidatesTokenCount ?? 0 };
}

async function waitForActive(ai: GoogleGenAI, name: string, signal: AbortSignal): Promise<{ uri: string; mimeType: string }> {
  for (let i = 0; i < 600; i++) {
    if (signal.aborted) throw signal.reason;
    const f = await ai.files.get({ name, config: { abortSignal: signal } });
    if (f.state === FileState.ACTIVE && f.uri) return { uri: f.uri, mimeType: f.mimeType ?? "video/mp4" };
    if (f.state === FileState.FAILED) throw new ModelHttpError("Gemini could not process the uploaded clip", 422);
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new ModelHttpError("Gemini file processing timed out", 504);
}

export function createGeminiObserver(cfg: GeminiConfig, ai = new GoogleGenAI({ apiKey: cfg.apiKey })): VideoObserver {
  return {
    model: cfg.videoModel,
    async observeWindow(input: ObserveInput): Promise<ModelCall<unknown>> {
      try {
        const file = await ai.files.upload({ file: input.clipPath, config: { mimeType: input.mimeType, abortSignal: input.signal } });
        if (!file.name) throw new ModelHttpError("Gemini upload returned no file name", 502);
        await input.onProviderFile?.(file.name);
        const active = await waitForActive(ai, file.name, input.signal);
        const { request } = input;
        const response = await ai.models.generateContent({
          model: cfg.videoModel,
          contents: [
            {
              role: "user",
              parts: [
                { fileData: { fileUri: active.uri, mimeType: active.mimeType }, videoMetadata: { fps: request.clip.fps } },
                { text: request.instruction },
                { text: request.data },
              ],
            },
          ],
          config: {
            responseMimeType: "application/json",
            responseJsonSchema: geminiResponseSchema(request.responseJsonSchema),
            mediaResolution: RESOLUTION[request.clip.mediaResolution],
            temperature: 0.2,
            abortSignal: input.signal,
          },
        });
        return { output: response.text ?? "", model: cfg.videoModel, usage: usageOf(response) };
      } catch (e) {
        throw toModelHttpError(e);
      }
    },
    async deleteFile(providerFileId: string): Promise<void> {
      try {
        await ai.files.delete({ name: providerFileId });
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return;
        throw toModelHttpError(e);
      }
    },
  };
}

export function createGeminiWriter(cfg: GeminiConfig, ai = new GoogleGenAI({ apiKey: cfg.apiKey })): ScriptWriter {
  return {
    model: cfg.textModel,
    async writeHalfInning({ request, signal }) {
      try {
        const response = await ai.models.generateContent({
          model: cfg.textModel,
          contents: [{ role: "user", parts: [{ text: request.instruction }, { text: request.data }] }],
          config: {
            responseMimeType: "application/json",
            responseJsonSchema: geminiResponseSchema(request.responseJsonSchema),
            temperature: 0.8,
            abortSignal: signal,
          },
        });
        return { output: response.text ?? "", model: cfg.textModel, usage: usageOf(response) };
      } catch (e) {
        throw toModelHttpError(e);
      }
    },
  };
}

export function createGeminiVoice(cfg: GeminiConfig, ai = new GoogleGenAI({ apiKey: cfg.apiKey })): Voice {
  return {
    model: cfg.ttsModel,
    async synthesize({ request, signal }): Promise<ModelCall<SynthesizedAudio>> {
      try {
        const response = await ai.models.generateContent({
          model: cfg.ttsModel,
          contents: [{ role: "user", parts: [{ text: `${request.direction}:\n${request.text}` }] }],
          config: {
            responseModalities: ["AUDIO"],
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: request.voiceName } } },
            abortSignal: signal,
          },
        });
        const part = response.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
        if (!part?.inlineData?.data) throw new ModelHttpError("Gemini returned no audio", 502);
        const audio = Uint8Array.from(Buffer.from(part.inlineData.data, "base64"));
        const mimeType = part.inlineData.mimeType ?? "";
        return { output: { audio, mimeType }, model: cfg.ttsModel, usage: usageOf(response) };
      } catch (e) {
        throw toModelHttpError(e);
      }
    },
  };
}

export function createGeminiAi(cfg: GeminiConfig): AiPorts {
  const ai = new GoogleGenAI({ apiKey: cfg.apiKey });
  return { observer: createGeminiObserver(cfg, ai), writer: createGeminiWriter(cfg, ai), voice: createGeminiVoice(cfg, ai) };
}
