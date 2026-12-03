// Resumable multipart upload of the original film straight to object storage (critique H7):
//   POST /upload           type and declared size checked before anything is signed (RB-001)
//   GET  /upload           resume: parts already stored and fresh URLs for the missing ones only (RB-008)
//   POST /upload/complete  the server lists the parts itself and checks the stored object's size (RB-007); then the
//                          original media asset, `queued` and the game.ingest job commit together (RB-002)

import type { FastifyInstance } from "fastify";
import { advance } from "../../jobs/pipeline.ts";
import { QUEUES } from "../../jobs/queue.ts";
import { CONTENT_TYPE_EXT, gamePrefix, PART_URL_SEC } from "../../storage/port.ts";
import { MAX_UPLOAD_BYTES, partCount, partSizeFor, UploadCompleteSchema, UploadStartSchema } from "../contract.ts";
import { toGameDto } from "../dto.ts";
import { conflict, HttpError, notFound, parseOr422, unprocessable } from "../errors.ts";
import { ownedGame, requireUser, type IdParams, type RouteDeps } from "./context.ts";

export const SIZE_MISMATCH_MESSAGE = "The uploaded file is not the size that was declared. Upload it again.";
export const TOO_LARGE_MESSAGE = "The uploaded file is larger than 20 GiB.";

