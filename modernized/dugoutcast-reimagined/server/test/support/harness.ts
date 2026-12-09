// One harness for acceptance tests: the real Fastify app and the real stage code, on in-memory repositories, the
// memory queue, the local storage driver (signed URLs served by the app), fake auth and fake AI ports. `drain()`
// runs queued jobs the way pg-boss would (including retries and the final-failure path).

import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { createFakeAi } from "../../src/ai/fake/index.ts";
import { createGuard, createMemorySlots, type Guard } from "../../src/ai/guard.ts";
import type { AiPorts } from "../../src/ai/ports.ts";
import { buildApp } from "../../src/api/app.ts";
import { createFakeAuth, SESSION_COOKIE, type SessionUser } from "../../src/api/auth.ts";
import type { RateLimiter } from "../../src/api/rate-limit.ts";
import type { Config, Role } from "../../src/config.ts";
import { createMemoryRepos, createMemoryTxRunner, type MemoryRepos } from "../../src/db/memory.ts";
import type { TxRunner } from "../../src/db/ports.ts";
import type { GameSetup } from "../../src/domain/types.ts";
import type { MediaPort, StageContext } from "../../src/jobs/context.ts";
import { createMemoryQueue, QUEUE_POLICIES, QUEUES, type DeleteJobData, type GameJobData, type MemoryQueue, type QueueName } from "../../src/jobs/queue.ts";
import { runDeleteGame } from "../../src/jobs/stages/delete-game.ts";
import { runStageJob } from "../../src/jobs/worker.ts";
import { silentLogger } from "../../src/logger.ts";
import { createCapturingMailer } from "../../src/mail.ts";
import { createLocalStorage, deriveSigningKey, type LocalStorage } from "../../src/storage/local.ts";
import type { StoragePort } from "../../src/storage/port.ts";
import { createMediaPort } from "../../src/wiring.ts";
import { testConfig } from "./env.ts";

export const USER_A: SessionUser = { userId: "user-a", email: "parent@example.com" };
export const USER_B: SessionUser = { userId: "user-b", email: "coach@example.com" };
const TOKENS: Record<string, SessionUser> = { "fake-session-a": USER_A, "fake-session-b": USER_B };

export const SETUP: GameSetup = {
  homeTeam: "Eagles",
  awayTeam: "Hawks",
  ourSide: "home",
  roster: [{ jersey: "7", name: "Jordan Lee" }],
  opponentRoster: [],
  scheduledInnings: 7,
  announcerStyle: "national_tv",
  tiebreakerRunner: true,
};

export interface HarnessOptions {
  env?: Record<string, string | undefined>;
  /** Config role (default "dev"; "api" allows a missing GEMINI_API_KEY, RB-060). */
  role?: Role;
  ai?: AiPorts;
  now?: () => Date;
  storage?: (base: LocalStorage) => StoragePort;
  media?: MediaPort;
  aiLimiter?: RateLimiter;
  ssePollMs?: number;
}

export interface Harness {
  config: Config;
  repos: MemoryRepos;
  tx: TxRunner;
  queue: MemoryQueue;
  storage: StoragePort;
  local: LocalStorage;
  ai: AiPorts;
  guard: Guard;
  app: FastifyInstance;
  ctx: StageContext;
  mailer: ReturnType<typeof createCapturingMailer>;
  request(method: string, url: string, opts?: { as?: SessionUser | null; body?: unknown; headers?: Record<string, string> }): Promise<LightMyRequestResponse>;
  /** Creates a game for the user through the API and returns its id. */
  createGame(as?: SessionUser, setup?: Partial<GameSetup>): Promise<string>;
  /** Puts a local file (or placeholder bytes) in storage as the game's original and queues it with a game.ingest job. */
  attachFilm(gameId: string, path?: string): Promise<void>;
  /** Runs queued jobs (FIFO, ignoring startAfter unless `respectStartAfter`) until none are left or `max` ran. */
  drain(opts?: { max?: number; only?: QueueName[]; respectStartAfter?: boolean }): Promise<{ ran: string[]; errors: unknown[] }>;
  close(): Promise<void>;
}

