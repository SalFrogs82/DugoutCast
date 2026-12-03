// Disk driver for tests and offline development. Objects live under ${DATA_DIR}/objects; multipart uploads under
// ${DATA_DIR}/multipart/<uploadId>. URLs are HMAC-signed and served by the api at /storage/* with range requests;
// part PUTs return an ETag and expose it through CORS like R2 does.

import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform, type Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import {
  assertSafeKey,
  contentTypeForKey,
  type ObjectHead,
  type SignedUrl,
  type StoragePort,
  type StoredPart,
} from "./port.ts";

export interface LocalStorageOptions {
  dataDir: string;
  /** Public base URL of the api (APP_URL); signed URLs point at `${baseUrl}/storage/...`. */
  baseUrl: string;
  /** HMAC key for URL signatures. Derived from AUTH_SECRET by the caller; never a literal. */
  signingKey: string;
  now?: () => Date;
  /** Largest accepted part (default 128 MiB). */
  maxPartBytes?: number;
}

export interface LocalStorage extends StoragePort {
  readonly driver: "local";
  /** Registers GET/HEAD/PUT /storage/* in an encapsulated scope (its own raw-body parser). */
  registerRoutes(app: FastifyInstance, corsOrigin: string): Promise<void>;
  objectPath(key: string): string;
}

type Op = "get" | "put_part";

export function deriveSigningKey(authSecret: string): string {
  return createHmac("sha256", authSecret).update("dugoutcast:local-storage-url-signing").digest("hex");
}

