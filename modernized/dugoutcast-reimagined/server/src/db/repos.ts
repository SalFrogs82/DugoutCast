// Drizzle implementation of the repository port. Ownership lives in the SQL (`where owner_id = $user`).

import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, or, sql, type SQL } from "drizzle-orm";
import { fromDrizzle } from "pg-boss";
import type { AiCallRecord, GuardUnit } from "../ai/guard.ts";
import { PROCESSING_STATUSES } from "../domain/types.ts";
import type { AnalysisWindow, CommentaryLine, Play, PlayFlag, ScorebugReading, StageProgress } from "../domain/types.ts";
import type { Db } from "./client.ts";
import {
  aiCall,
  analysisWindow,
  commentaryLine,
  game,
  halfInning,
  mediaAsset,
  play,
  scorebugReading,
  stageProgress,
  upload,
} from "./schema.ts";
import {
  isSavedLineId,
  parseUnitKey,
  type DeletedGameInfo,
  type GameRecord,
  type MediaAssetRecord,
  type Repos,
  type TxRunner,
} from "./ports.ts";

type GameRow = typeof game.$inferSelect;
type PlayRow = typeof play.$inferSelect;
type LineRow = typeof commentaryLine.$inferSelect;
type Executor = Pick<Db, "select" | "insert" | "update" | "delete" | "execute" | "transaction">;

