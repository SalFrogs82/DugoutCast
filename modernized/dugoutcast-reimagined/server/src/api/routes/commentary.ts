// Commentary lines in time order (with audio readiness) and regeneration (RB-048, RB-049: P1, not implemented yet).
// Regeneration endpoints are AI-triggering, so the per-user rate limit (RB-067) applies before anything else.

import type { FastifyInstance } from "fastify";
import { RegenerateSchema } from "../contract.ts";
import { toLineDto } from "../dto.ts";
import { notImplemented, parseOr422 } from "../errors.ts";
import { ownedGame, requireUser, type IdParams, type RouteDeps } from "./context.ts";

export async function registerCommentaryRoutes(app: FastifyInstance, deps: RouteDeps): Promise<void> {
  app.get<{ Params: IdParams }>("/api/games/:id/commentary", async (req) => {
    const user = await requireUser(deps, req);
    const g = await ownedGame(deps, user, req.params.id);
    const lines = await deps.repos.listLines(g.id);
    return lines.sort((a, b) => a.startSec - b.startSec).map(toLineDto);
  });

  app.post<{ Params: IdParams }>("/api/games/:id/commentary/regenerate", async (req) => {
    const user = await requireUser(deps, req);
    await ownedGame(deps, user, req.params.id);
    deps.aiLimiter.hit(user.userId, "ai");
    parseOr422(RegenerateSchema, req.body ?? {});
    throw notImplemented("Regenerating commentary"); // RB-049
  });

  app.post<{ Params: IdParams & { lineId: string } }>("/api/games/:id/commentary/:lineId/regenerate", async (req) => {
    const user = await requireUser(deps, req);
    await ownedGame(deps, user, req.params.id);
    deps.aiLimiter.hit(user.userId, "ai");
    throw notImplemented("Regenerating a line"); // RB-048
  });
}
