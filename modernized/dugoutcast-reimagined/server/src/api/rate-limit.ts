// Per-user rate limit for AI-triggering endpoints (RB-067): at most `limit` calls per user per rolling window; the
// next call gets 429 with Retry-After. In-process memory is enough for one api replica; with several replicas the
// same interface gets a Postgres-backed counter.

import { tooManyRequests } from "./errors.ts";

export interface RateLimiter {
  /** Records one call; throws 429 when the user is over the limit. */
  hit(userId: string, bucket: string): void;
}

export function createRateLimiter(opts: { limit: number; windowMs: number; now?: () => number }): RateLimiter {
  const now = opts.now ?? Date.now;
  const calls = new Map<string, number[]>();
  return {
    hit(userId, bucket) {
      const key = `${bucket}:${userId}`;
      const t = now();
      const recent = (calls.get(key) ?? []).filter((x) => x > t - opts.windowMs);
      if (recent.length >= opts.limit) {
        calls.set(key, recent);
        throw tooManyRequests((recent[0]! + opts.windowMs - t) / 1000);
      }
      recent.push(t);
      calls.set(key, recent);
      if (calls.size > 10_000) {
        for (const [k, v] of calls) if (!v.some((x) => x > t - opts.windowMs)) calls.delete(k);
      }
    },
  };
}
