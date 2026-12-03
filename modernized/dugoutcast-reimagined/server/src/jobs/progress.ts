// Writes stage_progress rows; the SSE poller reads them (RB-062).

import type { Repos } from "../db/ports.ts";
import type { Stage } from "../domain/types.ts";

export function progress(repos: Repos, gameId: string, stage: Stage, done: number, total: number, message: string): Promise<void> {
  return repos.setProgress(gameId, stage, Math.max(0, done), Math.max(0, total), message);
}

/** Runs `fn` over items with at most `size` in flight (the bounded pool inside a stage job). */
export async function boundedPool<T>(items: readonly T[], size: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(size, items.length)) }, async () => {
    while (next < items.length) {
      const item = items[next++]!;
      await fn(item);
    }
  });
  await Promise.all(workers);
}
