// Repository SQL on real PostgreSQL: ownership (RB-064), idempotent writes (RB-063), deletion (RB-065), retention
// (RB-072), the watchdog query (RB-071), the ledger and attempt budgets (RB-070), compare-and-set status changes.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scoreGame } from "../../src/domain/engine/replay.ts";
import type { Play } from "../../src/domain/types.ts";
import { bip, pitch } from "../support/plays.ts";
import { createTestDb, createUser, DB_SETUP, type TestDb } from "./support.ts";

let t: TestDb;
let A: string;
let B: string;
beforeAll(async () => {
  t = await createTestDb();
  A = await createUser(t.pool, "db-user-a");
  B = await createUser(t.pool, "db-user-b");
});
afterAll(async () => {
  await t?.drop();
});

const line = (startSec: number) => ({
  playId: null,
  speaker: "play_by_play" as const,
  template: "Here's the pitch.",
  text: "Here's the pitch.",
  startSec,
  endSec: startSec + 2,
  energy: 0.5,
  audioDurationSec: null,
  attempts: 1,
  model: "fake",
  promptVersion: "script.v1",
});

describe("ownership (RB-064)", () => {
  it("another user's game is indistinguishable from a missing one", async () => {
    const g = await t.repos.createGame(A, DB_SETUP);
    expect(await t.repos.getGame(B, g.id)).toBeNull();
    expect(await t.repos.listGames(B)).toEqual([]);
    expect(await t.repos.updateSetup(B, g.id, { ...DB_SETUP, title: "hijack" })).toBeNull();
    expect(await t.repos.deleteGameForOwner(B, g.id)).toBeNull();
    expect((await t.repos.getGame(A, g.id))!.setup.title).toBeUndefined();
    expect((await t.repos.listGames(A)).map((x) => x.id)).toContain(g.id);
  });

  it("status changes are compare-and-set", async () => {
    const g = await t.repos.createGame(A, DB_SETUP);
    expect(await t.repos.transition(g.id, ["queued"], "ingesting")).toBe(false);
    expect(await t.repos.transition(g.id, ["draft"], "uploading")).toBe(true);
    expect((await t.repos.getGameById(g.id))!.status).toBe("uploading");
  });
});