function toGame(r: GameRow): GameRecord {
  return {
    id: r.id,
    ownerId: r.ownerId,
    setup: r.setup,
    status: r.status,
    failedStage: r.failedStage ?? null,
    error: r.error ?? null,
    reviewItems: r.reviewItems,
    pausedUntil: r.pausedUntil ?? null,
    broadcastStatus: r.broadcastStatus,
    durationSec: r.durationSec ?? null,
    finalScore: r.finalScore ?? null,
    aiCostUsd: Number(r.aiCostUsd),
    stageTimings: r.stageTimings,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

function toPlay(r: PlayRow): Play {
  return {
    id: r.id,
    seq: r.seq,
    windowIdx: r.windowIdx,
    eventIdx: r.eventIdx,
    tStartSec: r.tStart,
    tEndSec: r.tEnd,
    kind: r.kind as Play["kind"],
    pitchResult: (r.pitchResult ?? null) as Play["pitchResult"],
    outcome: (r.outcome ?? null) as Play["outcome"],
    batterJersey: r.batterJersey ?? null,
    fielders: r.fielders,
    runnerMoves: r.runnerMoves,
    runs: r.runs ?? null,
    outsOnPlay: r.outsOnPlay ?? null,
    buntAttempt: r.buntAttempt,
    description: r.description,
    confidence: r.confidence,
    source: r.source,
    flags: r.flags as PlayFlag[],
    stateBefore: r.stateBefore ?? undefined,
    stateAfter: r.stateAfter ?? undefined,
    model: r.model,
    promptVersion: r.promptVersion,
  };
}

function toLine(r: LineRow): CommentaryLine {
  return {
    id: r.id,
    gameId: r.gameId,
    halfKey: r.halfKey,
    slotIdx: r.slotIdx,
    playId: r.playId ?? null,
    speaker: r.speaker,
    template: r.template,
    text: r.text,
    startSec: r.startSec,
    endSec: r.endSec,
    energy: r.energy,
    generation: r.generation,
    audioDurationSec: r.audioDurationSec ?? null,
    attempts: r.attempts,
    model: r.model ?? null,
    promptVersion: r.promptVersion ?? null,
  };
}

function chunks<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

async function deleteGameWhere(db: Executor, where: SQL | undefined): Promise<DeletedGameInfo | null> {
  const [g] = await db.select({ id: game.id, ownerId: game.ownerId }).from(game).where(where);
  if (!g) return null;
  const files = await db
    .select({ id: analysisWindow.providerFileId })
    .from(analysisWindow)
    .where(and(eq(analysisWindow.gameId, g.id), isNotNull(analysisWindow.providerFileId)));
  const [u] = await db.select().from(upload).where(eq(upload.gameId, g.id));
  await db.delete(game).where(eq(game.id, g.id));
  return {
    id: g.id,
    ownerId: g.ownerId,
    providerFileIds: files.map((f) => f.id ?? "").filter(Boolean),
    upload: u ? { storageKey: u.storageKey, uploadId: u.uploadId } : null,
  };
}

export function createDrizzleRepos(db: Executor): Repos {
  const repos: Repos = {
    async createGame(ownerId, setup) {
      const [r] = await db.insert(game).values({ ownerId, setup }).returning();
      return toGame(r!);
    },
    async listGames(ownerId) {
      const rows = await db.select().from(game).where(eq(game.ownerId, ownerId)).orderBy(desc(game.createdAt), desc(game.id));
      return rows.map(toGame);
    },
    async getGame(ownerId, id) {
      const [r] = await db.select().from(game).where(and(eq(game.id, id), eq(game.ownerId, ownerId)));
      return r ? toGame(r) : null;
    },
    async updateSetup(ownerId, id, setup) {
      const [r] = await db
        .update(game)
        .set({ setup, updatedAt: new Date() })
        .where(and(eq(game.id, id), eq(game.ownerId, ownerId)))
        .returning();
      return r ? toGame(r) : null;
    },
    async deleteGameForOwner(ownerId, id) {
      return db.transaction((tx) => deleteGameWhere(tx, and(eq(game.id, id), eq(game.ownerId, ownerId))));
    },
    async getGameById(id) {
      const [r] = await db.select().from(game).where(eq(game.id, id));
      return r ? toGame(r) : null;
    },
    async transition(id, from, to, patch = {}) {
      const rows = await db
        .update(game)
        .set({ ...patch, status: to, updatedAt: new Date() })
        .where(and(eq(game.id, id), inArray(game.status, [...from])))
        .returning({ id: game.id });
      return rows.length === 1;
    },
    async patchGame(id, patch) {
      await db.update(game).set({ ...patch, updatedAt: new Date() }).where(eq(game.id, id));
    },
    async deleteGameById(id) {
      return db.transaction((tx) => deleteGameWhere(tx, eq(game.id, id)));
    },
    async findStaleProcessing(olderThan, now) {
      const lastProgress = sql`(select max(${stageProgress.updatedAt}) from ${stageProgress} where ${stageProgress.gameId} = ${game.id})`;
      const rows = await db
        .select()
        .from(game)
        .where(
          and(
            inArray(game.status, [...PROCESSING_STATUSES]),
            or(isNull(game.pausedUntil), lte(game.pausedUntil, now)),
            lt(sql`greatest(${game.updatedAt}, coalesce(${lastProgress}, ${game.updatedAt}))`, olderThan),
          ),
        );
      return rows.map(toGame);
    },
    async findCreatedBefore(cutoff) {
      const rows = await db.select({ id: game.id }).from(game).where(lt(game.createdAt, cutoff));
      return rows.map((r) => r.id);
    },

    async getUpload(gameId) {
      const [r] = await db.select().from(upload).where(eq(upload.gameId, gameId));
      return r ? { ...r, lastModified: r.lastModified ?? null } : null;
    },
    async saveUpload(rec) {
      await db
        .insert(upload)
        .values(rec)
        .onConflictDoUpdate({
          target: upload.gameId,
          set: {
            uploadId: rec.uploadId,
            storageKey: rec.storageKey,
            fileName: rec.fileName,
            sizeBytes: rec.sizeBytes,
            lastModified: rec.lastModified,
            contentType: rec.contentType,
            partSize: rec.partSize,
            createdAt: new Date(),
          },
        });
    },
    async deleteUpload(gameId) {
      await db.delete(upload).where(eq(upload.gameId, gameId));
    },

    async upsertMedia(rec) {
      const [r] = await db
        .insert(mediaAsset)
        .values(rec)
        .onConflictDoUpdate({
          target: [mediaAsset.gameId, mediaAsset.kind, mediaAsset.ref],
          set: { storageKey: rec.storageKey, contentType: rec.contentType, sizeBytes: rec.sizeBytes, durationSec: rec.durationSec },
        })
        .returning();
      return r as MediaAssetRecord;
    },
    async getMedia(gameId, kind, ref = "") {
      const [r] = await db
        .select()
        .from(mediaAsset)
        .where(and(eq(mediaAsset.gameId, gameId), eq(mediaAsset.kind, kind), eq(mediaAsset.ref, ref)));
      return (r as MediaAssetRecord | undefined) ?? null;
    },
    async listMedia(gameId) {
      return (await db.select().from(mediaAsset).where(eq(mediaAsset.gameId, gameId))) as MediaAssetRecord[];
    },

    async insertWindows(gameId, windows) {
      if (!windows.length) return;
      await db
        .insert(analysisWindow)
        .values(windows.map((w) => ({ gameId, idx: w.idx, startSec: w.startSec, endSec: w.endSec })))
        .onConflictDoNothing();
    },
    async listWindows(gameId) {
      const rows = await db.select().from(analysisWindow).where(eq(analysisWindow.gameId, gameId)).orderBy(asc(analysisWindow.idx));
      return rows.map(
        (r): AnalysisWindow => ({
          gameId: r.gameId,
          idx: r.idx,
          startSec: r.startSec,
          endSec: r.endSec,
          status: r.status,
          attempts: r.attempts,
          providerFileId: r.providerFileId ?? null,
          diagnostics: r.diagnostics,
          error: r.error ?? null,
          observed: r.observed ?? null,
        }),
      );
    },
    async updateWindow(gameId, idx, patch) {
      await db
        .update(analysisWindow)
        .set({ ...patch, updatedAt: new Date() })
        .where(and(eq(analysisWindow.gameId, gameId), eq(analysisWindow.idx, idx)));
    },
    async resetFailedUnits(gameId) {
      await db
        .update(analysisWindow)
        .set({ status: "pending", attempts: 0, error: null, updatedAt: new Date() })
        .where(and(eq(analysisWindow.gameId, gameId), inArray(analysisWindow.status, ["failed", "running"])));
      await db
        .update(halfInning)
        .set({ status: "pending", attempts: 0, error: null, updatedAt: new Date() })
        .where(and(eq(halfInning.gameId, gameId), eq(halfInning.status, "failed")));
    },

    async upsertPlays(gameId, plays) {
      const rows = plays.map((p) => ({
        gameId,
        windowIdx: p.windowIdx,
        eventIdx: p.eventIdx,
        seq: p.seq,
        tStart: p.tStartSec,
        tEnd: p.tEndSec,
        kind: p.kind,
        pitchResult: p.pitchResult,
        outcome: p.outcome,
        batterJersey: p.batterJersey,
        fielders: p.fielders,
        runnerMoves: p.runnerMoves,
        runs: p.runs,
        outsOnPlay: p.outsOnPlay,
        buntAttempt: p.buntAttempt,
        description: p.description,
        confidence: p.confidence,
        source: p.source,
        flags: p.flags,
        stateBefore: p.stateBefore ?? null,
        stateAfter: p.stateAfter ?? null,
        model: p.model ?? null,
        promptVersion: p.promptVersion ?? null,
        updatedAt: new Date(),
      }));
      const ex = (c: string) => sql.raw(`excluded.${c}`);
      for (const part of chunks(rows, 400)) {
        await db
          .insert(play)
          .values(part)
          .onConflictDoUpdate({
            target: [play.gameId, play.windowIdx, play.eventIdx],
            set: {
              seq: ex("seq"),
              tStart: ex("t_start"),
              tEnd: ex("t_end"),
              kind: ex("kind"),
              pitchResult: ex("pitch_result"),
              outcome: ex("outcome"),
              batterJersey: ex("batter_jersey"),
              fielders: ex("fielders"),
              runnerMoves: ex("runner_moves"),
              runs: ex("runs"),
              outsOnPlay: ex("outs_on_play"),
              buntAttempt: ex("bunt_attempt"),
              description: ex("description"),
              confidence: ex("confidence"),
              source: ex("source"),
              flags: ex("flags"),
              stateBefore: ex("state_before"),
              stateAfter: ex("state_after"),
              model: ex("model"),
              promptVersion: ex("prompt_version"),
              updatedAt: ex("updated_at"),
            },
          });
      }
      const keys = plays.filter((p) => p.source === "model").map((p) => sql`(${p.windowIdx}::int, ${p.eventIdx}::int)`);
      await db
        .delete(play)
        .where(
          and(
            eq(play.gameId, gameId),
            eq(play.source, "model"),
            keys.length ? sql`(${play.windowIdx}, ${play.eventIdx}) not in (${sql.join(keys, sql`, `)})` : sql`true`,
          ),
        );
      return repos.listPlays(gameId);
    },
    async listPlays(gameId) {
      const rows = await db.select().from(play).where(eq(play.gameId, gameId)).orderBy(asc(play.tStart), asc(play.seq));
      return rows.map(toPlay);
    },
    async countPlays(gameId) {
      const [r] = await db.select({ n: count() }).from(play).where(eq(play.gameId, gameId));
      return Number(r?.n ?? 0);
    },
    async replaceScorebug(gameId, readings) {
      await db.delete(scorebugReading).where(eq(scorebugReading.gameId, gameId));
      const unique = new Map(readings.map((r) => [r.tSec, r]));
      for (const part of chunks([...unique.values()], 500)) {
        await db.insert(scorebugReading).values(part.map((r) => ({ gameId, tSec: r.tSec, state: r })));
      }
    },
    async listScorebug(gameId) {
      const rows = await db.select().from(scorebugReading).where(eq(scorebugReading.gameId, gameId)).orderBy(asc(scorebugReading.tSec));
      return rows.map((r) => r.state as ScorebugReading);
    },

    async getHalfInning(gameId, halfKey) {
      const [r] = await db.select().from(halfInning).where(and(eq(halfInning.gameId, gameId), eq(halfInning.halfKey, halfKey)));
      return r ? { gameId: r.gameId, halfKey: r.halfKey, status: r.status, attempts: r.attempts, generation: r.generation, error: r.error ?? null } : null;
    },
    async setHalfInningStatus(gameId, halfKey, status, error = null) {
      await db
        .insert(halfInning)
        .values({ gameId, halfKey, status, error })
        .onConflictDoUpdate({ target: [halfInning.gameId, halfInning.halfKey], set: { status, error, updatedAt: new Date() } });
    },
    async replaceHalfInningLines(gameId, halfKey, lines) {
      return db.transaction(async (tx) => {
        const [h] = await tx
          .insert(halfInning)
          .values({ gameId, halfKey, generation: 1 })
          .onConflictDoUpdate({
            target: [halfInning.gameId, halfInning.halfKey],
            set: { generation: sql`${halfInning.generation} + 1`, updatedAt: new Date() },
          })
          .returning({ generation: halfInning.generation });
        const generation = h!.generation;
        if (lines.length) {
          await tx
            .insert(commentaryLine)
            .values(lines.map((l, slotIdx) => ({ ...l, gameId, halfKey, slotIdx, generation })))
            .onConflictDoUpdate({
              target: [commentaryLine.gameId, commentaryLine.halfKey, commentaryLine.slotIdx],
              set: {
                playId: sql.raw("excluded.play_id"),
                speaker: sql.raw("excluded.speaker"),
                template: sql.raw("excluded.template"),
                text: sql.raw("excluded.text"),
                startSec: sql.raw("excluded.start_sec"),
                endSec: sql.raw("excluded.end_sec"),
                energy: sql.raw("excluded.energy"),
                generation: sql.raw("excluded.generation"),
                audioDurationSec: sql.raw("excluded.audio_duration_sec"),
                attempts: sql.raw("excluded.attempts"),
                model: sql.raw("excluded.model"),
                promptVersion: sql.raw("excluded.prompt_version"),
              },
            });
        }
        await tx
          .delete(commentaryLine)
          .where(and(eq(commentaryLine.gameId, gameId), eq(commentaryLine.halfKey, halfKey), gte(commentaryLine.slotIdx, lines.length)));
        const rows = await tx
          .select()
          .from(commentaryLine)
          .where(and(eq(commentaryLine.gameId, gameId), eq(commentaryLine.halfKey, halfKey)))
          .orderBy(asc(commentaryLine.slotIdx));
        return rows.map(toLine);
      });
    },
    async listLines(gameId) {
      const rows = await db.select().from(commentaryLine).where(eq(commentaryLine.gameId, gameId)).orderBy(asc(commentaryLine.startSec));
      return rows.map(toLine);
    },

    async setProgress(gameId, stage, done, total, message) {
      await db
        .insert(stageProgress)
        .values({ gameId, stage, done, total, message })
        .onConflictDoUpdate({ target: [stageProgress.gameId, stageProgress.stage], set: { done, total, message, updatedAt: new Date() } });
    },
    async listProgress(gameId) {
      const rows = await db.select().from(stageProgress).where(eq(stageProgress.gameId, gameId)).orderBy(asc(stageProgress.updatedAt));
      return rows.map((r): StageProgress => ({ stage: r.stage, done: r.done, total: r.total, message: r.message, updatedAt: r.updatedAt }));
    },

    // LedgerPort
    async insertAiCall(row: AiCallRecord) {
      await db.insert(aiCall).values({ ...row });
      if (row.costUsd > 0) {
        await db
          .update(game)
          .set({ aiCostUsd: sql`${game.aiCostUsd} + ${row.costUsd}` })
          .where(eq(game.id, row.gameId));
      }
    },
    async gameCostUsd(gameId) {
      const [r] = await db.select({ s: sql<string>`coalesce(sum(${aiCall.costUsd}), 0)` }).from(aiCall).where(eq(aiCall.gameId, gameId));
      return Number(r?.s ?? 0);
    },
    async costSinceUsd(since) {
      const [r] = await db.select({ s: sql<string>`coalesce(sum(${aiCall.costUsd}), 0)` }).from(aiCall).where(gte(aiCall.createdAt, since));
      return Number(r?.s ?? 0);
    },
    async listAiCalls(gameId) {
      const rows = await db.select().from(aiCall).where(eq(aiCall.gameId, gameId)).orderBy(asc(aiCall.createdAt));
      return rows.map(
        (r): AiCallRecord => ({
          gameId: r.gameId ?? gameId,
          stage: r.stage as AiCallRecord["stage"],
          unit: r.unit,
          model: r.model,
          promptVersion: r.promptVersion,
          tokensIn: r.tokensIn,
          tokensOut: r.tokensOut,
          audioSec: r.audioSec,
          costUsd: Number(r.costUsd),
          latencyMs: r.latencyMs,
          status: r.status,
          error: r.error ?? null,
          createdAt: r.createdAt,
        }),
      );
    },

    // AttemptPort
    async attemptsUsed(gameId, unit: GuardUnit) {
      const u = parseUnitKey(unit.key);
      if (u.kind === "window") {
        const [r] = await db.select({ a: analysisWindow.attempts }).from(analysisWindow).where(and(eq(analysisWindow.gameId, gameId), eq(analysisWindow.idx, u.idx)));
        return r?.a ?? 0;
      }
      if (u.kind === "half") {
        const [r] = await db.select({ a: halfInning.attempts }).from(halfInning).where(and(eq(halfInning.gameId, gameId), eq(halfInning.halfKey, u.halfKey)));
        return r?.a ?? 0;
      }
      if (!isSavedLineId(u.id)) return 0;
      const [r] = await db.select({ a: commentaryLine.attempts }).from(commentaryLine).where(eq(commentaryLine.id, u.id));
      return r?.a ?? 0;
    },
    async incrementAttempts(gameId, unit: GuardUnit) {
      const u = parseUnitKey(unit.key);
      if (u.kind === "window") {
        const [r] = await db
          .update(analysisWindow)
          .set({ attempts: sql`${analysisWindow.attempts} + 1`, updatedAt: new Date() })
          .where(and(eq(analysisWindow.gameId, gameId), eq(analysisWindow.idx, u.idx)))
          .returning({ a: analysisWindow.attempts });
        return r?.a ?? 0;
      }
      if (u.kind === "half") {
        const [r] = await db
          .insert(halfInning)
          .values({ gameId, halfKey: u.halfKey, attempts: 1 })
          .onConflictDoUpdate({ target: [halfInning.gameId, halfInning.halfKey], set: { attempts: sql`${halfInning.attempts} + 1`, updatedAt: new Date() } })
          .returning({ a: halfInning.attempts });
        return r?.a ?? 0;
      }
      if (!isSavedLineId(u.id)) return 0;
      const [r] = await db
        .update(commentaryLine)
        .set({ attempts: sql`${commentaryLine.attempts} + 1` })
        .where(eq(commentaryLine.id, u.id))
        .returning({ a: commentaryLine.attempts });
      return r?.a ?? 0;
    },

    async ping() {
      try {
        await db.execute(sql`select 1`);
        return true;
      } catch {
        return false;
      }
    },
  };

  return repos;
}

/** Runs `fn` in one transaction; jobs created through `queueDb` commit or roll back with it (critique H3). */
export function createTxRunner(db: Db): TxRunner {
  return (fn) => db.transaction(async (tx) => fn({ repos: createDrizzleRepos(tx as unknown as Executor), queueDb: fromDrizzle(tx, sql) }));
}

