// Drizzle tables (REIMAGINED_ARCHITECTURE.md "Persistence"). Column names are snake_case (casing option in
// drizzle.config.ts and db/client.ts); property names are camelCase, and the better-auth tables keep the property
// names better-auth's Drizzle adapter expects.
//
// One addition to the architecture's table list: `half_inning`, the per-unit checkpoint row of the commentate stage
// (status, attempts, generation), which the architecture requires ("each stage keeps per-unit checkpoint rows") and
// where the half-inning attempt budget (3) is stored.

import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import type {
  AnalysisWindow,
  BroadcastStatus,
  GameSetup,
  GameState,
  GameStatus,
  MediaKind,
  PlayFlag,
  ReviewItem,
  RunnerMove,
  Score,
  Speaker,
  Stage,
} from "../domain/types.ts";

const createdAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();

// ---- better-auth (magic link + email OTP) -------------------------------------------------------------------

export const user = pgTable("user", {
  id: text().primaryKey(),
  name: text().notNull(),
  email: text().notNull().unique(),
  emailVerified: boolean().notNull().default(false),
  image: text(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const session = pgTable(
  "session",
  {
    id: text().primaryKey(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    token: text().notNull().unique(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    ipAddress: text(),
    userAgent: text(),
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (t) => [index().on(t.userId)],
);

export const account = pgTable(
  "account",
  {
    id: text().primaryKey(),
    accountId: text().notNull(),
    providerId: text().notNull(),
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text(),
    refreshToken: text(),
    idToken: text(),
    accessTokenExpiresAt: timestamp({ withTimezone: true }),
    refreshTokenExpiresAt: timestamp({ withTimezone: true }),
    scope: text(),
    password: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index().on(t.userId)],
);

export const verification = pgTable(
  "verification",
  {
    id: text().primaryKey(),
    identifier: text().notNull(),
    value: text().notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index().on(t.identifier)],
);

// ---- DugoutCast ---------------------------------------------------------------------------------------------

export const game = pgTable(
  "game",
  {
    id: uuid().primaryKey().defaultRandom(),
    ownerId: text()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    setup: jsonb().$type<GameSetup>().notNull(),
    status: text().$type<GameStatus>().notNull().default("draft"),
    failedStage: text().$type<Stage>(),
    error: text(),
    reviewItems: jsonb().$type<ReviewItem[]>().notNull().default([]),
    pausedUntil: timestamp({ withTimezone: true }),
    broadcastStatus: text().$type<BroadcastStatus>().notNull().default("none"),
    durationSec: doublePrecision(),
    finalScore: jsonb().$type<Score>(),
    aiCostUsd: numeric({ precision: 12, scale: 6, mode: "number" }).notNull().default(0),
    stageTimings: jsonb().$type<Record<string, { startedAt: string; finishedAt: string | null }>>().notNull().default({}),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index().on(t.ownerId, t.createdAt),
    index().on(t.status, t.updatedAt),
    check(
      "game_status_check",
      sql`${t.status} in ('draft','uploading','queued','ingesting','analyzing','scoring','commentating','assembling','ready','needs_review','failed')`,
    ),
    check("game_broadcast_status_check", sql`${t.broadcastStatus} in ('none','queued','rendering','done','failed')`),
  ],
);

export const upload = pgTable("upload", {
  gameId: uuid()
    .primaryKey()
    .references(() => game.id, { onDelete: "cascade" }),
  uploadId: text().notNull(),
  storageKey: text().notNull(),
  fileName: text().notNull(),
  sizeBytes: bigint({ mode: "number" }).notNull(),
  lastModified: bigint({ mode: "number" }),
  contentType: text().notNull(),
  partSize: integer().notNull(),
  createdAt: createdAt(),
});

export const mediaAsset = pgTable(
  "media_asset",
  {
    id: uuid().primaryKey().defaultRandom(),
    gameId: uuid()
      .notNull()
      .references(() => game.id, { onDelete: "cascade" }),
    kind: text().$type<MediaKind>().notNull(),
    /** '' for one-per-game kinds; `lineId:generation` for line audio (RB-063). */
    ref: text().notNull().default(""),
    storageKey: text().notNull(),
    contentType: text().notNull(),
    sizeBytes: bigint({ mode: "number" }),
    durationSec: doublePrecision(),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.gameId, t.kind, t.ref)],
);

export const analysisWindow = pgTable(
  "analysis_window",
  {
    gameId: uuid()
      .notNull()
      .references(() => game.id, { onDelete: "cascade" }),
    idx: integer().notNull(),
    startSec: doublePrecision().notNull(),
    endSec: doublePrecision().notNull(),
    status: text().$type<AnalysisWindow["status"]>().notNull().default("pending"),
    attempts: integer().notNull().default(0),
    providerFileId: text(),
    diagnostics: jsonb().$type<AnalysisWindow["diagnostics"]>().notNull().default({ discardedOutOfWindow: 0, invalidOutputs: 0 }),
    error: text(),
    observed: jsonb(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.gameId, t.idx] })],
);

export const play = pgTable(
  "play",
  {
    id: uuid().primaryKey().defaultRandom(),
    gameId: uuid()
      .notNull()
      .references(() => game.id, { onDelete: "cascade" }),
    windowIdx: integer().notNull(),
    eventIdx: integer().notNull(),
    seq: integer().notNull(),
    tStart: doublePrecision().notNull(),
    tEnd: doublePrecision().notNull(),
    kind: text().notNull(),
    pitchResult: text(),
    outcome: text(),
    batterJersey: text(),
    fielders: text().array().notNull().default(sql`'{}'::text[]`),
    runnerMoves: jsonb().$type<RunnerMove[]>().notNull().default([]),
    runs: integer(),
    outsOnPlay: integer(),
    buntAttempt: boolean().notNull().default(false),
    description: text().notNull().default(""),
    confidence: doublePrecision().notNull(),
    source: text().$type<"model" | "user">().notNull(),
    flags: text().array().$type<PlayFlag[]>().notNull().default(sql`'{}'::text[]`),
    stateBefore: jsonb().$type<GameState>(),
    stateAfter: jsonb().$type<GameState>(),
    model: text(),
    promptVersion: text(),
    updatedAt: updatedAt(),
  },
  (t) => [unique().on(t.gameId, t.windowIdx, t.eventIdx), index().on(t.gameId, t.seq)],
);

export const scorebugReading = pgTable(
  "scorebug_reading",
  {
    gameId: uuid()
      .notNull()
      .references(() => game.id, { onDelete: "cascade" }),
    tSec: doublePrecision().notNull(),
    state: jsonb().notNull(),
  },
  (t) => [primaryKey({ columns: [t.gameId, t.tSec] })],
);

export const halfInning = pgTable(
  "half_inning",
  {
    gameId: uuid()
      .notNull()
      .references(() => game.id, { onDelete: "cascade" }),
    halfKey: text().notNull(),
    status: text().$type<"pending" | "done" | "failed">().notNull().default("pending"),
    attempts: integer().notNull().default(0),
    generation: integer().notNull().default(0),
    error: text(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.gameId, t.halfKey] })],
);

export const commentaryLine = pgTable(
  "commentary_line",
  {
    id: uuid().primaryKey().defaultRandom(),
    gameId: uuid()
      .notNull()
      .references(() => game.id, { onDelete: "cascade" }),
    halfKey: text().notNull(),
    slotIdx: integer().notNull(),
    playId: uuid().references(() => play.id, { onDelete: "set null" }),
    speaker: text().$type<Speaker>().notNull(),
    template: text().notNull(),
    text: text().notNull(),
    startSec: doublePrecision().notNull(),
    endSec: doublePrecision().notNull(),
    energy: doublePrecision().notNull(),
    generation: integer().notNull().default(1),
    audioDurationSec: doublePrecision(),
    attempts: integer().notNull().default(0),
    model: text(),
    promptVersion: text(),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.gameId, t.halfKey, t.slotIdx), index().on(t.gameId, t.startSec)],
);

