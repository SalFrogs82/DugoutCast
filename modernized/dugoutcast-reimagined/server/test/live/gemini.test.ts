// Opt-in live test (npm run test:live): one generated 60-second fixture through the real Gemini adapters. Skipped
// unless GEMINI_API_KEY and RUN_LIVE_TESTS=1 are set in the environment. It checks wiring, not accuracy: the
// observation validates against the schema, the provider file is deleted, and usage is reported.

import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createGeminiObserver } from "../../src/ai/gemini/index.ts";
import { buildObserveRequest } from "../../src/ai/prompts/observe.v1.ts";
import { observationSchema, parseModelOutput } from "../../src/ai/schemas.ts";
import { cutWindowClip } from "../../src/media/clip.ts";
import { tempDir } from "../support/env.ts";
import { makeFilm } from "../support/films.ts";
import { SETUP } from "../support/harness.ts";

const enabled = Boolean(process.env.GEMINI_API_KEY) && process.env.RUN_LIVE_TESTS === "1";

describe.skipIf(!enabled)("live Gemini adapters", () => {
  it("observes a 60-second window and returns schema-valid output", async () => {
    const dir = tempDir("dc-live-");
    const film = await makeFilm(dir, "film.mp4", { durationSec: 60 });
    const clip = join(dir, "w0.mp4");
    await cutWindowClip(film, clip, { startSec: 0, endSec: 60 });
    const model = process.env.GEMINI_VIDEO_MODEL ?? "gemini-4-hydrogen";
    const observer = createGeminiObserver({ apiKey: process.env.GEMINI_API_KEY!, videoModel: model, textModel: model, ttsModel: model });
    const request = buildObserveRequest({ setup: SETUP, window: { idx: 0, startSec: 0, endSec: 60 }, fps: 1, mediaResolution: "low" });
    let fileId: string | null = null;
    const call = await observer.observeWindow({ request, clipPath: clip, mimeType: "video/mp4", signal: AbortSignal.timeout(300_000), onProviderFile: async (id) => void (fileId = id) });
    expect(fileId).not.toBeNull();
    await observer.deleteFile(fileId!);
    await observer.deleteFile(fileId!); // already gone: must be a no-op
    expect(parseModelOutput(observationSchema, call.output).ok).toBe(true);
    expect(call.usage.tokensIn).toBeGreaterThan(0);
  });
});
