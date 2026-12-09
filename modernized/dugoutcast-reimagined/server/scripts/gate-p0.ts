// npm run gate:p0: the build gate. Fails while any P0 rule assigned to the server is still expected-failure
// (`it.fails`), skipped, or has no acceptance test at all. P1 rules may stay pending.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => `RB-${String(a + i).padStart(3, "0")}`);

export const SERVER_RULES = [
  ...range(1, 5),
  "RB-007",
  "RB-008",
  ...range(10, 17),
  ...range(20, 33),
  ...range(40, 49),
  ...range(50, 56),
  ...range(60, 72),
];
export const P1_RULES = new Set(["RB-016", "RB-027", "RB-032", "RB-033", "RB-048", "RB-049", "RB-056", "RB-067", "RB-068"]);
export const P0_RULES = SERVER_RULES.filter((r) => !P1_RULES.has(r));

const dir = fileURLToPath(new URL("../test/acceptance", import.meta.url));
const files = readdirSync(dir).filter((f) => f.endsWith(".test.ts"));
const source = files.map((f) => readFileSync(join(dir, f), "utf8")).join("\n");

const TEST = /\b(it|test)(\.(fails|skip|todo|only))?\(\s*["'`](RB-\d{3})/g;
const passing = new Set<string>();
const pending = new Set<string>();
for (const m of source.matchAll(TEST)) {
  const rule = m[4]!;
  if (m[3]) pending.add(rule);
  else passing.add(rule);
}

const missing = SERVER_RULES.filter((r) => !passing.has(r) && !pending.has(r));
const pendingP0 = P0_RULES.filter((r) => pending.has(r));
const pendingP1 = [...P1_RULES].filter((r) => pending.has(r));

console.log(`server rules: ${SERVER_RULES.length}; with passing tests: ${SERVER_RULES.filter((r) => passing.has(r) && !pending.has(r)).length}`);
if (pendingP1.length) console.log(`P1 pending (allowed): ${pendingP1.join(", ")}`);
if (missing.length) console.error(`rules with no acceptance test: ${missing.join(", ")}`);
if (pendingP0.length) console.error(`P0 rules still pending: ${pendingP0.join(", ")}`);
if (missing.length || pendingP0.length) {
  console.error("gate:p0 FAILED");
  process.exit(1);
}
console.log("gate:p0 passed (run `npm test` for the tests themselves)");
