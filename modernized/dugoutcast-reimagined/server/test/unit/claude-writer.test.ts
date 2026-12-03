// The Claude script writer (SCRIPT_PROVIDER=claude): Gemini keeps watching the film and voicing the lines, Claude
// writes the booth script, so the same game's commentary can be compared before choosing (ai/claude, wiring.ts).

import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { createAnthropicClient, createClaudeWriter, type ClaudeMessagesClient } from "../../src/ai/claude/index.ts";
import { ModelHttpError } from "../../src/ai/ports.ts";
import type { ScriptRequest } from "../../src/ai/prompts/script.v1.ts";
import { classify } from "../../src/ai/retry.ts";
import { scriptJsonSchema } from "../../src/ai/schemas.ts";
import { ConfigError, loadConfig } from "../../src/config.ts";
import { createAi } from "../../src/wiring.ts";
import { testEnv } from "../support/env.ts";

const REQUEST: ScriptRequest = {
  promptVersion: "script.v1",
  instruction: "You write the words for a two-person softball broadcast booth.",
  data: '<game_data>\n{"plays":[]}\n</game_data>',
  responseJsonSchema: scriptJsonSchema,
  halfKey: "1-top",
};

const CFG = { apiKey: "fake-anthropic-key", model: "claude-opus-5-5", fallbackModel: "claude-opus-4-8", effort: "medium" as const };