describe("idempotent writes (RB-063)", () => {
  it("re-upserting plays keeps their ids, and model plays no longer reported are removed", async () => {
    const g = await t.repos.createGame(A, DB_SETUP);
    const plays: Play[] = scoreGame([pitch(10, "ball", { windowIdx: 0, eventIdx: 0 }), bip(20, "single", { windowIdx: 0, eventIdx: 1 }), pitch(30, "foul", { windowIdx: 1, eventIdx: 0 })], DB_SETUP, []).plays;
    const first = await t.repos.upsertPlays(g.id, plays);
    const second = await t.repos.upsertPlays(g.id, plays);
    expect(second.map((p) => p.id).sort()).toEqual(first.map((p) => p.id).sort());
    expect(await t.repos.countPlays(g.id)).toBe(3);
    await t.repos.upsertPlays(g.id, plays.slice(0, 2));
    expect(await t.repos.countPlays(g.id)).toBe(2);
    const listed = await t.repos.listPlays(g.id);
    expect(listed[0]!.stateAfter).toMatchObject({ balls: 1, strikes: 0 });
  });

  it("windows are inserted once; a half-inning's lines are replaced with a new generation; one media row per (kind, ref)", async () => {
    const g = await t.repos.createGame(A, DB_SETUP);
    const planned = [
      { idx: 0, startSec: 0, endSec: 480 },
      { idx: 1, startSec: 460, endSec: 900 },
    ];
    await t.repos.insertWindows(g.id, planned);
    await t.repos.updateWindow(g.id, 0, { status: "done" });
    await t.repos.insertWindows(g.id, planned);
    const windows = await t.repos.listWindows(g.id);
    expect(windows.map((w) => [w.idx, w.status])).toEqual([
      [0, "done"],
      [1, "pending"],
    ]);

    const a = await t.repos.replaceHalfInningLines(g.id, "1-top", [line(10), line(20)]);
    const b = await t.repos.replaceHalfInningLines(g.id, "1-top", [line(10), line(20)]);
    expect(await t.repos.listLines(g.id)).toHaveLength(2);
    expect(b[0]!.generation).toBe(a[0]!.generation + 1);

    const asset = { gameId: g.id, kind: "line_audio" as const, ref: `${b[0]!.id}:${b[0]!.generation}`, storageKey: `games/${g.id}/lines/a.wav`, contentType: "audio/wav", sizeBytes: 10, durationSec: 1 };
    await t.repos.upsertMedia(asset);
    await t.repos.upsertMedia({ ...asset, sizeBytes: 12 });
    const media = (await t.repos.listMedia(g.id)).filter((m) => m.kind === "line_audio");
    expect(media).toHaveLength(1);
    expect(media[0]!.sizeBytes).toBe(12);
  });

  it("resetFailedUnits gives failed windows a fresh attempt budget and leaves finished ones alone", async () => {
    const g = await t.repos.createGame(A, DB_SETUP);
    await t.repos.insertWindows(g.id, [
      { idx: 0, startSec: 0, endSec: 480 },
      { idx: 1, startSec: 460, endSec: 900 },
    ]);
    await t.repos.incrementAttempts(g.id, { kind: "window", key: "window:1" });
    await t.repos.incrementAttempts(g.id, { kind: "window", key: "window:1" });
    await t.repos.updateWindow(g.id, 0, { status: "done" });
    await t.repos.updateWindow(g.id, 1, { status: "failed", error: "bad output" });
    await t.repos.resetFailedUnits(g.id);
    expect(await t.repos.attemptsUsed(g.id, { kind: "window", key: "window:1" })).toBe(0);
    expect((await t.repos.listWindows(g.id)).map((w) => w.status)).toEqual(["done", "pending"]);
  });
});

describe("deletion (RB-065) and retention (RB-072)", () => {
  it("deleting a game removes its rows and reports provider files and the open upload; the ledger keeps its rows", async () => {
    const g = await t.repos.createGame(A, DB_SETUP);
    await t.repos.insertWindows(g.id, [{ idx: 0, startSec: 0, endSec: 480 }]);
    await t.repos.updateWindow(g.id, 0, { providerFileId: "files/abc" });
    await t.repos.saveUpload({ gameId: g.id, uploadId: "up-1", storageKey: `games/${g.id}/original.mp4`, fileName: "a.mp4", sizeBytes: 10, lastModified: null, contentType: "video/mp4", partSize: 16 * 1024 * 1024 });
    await t.repos.upsertPlays(g.id, scoreGame([pitch(10, "ball")], DB_SETUP, []).plays);
    await t.repos.setProgress(g.id, "analyze", 1, 1, "done");
    await t.repos.insertAiCall({ gameId: g.id, stage: "analyze", unit: "window:0", model: "fake", promptVersion: "observe.v1", tokensIn: 1, tokensOut: 1, audioSec: 0, costUsd: 0, latencyMs: 1, status: "ok", error: null, createdAt: new Date() });

    const info = await t.repos.deleteGameForOwner(A, g.id);
    expect(info).toMatchObject({ id: g.id, providerFileIds: ["files/abc"], upload: { uploadId: "up-1" } });
    expect(await t.repos.getGameById(g.id)).toBeNull();
    expect(await t.repos.listPlays(g.id)).toEqual([]);
    expect(await t.repos.listWindows(g.id)).toEqual([]);
    expect(await t.repos.listProgress(g.id)).toEqual([]);
    expect(await t.repos.getUpload(g.id)).toBeNull();
    const ledger = await t.pool.query("select count(*)::int as n from ai_call where game_id is null and unit = 'window:0'");
    expect(ledger.rows[0].n).toBeGreaterThanOrEqual(1);
  });

  it("findCreatedBefore selects only games older than the cutoff", async () => {
    const old = await t.repos.createGame(A, DB_SETUP);
    const young = await t.repos.createGame(A, DB_SETUP);
    await t.pool.query("update game set created_at = now() - interval '91 days' where id = $1", [old.id]);
    await t.pool.query("update game set created_at = now() - interval '89 days' where id = $1", [young.id]);
    const ids = await t.repos.findCreatedBefore(new Date(Date.now() - 90 * 86_400_000));
    expect(ids).toContain(old.id);
    expect(ids).not.toContain(young.id);
  });
});

