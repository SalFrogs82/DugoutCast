// In-memory implementation of the repository port, with the same semantics as repos.ts (ownership, compare-and-set
// status changes, idempotent upserts, cascading deletes). Used by API route tests and offline development; the
// SQL itself is tested on real Postgres in test/db (critique M3).

import { randomUUID } from "node:crypto";
import type { AiCallRecord, GuardUnit } from "../ai/guard.ts";
import { PROCESSING_STATUSES } from "../domain/types.ts";
import type { AnalysisWindow, CommentaryLine, Play, ScorebugReading, StageProgress } from "../domain/types.ts";
import {
  parseUnitKey,
  type DeletedGameInfo,
  type GameRecord,
  type HalfInningRecord,
  type MediaAssetRecord,
  type Repos,
  type TxRunner,
  type UploadRecord,
} from "./ports.ts";

export interface MemoryRepos extends Repos {
  readonly state: {
    games: Map<string, GameRecord>;
    uploads: Map<string, UploadRecord>;
    media: MediaAssetRecord[];
    windows: AnalysisWindow[];
    plays: Play[];
    scorebug: Map<string, ScorebugReading[]>;
    halves: HalfInningRecord[];
    lines: CommentaryLine[];
    aiCalls: AiCallRecord[];
    progress: (StageProgress & { gameId: string })[];
  };
}

const clone = <T>(v: T): T => structuredClone(v);

