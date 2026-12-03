// Daily: games created more than RETENTION_DAYS ago are deleted exactly as RB-065 deletes a game (RB-072).

import type { Repos, TxRunner } from "../../db/ports.ts";
import type { QueuePort } from "../queue.ts";
import { deleteGameAndEnqueue } from "../stages/delete-game.ts";

export async function runRetention(deps: { repos: Repos; tx: TxRunner; queue: QueuePort; now: () => Date; retentionDays: number }): Promise<string[]> {
  const cutoff = new Date(deps.now().getTime() - deps.retentionDays * 86_400_000);
  const deleted: string[] = [];
  for (const id of await deps.repos.findCreatedBefore(cutoff)) {
    const info = await deleteGameAndEnqueue(deps, (repos) => repos.deleteGameById(id));
    if (info) deleted.push(info.id);
  }
  return deleted;
}
