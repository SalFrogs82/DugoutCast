// The single source of the HTTP contract (AI_NATIVE_SPEC.md "HTTP API (OpenAPI 3.1 fragment)"), as zod schemas.
// The web app mirrors these in web/src/api/types.ts during scaffolding; importing this file instead is the first
// task once the npm workspace is wired (architecture "Packaging").

import { z } from "zod";
import {
  ANNOUNCER_IDS,
  ANNOUNCER_STYLE_IDS,
  BROADCAST_STATUSES,
  GAME_STATUSES,
  HALVES,
  OUTCOMES,
  PITCH_RESULTS,
  PLAY_KINDS,
  PLAY_SOURCES,
  SPEAKERS,
  TEAM_SIDES,
} from "../domain/types.ts";
import { parseClock } from "../domain/windows.ts";

/** 20 GiB (RB-001, RB-007). */
export const MAX_UPLOAD_BYTES = 21_474_836_480;
export const ACCEPTED_CONTENT_TYPES = ["video/mp4", "video/quicktime", "video/webm", "video/x-matroska"] as const;

const name = (max: number) => z.string().trim().min(1).max(max);

export const RosterEntrySchema = z.object({
  jersey: z.string().regex(/^[0-9]{1,2}$/, "jersey must be 1-2 digits"),
  name: name(60),
  position: z.string().trim().max(4).optional(),
});

const runsArray = z.array(z.number().int().min(0).max(99).nullable()).max(30);
export const LineScoreSchema = z.object({ away: runsArray.default([]), home: runsArray.default([]) });
export const ScoreSchema = z.object({ home: z.number().int().min(0).max(999), away: z.number().int().min(0).max(999) });

export const StartingSituationSchema = z
  .object({
    inning: z.number().int().min(1).max(30),
    half: z.enum(HALVES),
    outs: z.number().int().min(0).max(2),
    score: ScoreSchema,
    runners: z.object({ first: z.boolean(), second: z.boolean(), third: z.boolean() }).strict().optional(),
  })
  .strict();

const rosterUnique = (roster: { jersey: string }[]) => new Set(roster.map((r) => Number(r.jersey))).size === roster.length;

export const GameSetupSchema = z
  .object({
    title: z.string().trim().max(120).optional(),
    homeTeam: name(60),
    awayTeam: name(60),
    ourSide: z.enum(TEAM_SIDES).optional(),
    roster: z.array(RosterEntrySchema).max(40).default([]).refine(rosterUnique, "jersey numbers must be unique"),
    opponentRoster: z.array(RosterEntrySchema).max(40).default([]).refine(rosterUnique, "jersey numbers must be unique"),
    scheduledInnings: z.number().int().min(1).max(12).default(7),
    announcerStyle: z.enum(ANNOUNCER_STYLE_IDS).default("national_tv"),
    // RB-056: the announcers in the two seats; the routes also check both voices are set up on this server.
    voices: z
      .object({ play_by_play: z.enum(ANNOUNCER_IDS), color: z.enum(ANNOUNCER_IDS) })
      .strict()
      .refine((v) => v.play_by_play !== v.color, "pick two different announcers")
      .optional(),
    filmStartsAt: z
      .string()
      .trim()
      .refine((s) => parseClock(s) !== null, "use MM:SS or H:MM:SS")
      .optional(),
    // RB-032: where the game stands at the film's first pitch when the film starts mid-game.
    startingSituation: StartingSituationSchema.optional(),
    lineScore: LineScoreSchema.optional(),
    finalScore: ScoreSchema.optional(),
    tiebreakerRunner: z.boolean().default(true),
  })
  .strict();
export type GameSetupInput = z.input<typeof GameSetupSchema>;

/** PATCH accepts any subset of the setup; the merged result is validated with GameSetupSchema. */
export const GameSetupPatchSchema = z.record(z.string(), z.unknown());

export const StageProgressSchema = z.object({ stage: z.string(), done: z.number().int(), total: z.number().int(), message: z.string() });

export const ReviewItemSchema = z.object({ stage: z.string(), fromSec: z.number(), toSec: z.number(), reason: z.string() });

const BoothSeatSchema = z.object({ displayName: z.string(), roleLabel: z.string() });
/** Who calls this game (RB-056, RB-110): the picked announcers, or the default booth. */
export const BoothSchema = z.object({ play_by_play: BoothSeatSchema, color: BoothSeatSchema });

export const AnnouncerSchema = z.object({
  id: z.enum(ANNOUNCER_IDS),
  name: z.string(),
  description: z.string(),
  suggestedRole: z.enum(SPEAKERS),
  /** The voice's sample clip, served by this API; null when it cannot be fetched. */
  sampleUrl: z.string().nullable(),
});

