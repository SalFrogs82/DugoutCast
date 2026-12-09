// What every route module receives, plus the two checks every /api/games/** route makes: a session (401) and
// ownership through the repository (404 for a foreign or missing id, RB-064).

import type { FastifyRequest } from "fastify";
import type { Config } from "../../config.ts";
import type { GameRecord, Repos, TxRunner } from "../../db/ports.ts";
import type { QueuePort } from "../../jobs/queue.ts";
import type { StoragePort } from "../../storage/port.ts";
import type { AuthPort, SessionUser } from "../auth.ts";
import { notFound, unauthorized } from "../errors.ts";
import type { RateLimiter } from "../rate-limit.ts";
import type { SseOptions } from "../sse.ts";

export interface RouteDeps {
  config: Config;
  repos: Repos;
  tx: TxRunner;
  storage: StoragePort;
  auth: AuthPort;
  queue: QueuePort;
  aiLimiter: RateLimiter;
  sse: SseOptions;
  now: () => Date;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function requireUser(deps: RouteDeps, req: FastifyRequest): Promise<SessionUser> {
  const user = await deps.auth.getSession(req);
  if (!user) throw unauthorized();
  return user;
}

/** The caller's game or 404; a malformed id is a 404 too (no existence leak, and never a 500 from a uuid cast). */
export async function ownedGame(deps: RouteDeps, user: SessionUser, id: string): Promise<GameRecord> {
  if (!UUID.test(id)) throw notFound();
  const g = await deps.repos.getGame(user.userId, id);
  if (!g) throw notFound();
  return g;
}

export type IdParams = { id: string };
