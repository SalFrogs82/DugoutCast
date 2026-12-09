// Behavior contract section A (and RB-007, RB-008 from section H): upload and ingest.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFakeAi } from "../../src/ai/fake/index.ts";
import { MAX_UPLOAD_BYTES } from "../../src/api/contract.ts";
import { QUEUES } from "../../src/jobs/queue.ts";
import { UNREADABLE_MESSAGE } from "../../src/jobs/stages/ingest.ts";
import { makePlaybackCopy } from "../../src/media/playback.ts";
import { probe } from "../../src/media/probe.ts";
import type { StoragePort } from "../../src/storage/port.ts";
import { tempDir } from "../support/env.ts";
import { ffprobeJson, makeFakePdf, makeFilm } from "../support/films.ts";
import { createHarness, uploadThroughApi, type Harness } from "../support/harness.ts";
import { fakeMedia } from "../support/media.ts";

let h: Harness;
let dir: string;
beforeEach(async () => {
  h = await createHarness();
  dir = tempDir("dc-a-");
});
afterEach(async () => {
  await h.close();
});

describe("A. Upload and ingest", () => {
  it("RB-001 accepts MP4, MOV, WebM and MKV up to 20 GiB with an uploadId, a part size and one signed URL per part", async () => {
    for (const contentType of ["video/mp4", "video/quicktime", "video/webm", "video/x-matroska"]) {
      const id = await h.createGame();
      const res = await h.request("POST", `/api/games/${id}/upload`, { body: { fileName: "game.mov", sizeBytes: MAX_UPLOAD_BYTES, contentType } });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { uploadId: string; partSizeBytes: number; parts: { partNumber: number; url: string }[] };
      expect(body.uploadId).toMatch(/\S/);
      expect(body.parts).toHaveLength(Math.ceil(MAX_UPLOAD_BYTES / body.partSizeBytes));
      expect(body.parts.length).toBeLessThanOrEqual(10_000);
      expect(body.parts.map((p) => p.partNumber)).toEqual(body.parts.map((_, i) => i + 1));
      expect(new Set(body.parts.map((p) => p.url)).size).toBe(body.parts.length);
      expect(body.parts[0]!.url).toContain("sig=");
      expect((await h.repos.getGameById(id))!.status).toBe("uploading");
    }
  });

  it("RB-001 rejects another type or a larger file with 422 naming the field, and creates no upload", async () => {
    const id = await h.createGame();
    const pdf = await h.request("POST", `/api/games/${id}/upload`, { body: { fileName: "x.pdf", sizeBytes: 1000, contentType: "application/pdf" } });
    expect(pdf.statusCode).toBe(422);
    expect(pdf.json().fields).toHaveProperty("contentType");
    const big = await h.request("POST", `/api/games/${id}/upload`, { body: { fileName: "x.mp4", sizeBytes: MAX_UPLOAD_BYTES + 1, contentType: "video/mp4" } });
    expect(big.statusCode).toBe(422);
    expect(big.json().fields).toHaveProperty("sizeBytes");
    expect(h.repos.state.uploads.size).toBe(0);
    expect(await h.storage.listMultipartUploads(`games/${id}/`)).toEqual([]);
    expect((await h.repos.getGameById(id))!.status).toBe("draft");
  });

  it("RB-002 completing the upload stores the original, queues the game and a game.ingest job, and answers 202 in under 1 s", async () => {
    const ai = createFakeAi();
    await h.close();
    h = await createHarness({ ai });
    const id = await h.createGame();
    const bytes = new Uint8Array(50_000).map((_, i) => i % 251);
    const t0 = performance.now();
    const { complete } = await uploadThroughApi(h, id, bytes);
    expect(complete!.statusCode).toBe(202);
    expect(performance.now() - t0).toBeLessThan(1000);
    const original = await h.repos.getMedia(id, "original");
    expect(original).not.toBeNull();
    expect((await h.storage.head(original!.storageKey))!.sizeBytes).toBe(bytes.length);
    expect((await h.repos.getGameById(id))!.status).toBe("queued");
    expect(h.queue.pending().map((j) => [j.name, j.data])).toEqual([[QUEUES.ingest, { gameId: id }]]);
    expect(ai.observer.calls).toHaveLength(0);
  });

  it("RB-003 a file FFprobe cannot read fails ingest with \"We couldn't read this video file\" and nothing follows", async () => {
    const id = await h.createGame();
    await h.attachFilm(id, await makeFakePdf(dir));
    await h.drain();
    const g = (await h.repos.getGameById(id))!;
    expect(g.status).toBe("failed");
    expect(g.failedStage).toBe("ingest");
    expect(g.error).toBe(UNREADABLE_MESSAGE);
    expect(h.queue.jobs.map((j) => j.name)).toEqual([QUEUES.ingest]);
    expect(await h.repos.listLines(id)).toEqual([]);
    expect(await h.repos.listAiCalls(id)).toEqual([]);
  });

  it("RB-004 a film under 30 seconds fails with the limit and nothing is sent to the model", async () => {
    const ai = createFakeAi();
    await h.close();
    h = await createHarness({ ai });
    const id = await h.createGame();
    await h.attachFilm(id, await makeFilm(dir, "short.mp4", { durationSec: 10 }));
    await h.drain();
    const g = (await h.repos.getGameById(id))!;
    expect(g.status).toBe("failed");
    expect(g.error).toContain("30 seconds");
    expect(ai.observer.calls).toHaveLength(0);
  });

  it("RB-004 a film over 3 hours fails with the limit and nothing is sent to the model", async () => {
    const ai = createFakeAi();
    await h.close();
    h = await createHarness({ ai, media: fakeMedia(3 * 3600 + 1) });
    const id = await h.createGame();
    await h.attachFilm(id, await makeFakePdf(dir));
    await h.drain();
    const g = (await h.repos.getGameById(id))!;
    expect(g.status).toBe("failed");
    expect(g.error).toContain("3 hours");
    expect(ai.observer.calls).toHaveLength(0);
    expect(await h.repos.listWindows(id)).toEqual([]);
  });

  it("RB-005 the playback copy is H.264/AAC fast-start MP4 with the rotation applied, the aspect kept and the duration within 0.1 s", async () => {
    const cases = [
      { name: "phone.mp4", width: 320, height: 180, rotation: 90, expect: { w: 180, h: 320 } },
      { name: "four-three.mp4", width: 320, height: 240, rotation: 0, expect: { w: 320, h: 240 } },
    ];
    for (const c of cases) {
      const src = await makeFilm(dir, c.name, { durationSec: 3, width: c.width, height: c.height, rotation: c.rotation });
      const probed = await probe(src);
      const out = join(dir, `playback-${c.name}`);
      await makePlaybackCopy(src, out, probed);
      const info = await ffprobeJson(out);
      const v = info.streams.find((s) => s.codec_type === "video")!;
      const a = info.streams.find((s) => s.codec_type === "audio")!;
      expect(v.codec_name).toBe("h264");
      expect(a.codec_name).toBe("aac");
      const rotation = v.side_data_list?.find((d) => typeof d.rotation === "number")?.rotation ?? 0;
      expect(rotation).toBe(0);
      expect({ w: v.width, h: v.height }).toEqual(c.expect);
      expect(Math.abs(Number(info.format.duration) - probed.durationSec)).toBeLessThanOrEqual(0.1);
      const bytes = await readFile(out);
      expect(bytes.indexOf("moov")).toBeLessThan(bytes.indexOf("mdat"));
    }
  });

  it("RB-007 an upload declared as 1,000,000,000 bytes whose stored size differs is deleted, the game stays draft, 422 names sizeBytes", async () => {
    const id = await h.createGame();
    const start = await h.request("POST", `/api/games/${id}/upload`, { body: { fileName: "game.mp4", sizeBytes: 1_000_000_000, contentType: "video/mp4" } });
    expect(start.statusCode).toBe(200);
    const { uploadId, parts } = start.json() as { uploadId: string; parts: { partNumber: number; url: string }[] };
    const etags = [];
    for (const p of parts) {
      const u = new URL(p.url);
      const put = await h.app.inject({ method: "PUT", url: `${u.pathname}${u.search}`, payload: Buffer.from("tiny part"), headers: { "content-type": "application/octet-stream" } });
      expect(put.statusCode).toBe(200);
      etags.push({ partNumber: p.partNumber, etag: String(put.headers.etag) });
    }
    const complete = await h.request("POST", `/api/games/${id}/upload/complete`, { body: { uploadId, parts: etags } });
    expect(complete.statusCode).toBe(422);
    expect(complete.json().fields).toHaveProperty("sizeBytes");
    expect((await h.repos.getGameById(id))!.status).toBe("draft");
    expect(await h.storage.head(`games/${id}/original.mp4`)).toBeNull();
    expect(await h.repos.getMedia(id, "original")).toBeNull();
    expect(h.queue.pending()).toEqual([]);
  });

  it("RB-007 a stored object over 20 GiB is deleted and refused with 422 naming sizeBytes", async () => {
    await h.close();
    h = await createHarness({
      storage: (base): StoragePort => ({
        ...base,
        async head(key) {
          const r = await base.head(key);
          return r ? { ...r, sizeBytes: MAX_UPLOAD_BYTES + 1 } : null;
        },
      }),
    });
    const id = await h.createGame();
    const { complete } = await uploadThroughApi(h, id, new Uint8Array(1000).fill(7));
    expect(complete!.statusCode).toBe(422);
    expect(complete!.json().fields).toHaveProperty("sizeBytes");
    expect((await h.repos.getGameById(id))!.status).toBe("draft");
    expect(await h.local.head(`games/${id}/original.mp4`)).toBeNull();
  });

  it("RB-008 GET /upload returns parts 1-3 with their ETags, the declared file details, and fresh URLs for parts 4-10 only", async () => {
    const id = await h.createGame();
    const partSize = 16 * 1024 * 1024;
    const start = await h.request("POST", `/api/games/${id}/upload`, {
      body: { fileName: "saturday.mp4", sizeBytes: partSize * 10, contentType: "video/mp4", lastModified: 1_717_000_000_000 },
    });
    const { parts } = start.json() as { parts: { partNumber: number; url: string }[] };
    expect(parts).toHaveLength(10);
    const sent: Record<number, string> = {};
    for (const p of parts.slice(0, 3)) {
      const u = new URL(p.url);
      const put = await h.app.inject({ method: "PUT", url: `${u.pathname}${u.search}`, payload: Buffer.from(`part ${p.partNumber}`), headers: { "content-type": "application/octet-stream" } });
      sent[p.partNumber] = String(put.headers.etag);
    }
    const resume = await h.request("GET", `/api/games/${id}/upload`);
    expect(resume.statusCode).toBe(200);
    const body = resume.json() as {
      fileName: string;
      sizeBytes: number;
      lastModified: number;
      uploaded: { partNumber: number; etag: string }[];
      missing: { partNumber: number; url: string }[];
    };
    expect(body.fileName).toBe("saturday.mp4");
    expect(body.sizeBytes).toBe(partSize * 10);
    expect(body.lastModified).toBe(1_717_000_000_000);
    expect(body.uploaded.map((p) => p.partNumber)).toEqual([1, 2, 3]);
    for (const p of body.uploaded) expect(p.etag.replaceAll('"', "")).toBe(sent[p.partNumber]!.replaceAll('"', ""));
    expect(body.missing.map((p) => p.partNumber)).toEqual([4, 5, 6, 7, 8, 9, 10]);
    const u = new URL(body.missing[0]!.url);
    const put = await h.app.inject({ method: "PUT", url: `${u.pathname}${u.search}`, payload: Buffer.from("part 4"), headers: { "content-type": "application/octet-stream" } });
    expect(put.statusCode).toBe(200);
  });
});