export const GameSchema = z.object({
  id: z.uuid(),
  setup: GameSetupSchema,
  status: z.enum(GAME_STATUSES),
  progress: z.array(StageProgressSchema),
  durationSec: z.number().nullable(),
  error: z.string().nullable(),
  failedStage: z.string().nullable(),
  reviewItems: z.array(ReviewItemSchema),
  booth: BoothSchema,
  broadcast: z.object({ status: z.enum(BROADCAST_STATUSES), done: z.number().int(), total: z.number().int() }),
  finalScore: ScoreSchema.nullable(),
  aiCostUsd: z.number(),
  createdAt: z.iso.datetime(),
});
export type GameDto = z.infer<typeof GameSchema>;

export const GameStateSchema = z.object({
  inning: z.number().int(),
  half: z.enum(HALVES),
  outs: z.number().int().min(0).max(2),
  balls: z.number().int().min(0).max(3),
  strikes: z.number().int().min(0).max(2),
  bases: z.object({ first: z.string().nullable(), second: z.string().nullable(), third: z.string().nullable() }),
  score: z.object({ home: z.number().int(), away: z.number().int() }),
  final: z.boolean().optional(),
});

export const PlaySchema = z.object({
  id: z.string(),
  seq: z.number().int(),
  tStartSec: z.number(),
  tEndSec: z.number(),
  kind: z.enum(PLAY_KINDS),
  pitchResult: z.enum(PITCH_RESULTS).nullable(),
  outcome: z.enum(OUTCOMES).nullable(),
  batter: z.string().nullable(),
  fielders: z.array(z.string()),
  description: z.string(),
  confidence: z.number().min(0).max(1),
  source: z.enum(PLAY_SOURCES),
  stateBefore: GameStateSchema,
  stateAfter: GameStateSchema,
  flags: z.array(z.string()),
});
export type PlayDto = z.infer<typeof PlaySchema>;

export const CommentaryLineSchema = z.object({
  id: z.string(),
  playId: z.string().nullable(),
  speaker: z.enum(SPEAKERS),
  text: z.string(),
  startSec: z.number(),
  endSec: z.number(),
  energy: z.number().min(0).max(1),
  audioReady: z.boolean(),
});
export type CommentaryLineDto = z.infer<typeof CommentaryLineSchema>;

export const UploadStartSchema = z
  .object({
    fileName: z.string().trim().min(1).max(255),
    lastModified: z.number().int().min(0).optional(),
    sizeBytes: z.number().int().min(1).max(MAX_UPLOAD_BYTES, "file is larger than 20 GiB"),
    contentType: z.enum(ACCEPTED_CONTENT_TYPES, { message: "only MP4, MOV, WebM or MKV video is accepted" }),
  })
  .strict();

export const PartRefSchema = z.object({ partNumber: z.number().int().min(1).max(10_000), etag: z.string().min(1).max(200) });

export const UploadStartResponseSchema = z.object({
  uploadId: z.string(),
  partSizeBytes: z.number().int(),
  parts: z.array(z.object({ partNumber: z.number().int(), url: z.string() })),
});

export const UploadResumeResponseSchema = z.object({
  uploadId: z.string(),
  fileName: z.string(),
  sizeBytes: z.number().int(),
  lastModified: z.number().int().nullable(),
  partSizeBytes: z.number().int(),
  uploaded: z.array(z.object({ partNumber: z.number().int(), etag: z.string() })),
  missing: z.array(z.object({ partNumber: z.number().int(), url: z.string() })),
});

export const UploadCompleteSchema = z
  .object({ uploadId: z.string().min(1), parts: z.array(PartRefSchema).max(10_000).default([]) })
  .strict();

export const RegenerateSchema = z
  .object({ fromSec: z.number().min(0).optional(), toSec: z.number().min(0).optional(), announcerStyle: z.enum(ANNOUNCER_STYLE_IDS).optional() })
  .strict();

export const MEDIA_KIND_PARAM = z.enum(["playback", "commentary_audio", "captions_vtt", "broadcast_mp4", "poster"]);

export const SignedMediaSchema = z.object({ url: z.string(), expiresAt: z.iso.datetime() });

export const ErrorBodySchema = z.object({ error: z.string(), fields: z.record(z.string(), z.string()).optional() });

export const HealthSchema = z.object({
  status: z.enum(["ok", "degraded"]),
  db: z.enum(["up", "down"]),
  storage: z.enum(["up", "down"]),
  queue: z.enum(["up", "down"]),
  ai: z.enum(["configured", "unconfigured"]),
});

/** Size of each upload part: 16 MiB, grown so a 20 GiB film stays within 10,000 parts. */
export function partSizeFor(sizeBytes: number): number {
  const min = 16 * 1024 * 1024;
  const needed = Math.ceil(sizeBytes / 10_000);
  const mib = 1024 * 1024;
  return Math.max(min, Math.ceil(needed / mib) * mib);
}

export function partCount(sizeBytes: number, partSize: number): number {
  return Math.max(1, Math.ceil(sizeBytes / partSize));
}
