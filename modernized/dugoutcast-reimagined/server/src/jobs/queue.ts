// pg-boss setup: one chain of stage jobs per game (game.ingest -> game.playback || game.analyze -> game.score ->
// game.commentate -> game.assemble -> game.render, plus game.delete) and the crons. expireInSeconds per queue is the
// worst case (pg-boss's default is 900 s). pg-boss keeps its own schema in the same database (no Redis) and shares
// the process's pg Pool through the `db` adapter (critique C7).

import { PgBoss } from "pg-boss";
import type pg from "pg";
import type { Stage } from "../domain/types.ts";

export const QUEUES = {
  ingest: "game.ingest",
  playback: "game.playback",
  analyze: "game.analyze",
  score: "game.score",
  commentate: "game.commentate",
  assemble: "game.assemble",
  render: "game.render",
  delete: "game.delete",
  watchdog: "cron.watchdog",
  retention: "cron.retention",
  alerts: "cron.alerts",
} as const;
export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

export const GAME_QUEUES: readonly QueueName[] = [
  QUEUES.ingest,
  QUEUES.playback,
  QUEUES.analyze,
  QUEUES.score,
  QUEUES.commentate,
  QUEUES.assemble,
  QUEUES.render,
];

export const STAGE_OF_QUEUE: Partial<Record<QueueName, Stage>> = {
  [QUEUES.ingest]: "ingest",
  [QUEUES.playback]: "playback",
  [QUEUES.analyze]: "analyze",
  [QUEUES.score]: "score",
  [QUEUES.commentate]: "commentate",
  [QUEUES.assemble]: "assemble",
  [QUEUES.render]: "render",
  [QUEUES.delete]: "delete",
};

export interface QueuePolicy {
  expireInSeconds: number;
  retryLimit: number;
  retryDelay: number;
  retryBackoff: boolean;
  /** Jobs at a time per worker process; CPU-heavy queues run one at a time. */
  localConcurrency: number;
}

export const QUEUE_POLICIES: Record<QueueName, QueuePolicy> = {
  [QUEUES.ingest]: { expireInSeconds: 600, retryLimit: 2, retryDelay: 15, retryBackoff: true, localConcurrency: 2 },
  [QUEUES.playback]: { expireInSeconds: 10_800, retryLimit: 1, retryDelay: 60, retryBackoff: true, localConcurrency: 1 },
  [QUEUES.analyze]: { expireInSeconds: 7_200, retryLimit: 2, retryDelay: 30, retryBackoff: true, localConcurrency: 2 },
  [QUEUES.score]: { expireInSeconds: 300, retryLimit: 2, retryDelay: 10, retryBackoff: true, localConcurrency: 2 },
  [QUEUES.commentate]: { expireInSeconds: 3_600, retryLimit: 2, retryDelay: 30, retryBackoff: true, localConcurrency: 2 },
  [QUEUES.assemble]: { expireInSeconds: 1_800, retryLimit: 2, retryDelay: 15, retryBackoff: true, localConcurrency: 1 },
  [QUEUES.render]: { expireInSeconds: 5_400, retryLimit: 1, retryDelay: 60, retryBackoff: true, localConcurrency: 1 },
  [QUEUES.delete]: { expireInSeconds: 600, retryLimit: 5, retryDelay: 30, retryBackoff: true, localConcurrency: 2 },
  [QUEUES.watchdog]: { expireInSeconds: 300, retryLimit: 0, retryDelay: 0, retryBackoff: false, localConcurrency: 1 },
  [QUEUES.retention]: { expireInSeconds: 1_800, retryLimit: 1, retryDelay: 300, retryBackoff: false, localConcurrency: 1 },
  [QUEUES.alerts]: { expireInSeconds: 300, retryLimit: 1, retryDelay: 60, retryBackoff: false, localConcurrency: 1 },
};

export const CRONS: { name: QueueName; cron: string }[] = [
  { name: QUEUES.watchdog, cron: "*/5 * * * *" },
  { name: QUEUES.retention, cron: "17 3 * * *" },
  { name: QUEUES.alerts, cron: "0 7 * * *" },
];

