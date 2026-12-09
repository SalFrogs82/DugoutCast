// Every model call goes through the guard (RB-061, RB-070, critique H2): the unit's attempt budget, the game and
// daily cost ceilings from the ai_call ledger, a global concurrency slot per model (Postgres advisory locks in
// production, so limits hold across worker replicas), network retries with a timeout, and one ledger row per call.

import { ATTEMPT_BUDGETS, checkSpend, costUsd, hasPrice, startOfUtcDay, UnknownPriceError } from "../domain/cost.ts";
import type { PriceTable, SpendLimits, UnitKind } from "../domain/cost.ts";
import type { Stage } from "../domain/types.ts";
import type { ModelCall } from "./ports.ts";
import { withRetry, type RetryOptions } from "./retry.ts";

export interface AiCallRecord {
  gameId: string;
  stage: Stage;
  unit: string;
  model: string;
  promptVersion: string;
  tokensIn: number;
  tokensOut: number;
  audioSec: number;
  costUsd: number;
  latencyMs: number;
  status: "ok" | "error";
  error: string | null;
  createdAt: Date;
}

export interface LedgerPort {
  insertAiCall(row: AiCallRecord): Promise<void>;
  gameCostUsd(gameId: string): Promise<number>;
  costSinceUsd(since: Date): Promise<number>;
}

export interface GuardUnit {
  kind: UnitKind;
  /** e.g. "window:6", "half:4-top", "line:<id>:<generation>" */
  key: string;
}

export interface AttemptPort {
  attemptsUsed(gameId: string, unit: GuardUnit): Promise<number>;
  incrementAttempts(gameId: string, unit: GuardUnit): Promise<number>;
}

export interface SlotPort {
  /** Waits for a free slot for this model; resolves to a release function. */
  acquire(model: string, signal?: AbortSignal): Promise<() => Promise<void>>;
}

export interface GuardRequest {
  gameId: string;
  stage: Stage;
  unit: GuardUnit;
  model: string;
  promptVersion: string;
  signal?: AbortSignal | undefined;
}

export class BudgetExceededError extends Error {
  readonly reason: "attempt_budget" | "game_ceiling" | "daily_ceiling";
  constructor(reason: "attempt_budget" | "game_ceiling" | "daily_ceiling") {
    super(
      reason === "attempt_budget"
        ? "Attempt budget for this unit is used up"
        : reason === "game_ceiling"
          ? "Cost ceiling reached"
          : "Daily AI spending limit reached",
    );
    this.name = "BudgetExceededError";
    this.reason = reason;
  }
}

export interface Guard {
  call<T>(req: GuardRequest, fn: (signal: AbortSignal) => Promise<ModelCall<T>>): Promise<ModelCall<T>>;
}

export interface GuardDeps {
  ledger: LedgerPort;
  attempts: AttemptPort;
  slots: SlotPort;
  prices: PriceTable;
  limits: SpendLimits;
  now?: () => Date;
  retry?: RetryOptions;
}

function errorSummary(e: unknown): string {
  const name = e instanceof Error ? e.name : "Error";
  const status = (e as { status?: unknown } | null)?.status;
  return typeof status === "number" ? `${name} ${status}` : name;
}

export function createGuard(deps: GuardDeps): Guard {
  const now = deps.now ?? (() => new Date());
  return {
    async call<T>(req: GuardRequest, fn: (signal: AbortSignal) => Promise<ModelCall<T>>): Promise<ModelCall<T>> {
      if (!hasPrice(req.model, deps.prices)) throw new UnknownPriceError(req.model);
      const [attemptsUsed, gameSpentUsd, daySpentUsd] = await Promise.all([
        deps.attempts.attemptsUsed(req.gameId, req.unit),
        deps.ledger.gameCostUsd(req.gameId),
        deps.ledger.costSinceUsd(startOfUtcDay(now())),
      ]);
      const decision = checkSpend({ unitKind: req.unit.kind, attemptsUsed, gameSpentUsd, daySpentUsd }, deps.limits);
      if (!decision.ok) throw new BudgetExceededError(decision.reason);
      await deps.attempts.incrementAttempts(req.gameId, req.unit);

      const release = await deps.slots.acquire(req.model, req.signal);
      const started = Date.now();
      try {
        const result = await withRetry(fn, { ...deps.retry, signal: req.signal });
        await deps.ledger.insertAiCall({
          gameId: req.gameId,
          stage: req.stage,
          unit: req.unit.key,
          model: result.model,
          promptVersion: req.promptVersion,
          tokensIn: result.usage.tokensIn,
          tokensOut: result.usage.tokensOut,
          audioSec: result.usage.audioSec ?? 0,
          costUsd: costUsd(result.model, result.usage, deps.prices),
          latencyMs: Date.now() - started,
          status: "ok",
          error: null,
          createdAt: now(),
        });
        return result;
      } catch (e) {
        await deps.ledger.insertAiCall({
          gameId: req.gameId,
          stage: req.stage,
          unit: req.unit.key,
          model: req.model,
          promptVersion: req.promptVersion,
          tokensIn: 0,
          tokensOut: 0,
          audioSec: 0,
          costUsd: 0,
          latencyMs: Date.now() - started,
          status: "error",
          error: errorSummary(e),
          createdAt: now(),
        });
        throw e;
      } finally {
        await release();
      }
    },
  };
}

/** In-process slots, for tests and single-process development. */
export function createMemorySlots(perModel: number): SlotPort {
  const inUse = new Map<string, number>();
  const waiters = new Map<string, (() => void)[]>();
  return {
    async acquire(model) {
      for (;;) {
        const n = inUse.get(model) ?? 0;
        if (n < perModel) {
          inUse.set(model, n + 1);
          let released = false;
          return async () => {
            if (released) return;
            released = true;
            inUse.set(model, (inUse.get(model) ?? 1) - 1);
            waiters.get(model)?.shift()?.();
          };
        }
        await new Promise<void>((resolve) => {
          const list = waiters.get(model) ?? [];
          list.push(resolve);
          waiters.set(model, list);
        });
      }
    },
  };
}

export { ATTEMPT_BUDGETS };
