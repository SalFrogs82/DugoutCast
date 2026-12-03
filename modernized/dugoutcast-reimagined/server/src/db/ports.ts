// The repository port. Ownership is part of every owner-facing query (`where owner_id = $user`), so a foreign game
// id is indistinguishable from a missing one (404, RB-064). Two implementations: Drizzle on PostgreSQL (repos.ts,
// tested on real Postgres in test/db) and in-memory (memory.ts, for API tests and offline development).

import type { AiCallRecord, AttemptPort, LedgerPort } from "../ai/guard.ts";
import type { PlannedWindow } from "../domain/windows.ts";
import type {
  AnalysisWindow,
  BroadcastStatus,
  CommentaryLine,
  GameSetup,
  GameStatus,
  MediaKind,
  Play,
  ReviewItem,
  ScorebugReading,
  Score,
  Stage,
  StageProgress,
} from "../domain/types.ts";

export interface GameRecord {
  id: string;
  ownerId: string;
  setup: GameSetup;
  status: GameStatus;
  failedStage: Stage | null;
  error: string | null;
  reviewItems: ReviewItem[];
  pausedUntil: Date | null;
  broadcastStatus: BroadcastStatus;
  durationSec: number | null;
  finalScore: Score | null;
  aiCostUsd: number;
  stageTimings: Record<string, { startedAt: string; finishedAt: string | null }>;
  createdAt: Date;
  updatedAt: Date;
}

export type GamePatch = Partial<
  Pick<
    GameRecord,
    | "failedStage"
    | "error"
    | "reviewItems"
    | "pausedUntil"
    | "broadcastStatus"
    | "durationSec"
    | "finalScore"
    | "stageTimings"
  >
>;

export interface UploadRecord {
  gameId: string;
  uploadId: string;
  storageKey: string;
  fileName: string;
  sizeBytes: number;
  lastModified: number | null;
  contentType: string;
  partSize: number;
  createdAt: Date;
}

export interface MediaAssetRecord {
  id: string;
  gameId: string;
  kind: MediaKind;
  ref: string;
  storageKey: string;
  contentType: string;
  sizeBytes: number | null;
  durationSec: number | null;
  createdAt: Date;
}

export type MediaAssetInput = Omit<MediaAssetRecord, "id" | "createdAt">;

export interface DeletedGameInfo {
  id: string;
  ownerId: string;
  providerFileIds: string[];
  upload: { storageKey: string; uploadId: string } | null;
}

export interface HalfInningRecord {
  gameId: string;
  halfKey: string;
  status: "pending" | "done" | "failed";
  attempts: number;
  generation: number;
  error: string | null;
}

export type CommentaryLineInput = Omit<CommentaryLine, "id" | "gameId" | "generation" | "halfKey" | "slotIdx">;

export type WindowPatch = Partial<Pick<AnalysisWindow, "status" | "providerFileId" | "diagnostics" | "error" | "observed">>;

export interface Repos extends LedgerPort, AttemptPort {
  // games (owner-scoped)
  createGame(ownerId: string, setup: GameSetup): Promise<GameRecord>;
  listGames(ownerId: string): Promise<GameRecord[]>;
  getGame(ownerId: string, id: string): Promise<GameRecord | null>;
  updateSetup(ownerId: string, id: string, setup: GameSetup): Promise<GameRecord | null>;
  deleteGameForOwner(ownerId: string, id: string): Promise<DeletedGameInfo | null>;

  // games (worker)
  getGameById(id: string): Promise<GameRecord | null>;
  /** Compare-and-set status change; false when the game is gone or not in one of `from`. Callers go through jobs/pipeline.ts. */
  transition(id: string, from: readonly GameStatus[], to: GameStatus, patch?: GamePatch): Promise<boolean>;
  patchGame(id: string, patch: GamePatch): Promise<void>;
  deleteGameById(id: string): Promise<DeletedGameInfo | null>;
  /** Games in a processing status, not paused, with no game or progress update since `olderThan` (RB-071). */
  findStaleProcessing(olderThan: Date, now: Date): Promise<GameRecord[]>;
  /** Ids of games created before the cutoff (RB-072). */
  findCreatedBefore(cutoff: Date): Promise<string[]>;

