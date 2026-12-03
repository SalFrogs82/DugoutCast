// Play log (RB-030) and owner corrections (RB-068, P1: not implemented yet; the engine's rescoreFrom() is ready).

import type { FastifyInstance } from "fastify";
import { sortPlays } from "../../domain/engine/replay.ts";
import { toPlayDto } from "../dto.ts";
import { notImplemented } from "../errors.ts";
import { ownedGame, requireUser, type IdParams, type RouteDeps } from "./context.ts";

export async function registerPlayRoutes(app: FastifyInstance, deps: RouteDeps): Promise<void> {
  app.get<{ Params: IdParams }>("/api/games/:id/plays", async (req) => {
    const user = await requireUser(deps, req);
    const g = await ownedGame(deps, user, req.params.id);
    return sortPlays(await deps.repos.listPlays(g.id)).map(toPlayDto);
  });

  // RB-068 (P1): insert / correct / remove a play, re-derive state from it, regenerate the affected half-innings.
  app.post<{ Params: IdParams }>("/api/games/:id/plays", async (req) => {
    const user = await requireUser(deps, req);
    await ownedGame(deps, user, req.params.id);
    throw notImplemented("Adding a play");
  });
  app.patch<{ Params: IdParams & { playId: string } }>("/api/games/:id/plays/:playId", async (req) => {
    const user = await requireUser(deps, req);
    await ownedGame(deps, user, req.params.id);
    throw notImplemented("Correcting a play");
  });
  app.delete<{ Params: IdParams & { playId: string } }>("/api/games/:id/plays/:playId", async (req) => {
    const user = await requireUser(deps, req);
    await ownedGame(deps, user, req.params.id);
    throw notImplemented("Removing a play");
  });
}
