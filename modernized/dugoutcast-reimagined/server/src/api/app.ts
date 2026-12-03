// buildApp({ config, repos, tx, storage, auth, queue }) for production and tests. The api never runs AI work in a
// request: it validates, writes, enqueues and streams progress.

import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from "fastify";
import type { Config } from "../config.ts";
import type { Repos, TxRunner } from "../db/ports.ts";
import type { QueuePort } from "../jobs/queue.ts";
import type { Logger } from "../logger.ts";
import type { LocalStorage } from "../storage/local.ts";
import type { StoragePort } from "../storage/port.ts";
import type { AuthPort } from "./auth.ts";
import { installCsrfGuard } from "./csrf.ts";
import { installErrorHandler } from "./errors.ts";
import { createRateLimiter, type RateLimiter } from "./rate-limit.ts";
import { registerCommentaryRoutes } from "./routes/commentary.ts";
import type { RouteDeps } from "./routes/context.ts";
import { registerGameRoutes } from "./routes/games.ts";
import { registerMediaRoutes } from "./routes/media.ts";
import { registerMetaRoutes } from "./routes/meta.ts";
import { registerPlayRoutes } from "./routes/plays.ts";
import { registerUploadRoutes } from "./routes/upload.ts";

export interface AppDeps {
  config: Config;
  repos: Repos;
  tx: TxRunner;
  storage: StoragePort;
  auth: AuthPort;
  queue: QueuePort;
  logger?: Logger | undefined;
  now?: (() => Date) | undefined;
  /** SSE poll and heartbeat intervals (defaults 1 s and 15 s). */
  sse?: { pollMs?: number; heartbeatMs?: number } | undefined;
  /** Rate limiter for AI-triggering endpoints (default 30 per user per minute, RB-067). */
  aiLimiter?: RateLimiter | undefined;
  /** Built web app to serve (web/dist); omitted in tests and when the web app is served elsewhere. */
  webDist?: string | null | undefined;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    ...(deps.logger ? { loggerInstance: deps.logger as unknown as FastifyBaseLogger } : { logger: false }),
    bodyLimit: 1024 * 1024,
    trustProxy: true,
  });

  const webDist = deps.webDist ? resolve(deps.webDist) : null;
  const serveWeb = webDist !== null && existsSync(join(webDist, "index.html"));
  installErrorHandler(app, serveWeb ? { spaFallback: (_req, reply) => reply.sendFile("index.html") } : {});
  installCsrfGuard(app, deps.config.appOrigin);

  const routeDeps: RouteDeps = {
    config: deps.config,
    repos: deps.repos,
    tx: deps.tx,
    storage: deps.storage,
    auth: deps.auth,
    queue: deps.queue,
    now: deps.now ?? (() => new Date()),
    aiLimiter: deps.aiLimiter ?? createRateLimiter({ limit: 30, windowMs: 60_000 }),
    sse: { pollMs: deps.sse?.pollMs ?? 1000, heartbeatMs: deps.sse?.heartbeatMs ?? 15_000, now: deps.now ?? (() => new Date()) },
  };

  if (deps.auth.register) await deps.auth.register(app);
  if (deps.storage.driver === "local" && "registerRoutes" in deps.storage) {
    await (deps.storage as LocalStorage).registerRoutes(app, deps.config.appOrigin);
  }
  await registerMetaRoutes(app, routeDeps);
  await registerGameRoutes(app, routeDeps);
  await registerUploadRoutes(app, routeDeps);
  await registerPlayRoutes(app, routeDeps);
  await registerCommentaryRoutes(app, routeDeps);
  await registerMediaRoutes(app, routeDeps);

  if (serveWeb) {
    await app.register(fastifyStatic, { root: webDist!, wildcard: false, index: ["index.html"] });
  }
  return app;
}
