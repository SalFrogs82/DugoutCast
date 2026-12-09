// Side-by-side script comparison (scripts/compare-writers.ts): the same game's half-innings go to each writer with
// the identical script.v1 request, each script goes through the stage's own checks, and the report shows the filled
// lines next to each other with what each writer cost.

import { describe, expect, it } from "vitest";
import { createFakeWriter } from "../../src/ai/fake/index.ts";
import type { ScriptWriter } from "../../src/ai/ports.ts";
import { scoreGame } from "../../src/domain/engine/replay.ts";
import { compareWriters, comparisonMarkdown } from "../../src/jobs/compare-writers.ts";
import { SETUP } from "../support/harness.ts";
import { pitch } from "../support/plays.ts";

// Three strikeouts in the top of the 1st, three more in the bottom: nine pitches a half-inning.
const strikeout = (t0: number) => [pitch(t0, "called_strike"), pitch(t0 + 5, "swinging_strike"), pitch(t0 + 10, "called_strike")];
const PLAYS = scoreGame([10, 30, 50, 70, 90, 110].flatMap(strikeout), SETUP, []).plays;
const PRICES = { "rival-model": { inPerMTok: 2, outPerMTok: 10 } };

/** A second writer that writes the same valid lines as the fake, reports its own model and usage. */
function rival(): ScriptWriter & { calls: unknown[] } {
  const base = createFakeWriter();
  return {
    model: "rival-model",
    calls: base.calls,
    async writeHalfInning(input) {
      const r = await base.writeHalfInning(input);
      return { ...r, model: "rival-model", usage: { tokensIn: 1_000_000, tokensOut: 100_000 } };
    },
  };
}

describe("compare writers", () => {
  it("gives every writer the identical request per half-inning and shows each script's filled lines side by side", async () => {
    const a = createFakeWriter();
    const b = rival();
    const report = await compareWriters({ setup: SETUP, plays: PLAYS, filmEndSec: 140, prices: PRICES, writers: [{ label: "Gemini", writer: a }, { label: "Claude", writer: b }] });

    expect(report.halves.map((h) => h.title)).toEqual(["top of the 1st", "bottom of the 1st"]);
    expect(a.calls).toHaveLength(2);
    expect(b.calls).toEqual(a.calls);
    for (const half of report.halves) {
      expect(half.results.map((r) => [r.label, r.model, r.ok])).toEqual([
        ["Gemini", "fake", true],
        ["Claude", "rival-model", true],
      ]);
      expect(half.results[0]!.lines.length).toBe(9);
      expect(half.results[0]!.lines.every((l) => !l.text.includes("{"))).toBe(true);
    }
    expect(report.totals).toEqual([
      expect.objectContaining({ label: "Gemini", halves: 2, usable: 2, costUsd: 0 }),
      expect.objectContaining({ label: "Claude", halves: 2, usable: 2, tokensIn: 2_000_000, tokensOut: 200_000, costUsd: 6 }),
    ]);

    const md = comparisonMarkdown(report);
    expect(md).toContain("| Play | Gemini | Claude |");
    expect(md).toContain("## Top of the 1st");
    expect(md).toContain("$6.00");
  });

  it("a script the stage would reject is shown as unusable with the reason, and a failed call does not stop the comparison", async () => {
    const broken = createFakeWriter({ output: () => ({ not: "a script" }) });
    const down: ScriptWriter = {
      model: "down-model",
      async writeHalfInning() {
        throw Object.assign(new Error("boom"), { name: "ModelHttpError", status: 503 });
      },
    };
    const report = await compareWriters({
      setup: SETUP,
      plays: PLAYS,
      filmEndSec: 140,
      prices: {},
      writers: [{ label: "Good", writer: createFakeWriter() }, { label: "Broken", writer: broken }, { label: "Down", writer: down }],
    });
    const first = report.halves[0]!.results;
    expect(first[0]!.ok).toBe(true);
    expect(first[1]).toMatchObject({ ok: false, lines: [] });
    expect(first[1]!.error).toMatch(/schema/);
    expect(first[2]).toMatchObject({ ok: false, error: "ModelHttpError 503", costUsd: null });
    expect(report.totals.map((t) => t.usable)).toEqual([2, 0, 0]);
    expect(comparisonMarkdown(report)).toContain("ModelHttpError 503");
  });

  it("a script the name check rejects still shows its lines as written, with the flagged words, and the totals count them", async () => {
    const base = createFakeWriter();
    const flaggy: ScriptWriter = {
      model: "flaggy",
      async writeHalfInning(input) {
        const r = await base.writeHalfInning(input);
        const lines = (r.output as { lines: { text: string }[] }).lines;
        lines[1]!.text = "Bouncer to short.";
        return r;
      },
    };
    const report = await compareWriters({ setup: SETUP, plays: PLAYS, filmEndSec: 140, prices: {}, writers: [{ label: "Clean", writer: createFakeWriter() }, { label: "Flaggy", writer: flaggy }] });

    const [clean, flagged] = report.halves[0]!.results;
    expect(clean!.lines.every((l) => l.flagged.length === 0)).toBe(true);
    expect(flagged).toMatchObject({ ok: false, error: expect.stringMatching(/backstop/) });
    expect(flagged!.lines).toHaveLength(9);
    expect(flagged!.lines[1]).toMatchObject({ text: "Bouncer to short.", flagged: ["Bouncer"] });
    expect(flagged!.lines.filter((l) => l.flagged.length > 0)).toHaveLength(1);
    expect(report.totals.map((t) => [t.label, t.usable, t.lines, t.flaggedLines])).toEqual([
      ["Clean", 2, 18, 0],
      ["Flaggy", 0, 18, 2],
    ]);

    const md = comparisonMarkdown(report);
    expect(md).toContain("2 of 18");
    expect(md).toContain("⚠ Bouncer to short. (flagged: Bouncer)");
  });

  it("maxHalves caps the spend to the first half-innings", async () => {
    const a = createFakeWriter();
    const report = await compareWriters({ setup: SETUP, plays: PLAYS, filmEndSec: 140, prices: {}, maxHalves: 1, writers: [{ label: "Only", writer: a }] });
    expect(report.halves).toHaveLength(1);
    expect(a.calls).toHaveLength(1);
  });
});
