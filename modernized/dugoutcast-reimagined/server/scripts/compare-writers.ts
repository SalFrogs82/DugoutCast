// Compare the booth script from Gemini and from Claude on the same game, side by side, before choosing
// SCRIPT_PROVIDER. Reads a game that has been scored (it has plays), sends each half-inning's identical script.v1
// request to both writers, runs every script through the commentate stage's checks, and writes a Markdown report.
// Nothing is saved to the game. Each half-inning is one paid call per writer, and these calls are not in the
// ai_call ledger: the report's cost column is the record.
//
//   node --env-file=.env scripts/compare-writers.ts <gameId> [--halves 2|all] [--out compare-<gameId>.md]
//
// Needs the worker's environment (DATABASE_URL, AI_PROVIDER=gemini, GEMINI_API_KEY, AI_PRICES_JSON) plus
// ANTHROPIC_API_KEY. Defaults to the first 2 half-innings to keep a first run cheap. The report holds roster
// names: it is git-ignored (compare-*.md); keep it local.

import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { createClaudeWriter } from "../src/ai/claude/index.ts";
import { createGeminiWriter } from "../src/ai/gemini/index.ts";
import { ConfigError, loadConfig, type Config } from "../src/config.ts";
import { hasPrice } from "../src/domain/cost.ts";
import { createDb, createPool } from "../src/db/client.ts";
import { createDrizzleRepos } from "../src/db/repos.ts";
import { compareWriters, comparisonMarkdown } from "../src/jobs/compare-writers.ts";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { halves: { type: "string", default: "2" }, out: { type: "string" } } });
const gameId = positionals[0];
if (!gameId) {
  console.error("usage: node --env-file=.env scripts/compare-writers.ts <gameId> [--halves 2|all] [--out file.md]");
  process.exit(2);
}
const maxHalves = values.halves === "all" ? undefined : Number(values.halves);
if (maxHalves !== undefined && !(Number.isInteger(maxHalves) && maxHalves > 0)) {
  console.error("--halves must be a positive whole number or 'all'");
  process.exit(2);
}

let config: Config;
try {
  config = loadConfig(process.env, "dev");
} catch (e) {
  console.error(e instanceof ConfigError ? e.message : e);
  process.exit(1);
}
const { ai } = config;
if (ai.provider !== "gemini" || !ai.apiKey || !ai.claude) {
  console.error("Set AI_PROVIDER=gemini, GEMINI_API_KEY and ANTHROPIC_API_KEY to compare the two writers.");
  process.exit(1);
}
const geminiKey = ai.apiKey;
const claude = ai.claude;
for (const m of [ai.textModel, claude.model, claude.fallbackModel]) {
  if (!hasPrice(m, ai.prices)) console.warn(`No price for ${m} in AI_PRICES_JSON: its cost shows as n/a.`);
}

const pool = createPool(config.databaseUrl, 2);
try {
  const repos = createDrizzleRepos(createDb(pool));
  const game = await repos.getGameById(gameId);
  if (!game) throw new Error(`No game ${gameId}`);
  const plays = await repos.listPlays(game.id);
  if (plays.length === 0) throw new Error("This game has no plays yet: compare after it has been scored.");

  const report = await compareWriters({
    setup: game.setup,
    plays,
    filmEndSec: game.durationSec ?? Math.max(0, ...plays.map((p) => p.tEndSec)),
    prices: ai.prices,
    maxHalves,
    timeoutMs: ai.callTimeoutMs,
    writers: [
      { label: "Gemini", writer: createGeminiWriter({ apiKey: geminiKey, videoModel: ai.videoModel, textModel: ai.textModel, ttsModel: ai.ttsModel }) },
      { label: "Claude", writer: createClaudeWriter(claude) },
    ],
  });
  const out = values.out ?? `compare-${game.id}.md`;
  await writeFile(out, comparisonMarkdown(report));
  for (const t of report.totals) {
    console.log(`${t.label} (${t.model}): ${t.usable} of ${t.halves} scripts usable, $${t.costUsd.toFixed(2)}, ${(t.latencyMs / 1000).toFixed(1)} s`);
  }
  console.log(`Report: ${out}`);
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
