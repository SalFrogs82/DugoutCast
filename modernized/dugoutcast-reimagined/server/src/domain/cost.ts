// AI cost math and spend checks (RB-070, NFR-05). Prices are configuration (AI_PRICES_JSON), never code.

export interface ModelPrice {
  /** USD per million input tokens. */
  inPerMTok: number;
  /** USD per million output tokens. */
  outPerMTok: number;
  /** USD per second of generated audio, for TTS models priced that way. */
  audioOutPerSec?: number | undefined;
  /** USD per 1,000 characters of input text, for TTS priced per character (ElevenLabs). */
  inPerKChar?: number | undefined;
}

export type PriceTable = Record<string, ModelPrice>;

export interface Usage {
  tokensIn: number;
  tokensOut: number;
  audioSec?: number | undefined;
  /** Characters of text sent, for TTS priced per character. */
  charsIn?: number | undefined;
}

export const FAKE_MODEL = "fake";

export type UnitKind = "window" | "half_inning" | "line";

/** Model attempts per unit of work (architecture "AI spend guard"). */
export const ATTEMPT_BUDGETS: Record<UnitKind, number> = { window: 3, half_inning: 3, line: 2 };

export class UnknownPriceError extends Error {
  constructor(model: string) {
    super(`No price configured for model ${model} (AI_PRICES_JSON)`);
    this.name = "UnknownPriceError";
  }
}

export function hasPrice(model: string, prices: PriceTable): boolean {
  return model === FAKE_MODEL || Object.hasOwn(prices, model);
}

export function costUsd(model: string, usage: Usage, prices: PriceTable): number {
  if (model === FAKE_MODEL) return 0;
  const p = prices[model];
  if (!p) throw new UnknownPriceError(model);
  const usd =
    (usage.tokensIn / 1_000_000) * p.inPerMTok +
    (usage.tokensOut / 1_000_000) * p.outPerMTok +
    (usage.audioSec ?? 0) * (p.audioOutPerSec ?? 0) +
    ((usage.charsIn ?? 0) / 1000) * (p.inPerKChar ?? 0);
  return Math.round(usd * 1_000_000) / 1_000_000;
}

export interface SpendLimits {
  maxGameUsd: number;
  maxDailyUsd: number;
}

export type SpendDecision =
  | { ok: true }
  | { ok: false; reason: "attempt_budget" | "game_ceiling" | "daily_ceiling" };

export function checkSpend(
  input: { unitKind: UnitKind; attemptsUsed: number; gameSpentUsd: number; daySpentUsd: number },
  limits: SpendLimits,
): SpendDecision {
  if (input.attemptsUsed >= ATTEMPT_BUDGETS[input.unitKind]) return { ok: false, reason: "attempt_budget" };
  if (input.gameSpentUsd >= limits.maxGameUsd) return { ok: false, reason: "game_ceiling" };
  if (input.daySpentUsd >= limits.maxDailyUsd) return { ok: false, reason: "daily_ceiling" };
  return { ok: true };
}

export function startOfUtcDay(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

export function nextUtcMidnight(now: Date): Date {
  return new Date(startOfUtcDay(now).getTime() + 86_400_000);
}

export interface LedgerRowLike {
  stage: string;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
}

/** Totals per stage for the game record (RB-047). */
export function totalsByStage(rows: readonly LedgerRowLike[]): Record<string, { tokensIn: number; tokensOut: number; costUsd: number; calls: number }> {
  const out: Record<string, { tokensIn: number; tokensOut: number; costUsd: number; calls: number }> = {};
  for (const r of rows) {
    const t = (out[r.stage] ??= { tokensIn: 0, tokensOut: 0, costUsd: 0, calls: 0 });
    t.tokensIn += r.tokensIn;
    t.tokensOut += r.tokensOut;
    t.costUsd = Math.round((t.costUsd + r.costUsd) * 1_000_000) / 1_000_000;
    t.calls += 1;
  }
  return out;
}