export function createMemoryRepos(now: () => Date = () => new Date()): MemoryRepos {
  const state: MemoryRepos["state"] = {
    games: new Map(),
    uploads: new Map(),
    media: [],
    windows: [],
    plays: [],
    scorebug: new Map(),
    halves: [],
    lines: [],
    aiCalls: [],
    progress: [],
  };
  let tick = 0;
  /** Strictly increasing timestamps so ordering by time is deterministic in tests. */
  const stamp = () => new Date(Math.max(now().getTime(), ++tick));

  const del = (id: string): DeletedGameInfo | null => {
    const g = state.games.get(id);
    if (!g) return null;
    const providerFileIds = state.windows.filter((w) => w.gameId === id && w.providerFileId).map((w) => w.providerFileId!);
    const u = state.uploads.get(id);
    state.games.delete(id);
    state.uploads.delete(id);
    state.media = state.media.filter((m) => m.gameId !== id);
    state.windows = state.windows.filter((w) => w.gameId !== id);
    state.plays = state.plays.filter((p) => (p as Play & { gameId?: string }).gameId !== id);
    state.scorebug.delete(id);
    state.halves = state.halves.filter((h) => h.gameId !== id);
    state.lines = state.lines.filter((l) => l.gameId !== id);
    state.progress = state.progress.filter((p) => p.gameId !== id);
    for (const c of state.aiCalls) if (c.gameId === id) (c as { gameId: string | null }).gameId = null;
    return { id, ownerId: g.ownerId, providerFileIds, upload: u ? { storageKey: u.storageKey, uploadId: u.uploadId } : null };
  };
  const playsOf = (gameId: string) => state.plays.filter((p) => (p as Play & { gameId?: string }).gameId === gameId);

  const repos: MemoryRepos = {
    state,
    async createGame(ownerId, setup) {
      const t = stamp();
      const g: GameRecord = {
        id: randomUUID(),
        ownerId,
        setup: clone(setup),
        status: "draft",
        failedStage: null,
        error: null,
        reviewItems: [],
        pausedUntil: null,
        broadcastStatus: "none",
        durationSec: null,
        finalScore: null,
        aiCostUsd: 0,
        stageTimings: {},
        createdAt: t,
        updatedAt: t,
      };
      state.games.set(g.id, g);
      return clone(g);
    },
    async listGames(ownerId) {
      return [...state.games.values()]
        .filter((g) => g.ownerId === ownerId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .map(clone);
    },
    async getGame(ownerId, id) {
      const g = state.games.get(id);
      return g && g.ownerId === ownerId ? clone(g) : null;
    },
    async updateSetup(ownerId, id, setup) {
      const g = state.games.get(id);
      if (!g || g.ownerId !== ownerId) return null;
      g.setup = clone(setup);
      g.updatedAt = stamp();
      return clone(g);
    },
    async deleteGameForOwner(ownerId, id) {
      const g = state.games.get(id);
      if (!g || g.ownerId !== ownerId) return null;
      return del(id);
    },
    async getGameById(id) {
      const g = state.games.get(id);
      return g ? clone(g) : null;
    },
    async transition(id, from, to, patch = {}) {
      const g = state.games.get(id);
      if (!g || !from.includes(g.status)) return false;
      Object.assign(g, clone(patch), { status: to, updatedAt: stamp() });
      return true;
    },
    async patchGame(id, patch) {
      const g = state.games.get(id);
      if (g) Object.assign(g, clone(patch), { updatedAt: stamp() });
    },
    async deleteGameById(id) {
      return del(id);
    },
    async findStaleProcessing(olderThan, at) {
      return [...state.games.values()]
        .filter((g) => (PROCESSING_STATUSES as readonly string[]).includes(g.status))
        .filter((g) => !g.pausedUntil || g.pausedUntil.getTime() <= at.getTime())
        .filter((g) => {
          const last = Math.max(g.updatedAt.getTime(), ...state.progress.filter((p) => p.gameId === g.id).map((p) => p.updatedAt.getTime()));
          return last < olderThan.getTime();
        })
        .map(clone);
    },
    async findCreatedBefore(cutoff) {
      return [...state.games.values()].filter((g) => g.createdAt.getTime() < cutoff.getTime()).map((g) => g.id);
    },

    async getUpload(gameId) {
      const u = state.uploads.get(gameId);
      return u ? clone(u) : null;
    },
    async saveUpload(rec) {
      state.uploads.set(rec.gameId, { ...clone(rec), createdAt: stamp() });
    },
    async deleteUpload(gameId) {
      state.uploads.delete(gameId);
    },

    async upsertMedia(rec) {
      const existing = state.media.find((m) => m.gameId === rec.gameId && m.kind === rec.kind && m.ref === rec.ref);
      if (existing) {
        Object.assign(existing, { storageKey: rec.storageKey, contentType: rec.contentType, sizeBytes: rec.sizeBytes, durationSec: rec.durationSec });
        return clone(existing);
      }
      const m: MediaAssetRecord = { ...clone(rec), id: randomUUID(), createdAt: stamp() };
      state.media.push(m);
      return clone(m);
    },
    async getMedia(gameId, kind, ref = "") {
      const m = state.media.find((x) => x.gameId === gameId && x.kind === kind && x.ref === ref);
      return m ? clone(m) : null;
    },
    async listMedia(gameId) {
      return state.media.filter((m) => m.gameId === gameId).map(clone);
    },

    async insertWindows(gameId, windows) {
      for (const w of windows) {
        if (state.windows.some((x) => x.gameId === gameId && x.idx === w.idx)) continue;
        state.windows.push({
          gameId,
          idx: w.idx,
          startSec: w.startSec,
          endSec: w.endSec,
          status: "pending",
          attempts: 0,
          providerFileId: null,
          diagnostics: { discardedOutOfWindow: 0, invalidOutputs: 0 },
          error: null,
          observed: null,
        });
      }
    },
    async listWindows(gameId) {
      return state.windows.filter((w) => w.gameId === gameId).sort((a, b) => a.idx - b.idx).map(clone);
    },
    async updateWindow(gameId, idx, patch) {
      const w = state.windows.find((x) => x.gameId === gameId && x.idx === idx);
      if (w) Object.assign(w, clone(patch));
    },
    async resetFailedUnits(gameId) {
      for (const w of state.windows) {
        if (w.gameId === gameId && (w.status === "failed" || w.status === "running")) Object.assign(w, { status: "pending", attempts: 0, error: null });
      }
      for (const h of state.halves) if (h.gameId === gameId && h.status === "failed") Object.assign(h, { status: "pending", attempts: 0, error: null });
    },

    async upsertPlays(gameId, plays) {
      const keep = new Set(plays.filter((p) => p.source === "model").map((p) => `${p.windowIdx}:${p.eventIdx}`));
      for (const p of plays) {
        const existing = state.plays.find(
          (x) => (x as Play & { gameId?: string }).gameId === gameId && x.windowIdx === p.windowIdx && x.eventIdx === p.eventIdx,
        );
        if (existing) Object.assign(existing, clone({ ...p, id: existing.id }));
        else state.plays.push(Object.assign(clone({ ...p, id: randomUUID() }), { gameId }));
      }
      state.plays = state.plays.filter(
        (x) => (x as Play & { gameId?: string }).gameId !== gameId || x.source !== "model" || keep.has(`${x.windowIdx}:${x.eventIdx}`),
      );
      return repos.listPlays(gameId);
    },
    async listPlays(gameId) {
      return playsOf(gameId)
        .sort((a, b) => a.tStartSec - b.tStartSec || a.seq - b.seq)
        .map((p) => {
          const { gameId: _g, ...rest } = clone(p) as Play & { gameId?: string };
          return rest;
        });
    },
    async countPlays(gameId) {
      return playsOf(gameId).length;
    },
    async replaceScorebug(gameId, readings) {
      state.scorebug.set(gameId, clone([...readings]).sort((a, b) => a.tSec - b.tSec));
    },
    async listScorebug(gameId) {
      return clone(state.scorebug.get(gameId) ?? []);
    },

    async getHalfInning(gameId, halfKey) {
      const h = state.halves.find((x) => x.gameId === gameId && x.halfKey === halfKey);
      return h ? clone(h) : null;
    },
    async setHalfInningStatus(gameId, halfKey, status, error = null) {
      const h = state.halves.find((x) => x.gameId === gameId && x.halfKey === halfKey);
      if (h) Object.assign(h, { status, error });
      else state.halves.push({ gameId, halfKey, status, error, attempts: 0, generation: 0 });
    },
    async replaceHalfInningLines(gameId, halfKey, lines) {
      let h = state.halves.find((x) => x.gameId === gameId && x.halfKey === halfKey);
      if (!h) {
        h = { gameId, halfKey, status: "pending", attempts: 0, generation: 0, error: null };
        state.halves.push(h);
      }
      h.generation += 1;
      const generation = h.generation;
      const existing = state.lines.filter((l) => l.gameId === gameId && l.halfKey === halfKey);
      const next: CommentaryLine[] = lines.map((l, slotIdx) => {
        const prev = existing.find((e) => e.slotIdx === slotIdx);
        return { ...clone(l), id: prev?.id ?? randomUUID(), gameId, halfKey, slotIdx, generation };
      });
      state.lines = state.lines.filter((l) => !(l.gameId === gameId && l.halfKey === halfKey)).concat(next);
      return clone(next);
    },
    async listLines(gameId) {
      return state.lines.filter((l) => l.gameId === gameId).sort((a, b) => a.startSec - b.startSec).map(clone);
    },

    async setProgress(gameId, stage, done, total, message) {
      const p = state.progress.find((x) => x.gameId === gameId && x.stage === stage);
      const updatedAt = stamp();
      if (p) Object.assign(p, { done, total, message, updatedAt });
      else state.progress.push({ gameId, stage, done, total, message, updatedAt });
    },
    async listProgress(gameId) {
      return state.progress
        .filter((p) => p.gameId === gameId)
        .sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime())
        .map(({ gameId: _g, ...rest }) => clone(rest));
    },

    async insertAiCall(row) {
      state.aiCalls.push(clone(row));
      const g = state.games.get(row.gameId);
      if (g) g.aiCostUsd = Math.round((g.aiCostUsd + row.costUsd) * 1e6) / 1e6;
    },
    async gameCostUsd(gameId) {
      return state.aiCalls.filter((c) => c.gameId === gameId).reduce((s, c) => s + c.costUsd, 0);
    },
    async costSinceUsd(since) {
      return state.aiCalls.filter((c) => c.createdAt.getTime() >= since.getTime()).reduce((s, c) => s + c.costUsd, 0);
    },
    async listAiCalls(gameId) {
      return state.aiCalls.filter((c) => c.gameId === gameId).map(clone);
    },

    async attemptsUsed(gameId, unit: GuardUnit) {
      const u = parseUnitKey(unit.key);
      if (u.kind === "window") return state.windows.find((w) => w.gameId === gameId && w.idx === u.idx)?.attempts ?? 0;
      if (u.kind === "half") return state.halves.find((h) => h.gameId === gameId && h.halfKey === u.halfKey)?.attempts ?? 0;
      return state.lines.find((l) => l.id === u.id)?.attempts ?? 0;
    },
    async incrementAttempts(gameId, unit: GuardUnit) {
      const u = parseUnitKey(unit.key);
      if (u.kind === "window") {
        const w = state.windows.find((x) => x.gameId === gameId && x.idx === u.idx);
        if (w) w.attempts += 1;
        return w?.attempts ?? 0;
      }
      if (u.kind === "half") {
        let h = state.halves.find((x) => x.gameId === gameId && x.halfKey === u.halfKey);
        if (!h) {
          h = { gameId, halfKey: u.halfKey, status: "pending", attempts: 0, generation: 0, error: null };
          state.halves.push(h);
        }
        h.attempts += 1;
        return h.attempts;
      }
      const l = state.lines.find((x) => x.id === u.id);
      if (l) l.attempts += 1;
      return l?.attempts ?? 0;
    },
    async ping() {
      return true;
    },
  };
  return repos;
}

export function createMemoryTxRunner(repos: Repos): TxRunner {
  return (fn) => fn({ repos, queueDb: undefined });
}
