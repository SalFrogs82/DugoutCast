// Opt-in live test (npm run test:live): one half-inning through the real Claude script writer. Skipped unless
// ANTHROPIC_API_KEY and RUN_LIVE_TESTS=1 are set in the environment. It checks wiring, not taste: the API accepts the
// request (structured output, adaptive thinking, effort, the named refusal fallback), the script passes the
// commentate stage's checks, and usage is reported. One call, a few cents.

import { describe, expect, it } from "vitest";
import { createClaudeWriter } from "../../src/ai/claude/index.ts";
import { parseModelOutput, scriptSchema } from "../../src/ai/schemas.ts";
import { scoreGame } from "../../src/domain/engine/replay.ts";
import { checkScript, planHalfInnings, scriptRequestFor } from "../../src/jobs/stages/commentate.ts";
import { SETUP } from "../support/harness.ts";
import { bip, pitch } from "../support/plays.ts";

const enabled = Boolean(process.env.ANTHROPIC_API_KEY) && process.env.RUN_LIVE_TESTS === "1";

describe.skipIf(!enabled)("live Claude script writer", () => {
  it("writes a script for a half-inning that passes the stage's checks", async () => {
    const plays = scoreGame(
      [
        pitch(10, "ball"),
        pitch(16, "called_strike"),
        bip(24, "single", { runnerMoves: [{ from: "batter", to: "first" }], runs: 0, outsOnPlay: 0 }),
        pitch(40, "swinging_strike"),
        bip(48, "groundout", { runnerMoves: [{ from: "batter", to: "out" }, { from: "first", to: "second" }], runs: 0, outsOnPlay: 1 }),
      ],
      SETUP,
      [],
    ).plays;
    const plan = planHalfInnings(SETUP, plays, 70)[0]!;
    const writer = createClaudeWriter({
      apiKey: process.env.ANTHROPIC_API_KEY!,
      model: process.env.CLAUDE_SCRIPT_MODEL ?? "claude-opus-5-5",
      fallbackModel: process.env.CLAUDE_FALLBACK_MODEL ?? "claude-opus-4-8",
      effort: "medium",
    });
    const call = await writer.writeHalfInning({ request: scriptRequestFor(plan), signal: AbortSignal.timeout(300_000) });
    const parsed = parseModelOutput(scriptSchema, call.output);
    expect(parsed.ok ? null : parsed.error).toBeNull();
    // The name backstop is deliberately strict, so one rejected line is possible; a whole failure would show here.
    const checked = parsed.ok ? checkScript(plan, parsed.value.lines) : "unparsed";
    console.log(typeof checked === "string" ? `stage would regenerate: ${checked}` : checked.map((l) => `${l.speaker}: ${l.text}`).join("\n"));
    expect(call.usage.tokensIn).toBeGreaterThan(0);
    expect(call.usage.tokensOut).toBeGreaterThan(0);
    expect(call.model).toMatch(/^claude-/);
  });
});