  // upload
  getUpload(gameId: string): Promise<UploadRecord | null>;
  saveUpload(rec: Omit<UploadRecord, "createdAt">): Promise<void>;
  deleteUpload(gameId: string): Promise<void>;

  // media
  upsertMedia(rec: MediaAssetInput): Promise<MediaAssetRecord>;
  getMedia(gameId: string, kind: MediaKind, ref?: string): Promise<MediaAssetRecord | null>;
  listMedia(gameId: string): Promise<MediaAssetRecord[]>;

  // analysis windows
  insertWindows(gameId: string, windows: readonly PlannedWindow[]): Promise<void>;
  listWindows(gameId: string): Promise<AnalysisWindow[]>;
  updateWindow(gameId: string, idx: number, patch: WindowPatch): Promise<void>;
  /** For POST /retry: failed windows and half-innings go back to pending with a fresh attempt budget (RB-069). */
  resetFailedUnits(gameId: string): Promise<void>;

  // plays
  /** Upserts by (game, window, event index): re-scoring keeps play ids (RB-063). Model plays not in the set are removed. */
  upsertPlays(gameId: string, plays: readonly Play[]): Promise<Play[]>;
  listPlays(gameId: string): Promise<Play[]>;
  countPlays(gameId: string): Promise<number>;
  replaceScorebug(gameId: string, readings: readonly ScorebugReading[]): Promise<void>;
  listScorebug(gameId: string): Promise<ScorebugReading[]>;

  // commentary
  getHalfInning(gameId: string, halfKey: string): Promise<HalfInningRecord | null>;
  setHalfInningStatus(gameId: string, halfKey: string, status: HalfInningRecord["status"], error?: string | null): Promise<void>;
  /** Replaces a half-inning's lines in one transaction and bumps its generation (RB-063). */
  replaceHalfInningLines(gameId: string, halfKey: string, lines: readonly CommentaryLineInput[]): Promise<CommentaryLine[]>;
  listLines(gameId: string): Promise<CommentaryLine[]>;

  // progress
  setProgress(gameId: string, stage: Stage, done: number, total: number, message: string): Promise<void>;
  listProgress(gameId: string): Promise<StageProgress[]>;

  // ledger extras
  listAiCalls(gameId: string): Promise<AiCallRecord[]>;

  ping(): Promise<boolean>;
}

/** What a transaction body receives: repositories bound to the transaction and the handle pg-boss enqueues through. */
export interface TxScope {
  repos: Repos;
  /** pg-boss `db` option for creating jobs inside the same transaction; undefined in memory. */
  queueDb: unknown;
}

export type TxRunner = <T>(fn: (tx: TxScope) => Promise<T>) => Promise<T>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A line unit names a saved line by its uuid. A line still being written (the commentate stage voices and fits lines
 * before it saves them) uses a draft key such as "line:draft:4-top:p3:play_by_play": nothing is stored for it, so
 * the stage enforces that line's budget itself and records the calls in the line's `attempts` column when it saves.
 */
export function isSavedLineId(id: string): boolean {
  return UUID_RE.test(id);
}

/** Parses the guard's unit keys: "window:6", "half:4-top", "line:<uuid>" (or a draft line key, see isSavedLineId). */
export function parseUnitKey(key: string): { kind: "window"; idx: number } | { kind: "half"; halfKey: string } | { kind: "line"; id: string } {
  const [prefix, ...rest] = key.split(":");
  const value = rest.join(":");
  if (prefix === "window") return { kind: "window", idx: Number(value) };
  if (prefix === "half") return { kind: "half", halfKey: value };
  if (prefix === "line") return { kind: "line", id: value };
  throw new Error(`unknown unit key ${key}`);
}
