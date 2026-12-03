// Deleting a game deletes everything (RB-065): the rows go first, in the same transaction that enqueues game.delete,
// so the owner sees it gone at once and running stages exit at their next re-read; the job then cancels queued jobs,
// aborts unfinished multipart uploads, deletes every storage object under the game's prefix and every file the AI
// provider still holds. The retention job deletes old games through the same path (RB-072).

import type { DeletedGameInfo, Repos, TxRunner } from "../../db/ports.ts";
import { gamePrefix } from "../../storage/port.ts";
import type { StageContext } from "../context.ts";
import { QUEUES, type DeleteJobData, type QueuePort } from "../queue.ts";

export async function deleteGameAndEnqueue(
  deps: { tx: TxRunner; queue: QueuePort },
  select: (repos: Repos) => Promise<DeletedGameInfo | null>,
): Promise<DeletedGameInfo | null> {
  return deps.tx(async ({ repos, queueDb }) => {
    const info = await select(repos);
    if (!info) return null;
    const data: DeleteJobData = { gameId: info.id, providerFileIds: info.providerFileIds, upload: info.upload };
    await deps.queue.send(QUEUES.delete, data, { db: queueDb });
    return info;
  });
}

export async function runDeleteGame(ctx: Pick<StageContext, "queue" | "storage" | "ai" | "repos" | "log">, data: DeleteJobData): Promise<void> {
  const prefix = gamePrefix(data.gameId);
  await ctx.queue.cancelForGame(data.gameId);
  if (data.upload) {
    try {
      await ctx.storage.abortMultipart(data.upload.storageKey, data.upload.uploadId);
    } catch {
      /* already completed or aborted */
    }
  }
  for (const u of await ctx.storage.listMultipartUploads(prefix)) await ctx.storage.abortMultipart(u.key, u.uploadId);
  const removed = await ctx.storage.deletePrefix(prefix);
  for (const id of data.providerFileIds) await ctx.ai.observer.deleteFile(id);
  await ctx.repos.deleteGameById(data.gameId);
  ctx.log.info({ gameId: data.gameId, stage: "delete", objects: removed, providerFiles: data.providerFileIds.length }, "game deleted");
}
