// nextStage: the status change and the enqueue of the next stage happen in ONE transaction (critique H3), so a crash
// can never leave a game in a status with no job behind it (or a job for a status it is no longer in).

import { publicMessage } from "../ai/retry.ts";
import { nextUtcMidnight } from "../domain/cost.ts";
import { assertTransition } from "../domain/status.ts";
import type { GameStatus, Stage } from "../domain/types.ts";
import { TERMINAL_STATUSES } from "../domain/types.ts";
import type { GamePatch, Repos, TxRunner, TxScope } from "../db/ports.ts";
import type { DeleteJobData, GameJobData, QueueName, QueuePort } from "./queue.ts";

export interface PipelineDeps {
  tx: TxRunner;
  queue: QueuePort;
}

export interface NextJob {
  name: QueueName;
  data: GameJobData | DeleteJobData;
  startAfter?: Date | undefined;
}

export async function advance(
  deps: PipelineDeps,
  gameId: string,
  from: GameStatus | readonly GameStatus[],
  to: GameStatus,
  next: NextJob | readonly NextJob[] | null = null,
  patch: GamePatch = {},
  /** Further writes that must commit with the status change (e.g. the original media asset at upload completion). */
  alsoInTx?: (scope: TxScope) => Promise<void>,
): Promise<boolean> {
  const froms: readonly GameStatus[] = typeof from === "string" ? [from] : from;
  for (const f of froms) assertTransition(f, to);
  const jobs: readonly NextJob[] = next === null ? [] : "name" in next ? [next as NextJob] : (next as readonly NextJob[]);
  return deps.tx(async (scope) => {
    const ok = await scope.repos.transition(gameId, froms, to, patch);
    if (!ok) return false;
    if (alsoInTx) await alsoInTx(scope);
    for (const j of jobs) await deps.queue.send(j.name, j.data, { db: scope.queueDb, startAfter: j.startAfter });
    return true;
  });
}

export const PAUSED_MESSAGE = "Processing is paused until tomorrow: today's AI spending limit has been reached.";

/** Daily AI ceiling or the provider's daily quota: the stage re-queues itself for 00:00 UTC and resumes where it stopped. */
export async function pauseUntilTomorrow(deps: PipelineDeps & { now: () => Date }, gameId: string, queue: QueueName): Promise<Date> {
  const until = nextUtcMidnight(deps.now());
  await deps.tx(async ({ repos, queueDb }) => {
    await repos.patchGame(gameId, { pausedUntil: until, error: PAUSED_MESSAGE });
    await deps.queue.send(queue, { gameId }, { db: queueDb, startAfter: until });
  });
  return until;
}

const NON_FINAL: readonly GameStatus[] = ["draft", "uploading", "queued", "ingesting", "analyzing", "scoring", "commentating", "assembling"];

/** Marks a game failed at a stage with a plain message (never a raw provider message). */
export async function failGame(repos: Repos, gameId: string, stage: Stage, message: string): Promise<boolean> {
  return repos.transition(gameId, NON_FINAL, "failed", { failedStage: stage, error: message });
}

export async function failGameWithError(repos: Repos, gameId: string, stage: Stage, error: unknown): Promise<boolean> {
  return failGame(repos, gameId, stage, publicMessage(error));
}

export function isTerminal(status: GameStatus): boolean {
  return (TERMINAL_STATUSES as readonly GameStatus[]).includes(status);
}
