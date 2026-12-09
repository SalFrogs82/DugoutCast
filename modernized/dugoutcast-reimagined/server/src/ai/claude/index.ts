// Claude script writer on @anthropic-ai/sdk 1.16.0 (SCRIPT_PROVIDER=claude). Only the booth script moves: Gemini still
// watches the film and voices the lines. The request is script.v1 unchanged (instruction as the system prompt, the
// data block as the user turn), so the two writers can be compared on the same game (scripts/compare-writers.ts).
//
// - Structured output: the script schema as output_config.format. Constraints the API does not accept (lengths,
//   ranges) are moved into descriptions by the SDK helper; the stage still validates every field (ai/schemas.ts).
// - Adaptive thinking with an explicit effort (CLAUDE_EFFORT, default medium).
// - Refusals: a server-side fallback to a named model (CLAUDE_FALLBACK_MODEL), so a false positive is not an outage.
//   The ledger records the model that actually served, so the fallback model needs a price too (config.ts).
// - SDK retries are off: the guard owns retries, timeouts and the ledger row for every attempt (ai/guard.ts).
// Prompt bodies and roster names are never logged.

import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { ModelCall, ScriptWriter } from "../ports.ts";
import { ModelHttpError } from "../ports.ts";
import { parseRetryAfter } from "../retry.ts";
import { scriptSchema } from "../schemas.ts";

export type ClaudeEffort = "low" | "medium" | "high" | "xhigh" | "max";

export interface ClaudeConfig {
  apiKey: string;
  model: string;
  fallbackModel: string;
  effort: ClaudeEffort;
}

/** The part of the SDK client the writer uses (tests pass a fake). */
export interface ClaudeMessagesClient {
  beta: {
    messages: {
      create(params: Anthropic.Beta.MessageCreateParamsNonStreaming, options?: Anthropic.RequestOptions): PromiseLike<Anthropic.Beta.BetaMessage>;
    };
  };
}

const FALLBACK_BETA = "server-side-fallback-2026-07-01";
/** Room for adaptive thinking plus a long half-inning; non-streaming stays well inside the SDK's HTTP timeout. */
const MAX_TOKENS = 16_000;
const SCRIPT_FORMAT: Anthropic.Beta.BetaJSONOutputFormat = { type: "json_schema", schema: zodOutputFormat(scriptSchema).schema };

export function createAnthropicClient(apiKey: string): Anthropic {
  return new Anthropic({ apiKey, maxRetries: 0 });
}

/** Normalises SDK errors so retry.ts can classify them without knowing the SDK; the provider's text is dropped. */
export function toModelHttpError(e: unknown): unknown {
  if (e instanceof Anthropic.APIUserAbortError) return e;
  if (e instanceof Anthropic.APIConnectionError) return new ModelHttpError("Claude API connection failed", 503);
  if (e instanceof Anthropic.APIError && typeof e.status === "number") {
    return new ModelHttpError(`Claude API error ${e.status}`, e.status, { retryAfterSec: parseRetryAfter(e.headers?.get("retry-after")) });
  }
  return e;
}

export function createClaudeWriter(cfg: ClaudeConfig, client: ClaudeMessagesClient = createAnthropicClient(cfg.apiKey)): ScriptWriter {
  return {
    model: cfg.model,
    async writeHalfInning({ request, signal }): Promise<ModelCall<unknown>> {
      try {
        const response = await client.beta.messages.create(
          {
            model: cfg.model,
            max_tokens: MAX_TOKENS,
            betas: [FALLBACK_BETA],
            fallbacks: [{ model: cfg.fallbackModel }],
            thinking: { type: "adaptive" },
            output_config: { effort: cfg.effort, format: SCRIPT_FORMAT },
            system: request.instruction,
            messages: [{ role: "user", content: request.data }],
          },
          { signal },
        );
        // A refusal or a cut-off answer is still a billed call: return it as is and let the stage's validation
        // reject it within the half-inning's attempt budget (never patch or invent lines).
        const output = response.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
        const u = response.usage;
        return {
          output,
          model: response.model,
          usage: { tokensIn: u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0), tokensOut: u.output_tokens },
        };
      } catch (e) {
        throw toModelHttpError(e);
      }
    },
  };
}