function message(over: Partial<Anthropic.Beta.BetaMessage> = {}): Anthropic.Beta.BetaMessage {
  return {
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    stop_reason: "end_turn",
    stop_sequence: null,
    content: [
      { type: "thinking", thinking: "", signature: "sig" },
      { type: "text", text: '{"lines":[]}', citations: null },
    ],
    usage: { input_tokens: 1200, output_tokens: 900, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    ...over,
  } as Anthropic.Beta.BetaMessage;
}

function fakeClient(respond: () => Promise<Anthropic.Beta.BetaMessage>) {
  const calls: { params: Record<string, unknown>; options: { signal?: AbortSignal } | undefined }[] = [];
  const client = {
    beta: {
      messages: {
        async create(params: Record<string, unknown>, options?: { signal?: AbortSignal }) {
          calls.push({ params, options });
          return respond();
        },
      },
    },
  } as unknown as ClaudeMessagesClient;
  return { client, calls };
}

describe("Claude script writer", () => {
  it("sends script.v1's instruction as the system prompt and the data block as the user turn, asking for the script schema with adaptive thinking, the configured effort and a named refusal fallback", async () => {
    const { client, calls } = fakeClient(async () => message());
    const writer = createClaudeWriter(CFG, client);
    const signal = new AbortController().signal;
    await writer.writeHalfInning({ request: REQUEST, signal });

    expect(writer.model).toBe("claude-opus-5-5");
    expect(calls).toHaveLength(1);
    const { params, options } = calls[0]!;
    expect(params).toMatchObject({
      model: "claude-opus-5-5",
      system: REQUEST.instruction,
      messages: [{ role: "user", content: REQUEST.data }],
      thinking: { type: "adaptive" },
      output_config: { effort: "medium", format: { type: "json_schema" } },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: [{ model: "claude-opus-4-8" }],
    });
    expect(params.max_tokens).toBeGreaterThanOrEqual(16_000);
    expect(params).not.toHaveProperty("temperature");
    const schema = JSON.stringify((params.output_config as { format: { schema: unknown } }).format.schema);
    expect(schema).toContain('"lines"');
    expect(schema).toContain('"play_by_play"');
    // Constraints the API does not accept are moved into descriptions; the stage still enforces them (ai/schemas.ts).
    expect(schema).not.toMatch(/"(minLength|maxLength|minimum|maximum|maxItems)":/);
    expect(options?.signal).toBe(signal);
  });

  it("returns the raw text for the stage to validate, the model that actually served (a fallback included) and every billed input token", async () => {
    const { client } = fakeClient(async () =>
      message({
        model: "claude-opus-4-8",
        usage: { input_tokens: 1200, output_tokens: 900, cache_creation_input_tokens: 50, cache_read_input_tokens: 100 } as Anthropic.Beta.BetaUsage,
      }),
    );
    const call = await createClaudeWriter(CFG, client).writeHalfInning({ request: REQUEST, signal: new AbortController().signal });
    expect(call).toEqual({ output: '{"lines":[]}', model: "claude-opus-4-8", usage: { tokensIn: 1350, tokensOut: 900 } });
  });

  it("a refusal comes back as an ordinary billed call whose output the stage rejects, never as made-up lines", async () => {
    const { client } = fakeClient(async () => message({ stop_reason: "refusal", content: [{ type: "text", text: "I can't help with that.", citations: null }] }));
    const call = await createClaudeWriter(CFG, client).writeHalfInning({ request: REQUEST, signal: new AbortController().signal });
    expect(call.output).toBe("I can't help with that.");
    expect(call.usage.tokensOut).toBe(900);
  });

  it("normalises API errors so the guard retries 429, 5xx, 529 and dropped connections, gives up on other 4xx, and lets an abort through", async () => {
    const run = async (e: unknown) => {
      const { client } = fakeClient(async () => {
        throw e;
      });
      return createClaudeWriter(CFG, client).writeHalfInning({ request: REQUEST, signal: new AbortController().signal }).catch((err: unknown) => err);
    };
    const apiError = (status: number, headers: Record<string, string> = {}) =>
      Anthropic.APIError.generate(status, { type: "error", error: { type: "api_error", message: "provider text" } }, "provider text", new Headers(headers));

    const limited = await run(apiError(429, { "retry-after": "7" }));
    expect(limited).toBeInstanceOf(ModelHttpError);
    expect(limited).toMatchObject({ status: 429, retryAfterSec: 7, dailyQuota: false });
    expect(classify(limited)).toEqual({ retry: true, retryAfterMs: 7000 });
    expect(classify(await run(apiError(529)))).toMatchObject({ retry: true });
    expect(classify(await run(apiError(500)))).toMatchObject({ retry: true });
    expect(classify(await run(new Anthropic.APIConnectionError({ message: "socket hang up" })))).toMatchObject({ retry: true });
    expect(classify(await run(apiError(400)))).toEqual({ retry: false, dailyQuota: false });
    expect(((await run(apiError(400))) as Error).message).not.toContain("provider text");
    const abort = new Anthropic.APIUserAbortError();
    expect(await run(abort)).toBe(abort);
  });

  it("the real client has the SDK's own retries off, so the guard is the one retry and ledger policy", () => {
    expect(createAnthropicClient("fake-anthropic-key").maxRetries).toBe(0);
  });
});

describe("SCRIPT_PROVIDER setting", () => {
  const priced = { inPerMTok: 1, outPerMTok: 1 };
  const prices = { "video-m": priced, "text-m": priced, "tts-m": priced, "claude-opus-5-5": priced, "claude-opus-4-8": priced };
  const gemini = (extra: Record<string, string | undefined> = {}, table: Record<string, unknown> = prices) =>
    testEnv({
      AI_PROVIDER: "gemini",
      GEMINI_API_KEY: "fake-gemini-key",
      GEMINI_VIDEO_MODEL: "video-m",
      GEMINI_TEXT_MODEL: "text-m",
      GEMINI_TTS_MODEL: "tts-m",
      AI_PRICES_JSON: JSON.stringify(table),
      ...extra,
    });

  it("defaults to Gemini writing the script", () => {
    const config = loadConfig(gemini(), "worker");
    expect(config.ai.scriptProvider).toBe("gemini");
    const ai = createAi(config);
    expect([ai.observer.model, ai.writer.model, ai.voice.model]).toEqual(["video-m", "text-m", "tts-m"]);
  });

  it("claude: Claude writes the script while Gemini still watches the film and voices the lines", () => {
    const config = loadConfig(gemini({ SCRIPT_PROVIDER: "claude", ANTHROPIC_API_KEY: "fake-anthropic-key" }), "worker");
    expect(config.ai.claude).toEqual({ apiKey: "fake-anthropic-key", model: "claude-opus-5-5", fallbackModel: "claude-opus-4-8", effort: "medium" });
    const ai = createAi(config);
    expect([ai.observer.model, ai.writer.model, ai.voice.model]).toEqual(["video-m", "claude-opus-5-5", "tts-m"]);
  });

  it("claude without ANTHROPIC_API_KEY: the worker refuses to start naming it, and the api reports AI unconfigured", () => {
    const env = gemini({ SCRIPT_PROVIDER: "claude", ANTHROPIC_API_KEY: undefined });
    expect(() => loadConfig(env, "worker")).toThrow(ConfigError);
    try {
      loadConfig(env, "worker");
    } catch (e) {
      expect((e as ConfigError).variables).toEqual(["ANTHROPIC_API_KEY"]);
    }
    expect(loadConfig(env, "api").ai.configured).toBe(false);
  });

  it("claude needs prices for the Claude model and its fallback, not for GEMINI_TEXT_MODEL", () => {
    const { "claude-opus-4-8": _fallback, ...noFallback } = prices;
    const env = gemini({ SCRIPT_PROVIDER: "claude", ANTHROPIC_API_KEY: "fake-anthropic-key" }, noFallback);
    expect(() => loadConfig(env, "worker")).toThrow(/claude-opus-4-8/);
    const { "text-m": _text, ...noText } = prices;
    expect(() => loadConfig(gemini({ SCRIPT_PROVIDER: "claude", ANTHROPIC_API_KEY: "fake-anthropic-key" }, noText), "worker")).not.toThrow();
  });

  it("CLAUDE_SCRIPT_MODEL, CLAUDE_FALLBACK_MODEL and CLAUDE_EFFORT are settings, and an unknown effort is refused", () => {
    const table = { ...prices, "claude-sonnet-5-5": priced, "claude-sonnet-5": priced };
    const config = loadConfig(
      gemini({ SCRIPT_PROVIDER: "claude", ANTHROPIC_API_KEY: "fake-anthropic-key", CLAUDE_SCRIPT_MODEL: "claude-sonnet-5-5", CLAUDE_FALLBACK_MODEL: "claude-sonnet-5", CLAUDE_EFFORT: "high" }, table),
      "worker",
    );
    expect(config.ai.claude).toMatchObject({ model: "claude-sonnet-5-5", fallbackModel: "claude-sonnet-5", effort: "high" });
    expect(() => loadConfig(gemini({ CLAUDE_EFFORT: "extreme" }), "worker")).toThrow(ConfigError);
  });

  it("AI_PROVIDER=fake keeps every port fake, whatever SCRIPT_PROVIDER says", () => {
    const ai = createAi(loadConfig(testEnv({ SCRIPT_PROVIDER: "claude" }), "worker"));
    expect([ai.observer.model, ai.writer.model, ai.voice.model]).toEqual(["fake", "fake", "fake"]);
  });
});
