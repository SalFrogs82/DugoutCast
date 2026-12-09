// Behavior contract section F (and RB-069 - RB-072 from section H): pipeline, errors and privacy.

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createFakeAi, createFakeObserver, type FakeObserver } from "../../src/ai/fake/index.ts";
import { BudgetExceededError } from "../../src/ai/guard.ts";
import { ModelHttpError } from "../../src/ai/ports.ts";
import { AI_MISCONFIGURED_MESSAGE, CallTimeoutError, publicMessage, withRetry } from "../../src/ai/retry.ts";
import { AI_UNCONFIGURED_MESSAGE } from "../../src/api/routes/games.ts";
import { ConfigError, loadConfig } from "../../src/config.ts";
import { scoreGame } from "../../src/domain/engine/replay.ts";
import { nextUtcMidnight, UnknownPriceError } from "../../src/domain/cost.ts";
import type { GameStatus } from "../../src/domain/types.ts";
import { runRetention } from "../../src/jobs/cron/retention.ts";
import { runWatchdog, STUCK_MESSAGE } from "../../src/jobs/cron/watchdog.ts";
import { QUEUE_POLICIES, QUEUES } from "../../src/jobs/queue.ts";
import { COST_CEILING_REASON } from "../../src/jobs/stages/analyze.ts";
import { PAUSED_MESSAGE } from "../../src/jobs/stages/ingest.ts";
import { runScore } from "../../src/jobs/stages/score.ts";
import { runAnalyze } from "../../src/jobs/stages/analyze.ts";
import { runIngest } from "../../src/jobs/stages/ingest.ts";
import { testEnv } from "../support/env.ts";
import { createHarness, SETUP, USER_B, type Harness } from "../support/harness.ts";
import { fakeMedia } from "../support/media.ts";
import { bip, pitch } from "../support/plays.ts";

const SMALL_WINDOWS = { ANALYSIS_WINDOW_SEC: "20", ANALYSIS_OVERLAP_SEC: "5" };
const CHAIN: GameStatus[] = ["draft", "uploading", "queued", "ingesting", "analyzing", "scoring", "commentating", "assembling", "ready"];

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

/** Walks a game along the happy path to `to` (memory repos; for setting up API scenarios). */
async function moveTo(hh: Harness, id: string, to: GameStatus) {
  for (let i = 1; i < CHAIN.length; i++) {
    const g = (await hh.repos.getGameById(id))!;
    if (g.status === to) return;
    await hh.repos.transition(id, [CHAIN[i - 1]!], CHAIN[i]!);
  }
}

function clock(start = Date.parse("2026-11-03T12:00:00Z")) {
  let t = start;
  return { now: () => new Date(t), advance: (ms: number) => (t += ms), set: (ms: number) => (t = ms) };
}

function pricedObserver(model: string): FakeObserver {
  const base = createFakeObserver();
  return { ...base, model, async observeWindow(input) {
    const r = await base.observeWindow(input);
    return { ...r, model };
  } };
}

