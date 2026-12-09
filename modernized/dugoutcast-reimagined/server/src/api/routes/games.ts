// /api/games, /api/games/{id}, retry (RB-069), events (RB-062).

import type { FastifyInstance } from "fastify";
import { isRetryable } from "../../domain/status.ts";
import type { GameSetup } from "../../domain/types.ts";
import { advance } from "../../jobs/pipeline.ts";
import { QUEUES } from "../../jobs/queue.ts";
import { deleteGameAndEnqueue } from "../../jobs/stages/delete-game.ts";
import { GameSetupPatchSchema, GameSetupSchema } from "../contract.ts";
import { toGameDto } from "../dto.ts";
import { conflict, notFound, parseOr422, unavailable, unprocessable } from "../errors.ts";
import { streamGameEvents } from "../sse.ts";
import { ownedGame, requireUser, type IdParams, type RouteDeps } from "./context.ts";

export const AI_UNCONFIGURED_MESSAGE = "Game processing is not available: the AI service is not configured on this server.";

/** RB-056: a picked announcer must have a voice set up on this server (the list in GET /api/announcers). */
function requireVoicesSetUp(deps: RouteDeps, voices: GameSetup["voices"]): void {
  if (!voices) return;
  const configured = deps.config.ai.elevenlabs?.voices ?? {};
  const fields: Record<string, string> = {};
  for (const role of ["play_by_play", "color"] as const) {
    if (!configured[voices[role]]) fields[`voices.${role}`] = "this announcer's voice is not available";
  }
  if (Object.keys(fields).length) throw unprocessable("Some fields are not valid", fields);
}

export async function registerGameRoutes(app: FastifyInstance, deps: RouteDeps): Promise<void> {
  const dto = async (id: string) => {
    const g = await deps.repos.getGameById(id);
    if (!g) throw notFound();
    return toGameDto(g, await deps.repos.listProgress(id));
  };

  app.post("/api/games", async (req, reply) => {
    const user = await requireUser(deps, req);
    if (!deps.config.ai.configured) throw unavailable(AI_UNCONFIGURED_MESSAGE); // RB-060
    const setup = parseOr422(GameSetupSchema, req.body) as GameSetup;
    requireVoicesSetUp(deps, setup.voices);
    const g = await deps.repos.createGame(user.userId, setup);
    return reply.code(201).send(toGameDto(g, []));
  });

  app.get("/api/games", async (req) => {
    const user = await requireUser(deps, req);
    const games = await deps.repos.listGames(user.userId);
    return Promise.all(games.map(async (g) => toGameDto(g, await deps.repos.listProgress(g.id))));
  });

  app.get<{ Params: IdParams }>("/api/games/:id", async (req) => {
    const user = await requireUser(deps, req);
    const g = await ownedGame(deps, user, req.params.id);
    return toGameDto(g, await deps.repos.listProgress(g.id));
  });

  app.patch<{ Params: IdParams }>("/api/games/:id", async (req) => {
    const user = await requireUser(deps, req);
    const g = await ownedGame(deps, user, req.params.id);
    const patch = parseOr422(GameSetupPatchSchema, req.body ?? {});
    const merged = parseOr422(GameSetupSchema, { ...g.setup, ...patch }) as GameSetup;
    if ("voices" in patch) requireVoicesSetUp(deps, merged.voices);
    const updated = await deps.repos.updateSetup(user.userId, g.id, merged);
    if (!updated) throw notFound();
    return toGameDto(updated, await deps.repos.listProgress(g.id));
  });

  // RB-065: rows go now (with the game.delete job, in one transaction); storage and provider files go in the job.
  app.delete<{ Params: IdParams }>("/api/games/:id", async (req, reply) => {
    const user = await requireUser(deps, req);
    await ownedGame(deps, user, req.params.id);
    const info = await deleteGameAndEnqueue(deps, (repos) => repos.deleteGameForOwner(user.userId, req.params.id));
    if (!info) throw notFound();
    return reply.code(204).send();
  });

  // RB-069: failed units go back to pending with a fresh attempt budget; finished units are kept and skipped.
  app.post<{ Params: IdParams }>("/api/games/:id/retry", async (req, reply) => {
    const user = await requireUser(deps, req);
    const g = await ownedGame(deps, user, req.params.id);
    if (!isRetryable(g.status)) throw conflict("Only a failed game or one that needs review can be retried");
    deps.aiLimiter.hit(user.userId, "ai");
    const ok = await advance(
      deps,
      g.id,
      g.status,
      "queued",
      { name: QUEUES.ingest, data: { gameId: g.id } },
      { failedStage: null, error: null, pausedUntil: null },
      async ({ repos }) => repos.resetFailedUnits(g.id),
    );
    if (!ok) throw conflict("The game changed while retrying; reload and try again");
    return reply.code(202).send(await dto(g.id));
  });

  app.get<{ Params: IdParams }>("/api/games/:id/events", async (req, reply) => {
    const user = await requireUser(deps, req);
    const g = await ownedGame(deps, user, req.params.id);
    await streamGameEvents(deps.repos, g.id, req, reply, deps.sse);
  });
}