export async function registerUploadRoutes(app: FastifyInstance, deps: RouteDeps): Promise<void> {
  const { storage, repos } = deps;

  app.post<{ Params: IdParams }>("/api/games/:id/upload", async (req) => {
    const user = await requireUser(deps, req);
    const g = await ownedGame(deps, user, req.params.id);
    const body = parseOr422(UploadStartSchema, req.body);
    if (g.status !== "draft" && g.status !== "uploading") throw conflict("This game already has its film");

    const previous = await repos.getUpload(g.id);
    if (previous) {
      try {
        await storage.abortMultipart(previous.storageKey, previous.uploadId);
      } catch {
        /* already gone */
      }
    }
    const key = `${gamePrefix(g.id)}original.${CONTENT_TYPE_EXT[body.contentType] ?? "bin"}`;
    const { uploadId } = await storage.createMultipart(key, body.contentType);
    const partSize = partSizeFor(body.sizeBytes);
    const record = {
      gameId: g.id,
      uploadId,
      storageKey: key,
      fileName: body.fileName,
      sizeBytes: body.sizeBytes,
      lastModified: body.lastModified ?? null,
      contentType: body.contentType,
      partSize,
    };
    if (g.status === "draft") {
      const ok = await advance(deps, g.id, "draft", "uploading", null, {}, async ({ repos: r }) => r.saveUpload(record));
      if (!ok) throw conflict("The game changed; reload and try again");
    } else {
      await repos.saveUpload(record);
    }
    const n = partCount(body.sizeBytes, partSize);
    const parts = [];
    for (let i = 1; i <= n; i++) parts.push({ partNumber: i, url: await storage.signPartUrl(key, uploadId, i, PART_URL_SEC) });
    return { uploadId, partSizeBytes: partSize, parts };
  });

  app.get<{ Params: IdParams }>("/api/games/:id/upload", async (req) => {
    const user = await requireUser(deps, req);
    const g = await ownedGame(deps, user, req.params.id);
    const up = g.status === "uploading" ? await repos.getUpload(g.id) : null;
    if (!up) throw new HttpError(404, "No upload in progress");
    const stored = await storage.listParts(up.storageKey, up.uploadId);
    const have = new Set(stored.map((p) => p.partNumber));
    const missing = [];
    for (let i = 1; i <= partCount(up.sizeBytes, up.partSize); i++) {
      if (!have.has(i)) missing.push({ partNumber: i, url: await storage.signPartUrl(up.storageKey, up.uploadId, i, PART_URL_SEC) });
    }
    return {
      uploadId: up.uploadId,
      fileName: up.fileName,
      sizeBytes: up.sizeBytes,
      lastModified: up.lastModified,
      partSizeBytes: up.partSize,
      uploaded: stored.map((p) => ({ partNumber: p.partNumber, etag: p.etag })),
      missing,
    };
  });

  app.post<{ Params: IdParams }>("/api/games/:id/upload/complete", async (req, reply) => {
    const user = await requireUser(deps, req);
    const g = await ownedGame(deps, user, req.params.id);
    const body = parseOr422(UploadCompleteSchema, req.body);
    if (g.status !== "uploading") throw conflict("No upload is in progress for this game");
    const up = await repos.getUpload(g.id);
    if (!up) throw notFound();
    if (up.uploadId !== body.uploadId) throw unprocessable("This upload is no longer current", { uploadId: "does not match the upload in progress" });

    // The server's own list of parts decides; the client's list is only cross-checked.
    const stored = await storage.listParts(up.storageKey, up.uploadId);
    const byNumber = new Map(stored.map((p) => [p.partNumber, p]));
    const expected = partCount(up.sizeBytes, up.partSize);
    const missing: number[] = [];
    for (let i = 1; i <= expected; i++) if (!byNumber.has(i)) missing.push(i);
    if (missing.length) throw unprocessable("Some parts of the file have not arrived", { parts: `missing part(s) ${missing.slice(0, 20).join(", ")}` });
    for (const p of body.parts) {
      const s = byNumber.get(p.partNumber);
      if (!s || s.etag.replaceAll('"', "") !== p.etag.replaceAll('"', "")) {
        throw unprocessable("Some parts of the file do not match what was stored", { parts: `part ${p.partNumber} does not match` });
      }
    }
    const extra = stored.filter((p) => p.partNumber > expected);
    if (extra.length) {
      const total = stored.reduce((n, p) => n + p.sizeBytes, 0);
      return reject(up.storageKey, up.uploadId, total > MAX_UPLOAD_BYTES ? "too_large" : "mismatch");
    }
    await storage.completeMultipart(up.storageKey, up.uploadId, stored.map((p) => ({ partNumber: p.partNumber, etag: p.etag })));

    const head = await storage.head(up.storageKey);
    if (!head || head.sizeBytes > MAX_UPLOAD_BYTES) return reject(up.storageKey, null, "too_large");
    if (head.sizeBytes !== up.sizeBytes) return reject(up.storageKey, null, "mismatch");

    const ok = await advance(
      deps,
      g.id,
      "uploading",
      "queued",
      { name: QUEUES.ingest, data: { gameId: g.id } },
      { error: null, failedStage: null },
      async ({ repos: r }) => {
        await r.upsertMedia({
          gameId: g.id,
          kind: "original",
          ref: "",
          storageKey: up.storageKey,
          contentType: up.contentType,
          sizeBytes: head.sizeBytes,
          durationSec: null,
        });
        await r.deleteUpload(g.id);
      },
    );
    if (!ok) throw conflict("The game changed while finishing the upload; reload and try again");
    const fresh = await repos.getGameById(g.id);
    return reply.code(202).send(toGameDto(fresh!, await repos.listProgress(g.id)));

    // RB-007: the object is deleted, the game goes back to draft, and the client is told which field was wrong.
    async function reject(key: string, abortUploadId: string | null, why: "too_large" | "mismatch"): Promise<never> {
      if (abortUploadId) {
        try {
          await storage.abortMultipart(key, abortUploadId);
        } catch {
          /* already gone */
        }
      }
      await storage.delete(key);
      await advance(deps, g.id, "uploading", "draft", null, {}, async ({ repos: r }) => r.deleteUpload(g.id));
      throw why === "too_large"
        ? unprocessable(TOO_LARGE_MESSAGE, { sizeBytes: "larger than 20 GiB" })
        : unprocessable(SIZE_MISMATCH_MESSAGE, { sizeBytes: "stored size differs from the declared size" });
    }
  });
}
