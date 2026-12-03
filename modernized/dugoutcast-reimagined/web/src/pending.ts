// Marks scaffolded code whose behavior is not built yet. Its acceptance tests are `it.fails("RB-xxx ...")` and
// flip to `it(...)` when the behavior lands (REIMAGINED_ARCHITECTURE.md, "Conventions for scaffolding").

export class NotImplementedError extends Error {
  readonly ruleIds: readonly string[];
  constructor(ruleIds: readonly string[], what: string) {
    super(`Not implemented yet (${ruleIds.join(", ")}): ${what}`);
    this.name = "NotImplementedError";
    this.ruleIds = ruleIds;
  }
}