/** The ledger behind RB-047, RB-070, NFR-05 and NFR-14. Rows outlive a deleted game (game_id set null) so the daily ceiling still counts them. */
export const aiCall = pgTable(
  "ai_call",
  {
    id: uuid().primaryKey().defaultRandom(),
    gameId: uuid().references(() => game.id, { onDelete: "set null" }),
    stage: text().notNull(),
    unit: text().notNull(),
    model: text().notNull(),
    promptVersion: text().notNull(),
    tokensIn: integer().notNull().default(0),
    tokensOut: integer().notNull().default(0),
    audioSec: doublePrecision().notNull().default(0),
    costUsd: numeric({ precision: 12, scale: 6, mode: "number" }).notNull().default(0),
    latencyMs: integer().notNull().default(0),
    status: text().$type<"ok" | "error">().notNull(),
    error: text(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.gameId), index().on(t.createdAt)],
);

export const stageProgress = pgTable(
  "stage_progress",
  {
    gameId: uuid()
      .notNull()
      .references(() => game.id, { onDelete: "cascade" }),
    stage: text().$type<Stage>().notNull(),
    done: integer().notNull().default(0),
    total: integer().notNull().default(0),
    message: text().notNull().default(""),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.gameId, t.stage] })],
);

export const schema = {
  user,
  session,
  account,
  verification,
  game,
  upload,
  mediaAsset,
  analysisWindow,
  play,
  scorebugReading,
  halfInning,
  commentaryLine,
  aiCall,
  stageProgress,
};