export interface GameJobData {
  gameId: string;
}

export interface DeleteJobData extends GameJobData {
  providerFileIds: string[];
  upload: { storageKey: string; uploadId: string } | null;
}

export interface SendOptions {
  /** pg-boss `db` handle from a TxScope, so the job commits with the status change. */
  db?: unknown;
  startAfter?: Date | undefined;
  singletonKey?: string | undefined;
}

export interface QueuePort {
  send(name: QueueName, data: GameJobData | DeleteJobData | Record<string, never>, opts?: SendOptions): Promise<string | null>;
  /** Cancels queued (not yet active) jobs of a game, e.g. when it is deleted. */
  cancelForGame(gameId: string): Promise<number>;
  /** True when a job of this game is queued, retrying or running (the watchdog leaves those alone, RB-071). */
  hasActiveJob(gameId: string): Promise<boolean>;
  ping(): Promise<boolean>;
}

export function createBoss(pool: pg.Pool): PgBoss {
  return new PgBoss({
    db: { executeSql: (text: string, values?: unknown[]) => pool.query(text, values as unknown[]) },
    schema: "pgboss",
  });
}

export async function ensureQueues(boss: PgBoss): Promise<void> {
  for (const [name, p] of Object.entries(QUEUE_POLICIES)) {
    await boss.createQueue(name, {
      expireInSeconds: p.expireInSeconds,
      retryLimit: p.retryLimit,
      retryDelay: p.retryDelay,
      retryBackoff: p.retryBackoff,
    });
  }
}

export function createPgBossQueue(boss: PgBoss): QueuePort {
  return {
    async send(name, data, opts = {}) {
      return boss.send(name, data, {
        ...(opts.db ? { db: opts.db as never } : {}),
        ...(opts.startAfter ? { startAfter: opts.startAfter } : {}),
        ...(opts.singletonKey ? { singletonKey: opts.singletonKey } : {}),
      });
    },
    async cancelForGame(gameId) {
      let n = 0;
      for (const name of GAME_QUEUES) {
        const jobs = await boss.findJobs<GameJobData>(name, { data: { gameId }, queued: true });
        const ids = jobs.map((j) => j.id);
        if (ids.length) {
          await boss.cancel(name, ids);
          n += ids.length;
        }
      }
      return n;
    },
    async hasActiveJob(gameId) {
      for (const name of GAME_QUEUES) {
        const jobs = await boss.findJobs<GameJobData>(name, { data: { gameId } });
        if (jobs.some((j) => j.state === "created" || j.state === "retry" || j.state === "active")) return true;
      }
      return false;
    },
    async ping() {
      try {
        return await boss.isInstalled();
      } catch {
        return false;
      }
    },
  };
}

export interface MemoryJob {
  id: string;
  name: QueueName;
  data: GameJobData | DeleteJobData | Record<string, never>;
  startAfter: Date | null;
  state: "created" | "active" | "completed" | "cancelled" | "failed";
}

export interface MemoryQueue extends QueuePort {
  readonly jobs: MemoryJob[];
  /** Jobs not yet taken, in send order. */
  pending(): MemoryJob[];
}

export function createMemoryQueue(): MemoryQueue {
  const jobs: MemoryJob[] = [];
  let n = 0;
  return {
    jobs,
    pending: () => jobs.filter((j) => j.state === "created"),
    async send(name, data, opts = {}) {
      const id = `job-${++n}`;
      jobs.push({ id, name, data: structuredClone(data), startAfter: opts.startAfter ?? null, state: "created" });
      return id;
    },
    async cancelForGame(gameId) {
      let c = 0;
      for (const j of jobs) {
        if (j.state === "created" && (j.data as GameJobData).gameId === gameId) {
          j.state = "cancelled";
          c++;
        }
      }
      return c;
    },
    async hasActiveJob(gameId) {
      return jobs.some((j) => (j.state === "created" || j.state === "active") && (j.data as GameJobData).gameId === gameId);
    },
    async ping() {
      return true;
    },
  };
}