describe("F. Pipeline, errors and privacy", () => {
  it("RB-060 without GEMINI_API_KEY the worker config fails naming the variable; the api reports ai unconfigured and refuses new games with 503", async () => {
    const env = testEnv({ AI_PROVIDER: "gemini", GEMINI_API_KEY: undefined });
    expect(() => loadConfig(env, "worker")).toThrow(ConfigError);
    try {
      loadConfig(env, "worker");
    } catch (e) {
      expect((e as ConfigError).variables).toContain("GEMINI_API_KEY");
      expect((e as Error).message).toContain("GEMINI_API_KEY");
    }
    h = await createHarness({ env: { AI_PROVIDER: "gemini", GEMINI_API_KEY: undefined }, role: "api" });
    const health = await h.request("GET", "/api/health", { as: null });
    expect(health.json()).toMatchObject({ ai: "unconfigured", db: "up", storage: "up", queue: "up" });
    const create = await h.request("POST", "/api/games", { body: SETUP });
    expect(create.statusCode).toBe(503);
    expect(create.json().error).toBe(AI_UNCONFIGURED_MESSAGE);
  });

  it("RB-060 the worker process exits with a configuration error naming GEMINI_API_KEY", async () => {
    const entry = fileURLToPath(new URL("../../src/main-worker.ts", import.meta.url));
    const env = { PATH: process.env.PATH ?? "", ...testEnv({ AI_PROVIDER: "gemini", GEMINI_API_KEY: undefined, NODE_ENV: "development" }) };
    const result = await new Promise<{ code: number | null; out: string }>((resolve) => {
      const child = spawn(process.execPath, [entry], { env: env as NodeJS.ProcessEnv });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (out += d));
      child.on("close", (code) => resolve({ code, out }));
    });
    expect(result.code).toBe(1);
    expect(result.out).toContain("GEMINI_API_KEY");
  });

  it("RB-061 429 and 5xx are retried with exponential backoff and jitter, honouring Retry-After; 400/401/403 are not retried", async () => {
    const delays: number[] = [];
    const sleep = async (ms: number) => void delays.push(ms);
    let n = 0;
    const ok = await withRetry(
      async () => {
        n++;
        if (n === 1) throw new ModelHttpError("rate limited", 429, { retryAfterSec: 7 });
        if (n < 4) throw new ModelHttpError("unavailable", 503);
        return "done";
      },
      { attempts: 5, baseDelayMs: 1000, maxDelayMs: 30_000, sleep, random: () => 0.5 },
    );
    expect(ok).toBe("done");
    expect(delays).toEqual([7000, 1000, 2000]);

    const jittered: number[] = [];
    await withRetry(
      async () => {
        if (jittered.length < 3) throw new ModelHttpError("unavailable", 500);
        return 1;
      },
      { attempts: 4, baseDelayMs: 1000, sleep: async (ms) => void jittered.push(ms), random: () => 0.99 },
    );
    expect(jittered).toEqual([990, 1980, 3960]);

    for (const status of [400, 401, 403]) {
      let calls = 0;
      await expect(
        withRetry(
          async () => {
            calls++;
            throw new ModelHttpError("API key not valid. Please pass a valid API key.", status);
          },
          { attempts: 4, sleep },
        ),
      ).rejects.toThrow();
      expect(calls).toBe(1);
    }
  });

  it("RB-061 every call has a timeout, and users only ever see a plain summary of the error", async () => {
    let calls = 0;
    await expect(
      withRetry(
        () => {
          calls++;
          return new Promise(() => undefined);
        },
        { attempts: 2, timeoutMs: 20, sleep: async () => undefined },
      ),
    ).rejects.toBeInstanceOf(CallTimeoutError);
    expect(calls).toBe(2);
    const raw = "Request failed: key=AIzaFAKE... project 1234 quota exceeded";
    for (const e of [new ModelHttpError(raw, 500), new ModelHttpError(raw, 400), new Error(raw)]) expect(publicMessage(e)).not.toContain("AIza");

    const observer = createFakeObserver();
    observer.observeWindow = async () => {
      throw new ModelHttpError(raw, 400);
    };
    h = await createHarness({ env: SMALL_WINDOWS, media: fakeMedia(35), ai: { ...createFakeAi(), observer } });
    const id = await h.createGame();
    await h.attachFilm(id);
    await h.drain({ only: [QUEUES.ingest, QUEUES.analyze] });
    const g = (await h.repos.getGameById(id))!;
    for (const w of await h.repos.listWindows(id)) expect(w.error ?? "").not.toContain("AIza");
    expect(g.error ?? "").not.toContain("AIza");
    expect(JSON.stringify((await h.request("GET", `/api/games/${id}`)).json())).not.toContain("AIza");
  });

  it("RB-062 the event stream sends status at once, progress as it happens, and closes after ready", async () => {
    h = await createHarness();
    const id = await h.createGame();
    await moveTo(h, id, "analyzing");
    const pending = h.request("GET", `/api/games/${id}/events`);
    setTimeout(() => void h!.repos.setProgress(id, "analyze", 1, 4, "Watching the film"), 60);
    setTimeout(() => void h!.repos.setProgress(id, "analyze", 2, 4, "Watching the film"), 120);
    setTimeout(() => void moveTo(h!, id, "ready"), 200);
    const res = await pending;
    expect(res.headers["content-type"]).toContain("text/event-stream");
    const events = res.body
      .split("\n\n")
      .filter((b) => b.includes("event:"))
      .map((b) => ({ id: /^id: (.*)$/m.exec(b)?.[1], event: /^event: (.*)$/m.exec(b)![1], data: JSON.parse(/^data: (.*)$/m.exec(b)![1]!) }));
    expect(events[0]).toMatchObject({ event: "status", data: { status: "analyzing" } });
    expect(events.filter((e) => e.event === "progress").map((e) => e.data.done)).toEqual([1, 2]);
    expect(events.at(-1)).toMatchObject({ event: "status", data: { status: "ready" } });

    const lastProgressId = events.filter((e) => e.event === "progress").at(-1)!.id!;
    const resumed = await h.request("GET", `/api/games/${id}/events`, { headers: { "last-event-id": lastProgressId } });
    expect(resumed.body).not.toContain("event: progress");
    expect(resumed.body).toContain('"status":"ready"');
  });

  it("RB-063 ingest, analyze and score run twice store each unit once and keep play ids", async () => {
    h = await createHarness({ env: SMALL_WINDOWS, media: fakeMedia(65) });
    const ai = h.ai as ReturnType<typeof createFakeAi>;
    const id = await h.createGame();
    await h.attachFilm(id);
    await runIngest(h.ctx, { gameId: id });
    await h.repos.transition(id, ["analyzing"], "ingesting");
    await runIngest(h.ctx, { gameId: id });
    expect(await h.repos.listWindows(id)).toHaveLength(4);

    await runAnalyze(h.ctx, { gameId: id });
    const callsAfterFirst = ai.observer.calls.length;
    await h.repos.transition(id, ["scoring"], "analyzing");
    await runAnalyze(h.ctx, { gameId: id });
    expect(ai.observer.calls.length).toBe(callsAfterFirst);

    await runScore(h.ctx, { gameId: id });
    const first = await h.repos.listPlays(id);
    await h.repos.transition(id, ["commentating"], "scoring");
    await runScore(h.ctx, { gameId: id });
    const second = await h.repos.listPlays(id);
    expect(second.length).toBe(first.length);
    expect(second.map((p) => p.id).sort()).toEqual(first.map((p) => p.id).sort());
    expect(h.queue.pending().filter((j) => j.name === QUEUES.commentate)).toHaveLength(2);
  });

  it("RB-063 a half-inning's lines are replaced, not duplicated, and there is one audio file per (line, generation)", async () => {
    h = await createHarness();
    const id = await h.createGame();
    const line = { playId: null, speaker: "play_by_play" as const, template: "Here's the pitch.", text: "Here's the pitch.", startSec: 10, endSec: 12, energy: 0.5, audioDurationSec: null, attempts: 1, model: "fake", promptVersion: "script.v1" };
    const a = await h.repos.replaceHalfInningLines(id, "1-top", [line, { ...line, startSec: 20, endSec: 22 }]);
    const b = await h.repos.replaceHalfInningLines(id, "1-top", [line, { ...line, startSec: 20, endSec: 22 }]);
    expect(await h.repos.listLines(id)).toHaveLength(2);
    expect(b[0]!.generation).toBe(a[0]!.generation + 1);
    const asset = { gameId: id, kind: "line_audio" as const, ref: `${b[0]!.id}:${b[0]!.generation}`, storageKey: `games/${id}/lines/x.wav`, contentType: "audio/wav", sizeBytes: 10, durationSec: 1 };
    await h.repos.upsertMedia(asset);
    await h.repos.upsertMedia(asset);
    expect((await h.repos.listMedia(id)).filter((m) => m.kind === "line_audio")).toHaveLength(1);
  });

  it("RB-063 the commentate and assemble jobs run twice leave one set of lines and one track", async () => {
    h = await createHarness({ env: SMALL_WINDOWS, media: fakeMedia(35) });
    const id = await h.createGame();
    await h.attachFilm(id);
    await h.drain();
    const lines = await h.repos.listLines(id);
    expect(lines.length).toBeGreaterThan(0);
    await moveTo(h, id, "ready");
    await h.repos.transition(id, ["ready"], "commentating");
    await h.queue.send(QUEUES.commentate, { gameId: id });
    await h.drain();
    expect(await h.repos.listLines(id)).toHaveLength(lines.length);
    expect((await h.repos.listMedia(id)).filter((m) => m.kind === "commentary_track")).toHaveLength(1);
  });

  it("RB-064 another user gets 404 and an anonymous request 401 on every game endpoint", async () => {
    h = await createHarness();
    const id = await h.createGame();
    const routes: [string, string, unknown?][] = [
      ["GET", `/api/games/${id}`],
      ["PATCH", `/api/games/${id}`, { title: "x" }],
      ["DELETE", `/api/games/${id}`],
      ["POST", `/api/games/${id}/upload`, { fileName: "a.mp4", sizeBytes: 100, contentType: "video/mp4" }],
      ["GET", `/api/games/${id}/upload`],
      ["POST", `/api/games/${id}/upload/complete`, { uploadId: "x", parts: [] }],
      ["POST", `/api/games/${id}/retry`, {}],
      ["GET", `/api/games/${id}/plays`],
      ["POST", `/api/games/${id}/plays`, {}],
      ["PATCH", `/api/games/${id}/plays/p1`, {}],
      ["DELETE", `/api/games/${id}/plays/p1`],
      ["GET", `/api/games/${id}/commentary`],
      ["POST", `/api/games/${id}/commentary/regenerate`, {}],
      ["POST", `/api/games/${id}/commentary/l1/regenerate`, {}],
      ["GET", `/api/games/${id}/media/playback`],
      ["POST", `/api/games/${id}/render`, {}],
      ["GET", `/api/games/${id}/events`],
    ];
    for (const [method, url, body] of routes) {
      const asB = await h.request(method, url, { as: USER_B, ...(body !== undefined ? { body } : {}) });
      expect([method, url, asB.statusCode]).toEqual([method, url, 404]);
      const anon = await h.request(method, url, { as: null, ...(body !== undefined ? { body } : {}) });
      expect([method, url, anon.statusCode]).toEqual([method, url, 401]);
    }
    expect((await h.request("GET", "/api/games", { as: USER_B })).json()).toEqual([]);
    expect((await h.request("GET", "/api/games", { as: null })).statusCode).toBe(401);
    expect((await h.repos.getGameById(id))!.status).toBe("draft");
  });

  it("RB-064 media URLs are signed and expire within 1 hour", async () => {
    const c = clock();
    h = await createHarness({ now: c.now });
    const id = await h.createGame();
    const key = `games/${id}/playback.mp4`;
    await h.storage.put(key, new TextEncoder().encode("fake mp4 bytes"), "video/mp4");
    await h.repos.upsertMedia({ gameId: id, kind: "playback", ref: "", storageKey: key, contentType: "video/mp4", sizeBytes: 14, durationSec: 60 });
    const res = await h.request("GET", `/api/games/${id}/media/playback`, { headers: { accept: "application/json" } });
    expect(res.statusCode).toBe(200);
    const { url, expiresAt } = res.json() as { url: string; expiresAt: string };
    expect(Date.parse(expiresAt) - c.now().getTime()).toBeLessThanOrEqual(3600_000);
    const redirect = await h.request("GET", `/api/games/${id}/media/playback`);
    expect(redirect.statusCode).toBe(302);
    const u = new URL(url);
    expect((await h.app.inject({ method: "GET", url: `${u.pathname}${u.search}` })).body).toBe("fake mp4 bytes");
    const tampered = `${u.pathname}${u.search.replace(/sig=([0-9a-f])/, (_m, d: string) => `sig=${d === "0" ? "1" : "0"}`)}`;
    expect((await h.app.inject({ method: "GET", url: tampered })).statusCode).toBe(403);
    c.advance(3601_000);
    expect((await h.app.inject({ method: "GET", url: `${u.pathname}${u.search}` })).statusCode).toBe(403);
  });

  it("RB-065 deleting a game removes its rows, every object under its prefix, unfinished uploads and provider-side files; its URLs stop working", async () => {
    h = await createHarness({ env: SMALL_WINDOWS, media: fakeMedia(35) });
    const ai = h.ai as ReturnType<typeof createFakeAi>;
    const id = await h.createGame();
    await h.attachFilm(id);
    await h.drain({ only: [QUEUES.ingest, QUEUES.analyze, QUEUES.score, QUEUES.playback] });
    await h.repos.updateWindow(id, 1, { providerFileId: "files/left-behind-1" });
    await h.storage.put(`games/${id}/lines/a.wav`, new Uint8Array([1, 2, 3]), "audio/wav");
    const stray = await h.storage.createMultipart(`games/${id}/stray.mp4`, "video/mp4");
    const media = await h.request("GET", `/api/games/${id}/media/playback`, { headers: { accept: "application/json" } });
    const signed = new URL((media.json() as { url: string }).url);
    expect((await h.app.inject({ method: "GET", url: `${signed.pathname}${signed.search}` })).statusCode).toBe(200);

    const del = await h.request("DELETE", `/api/games/${id}`);
    expect(del.statusCode).toBe(204);
    expect((await h.request("GET", `/api/games/${id}`)).statusCode).toBe(404);
    expect(await h.repos.listPlays(id)).toEqual([]);
    expect(await h.repos.listWindows(id)).toEqual([]);
    expect(await h.repos.listMedia(id)).toEqual([]);
    await h.drain({ only: [QUEUES.delete] });
    expect(await h.local.head(`games/${id}/original.mp4`)).toBeNull();
    expect(await h.local.head(`games/${id}/lines/a.wav`)).toBeNull();
    expect(await h.local.head(`games/${id}/playback.mp4`)).toBeNull();
    expect(await h.storage.listMultipartUploads(`games/${id}/`)).toEqual([]);
    expect(ai.observer.deletedFiles).toContain("files/left-behind-1");
    expect((await h.app.inject({ method: "GET", url: `${signed.pathname}${signed.search}` })).statusCode).toBe(404);
    void stray;
  });

  it("RB-066 validation failures are 422 with { error, fields }, never 200 with success: false", async () => {
    h = await createHarness();
    const missing = await h.request("POST", "/api/games", { body: { title: "Saturday" } });
    expect(missing.statusCode).toBe(422);
    expect(missing.json()).toMatchObject({ error: expect.any(String), fields: { homeTeam: expect.any(String), awayTeam: expect.any(String) } });
    const extra = await h.request("POST", "/api/games", { body: { ...SETUP, isAdmin: true } });
    expect(extra.statusCode).toBe(422);
    const badJson = await h.request("POST", "/api/games", { body: "{not json" });
    expect(badJson.statusCode).toBe(422);
    expect(badJson.json()).toHaveProperty("fields");
    const id = await h.createGame();
    const patch = await h.request("PATCH", `/api/games/${id}`, { body: { scheduledInnings: 99 } });
    expect(patch.statusCode).toBe(422);
    expect(patch.json().fields).toHaveProperty("scheduledInnings");
    const roster = await h.request("PATCH", `/api/games/${id}`, { body: { roster: [{ jersey: "7", name: "A" }, { jersey: "07", name: "B" }] } });
    expect(roster.statusCode).toBe(422);
    for (const r of [missing, extra, badJson, patch, roster]) expect(r.json()).not.toHaveProperty("success");
  });

  it("RB-067 the 31st AI-triggering call in a minute gets 429 with Retry-After", async () => {
    h = await createHarness();
    const id = await h.createGame();
    for (let i = 0; i < 30; i++) {
      const r = await h.request("POST", `/api/games/${id}/commentary/regenerate`, { body: {} });
      expect(r.statusCode).not.toBe(429);
    }
    const limited = await h.request("POST", `/api/games/${id}/commentary/regenerate`, { body: {} });
    expect(limited.statusCode).toBe(429);
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
  });

  it.fails("RB-068 correcting a play re-derives every later state, marks the play user-sourced, and regenerates only the affected half-innings", async () => {
    h = await createHarness();
    const id = await h.createGame();
    const scored = scoreGame([pitch(10, "ball"), bip(20, "groundout", { outsOnPlay: 1 }), bip(30, "single")], SETUP, []);
    await h.repos.upsertPlays(id, scored.plays);
    await moveTo(h, id, "ready");
    const target = (await h.repos.listPlays(id)).find((p) => p.outcome === "groundout")!;
    const res = await h.request("PATCH", `/api/games/${id}/plays/${target.id}`, { body: { outcome: "single", outsOnPlay: 0 } });
    expect(res.statusCode).toBe(200);
    const after = await h.repos.listPlays(id);
    expect(after.find((p) => p.id === target.id)!.source).toBe("user");
    expect(after.at(-1)!.stateAfter!.outs).toBe(0);
  });

  it("RB-069 a game failed at analyze is retried with 202, returns to queued, and only window 6 and later go to the model", async () => {
    h = await createHarness({ env: SMALL_WINDOWS, media: fakeMedia(20 + 7 * 15) });
    const ai = h.ai as ReturnType<typeof createFakeAi>;
    const id = await h.createGame();
    await h.attachFilm(id);
    await h.drain({ only: [QUEUES.ingest] });
    for (const j of h.queue.pending()) j.state = "cancelled";
    const windows = await h.repos.listWindows(id);
    expect(windows).toHaveLength(8);
    for (const w of windows.slice(0, 6)) await h.repos.updateWindow(id, w.idx, { status: "done", observed: { model: "fake", promptVersion: "observe.v1", events: [], scoreboard: [] } });
    await h.repos.updateWindow(id, 6, { status: "failed", error: "The model did not return a usable result" });
    await h.repos.transition(id, ["analyzing"], "failed", { failedStage: "analyze", error: "Too much of this film could not be analysed." });

    const res = await h.request("POST", `/api/games/${id}/retry`, { body: {} });
    expect(res.statusCode).toBe(202);
    expect((await h.repos.getGameById(id))!.status).toBe("queued");
    await h.drain({ only: [QUEUES.ingest, QUEUES.analyze] });
    expect([...new Set(ai.observer.calls.map((c) => c.request.clip.windowIdx))].sort()).toEqual([6, 7]);
    expect((await h.repos.getGameById(id))!.status).toBe("scoring");

    const other = await h.createGame();
    expect((await h.request("POST", `/api/games/${other}/retry`, { body: {} })).statusCode).toBe(409);
  });

  it("RB-070 at MAX_GAME_AI_USD no further call is made, the game needs review with \"cost ceiling reached\", and the ledger shows every billed call", async () => {
    const observer = pricedObserver("test-video");
    h = await createHarness({
      env: { ...SMALL_WINDOWS, ANALYSIS_POOL: "1", MAX_GAME_AI_USD: "5", AI_PRICES_JSON: JSON.stringify({ "test-video": { inPerMTok: 2500, outPerMTok: 0 } }) },
      media: fakeMedia(65),
      ai: { ...createFakeAi(), observer },
    });
    const id = await h.createGame();
    await h.attachFilm(id);
    await h.drain({ only: [QUEUES.ingest, QUEUES.analyze] });
    expect(observer.calls).toHaveLength(2);
    const g = (await h.repos.getGameById(id))!;
    expect(g.status).toBe("needs_review");
    expect(g.reviewItems).toContainEqual(expect.objectContaining({ reason: COST_CEILING_REASON }));
    const ledger = await h.repos.listAiCalls(id);
    expect(ledger.map((c) => [c.model, c.costUsd, c.status])).toEqual([
      ["test-video", 2.5, "ok"],
      ["test-video", 2.5, "ok"],
    ]);
    expect(g.aiCostUsd).toBe(5);
  });

  it("RB-070 a model with no price stops analyze at once: no model call, no endless retry; after the job's retries the game fails with a plain message and the windows can run again", async () => {
    const observer = pricedObserver("unpriced-video");
    h = await createHarness({ env: SMALL_WINDOWS, media: fakeMedia(30), ai: { ...createFakeAi(), observer } });
    // Before the fix the window retried forever without yielding, which hangs the test run. Past 20 asks this wrapper
    // ends the loop (as a used-up attempt budget) so the bug shows up as a failed assertion instead.
    const real = h.ctx.guard;
    let asked = 0;
    h.ctx.guard = { call: (req, fn) => (++asked > 20 ? Promise.reject(new BudgetExceededError("attempt_budget")) : real.call(req, fn)) };
    const id = await h.createGame();
    await h.attachFilm(id);
    const { errors } = await h.drain({ only: [QUEUES.ingest, QUEUES.analyze] });

    const windows = await h.repos.listWindows(id);
    const jobAttempts = QUEUE_POLICIES[QUEUES.analyze].retryLimit + 1;
    expect(asked).toBeLessThanOrEqual(windows.length * jobAttempts);
    expect(observer.calls).toHaveLength(0);
    expect(errors).toHaveLength(jobAttempts);
    expect(errors.every((e) => e instanceof UnknownPriceError)).toBe(true);
    const g = (await h.repos.getGameById(id))!;
    expect(g).toMatchObject({ status: "failed", failedStage: "analyze", error: AI_MISCONFIGURED_MESSAGE });
    expect(g.error).not.toContain("AI_PRICES_JSON");
    expect(windows.map((w) => w.status)).toEqual(windows.map(() => "pending"));
    expect(await h.repos.listAiCalls(id)).toEqual([]);
    expect(h.mailer.sent.some((m) => m.subject.includes(id))).toBe(true);
  });

  it("RB-070 a gemini worker refuses to start while a configured model has no price, naming AI_PRICES_JSON and the model", () => {
    const priced = { inPerMTok: 1, outPerMTok: 1 };
    const env = (prices: Record<string, unknown>) =>
      testEnv({ AI_PROVIDER: "gemini", GEMINI_API_KEY: "fake-gemini-key", GEMINI_VIDEO_MODEL: "video-m", GEMINI_TEXT_MODEL: "text-m", GEMINI_TTS_MODEL: "tts-m", AI_PRICES_JSON: JSON.stringify(prices) });
    const missingTts = env({ "video-m": priced, "text-m": priced });
    for (const role of ["worker", "dev"] as const) {
      expect(() => loadConfig(missingTts, role)).toThrow(ConfigError);
      try {
        loadConfig(missingTts, role);
      } catch (e) {
        expect((e as ConfigError).variables).toEqual(["AI_PRICES_JSON"]);
        expect((e as Error).message).toContain("tts-m");
      }
    }
    expect(() => loadConfig(env({ "video-m": priced, "text-m": priced, "tts-m": priced }), "worker")).not.toThrow();
  });

  it("RB-070 when the day's total reaches MAX_DAILY_AI_USD new games stay queued with a plain pause message", async () => {
    const c = clock();
    h = await createHarness({ now: c.now, media: fakeMedia(60), env: { MAX_DAILY_AI_USD: "50" } });
    const earlier = await h.createGame();
    await h.repos.insertAiCall({ gameId: earlier, stage: "analyze", unit: "window:0", model: "test-video", promptVersion: "observe.v1", tokensIn: 1, tokensOut: 1, audioSec: 0, costUsd: 50, latencyMs: 1, status: "ok", error: null, createdAt: c.now() });
    const id = await h.createGame();
    await h.attachFilm(id);
    await h.drain({ respectStartAfter: true });
    const g = (await h.repos.getGameById(id))!;
    expect(g.status).toBe("queued");
    expect(g.error).toBe(PAUSED_MESSAGE);
    const resume = h.queue.pending().find((j) => j.name === QUEUES.ingest)!;
    expect(resume.startAfter).toEqual(nextUtcMidnight(c.now()));
    expect((h.ai as ReturnType<typeof createFakeAi>).observer.calls).toHaveLength(0);
  });

  it("RB-070 AI_PROVIDER=fake is refused in production, and fake output is recorded with model \"fake\"", async () => {
    const prod = testEnv({ NODE_ENV: "production", AI_PROVIDER: "fake", SMTP_URL: "smtp://fake-user:fake-password@localhost:2525", MAIL_FROM: "no-reply@example.com" });
    for (const role of ["worker", "api"] as const) {
      expect(() => loadConfig(prod, role)).toThrow(ConfigError);
    }
    h = await createHarness({ env: SMALL_WINDOWS, media: fakeMedia(35) });
    const id = await h.createGame();
    await h.attachFilm(id);
    await h.drain({ only: [QUEUES.ingest, QUEUES.analyze] });
    const ledger = await h.repos.listAiCalls(id);
    expect(ledger.length).toBeGreaterThan(0);
    for (const row of ledger) expect(row.model).toBe("fake");
  });

  it("RB-071 a processing game with no job, no pause and no progress for 30 minutes fails with \"Processing stopped unexpectedly\" and can be retried", async () => {
    const c = clock();
    h = await createHarness({ now: c.now });
    const [stuck, running, paused, recent] = [await h.createGame(), await h.createGame(), await h.createGame(), await h.createGame()];
    for (const id of [stuck, running, paused, recent]) await moveTo(h, id, "analyzing");
    await h.queue.send(QUEUES.analyze, { gameId: running });
    await h.repos.patchGame(paused, { pausedUntil: new Date(c.now().getTime() + 12 * 3600_000) });
    c.advance(31 * 60_000);
    await h.repos.setProgress(recent, "analyze", 3, 8, "Watching the film");
    const failed = await runWatchdog({ repos: h.repos, queue: h.queue, now: c.now, stuckAfterMin: 30 });
    expect(failed).toEqual([stuck]);
    const g = (await h.repos.getGameById(stuck))!;
    expect(g).toMatchObject({ status: "failed", failedStage: "analyze", error: STUCK_MESSAGE });
    for (const id of [running, paused, recent]) expect((await h.repos.getGameById(id))!.status).toBe("analyzing");
    expect((await h.request("POST", `/api/games/${stuck}/retry`, { body: {} })).statusCode).toBe(202);
  });

  it("RB-071 assemble finding no playback copy yet looks again later instead of stalling, and the game finishes once the copy exists", async () => {
    h = await createHarness({ env: SMALL_WINDOWS, media: fakeMedia(35) });
    const id = await h.createGame();
    await h.attachFilm(id);
    const stages = [QUEUES.ingest, QUEUES.analyze, QUEUES.score, QUEUES.commentate, QUEUES.assemble];
    await h.drain({ only: stages, respectStartAfter: true });
    expect((await h.repos.getGameById(id))!.status).toBe("assembling");
    const waiting = h.queue.pending().filter((j) => j.name === QUEUES.assemble);
    expect(waiting).toHaveLength(1);
    expect(waiting[0]!.startAfter!.getTime()).toBeGreaterThan(Date.now());
    await h.drain();
    expect(["ready", "needs_review"]).toContain((await h.repos.getGameById(id))!.status);
    expect(await h.repos.getMedia(id, "commentary_track")).not.toBeNull();
  });

  it("RB-072 with RETENTION_DAYS = 90 a game created 91 days ago is deleted like RB-065 and one created 89 days ago is kept", async () => {
    const c = clock();
    const base = c.now().getTime();
    h = await createHarness({ now: c.now });
    c.set(base - 91 * 86_400_000);
    const old = await h.createGame();
    await h.storage.put(`games/${old}/original.mp4`, new Uint8Array([1]), "video/mp4");
    c.set(base - 89 * 86_400_000);
    const young = await h.createGame();
    c.set(base);
    const deleted = await runRetention({ repos: h.repos, tx: h.tx, queue: h.queue, now: c.now, retentionDays: 90 });
    expect(deleted).toEqual([old]);
    expect(await h.repos.getGameById(old)).toBeNull();
    expect(await h.repos.getGameById(young)).not.toBeNull();
    expect(h.queue.pending().map((j) => [j.name, (j.data as { gameId: string }).gameId])).toEqual([[QUEUES.delete, old]]);
    await h.drain({ only: [QUEUES.delete] });
    expect(await h.local.head(`games/${old}/original.mp4`)).toBeNull();
  });
});
