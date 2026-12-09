// Side-by-side script comparison for choosing a writer (SCRIPT_PROVIDER): every writer gets the identical script.v1
// request for each half-inning, each script goes through the stage's own checks (commentate.ts checkScript), and the
// report puts the filled lines next to each other with tokens, cost and time. A script the checks reject still shows its
// lines as written (slots unfilled), with the words the name backstop flags, so a rejected script can still be judged. One call per writer per half-inning,
// outside the pipeline: nothing is saved to the game, and the calls are not in the ai_call ledger, so the report's
// cost column is the record (scripts/compare-writers.ts prints it).

import type { ScriptWriter } from "../ai/ports.ts";
import { parseModelOutput, scriptSchema } from "../ai/schemas.ts";
import { costUsd, hasPrice, type PriceTable } from "../domain/cost.ts";
import { describeHalf } from "../domain/engine/reconcile.ts";
import { validateTemplate } from "../domain/script/validate.ts";
import type { GameSetup, Play, Speaker } from "../domain/types.ts";
import { checkScript, planHalfInnings, scriptRequestFor, type HalfPlan } from "./stages/commentate.ts";

export interface WriterUnderTest {
  label: string;
  writer: ScriptWriter;
}

export interface WriterResult {
  label: string;
  model: string;
  /** The script passed every check the commentate stage applies. */
  ok: boolean;
  error: string | null;
  /** Filled lines when ok; otherwise the lines the stage would check, as written, with what the name backstop flags. */
  lines: { playId: string; speaker: Speaker; text: string; flagged: string[] }[];
  tokensIn: number;
  tokensOut: number;
  /** null when the call failed or the model has no price in AI_PRICES_JSON. */
  costUsd: number | null;
  latencyMs: number;
}

export interface HalfComparison {
  key: string;
  title: string;
  plays: { id: string; tSec: number; what: string }[];
  results: WriterResult[];
}

export interface WriterTotals {
  label: string;
  model: string;
  halves: number;
  usable: number;
  /** Lines the stage would check, across every script that parsed. */
  lines: number;
  /** Of those, lines the name backstop rejects. */
  flaggedLines: number;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  latencyMs: number;
}

export interface ComparisonReport {
  halves: HalfComparison[];
  totals: WriterTotals[];
}

export interface CompareOptions {
  setup: GameSetup;
  plays: readonly Play[];
  filmEndSec: number;
  writers: readonly WriterUnderTest[];
  prices: PriceTable;
  /** Compare only the first N half-innings that have callable plays (caps the spend). */
  maxHalves?: number | undefined;
  /** Per call; default 5 minutes. */
  timeoutMs?: number | undefined;
}

function errorSummary(e: unknown): string {
  const name = e instanceof Error ? e.name : "Error";
  const status = (e as { status?: unknown } | null)?.status;
  return typeof status === "number" ? `${name} ${status}` : name;
}

/** The lines checkScript would check (callable play, color only where the budget has room, one per play), each with
 *  the words validateTemplate flags; unlike checkScript it does not stop at the first problem. */
function reviewLines(plan: HalfPlan, lines: readonly { speaker: Speaker; play_id: string | null; text: string }[]): WriterResult["lines"] {
  const budgets = new Map(plan.budgets.map((b) => [b.playId, b]));
  const colorDone = new Set<string>();
  const out: WriterResult["lines"] = [];
  for (const l of lines) {
    const budget = l.play_id === null ? undefined : budgets.get(l.play_id);
    if (!budget) continue;
    if (l.speaker === "color") {
      if (budget.colorMaxWords === 0 || colorDone.has(budget.playId)) continue;
      colorDone.add(budget.playId);
    }
    out.push({ playId: budget.playId, speaker: l.speaker, text: l.text, flagged: validateTemplate(l.text, plan.allow).map((i) => i.detail) });
  }
  return out;
}

function what(p: Play): string {
  return [p.kind, p.pitchResult, p.outcome].filter(Boolean).join(" ");
}