export function createLocalStorage(opts: LocalStorageOptions): LocalStorage {
  const root = opts.dataDir;
  const now = opts.now ?? (() => new Date());
  const maxPart = opts.maxPartBytes ?? 128 * 1024 * 1024;
  const objectPath = (key: string) => {
    assertSafeKey(key);
    return join(root, "objects", key);
  };
  const mpDir = (uploadId: string) => {
    if (!/^[a-f0-9-]{36}$/.test(uploadId)) throw new Error("bad upload id");
    return join(root, "multipart", uploadId);
  };
  const sign = (op: Op, key: string, exp: number, uploadId = "", partNumber = 0) =>
    createHmac("sha256", opts.signingKey).update(`${op}\n${key}\n${exp}\n${uploadId}\n${partNumber}`).digest("hex");
  const verify = (op: Op, key: string, q: Record<string, string | undefined>): boolean => {
    const exp = Number(q.exp);
    if (!Number.isInteger(exp) || exp * 1000 < now().getTime() || !q.sig) return false;
    const expected = Buffer.from(sign(op, key, exp, q.uploadId ?? "", Number(q.partNumber ?? 0)), "hex");
    const given = Buffer.from(q.sig, "hex");
    return given.length === expected.length && timingSafeEqual(given, expected);
  };
  const url = (key: string, params: Record<string, string>) => {
    const qs = new URLSearchParams(params).toString();
    return `${opts.baseUrl}/storage/${key.split("/").map(encodeURIComponent).join("/")}?${qs}`;
  };

  const storage: LocalStorage = {
    driver: "local",
    objectPath,
    async put(key, body, _contentType) {
      const p = objectPath(key);
      await mkdir(dirname(p), { recursive: true });
      if (body instanceof Uint8Array) await writeFile(p, body);
      else await pipeline(body, createWriteStream(p));
    },
    async getStream(key, range) {
      return createReadStream(objectPath(key), range ? { start: range.start, ...(range.end !== undefined ? { end: range.end } : {}) } : {});
    },
    async head(key): Promise<ObjectHead | null> {
      try {
        const s = await stat(objectPath(key));
        return { sizeBytes: s.size, contentType: contentTypeForKey(key) };
      } catch {
        return null;
      }
    },
    async delete(key) {
      await rm(objectPath(key), { force: true });
    },
    async deletePrefix(prefix) {
      assertSafeKey(prefix.replace(/\/$/, ""));
      const dir = join(root, "objects", prefix);
      let count = 0;
      try {
        const entries = await readdir(dir, { recursive: true, withFileTypes: true });
        count = entries.filter((e) => e.isFile()).length;
      } catch {
        return 0;
      }
      await rm(dir, { recursive: true, force: true });
      return count;
    },
    async signedGetUrl(key, expiresInSec): Promise<SignedUrl> {
      assertSafeKey(key);
      const exp = Math.floor(now().getTime() / 1000) + expiresInSec;
      return { url: url(key, { op: "get", exp: String(exp), sig: sign("get", key, exp) }), expiresAt: new Date(exp * 1000) };
    },
    async readableLocation(key) {
      return objectPath(key);
    },
    async createMultipart(key, contentType) {
      assertSafeKey(key);
      const uploadId = randomUUID();
      await mkdir(mpDir(uploadId), { recursive: true });
      await writeFile(join(mpDir(uploadId), "meta.json"), JSON.stringify({ key, contentType }));
      return { uploadId };
    },
    async signPartUrl(key, uploadId, partNumber, expiresInSec) {
      assertSafeKey(key);
      const exp = Math.floor(now().getTime() / 1000) + expiresInSec;
      return url(key, {
        op: "put_part",
        uploadId,
        partNumber: String(partNumber),
        exp: String(exp),
        sig: sign("put_part", key, exp, uploadId, partNumber),
      });
    },
    async listParts(key, uploadId): Promise<StoredPart[]> {
      const dir = mpDir(uploadId);
      const meta = JSON.parse(await readFile(join(dir, "meta.json"), "utf8")) as { key: string };
      if (meta.key !== key) throw new Error("upload does not belong to this key");
      const parts: StoredPart[] = [];
      for (const f of await readdir(dir)) {
        const m = /^(\d+)\.part$/.exec(f);
        if (!m) continue;
        const etag = (await readFile(join(dir, `${m[1]}.etag`), "utf8").catch(() => "")).trim();
        if (!etag) continue;
        const s = await stat(join(dir, f));
        parts.push({ partNumber: Number(m[1]), etag, sizeBytes: s.size });
      }
      return parts.sort((a, b) => a.partNumber - b.partNumber);
    },
    async completeMultipart(key, uploadId, parts) {
      const stored = new Map((await storage.listParts(key, uploadId)).map((p) => [p.partNumber, p]));
      const p = objectPath(key);
      await mkdir(dirname(p), { recursive: true });
      const out = await open(p, "w");
      try {
        for (const part of [...parts].sort((a, b) => a.partNumber - b.partNumber)) {
          const s = stored.get(part.partNumber);
          if (!s || s.etag !== part.etag) throw new Error(`part ${part.partNumber} is missing or its ETag differs`);
          await out.write(await readFile(join(mpDir(uploadId), `${part.partNumber}.part`)));
        }
      } finally {
        await out.close();
      }
      await rm(mpDir(uploadId), { recursive: true, force: true });
    },
    async abortMultipart(_key, uploadId) {
      await rm(mpDir(uploadId), { recursive: true, force: true });
    },
    async listMultipartUploads(prefix) {
      const out: { key: string; uploadId: string }[] = [];
      let ids: string[] = [];
      try {
        ids = await readdir(join(root, "multipart"));
      } catch {
        return out;
      }
      for (const id of ids) {
        try {
          const meta = JSON.parse(await readFile(join(root, "multipart", id, "meta.json"), "utf8")) as { key: string };
          if (meta.key.startsWith(prefix)) out.push({ key: meta.key, uploadId: id });
        } catch {
          /* ignore partial directories */
        }
      }
      return out;
    },
    async ping() {
      try {
        await mkdir(join(root, "objects"), { recursive: true });
        return true;
      } catch {
        return false;
      }
    },
    async registerRoutes(app, corsOrigin) {
      await app.register(async (scope) => {
        scope.removeAllContentTypeParsers();
        scope.addContentTypeParser("*", (_req, payload, done) => done(null, payload));
        const cors = {
          "access-control-allow-origin": corsOrigin,
          "access-control-expose-headers": "ETag, Content-Length, Content-Range, Accept-Ranges",
          vary: "Origin",
        };
        scope.options("/storage/*", async (_req, reply) =>
          reply
            .headers({ ...cors, "access-control-allow-methods": "GET, HEAD, PUT", "access-control-allow-headers": "Content-Type, Range" })
            .code(204)
            .send(),
        );
        const keyOf = (raw: string) => raw.split("/").map(decodeURIComponent).join("/");

        const serve = async (req: { params: unknown; query: unknown; headers: Record<string, string | string[] | undefined>; method: string }, reply: import("fastify").FastifyReply) => {
          const key = keyOf((req.params as { "*": string })["*"]);
          const q = req.query as Record<string, string | undefined>;
          if (q.op !== "get" || !verify("get", key, q)) return reply.code(403).headers(cors).send({ error: "Link expired or invalid" });
          let s;
          try {
            s = await stat(objectPath(key));
          } catch {
            return reply.code(404).headers(cors).send({ error: "Not found" });
          }
          const type = contentTypeForKey(key);
          const range = typeof req.headers.range === "string" ? /^bytes=(\d*)-(\d*)$/.exec(req.headers.range) : null;
          reply.headers({ ...cors, "accept-ranges": "bytes", "content-type": type, "cache-control": "private, max-age=300" });
          if (range && (range[1] || range[2])) {
            let start = range[1] ? Number(range[1]) : Math.max(0, s.size - Number(range[2]));
            let end = range[1] && range[2] ? Math.min(Number(range[2]), s.size - 1) : s.size - 1;
            if (start >= s.size || start > end) {
              return reply.code(416).header("content-range", `bytes */${s.size}`).send();
            }
            reply.code(206).headers({ "content-range": `bytes ${start}-${end}/${s.size}`, "content-length": String(end - start + 1) });
            if (req.method === "HEAD") return reply.send();
            return reply.send(createReadStream(objectPath(key), { start, end }));
          }
          reply.header("content-length", String(s.size));
          if (req.method === "HEAD") return reply.send();
          return reply.send(createReadStream(objectPath(key)));
        };
        // One route for GET and HEAD (Fastify would otherwise add its own HEAD for the GET).
        scope.route({ method: ["GET", "HEAD"], url: "/storage/*", exposeHeadRoute: false, handler: serve });

        scope.put("/storage/*", async (req, reply) => {
          const key = keyOf((req.params as { "*": string })["*"]);
          const q = req.query as Record<string, string | undefined>;
          if (q.op !== "put_part" || !verify("put_part", key, q)) return reply.code(403).headers(cors).send({ error: "Link expired or invalid" });
          const partNumber = Number(q.partNumber);
          const dir = mpDir(q.uploadId ?? "");
          let meta: { key: string };
          try {
            meta = JSON.parse(await readFile(join(dir, "meta.json"), "utf8")) as { key: string };
          } catch {
            return reply.code(404).headers(cors).send({ error: "No such upload" });
          }
          if (meta.key !== key || !Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10_000) {
            return reply.code(400).headers(cors).send({ error: "Bad part" });
          }
          const hash = createHash("md5");
          let size = 0;
          const meter = new Transform({
            transform(chunk: Buffer, _enc, cb) {
              size += chunk.length;
              if (size > maxPart) return cb(new Error("part too large"));
              hash.update(chunk);
              cb(null, chunk);
            },
          });
          const tmp = join(dir, `${partNumber}.part.tmp`);
          try {
            await pipeline(req.body as Readable, meter, createWriteStream(tmp));
          } catch {
            await rm(tmp, { force: true });
            return reply.code(413).headers(cors).send({ error: "Part too large or interrupted" });
          }
          const etag = `"${hash.digest("hex")}"`;
          await rm(join(dir, `${partNumber}.part`), { force: true });
          await writeFile(join(dir, `${partNumber}.etag`), "");
          await rename(tmp, join(dir, `${partNumber}.part`));
          await writeFile(join(dir, `${partNumber}.etag`), etag);
          return reply.code(200).headers({ ...cors, etag }).send();
        });
      });
    },
  };
  return storage;
}

/** Test helper: upload a part through a signed URL as a browser would. */
export async function putPartViaUrl(app: FastifyInstance, signedUrl: string, body: Uint8Array): Promise<{ status: number; etag: string | null }> {
  const u = new URL(signedUrl);
  const res = await app.inject({ method: "PUT", url: `${u.pathname}${u.search}`, payload: Buffer.from(body), headers: { "content-type": "application/octet-stream" } });
  return { status: res.statusCode, etag: (res.headers.etag as string | undefined) ?? null };
}

