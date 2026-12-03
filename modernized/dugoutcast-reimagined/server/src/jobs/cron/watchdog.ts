// Every 5 minutes: a game in a processing status with no active job, not paused by the daily ceiling, and no progress
// for STUCK_AFTER_MIN minutes becomes `failed` at its current stage and can be retried (RB-071).

import type { GameStatus, Stage } from "../../domain/types.ts";
import type { Repos } from "../../db/ports.ts";
import type { QueuePort } from "../queue.ts";

export const STUCK_MESSAGE = "Processing stopped unexpectedly";

export const STAGE_FOR_STATUS: Partial<Record<GameStatus, Stage>> = {
  queued: "ingest",
  ingesting: "ingest",
  analyzing: "analyze",
  scoring: "score",
  commentating: "commentate",
  assembling: "assemble",
};

export async function runWatchdog(deps: { repos: Repos; queue: QueuePort; now: () => Date; stuckAfterMin: number }): Promise<string[]> {
  const now = deps.now();
  const cutoff = new Date(now.getTime() - deps.stuckAfterMin * 60_000);
  const failed: string[] = [];
  for (const g of await deps.repos.findStaleProcessing(cutoff, now)) {
    if (await deps.queue.hasActiveJob(g.id)) continue;
    const ok = await deps.repos.transition(g.id, [g.status], "failed", {
      failedStage: STAGE_FOR_STATUS[g.status] ?? "ingest",
      error: STUCK_MESSAGE,
    });
    if (ok) failed.push(g.id);
  }
  return failed;
}
