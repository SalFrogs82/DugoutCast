#!/usr/bin/env node
// Release gate (REIMAGINED_ARCHITECTURE.md, "Conventions for scaffolding"; critique M3):
//   - every behavior rule this service owns has at least one acceptance test whose title starts with its id;
//   - no rule is it.skip'ed / it.todo'ed (pending rules are it.fails so they still execute);
//   - fails while any P0 rule still has an it.fails test.
// Usage: npm run gate:p0

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const testDir = join(root, "test", "acceptance");

// Rules owned by web (AI_NATIVE_SPEC.md, "Rule ownership summary") with their priority.
const RULES = {
  "RB-006": "P0",
  "RB-100": "P0",
  "RB-101": "P0",
  "RB-102": "P0",
  "RB-103": "P0",
  "RB-104": "P0",
  "RB-105": "P0",
  "RB-106": "P0",
  "RB-107": "P0",
  "RB-108": "P1",
  "RB-109": "P0",
  "RB-110": "P0",
  "RB-111": "P0",
  "RB-112": "P0",
  "RB-113": "P0",
};

const files = readdirSync(testDir, { recursive: true })
  .map(String)
  .filter((f) => /\.test\.tsx?$/.test(f))
  .map((f) => join(testDir, f));

const TEST_CALL = /\b(it|test)(\.(fails|skip|todo|only))?\(\s*(["'`])(RB-\d{3})\b/g;
const tests = [];
for (const file of files) {
  const src = readFileSync(file, "utf8");
  for (const m of src.matchAll(TEST_CALL)) tests.push({ file: relative(root, file), rule: m[5], kind: m[3] ?? "it" });
}

const problems = [];
for (const rule of Object.keys(RULES)) {
  if (!tests.some((t) => t.rule === rule)) problems.push(`${rule}: no acceptance test`);
}
for (const t of tests) {
  if (!(t.rule in RULES)) problems.push(`${t.rule} in ${t.file}: not a rule owned by web`);
  if (t.kind === "skip" || t.kind === "todo" || t.kind === "only") problems.push(`${t.rule} in ${t.file}: it.${t.kind} is not allowed`);
}

const pending = new Map();
for (const t of tests.filter((x) => x.kind === "fails")) pending.set(t.rule, (pending.get(t.rule) ?? 0) + 1);
const pendingP0 = [...pending.keys()].filter((r) => RULES[r] === "P0").sort();
const pendingOther = [...pending.keys()].filter((r) => RULES[r] !== "P0").sort();

console.log(`web acceptance tests: ${tests.length} (${tests.length - [...pending.values()].reduce((a, b) => a + b, 0)} live, ${[...pending.values()].reduce((a, b) => a + b, 0)} pending)`);
for (const r of pendingP0) console.log(`  pending P0 ${r}: ${pending.get(r)} test(s) still it.fails`);
for (const r of pendingOther) console.log(`  pending ${RULES[r]} ${r}: ${pending.get(r)} test(s) still it.fails`);
for (const p of problems) console.error(`  PROBLEM ${p}`);

if (problems.length > 0 || pendingP0.length > 0) {
  console.error(`gate:p0 FAILED (${pendingP0.length} P0 rule(s) pending, ${problems.length} problem(s))`);
  process.exit(1);
}
console.log("gate:p0 passed");
