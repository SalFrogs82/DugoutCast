// Signed media (RB-064, RB-113): 302 to a URL that expires within 1 hour, or `{ url, expiresAt }` for
// `Accept: application/json`. Broadcast render request (RB-054): 202, with its own status on the game.

import type { FastifyInstance } from "fastify";
import { QUEUES } from "../../jobs/queue.ts";
import { API_MEDIA_KINDS } from "../../domain/types.ts";
import { MAX_SIGNED_URL_SEC } from "../../storage/port.ts";
import { MEDIA_KIND_PARAM } from "../contract.ts";
import { toGameDto } from "../dto.ts";
import { conflict, HttpError, notFound } from "../errors.ts";
import { ownedGame, requireUser, type IdParams, type RouteDeps } from "./context.ts";

export async function registerMediaRoutes(app: FastifyInstance, deps: RouteDeps): Promise<void> {
  app.get<{ Params: IdParams & { kind: string } }>("/api/games/:id/media/:kind", async (req, reply) => {
    const user = await requireUser(deps, req);
    const g = await ownedGame(deps, user, req.params.id);
    const kind = MEDIA_KIND_PARAM.safeParse(req.params.kind);
    if (!kind.success) throw notFound();
    const asset = await deps.repos.getMedia(g.id, API_MEDIA_KINDS[kind.data], "");
    if (!asset) throw new HttpError(404, "Not available yet");
    const signed = await deps.storage.signedGetUrl(asset.storageKey, MAX_SIGNED_URL_SEC, {
      ...(kind.data === "broadcast_mp4" ? { downloadName: "broadcast.mp4" } : {}),
    });
    reply.header("cache-control", "no-store");
    if ((req.headers.accept ?? "").includes("application/json")) {
      return { url: signed.url, expiresAt: signed.expiresAt.toISOString() };
    }
    return reply.redirect(signed.url, 302);
  });

  app.post<{ Params: IdParams }>("/api/games/:id/render", async (req, reply) => {
    const user = await requireUser(deps, req);
    const g = await ownedGame(deps, user, req.params.id);
    if (g.status !== "ready" && g.status !== "needs_review") throw conflict("The game is not ready to render yet");
    deps.aiLimiter.hit(user.userId, "render");
    if (g.broadcastStatus !== "queued" && g.broadcastStatus !== "rendering") {
      if (!(await deps.repos.getMedia(g.id, "commentary_track", ""))) throw conflict("The commentary track is not ready yet");
      await deps.tx(async ({ repos, queueDb }) => {
        await repos.patchGame(g.id, { broadcastStatus: "queued" });
        await deps.queue.send(QUEUES.render, { gameId: g.id }, { db: queueDb });
      });
    }
    const fresh = await deps.repos.getGameById(g.id);
    if (!fresh) throw notFound();
    return reply.code(202).send(toGameDto(fresh, await deps.repos.listProgress(g.id)));
  });
}