describe("watchdog query (RB-071)", () => {
  it("finds processing games with no recent update or progress that are not paused", async () => {
    const mk = async () => {
      const g = await t.repos.createGame(A, DB_SETUP);
      await t.pool.query("update game set status = 'analyzing', updated_at = now() - interval '40 minutes' where id = $1", [g.id]);
      return g.id;
    };
    const stuck = await mk();
    const paused = await mk();
    const progressing = await mk();
    const draft = await t.repos.createGame(A, DB_SETUP);
    await t.pool.query("update game set updated_at = now() - interval '40 minutes' where id = $1", [draft.id]);
    await t.pool.query("update game set paused_until = now() + interval '5 hours' where id = $1", [paused]);
    await t.repos.setProgress(progressing, "analyze", 2, 8, "Watching the film");
    const found = (await t.repos.findStaleProcessing(new Date(Date.now() - 30 * 60_000), new Date())).map((g) => g.id);
    expect(found).toContain(stuck);
    expect(found).not.toContain(paused);
    expect(found).not.toContain(progressing);
    expect(found).not.toContain(draft.id);
  });
});

describe("ledger and attempt budgets (RB-070)", () => {
  it("records every call, totals a game's and a day's cost, and counts attempts per unit", async () => {
    const g = await t.repos.createGame(A, DB_SETUP);
    const row = { gameId: g.id, stage: "analyze" as const, unit: "window:0", model: "test-video", promptVersion: "observe.v1", tokensIn: 1000, tokensOut: 10, audioSec: 0, costUsd: 2.5, latencyMs: 5, status: "ok" as const, error: null, createdAt: new Date() };
    await t.repos.insertAiCall(row);
    await t.repos.insertAiCall({ ...row, costUsd: 0, status: "error", error: "ModelHttpError 503" });
    await t.repos.insertAiCall(row);
    expect(await t.repos.gameCostUsd(g.id)).toBeCloseTo(5, 6);
    expect((await t.repos.getGameById(g.id))!.aiCostUsd).toBeCloseTo(5, 6);
    expect(await t.repos.costSinceUsd(new Date(Date.now() - 60_000))).toBeGreaterThanOrEqual(5);
    expect(await t.repos.listAiCalls(g.id)).toHaveLength(3);
    await t.repos.insertWindows(g.id, [{ idx: 0, startSec: 0, endSec: 480 }]);
    await t.repos.incrementAttempts(g.id, { kind: "window", key: "window:0" });
    expect(await t.repos.attemptsUsed(g.id, { kind: "window", key: "window:0" })).toBe(1);
  });

  it("a saved line counts attempts on its row; a line not saved yet (draft key) counts nothing and is not an error", async () => {
    const g = await t.repos.createGame(A, DB_SETUP);
    const [saved] = await t.repos.replaceHalfInningLines(g.id, "1-top", [line(10)]);
    await t.repos.incrementAttempts(g.id, { kind: "line", key: `line:${saved!.id}` });
    expect(await t.repos.attemptsUsed(g.id, { kind: "line", key: `line:${saved!.id}` })).toBe(2);
    const draft = { kind: "line" as const, key: "line:draft:1-top:p0:play_by_play" };
    expect(await t.repos.incrementAttempts(g.id, draft)).toBe(0);
    expect(await t.repos.attemptsUsed(g.id, draft)).toBe(0);
  });
});
