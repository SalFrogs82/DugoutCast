// Network-level retries inside one model attempt (RB-061): exponential backoff with full jitter, Retry-After
// respected, no retry on 400/401/403/404, a per-call timeout on every attempt. A daily-quota 429 is not retried:
// it pauses the game instead (critique M2). Users only ever see publicMessage(), never the provider's text.

import { UnknownPriceError } from "../domain/cost.ts";
import { ModelHttpError, VoiceNotConfiguredError } from "./ports.ts";

export interface RetryOptions {
  /** Total tries including the first. */
  attempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** Upper bound on a Retry-After wait. */
  maxRetryAfterMs?: number;
  timeoutMs?: number;
  signal?: AbortSignal | undefined;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
  onRetry?: (info: { attempt: number; delayMs: number; error: unknown }) => void;
}

export class CallTimeoutError extends Error {
  constructor(ms: number) {
    super(`Model call timed out after ${ms} ms`);
    this.name = "CallTimeoutError";
  }
}

export class DailyQuotaError extends Error {
  constructor() {
    super("The AI provider's daily quota is exhausted");
    this.name = "DailyQuotaError";
  }
}

const NETWORK_CODES = new Set(["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EPIPE", "EAI_AGAIN", "ENOTFOUND", "UND_ERR_SOCKET"]);

export type Classification = { retry: true; retryAfterMs: number | null } | { retry: false; dailyQuota: boolean };

export function classify(error: unknown): Classification {
  if (error instanceof ModelHttpError) {
    if (error.status === 429) {
      if (error.dailyQuota) return { retry: false, dailyQuota: true };
      return { retry: true, retryAfterMs: error.retryAfterSec !== null ? error.retryAfterSec * 1000 : null };
    }
    if (error.status >= 500) return { retry: true, retryAfterMs: error.retryAfterSec !== null ? error.retryAfterSec * 1000 : null };
    return { retry: false, dailyQuota: false };
  }
  if (error instanceof CallTimeoutError) return { retry: true, retryAfterMs: null };
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && NETWORK_CODES.has(code)) return { retry: true, retryAfterMs: null };
  if (error instanceof TypeError && /fetch failed|network/i.test(error.message)) return { retry: true, retryAfterMs: null };
  return { retry: false, dailyQuota: false };
}

/** Exponential backoff with full jitter: random() x min(max, base x 2^retry). */
export function backoffDelayMs(retry: number, base: number, max: number, random: () => number): number {
  return Math.floor(random() * Math.min(max, base * 2 ** retry));
}

export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | null {
  if (!value) return null;
  const secs = Number(value);
  if (Number.isFinite(secs) && secs >= 0) return secs;
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, Math.round((date - now) / 1000));
  return null;
}

const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      reject(signal.reason);
    }, { once: true });
  });

async function withTimeout<T>(fn: (signal: AbortSignal) => Promise<T>, timeoutMs: number, parent?: AbortSignal): Promise<T> {
  const controller = new AbortController();
  const onAbort = () => controller.abort(parent?.reason);
  parent?.addEventListener("abort", onAbort, { once: true });
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err = new CallTimeoutError(timeoutMs);
      controller.abort(err);
      reject(err);
    }, timeoutMs);
  });
  try {
    return await Promise.race([fn(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener("abort", onAbort);
  }
}

export async function withRetry<T>(fn: (signal: AbortSignal) => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const attempts = options.attempts ?? 4;
  const base = options.baseDelayMs ?? 1000;
  const max = options.maxDelayMs ?? 30_000;
  const maxRetryAfter = options.maxRetryAfterMs ?? 120_000;
  const timeoutMs = options.timeoutMs ?? 300_000;
  const sleep = options.sleep ?? defaultSleep;
  const random = options.random ?? Math.random;

  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (options.signal?.aborted) throw options.signal.reason;
    try {
      return await withTimeout(fn, timeoutMs, options.signal);
    } catch (error) {
      lastError = error;
      const c = classify(error);
      if (!c.retry) {
        if (c.dailyQuota) throw new DailyQuotaError();
        throw error;
      }
      if (attempt === attempts - 1) break;
      const delayMs = c.retryAfterMs !== null ? Math.min(c.retryAfterMs, maxRetryAfter) : backoffDelayMs(attempt, base, max, random);
      options.onRetry?.({ attempt: attempt + 1, delayMs, error });
      await sleep(delayMs, options.signal);
    }
  }
  throw lastError;
}

/** The only error text a user ever sees for a failed AI step (never the raw provider message). */
/** Shown to the owner when the AI setup itself is wrong (e.g. a model with no price); the admins get the alert. */
export const AI_MISCONFIGURED_MESSAGE = "The AI service is not set up correctly. The team has been told; try again later.";

export function publicMessage(error: unknown): string {
  if (error instanceof UnknownPriceError || error instanceof VoiceNotConfiguredError) return AI_MISCONFIGURED_MESSAGE;
  if (error instanceof DailyQuotaError) return "The AI service's daily limit was reached; processing resumes tomorrow.";
  if (error instanceof CallTimeoutError) return "The AI service took too long to answer.";
  if (error instanceof ModelHttpError) {
    if (error.status === 429) return "The AI service is busy right now.";
    if (error.status >= 500) return "The AI service had a temporary problem.";
    return "The AI service rejected the request.";
  }
  return "Something went wrong while processing this game.";
}