export async function compareWriters(opts: CompareOptions): Promise<ComparisonReport> {
  const plans = planHalfInnings(opts.setup, opts.plays, opts.filmEndSec)
    .filter((p) => p.callable.length > 0)
    .slice(0, opts.maxHalves ?? Infinity);
  const timeoutMs = opts.timeoutMs ?? 300_000;
  const halves: HalfComparison[] = [];
  for (const plan of plans) {
    const request = scriptRequestFor(plan);
    const results = await Promise.all(
      opts.writers.map(async ({ label, writer }): Promise<WriterResult> => {
        const started = Date.now();
        const base = { label, model: writer.model, lines: [], tokensIn: 0, tokensOut: 0, costUsd: null };
        try {
          const call = await writer.writeHalfInning({ request, signal: AbortSignal.timeout(timeoutMs) });
          const latencyMs = Date.now() - started;
          const priced = hasPrice(call.model, opts.prices) ? costUsd(call.model, call.usage, opts.prices) : null;
          const billed = { ...base, model: call.model, tokensIn: call.usage.tokensIn, tokensOut: call.usage.tokensOut, costUsd: priced, latencyMs };
          const parsed = parseModelOutput(scriptSchema, call.output);
          if (!parsed.ok) return { ...billed, ok: false, error: parsed.error };
          const checked = checkScript(plan, parsed.value.lines);
          if (typeof checked === "string") return { ...billed, ok: false, error: checked, lines: reviewLines(plan, parsed.value.lines) };
          return { ...billed, ok: true, error: null, lines: checked.map((c) => ({ playId: c.play.id, speaker: c.speaker, text: c.text, flagged: [] })) };
        } catch (e) {
          return { ...base, ok: false, error: errorSummary(e), latencyMs: Date.now() - started };
        }
      }),
    );
    halves.push({
      key: plan.half.key,
      title: describeHalf(plan.half.inning, plan.half.half),
      plays: plan.callable.map((p) => ({ id: p.id, tSec: p.tStartSec, what: what(p) })),
      results,
    });
  }
  const totals = opts.writers.map(({ label, writer }, i): WriterTotals => {
    const rs = halves.map((h) => h.results[i]!);
    return {
      label,
      model: rs.find((r) => r.costUsd !== null)?.model ?? writer.model,
      halves: rs.length,
      usable: rs.filter((r) => r.ok).length,
      lines: rs.reduce((n, r) => n + r.lines.length, 0),
      flaggedLines: rs.reduce((n, r) => n + r.lines.filter((l) => l.flagged.length > 0).length, 0),
      tokensIn: rs.reduce((n, r) => n + r.tokensIn, 0),
      tokensOut: rs.reduce((n, r) => n + r.tokensOut, 0),
      costUsd: Math.round(rs.reduce((n, r) => n + (r.costUsd ?? 0), 0) * 1_000_000) / 1_000_000,
      latencyMs: rs.reduce((n, r) => n + r.latencyMs, 0),
    };
  });
  return { halves, totals };
}

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
const usd = (n: number | null) => (n === null ? "n/a" : `$${n.toFixed(2)}`);

function clock(sec: number): string {
  const m = Math.floor(sec / 60);
  return `${m}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;
}

/** The report as Markdown: totals first, then one table per half-inning with a column per writer. */
export function comparisonMarkdown(report: ComparisonReport): string {
  const out: string[] = ["# Booth script comparison", ""];
  out.push("| Writer | Model | Usable scripts | Lines the name check flags | Tokens in / out | Cost | Time |", "|---|---|---|---|---|---|---|");
  for (const t of report.totals) {
    out.push(`| ${cell(t.label)} | ${cell(t.model)} | ${t.usable} of ${t.halves} | ${t.flaggedLines} of ${t.lines} | ${t.tokensIn} / ${t.tokensOut} | ${usd(t.costUsd)} | ${(t.latencyMs / 1000).toFixed(1)} s |`);
  }
  const labels = report.totals.map((t) => cell(t.label));
  for (const h of report.halves) {
    out.push("", `## ${h.title.charAt(0).toUpperCase()}${h.title.slice(1)}`, "");
    const notes = h.results.filter((r) => !r.ok).map((r) => `- **${cell(r.label)}**: not usable (${cell(r.error ?? "unknown")})`);
    if (notes.length) out.push(...notes, "");
    out.push(`| Play | ${labels.join(" | ")} |`, `|---|${labels.map(() => "---").join("|")}|`);
    for (const p of h.plays) {
      const cols = h.results.map((r) =>
        r.lines
          .filter((l) => l.playId === p.id)
          .map((l) => {
            const text = l.speaker === "color" ? `*${cell(l.text)}*` : cell(l.text);
            return l.flagged.length ? `⚠ ${text} (flagged: ${cell(l.flagged.join(", "))})` : text;
          })
          .join("<br>"),
      );
      out.push(`| ${clock(p.tSec)} ${cell(p.what)} | ${cols.join(" | ")} |`);
    }
  }
  out.push(
    "",
    "Play-by-play in plain text, color commentary in italics. Each writer got the identical request. A script marked not",
    "usable is shown as the model wrote it (slots such as {batter} unfilled); ⚠ marks a line the name check rejects.",
    "",
  );
  return out.join("\n");
}
