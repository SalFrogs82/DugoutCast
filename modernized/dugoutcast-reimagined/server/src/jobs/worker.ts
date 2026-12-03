// pg-boss consumers: one handler per stage queue, plus game.delete and the crons. A stage that throws is retried by
// pg-boss (per-queue policy); after the last attempt the game becomes `failed` at that stage with a plain message
// (never the raw error) and the admins get an email (critique M6).

import type { PgBoss } from "pg-boss";
import type { Mailer } from "../mail.ts";
import { sendDailyCostSummary, sendFailedGameAlert } from "./cron/alerts.ts";
import { runRetention } from "./cron/retention.ts";
import { runWatchdog } from "./cron/watchdog.ts";
import type { StageContext } from "./context.ts";
import { failGameWithError } from "./pipeline.ts";
import { CRONS, QUEUE_POLICIES, QUEUES, STAGE_OF_QUEUE, type DeleteJobData, type GameJobData, type QueueName } from "./queue.ts";
import { runAnalyze } from "./stages/analyze.ts";
import { runAssemble } from "./stages/assemble.ts";
import { runCommentate } from "./stages/commentate.ts";
import { runDeleteGame } from "./stages/delete-game.ts";
import { runIngest } from "./stages/ingest.ts";
import { runPlayback } from "./stages/playback.ts";
import { runRender } from "./stages/render.ts";
import { runScore } from "./stages/score.ts";

type StageHandler = (ctx: StageContext, data: GameJobData) => Promise<void>;

export const STAGE_HANDLERS: Record<string, StageHandler> = {
  [QUEUES.ingest]: runIngest,
  [QUEUES.playback]: runPlayback,
  [QUEUES.analyze]: runAnalyze,
  [QUEUES.score]: runScore,
  [QUEUES.commentate]: runCommentate,
  [QUEUES.assemble]: runAssemble,
  [QUEUES.render]: runRender,
};

export interface WorkerDeps {
  ctx: StageContext;
  mailer: Mailer;
}

/**
 * Runs one stage job; on its final failed attempt marks the game failed and alerts. Exported for tests, which drive
 * stages without pg-boss.
 */
export async function runStageJob(
  deps: WorkerDeps,
  queue: QueueName,
  data: GameJobData,
  attempt: { retryCount: number; retryLimit: number; signal?: AbortSignal | undefined },
): Promise<void> {
  const handler = STAGE_HANDLERS[queue];
  if (!handler) throw new Error(`no handler for ${queue}`);
  const ctx: StageContext = { ...deps.ctx, signal: attempt.signal, log: deps.ctx.log.child({ gameId: data.gameId, stage: STAGE_OF_QUEUE[queue], job: queue }) };
  try {
    await handler(ctx, data);
  } catch (e) {
    const final = attempt.retryCount >= attempt.retryLimit;
    ctx.log.error({ err: { name: (e as Error).name }, attempt: attempt.retryCount, final }, "stage job failed");
    if (final) {
      const stage = STAGE_OF_QUEUE[queue] ?? "ingest";
      if (stage === "render") {
        await deps.ctx.repos.patchGame(data.gameId, { broadcastStatus: "failed" });
      } else if (await failGameWithError(deps.ctx.repos, data.gameId, stage, e)) {
        const g = await deps.ctx.repos.getGameById(data.gameId);
        if (g) await sendFailedGameAlert(deps.mailer, deps.ctx.config.adminEmails, g).catch(() => undefined);
      }
    }
    throw e;
  }
}

export async function registerWorkers(boss: PgBoss, deps: WorkerDeps): Promise<void> {
  const { ctx } = deps;
  for (const name of Object.keys(STAGE_HANDLERS) as QueueName[]) {
    await boss.work(name, { localConcurrency: QUEUE_POLICIES[name].localConcurrency, batchSize: 1, includeMetadata: true }, async (jobs) => {
      for (const job of jobs) {
        await runStageJob(deps, name, job.data as GameJobData, { retryCount: job.retryCount, retryLimit: job.retryLimit, signal: job.signal });
      }
    });
  }
  await boss.work<DeleteJobData>(QUEUES.delete, { localConcurrency: QUEUE_POLICIES[QUEUES.delete].localConcurrency, batchSize: 1 }, async (jobs) => {
    for (const job of jobs) await runDeleteGame(ctx, job.data);
  });
  await boss.work(QUEUES.watchdog, { batchSize: 1 }, async () => {
    const failed = await runWatchdog({ repos: ctx.repos, queue: ctx.queue, now: ctx.now, stuckAfterMin: ctx.config.stuckAfterMin });
    for (const id of failed) {
      const g = await ctx.repos.getGameById(id);
      if (g) await sendFailedGameAlert(deps.mailer, ctx.config.adminEmails, g).catch(() => undefined);
    }
  });
  await boss.work(QUEUES.retention, { batchSize: 1 }, async () => {
    await runRetention({ repos: ctx.repos, tx: ctx.tx, queue: ctx.queue, now: ctx.now, retentionDays: ctx.config.retentionDays });
  });
  await boss.work(QUEUES.alerts, { batchSize: 1 }, async () => {
    await sendDailyCostSummary({ repos: ctx.repos, mailer: deps.mailer, adminEmails: ctx.config.adminEmails, now: ctx.now });
  });
  for (const c of CRONS) await boss.schedule(c.name, c.cron, null, { tz: "UTC" });
}