export async function createHarness(opts: HarnessOptions = {}): Promise<Harness> {
  const config = testConfig(opts.env ?? {}, opts.role ?? "dev");
  const now = opts.now ?? (() => new Date());
  const repos = createMemoryRepos(now);
  const tx = createMemoryTxRunner(repos);
  const queue = createMemoryQueue();
  const local = createLocalStorage({ dataDir: join(config.storage.dataDir, "storage"), baseUrl: config.appUrl, signingKey: deriveSigningKey(config.authSecret), now });
  const storage = opts.storage ? opts.storage(local) : local;
  const ai = opts.ai ?? createFakeAi();
  const guard = createGuard({
    ledger: repos,
    attempts: repos,
    slots: createMemorySlots(4),
    prices: config.ai.prices,
    limits: { maxGameUsd: config.ai.maxGameUsd, maxDailyUsd: config.ai.maxDailyUsd },
    now,
    retry: { attempts: 2, baseDelayMs: 1, maxDelayMs: 2, timeoutMs: 10_000 },
  });
  const workDir = join(config.storage.dataDir, "work");
  await mkdir(workDir, { recursive: true });
  const mailer = createCapturingMailer();
  const ctx: StageContext = {
    config,
    repos,
    tx,
    queue,
    storage,
    ai,
    guard,
    media: opts.media ?? createMediaPort(config, repos, storage, workDir),
    workDir,
    log: silentLogger(),
    now,
  };
  const app = await buildApp({
    config,
    repos,
    tx,
    storage,
    auth: createFakeAuth(TOKENS),
    queue,
    now,
    sse: { pollMs: opts.ssePollMs ?? 20, heartbeatMs: 15_000 },
    ...(opts.aiLimiter ? { aiLimiter: opts.aiLimiter } : {}),
  });
  // buildApp registers the local driver's routes when the port is the driver itself; a test wrapper gets them here.
  if (!("registerRoutes" in storage)) await local.registerRoutes(app, config.appOrigin);

  const tokenOf = (u: SessionUser) => Object.entries(TOKENS).find(([, v]) => v.userId === u.userId)![0];

  const h: Harness = {
    config,
    repos,
    tx,
    queue,
    storage,
    local,
    ai,
    guard,
    app,
    ctx,
    mailer,
    async request(method, url, o = {}) {
      const as = o.as === undefined ? USER_A : o.as;
      const headers: Record<string, string> = { origin: config.appOrigin, ...(o.headers ?? {}) };
      if (as) headers.cookie = `${SESSION_COOKIE}=${tokenOf(as)}`;
      if (o.body !== undefined) headers["content-type"] ??= "application/json";
      return app.inject({
        method: method as "GET",
        url,
        headers,
        ...(o.body !== undefined ? { payload: typeof o.body === "string" ? o.body : JSON.stringify(o.body) } : {}),
      });
    },
    async createGame(as = USER_A, setup = {}) {
      const res = await h.request("POST", "/api/games", { as, body: { ...SETUP, ...setup } });
      if (res.statusCode !== 201) throw new Error(`create game failed: ${res.statusCode} ${res.body}`);
      return res.json().id as string;
    },
    async attachFilm(gameId, path) {
      const { readFile } = await import("node:fs/promises");
      const key = `games/${gameId}/original.mp4`;
      const bytes = path ? await readFile(path) : new TextEncoder().encode("placeholder film for a faked media port");
      await storage.put(key, bytes, "video/mp4");
      await repos.upsertMedia({ gameId, kind: "original", ref: "", storageKey: key, contentType: "video/mp4", sizeBytes: bytes.length, durationSec: null });
      await repos.transition(gameId, ["draft"], "uploading");
      await repos.transition(gameId, ["uploading"], "queued");
      await queue.send(QUEUES.ingest, { gameId });
    },
    async drain(o = {}) {
      const ran: string[] = [];
      const errors: unknown[] = [];
      const attempts = new Map<string, number>();
      const max = o.max ?? 200;
      for (let i = 0; i < max; i++) {
        const job = queue
          .pending()
          .find((j) => (!o.only || o.only.includes(j.name)) && (!o.respectStartAfter || !j.startAfter || j.startAfter <= now()));
        if (!job) break;
        job.state = "active";
        ran.push(job.name);
        try {
          if (job.name === QUEUES.delete) await runDeleteGame(ctx, job.data as DeleteJobData);
          else {
            const retryCount = attempts.get(job.id) ?? 0;
            await runStageJob({ ctx, mailer }, job.name, job.data as GameJobData, { retryCount, retryLimit: QUEUE_POLICIES[job.name].retryLimit });
          }
          job.state = "completed";
        } catch (e) {
          errors.push(e);
          const used = (attempts.get(job.id) ?? 0) + 1;
          attempts.set(job.id, used);
          job.state = used > QUEUE_POLICIES[job.name].retryLimit ? "failed" : "created";
        }
      }
      return { ran, errors };
    },
    async close() {
      await app.close();
      await rm(config.storage.dataDir, { recursive: true, force: true });
    },
  };
  return h;
}

/** Uploads bytes through the real multipart flow: start, PUT each part to its signed URL, complete. */
export async function uploadThroughApi(h: Harness, gameId: string, bytes: Uint8Array, declared?: { sizeBytes?: number; contentType?: string }) {
  const start = await h.request("POST", `/api/games/${gameId}/upload`, {
    body: { fileName: "game.mp4", sizeBytes: declared?.sizeBytes ?? bytes.length, contentType: declared?.contentType ?? "video/mp4", lastModified: 1_700_000_000_000 },
  });
  if (start.statusCode !== 200) return { start, complete: null };
  const { uploadId, partSizeBytes, parts } = start.json() as { uploadId: string; partSizeBytes: number; parts: { partNumber: number; url: string }[] };
  const etags: { partNumber: number; etag: string }[] = [];
  for (const p of parts) {
    const chunk = bytes.subarray((p.partNumber - 1) * partSizeBytes, p.partNumber * partSizeBytes);
    if (chunk.length === 0) continue;
    const u = new URL(p.url);
    const res = await h.app.inject({ method: "PUT", url: `${u.pathname}${u.search}`, payload: Buffer.from(chunk), headers: { "content-type": "application/octet-stream" } });
    etags.push({ partNumber: p.partNumber, etag: String(res.headers.etag ?? "") });
  }
  const complete = await h.request("POST", `/api/games/${gameId}/upload/complete`, { body: { uploadId, parts: etags } });
  return { start, complete, uploadId };
}
