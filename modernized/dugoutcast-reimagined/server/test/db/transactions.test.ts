// The status change and the next job commit or roll back together (critique H3), through pg-boss sharing our pool;
// global model slots are Postgres advisory locks (critique M2).

import type { PgBoss } from "pg-boss";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPgSlots } from "../../src/db/slots.ts";
import { advance } from "../../src/jobs/pipeline.ts";
import { createBoss, createPgBossQueue, ensureQueues, QUEUES, type QueuePort } from "../../src/jobs/queue.ts";
import { deleteGameAndEnqueue } from "../../src/jobs/stages/delete-game.ts";
import { createTestDb, createUser, DB_SETUP, type TestDb } from "./support.ts";

let t: TestDb;
let boss: PgBoss;
let queue: QueuePort;
let owner: string;
beforeAll(async () => {
  t = await createTestDb();
  owner = await createUser(t.pool, "tx-user");
  boss = createBoss(t.pool);
  boss.on("error", () => undefined);
  await boss.start();
  await ensureQueues(boss);
  queue = createPgBossQueue(boss);
});
afterAll(async () => {
  await boss?.stop({ graceful: false, timeout: 1000 });
  await t?.drop();
});

describe("transactional enqueue", () => {
  it("advance() commits the status change and the job together", async () => {
    const g = await t.repos.createGame(owner, DB_SETUP);
    await t.repos.transition(g.id, ["draft"], "uploading");
    const ok = await advance({ tx: t.tx, queue }, g.id, "uploading", "queued", { name: QUEUES.ingest, data: { gameId: g.id } });
    expect(ok).toBe(true);
    expect((await t.repos.getGameById(g.id))!.status).toBe("queued");
    expect(await queue.hasActiveJob(g.id)).toBe(true);
  });

  it("a failure inside the transaction leaves neither the status change nor the job", async () => {
    const g = await t.repos.createGame(owner, DB_SETUP);
    await t.repos.transition(g.id, ["draft"], "uploading");
    await expect(
      advance({ tx: t.tx, queue }, g.id, "uploading", "queued", { name: QUEUES.ingest, data: { gameId: g.id } }, {}, async () => {
        throw new Error("crash between the writes");
      }),
    ).rejects.toThrow("crash");
    expect((await t.repos.getGameById(g.id))!.status).toBe("uploading");
    expect(await queue.hasActiveJob(g.id)).toBe(false);
  });

  it("deleting a game removes its rows and enqueues game.delete in one transaction; queued jobs can be cancelled", async () => {
    const g = await t.repos.createGame(owner, DB_SETUP);
    await queue.send(QUEUES.analyze, { gameId: g.id });
    const info = await deleteGameAndEnqueue({ tx: t.tx, queue }, (repos) => repos.deleteGameForOwner(owner, g.id));
    expect(info?.id).toBe(g.id);
    expect(await t.repos.getGameById(g.id)).toBeNull();
    const deletes = await boss.findJobs(QUEUES.delete, { data: { gameId: g.id } });
    expect(deletes).toHaveLength(1);
    expect(await queue.cancelForGame(g.id)).toBe(1);
    expect(await queue.hasActiveJob(g.id)).toBe(false);
  });
});

describe("global model slots", () => {
  it("a model with one slot admits one call at a time across connections", async () => {
    const slots = createPgSlots(t.pool, () => 1, 20);
    const release = await slots.acquire("test-model");
    const blocked = slots.acquire("test-model", AbortSignal.timeout(150));
    await expect(blocked).rejects.toBeDefined();
    await release();
    const again = await slots.acquire("test-model", AbortSignal.timeout(1000));
    await again();
  });
});
