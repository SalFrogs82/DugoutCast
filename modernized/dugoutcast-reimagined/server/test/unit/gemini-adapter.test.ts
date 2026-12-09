// The Gemini adapters' structured-output contract. Gemini refuses a response schema whose array length limits make
// "too many states for serving" (HTTP 400 INVALID_ARGUMENT, found on gemini-4-hydrogen 2026-12-02 with both the
// script and the observation schema), so the adapters send the schema without maxItems/minItems. The limits still
// hold: parseModelOutput checks every response against the full zod schema.

import type { GoogleGenAI } from "@google/genai";
import { describe, expect, it } from "vitest";
import { createGeminiObserver, createGeminiWriter } from "../../src/ai/gemini/index.ts";
import { buildObserveRequest } from "../../src/ai/prompts/observe.v1.ts";
import type { ScriptRequest } from "../../src/ai/prompts/script.v1.ts";
import { observationJsonSchema, parseModelOutput, scriptJsonSchema, scriptSchema } from "../../src/ai/schemas.ts";
import { SETUP } from "../support/harness.ts";

const CFG = { apiKey: "fake-gemini-key", videoModel: "gemini-4-hydrogen", textModel: "gemini-4-hydrogen", ttsModel: "gemini-3.8-flash-tts" };

const SCRIPT_REQUEST: ScriptRequest = {
  promptVersion: "script.v1",
  instruction: "You write the words for a two-person softball broadcast booth.",
  data: '<game_data>\n{"plays":[]}\n</game_data>',
  responseJsonSchema: scriptJsonSchema,
  halfKey: "1-top",
};

function fakeGenAi() {
  const sent: { config: { responseJsonSchema?: unknown } }[] = [];
  const ai = {
    models: {
      async generateContent(params: { config: { responseJsonSchema?: unknown } }) {
        sent.push(params);
        return { text: '{"lines":[]}', usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } };
      },
    },
    files: {
      async upload() {
        return { name: "files/clip-1" };
      },
      async get() {
        return { state: "ACTIVE", uri: "https://example.test/files/clip-1", mimeType: "video/mp4" };
      },
    },
  } as unknown as GoogleGenAI;
  return { ai, sent };
}

/** Every JSON Schema keyword used anywhere in the schema. */
function keywords(schema: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(schema)) schema.forEach((s) => keywords(s, out));
  else if (schema && typeof schema === "object") {
    for (const [k, v] of Object.entries(schema)) {
      out.add(k);
      keywords(v, out);
    }
  }
  return out;
}

describe("Gemini structured-output schema", () => {
  it("the shared schemas carry array length limits (the reason the adapters must drop them)", () => {
    expect(keywords(scriptJsonSchema).has("maxItems")).toBe(true);
    expect(keywords(observationJsonSchema).has("maxItems")).toBe(true);
  });

  it("the script writer sends the script schema without array length limits, keeping its shape", async () => {
    const { ai, sent } = fakeGenAi();
    await createGeminiWriter(CFG, ai).writeHalfInning({ request: SCRIPT_REQUEST, signal: AbortSignal.timeout(5_000) });
    const schema = sent[0]!.config.responseJsonSchema;
    const used = keywords(schema);
    expect(used.has("maxItems")).toBe(false);
    expect(used.has("minItems")).toBe(false);
    expect(used.has("enum")).toBe(true);
    expect(used.has("required")).toBe(true);
  });

  it("the video observer sends the observation schema without array length limits", async () => {
    const { ai, sent } = fakeGenAi();
    const request = buildObserveRequest({ setup: SETUP, window: { idx: 0, startSec: 0, endSec: 60 }, fps: 1, mediaResolution: "low" });
    await createGeminiObserver(CFG, ai).observeWindow({ request, clipPath: "unused.mp4", mimeType: "video/mp4", signal: AbortSignal.timeout(5_000) });
    const used = keywords(sent[0]!.config.responseJsonSchema);
    expect(used.has("maxItems")).toBe(false);
    expect(used.has("minItems")).toBe(false);
    expect(used.has("required")).toBe(true);
  });

  it("does not change the shared schema other providers and the validator use", async () => {
    const before = JSON.stringify(scriptJsonSchema);
    const { ai } = fakeGenAi();
    await createGeminiWriter(CFG, ai).writeHalfInning({ request: SCRIPT_REQUEST, signal: AbortSignal.timeout(5_000) });
    expect(JSON.stringify(scriptJsonSchema)).toBe(before);
  });

  it("the limits are still enforced on what comes back", () => {
    const line = { speaker: "play_by_play", play_id: "p1", text: "Ball one.", energy: 0.5 };
    expect(parseModelOutput(scriptSchema, { lines: Array.from({ length: 301 }, () => line) }).ok).toBe(false);
  });
});
