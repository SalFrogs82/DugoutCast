// Environment parsing with zod. Fails fast, naming every missing or invalid variable (RB-060). Refuses
// AI_PROVIDER=fake in production (RB-070). Secrets come only from the environment and are never logged:
// there are no default values for any credential.

import { z } from "zod";
import { hasPrice, type PriceTable } from "./domain/cost.ts";
import { ANNOUNCER_IDS, type AnnouncerId } from "./domain/types.ts";

export type Role = "api" | "worker" | "dev";

export class ConfigError extends Error {
  readonly variables: string[];
  constructor(message: string, variables: string[]) {
    super(message);
    this.name = "ConfigError";
    this.variables = variables;
  }
}

const csv = z
  .string()
  .default("")
  .transform((s) =>
    s
      .split(",")
      .map((x) => x.trim().toLowerCase())
      .filter(Boolean),
  );

const priceSchema = z.record(
  z.string(),
  z
    .object({ inPerMTok: z.number().min(0), outPerMTok: z.number().min(0), audioOutPerSec: z.number().min(0).optional(), inPerKChar: z.number().min(0).optional() })
    .strict(),
);

/** ELEVENLABS_VOICES_JSON: announcer id (domain/booth.ts) -> ElevenLabs voice ID. */
const voicesSchema = z.partialRecord(z.enum(ANNOUNCER_IDS), z.string().regex(/^[A-Za-z0-9]{8,64}$/, "an ElevenLabs voice ID")).default({});

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  APP_URL: z.url(),
  AUTH_SECRET: z.string().min(32, "must be at least 32 characters"),
  DATABASE_URL: z.string().min(1),
  INVITE_EMAILS: csv,
  ADMIN_EMAILS: csv,

  STORAGE_DRIVER: z.enum(["local", "s3"]).default("local"),
  DATA_DIR: z.string().default("./.data"),
  STORAGE_ENDPOINT: z.string().optional(),
  STORAGE_BUCKET: z.string().optional(),
  STORAGE_ACCESS_KEY_ID: z.string().optional(),
  STORAGE_SECRET_ACCESS_KEY: z.string().optional(),
  STORAGE_REGION: z.string().default("auto"),

  AI_PROVIDER: z.enum(["gemini", "fake"]).default("gemini"),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_VIDEO_MODEL: z.string().default("gemini-4-hydrogen"),
  GEMINI_TEXT_MODEL: z.string().default("gemini-4-hydrogen"),
  GEMINI_TTS_MODEL: z.string().default("gemini-3.8-flash-tts"),
  /** Who writes the booth script: Gemini (default) or Claude. Gemini always watches the film and voices the lines. */
  SCRIPT_PROVIDER: z.enum(["gemini", "claude"]).default("gemini"),
  ANTHROPIC_API_KEY: z.string().optional(),
  CLAUDE_SCRIPT_MODEL: z.string().default("claude-opus-5-5"),
  /** Serves a request the main model declines (server-side refusal fallback); needs a price too. */
  CLAUDE_FALLBACK_MODEL: z.string().default("claude-opus-4-8"),
  CLAUDE_EFFORT: z.enum(["low", "medium", "high", "xhigh", "max"]).default("medium"),
  /** Picked announcers' voices (RB-056). Offered only when the voices map is set (and the key, unless AI is fake). */
  ELEVENLABS_API_KEY: z.string().optional(),
  ELEVENLABS_TTS_MODEL: z.string().default("eleven_multilingual_v2"),
  ELEVENLABS_VOICES_JSON: z.string().default("{}"),
  AI_PRICES_JSON: z.string().default("{}"),
  MAX_GAME_AI_USD: z.coerce.number().positive().default(5),
  MAX_DAILY_AI_USD: z.coerce.number().positive().default(50),
  AI_CALL_TIMEOUT_MS: z.coerce.number().int().positive().default(300_000),

  SMTP_URL: z.string().optional(),
  MAIL_FROM: z.string().optional(),

  RETENTION_DAYS: z.coerce.number().int().positive().default(180),
  STUCK_AFTER_MIN: z.coerce.number().int().positive().default(30),

  ANALYSIS_WINDOW_SEC: z.coerce.number().positive().default(480),
  ANALYSIS_OVERLAP_SEC: z.coerce.number().min(0).default(20),
  ANALYSIS_FPS: z.coerce.number().positive().max(24).default(2),
  ANALYSIS_MEDIA_RESOLUTION: z.enum(["low", "medium", "high"]).default("low"),
  ANALYSIS_POOL: z.coerce.number().int().positive().default(4),
  COMMENTATE_POOL: z.coerce.number().int().positive().default(4),
  TTS_SLOTS: z.coerce.number().int().positive().default(6),
  MODEL_SLOTS: z.coerce.number().int().positive().default(4),
  FFMPEG_PATH: z.string().default("ffmpeg"),
  FFPROBE_PATH: z.string().default("ffprobe"),
  DB_POOL_MAX: z.coerce.number().int().positive().default(10),
});

export interface Config {
  role: Role;
  env: "development" | "test" | "production";
  port: number;
  appUrl: string;
  appOrigin: string;
  authSecret: string;
  databaseUrl: string;
  inviteEmails: string[];
  adminEmails: string[];
  storage:
    | { driver: "local"; dataDir: string }
    | { driver: "s3"; dataDir: string; endpoint: string; bucket: string; accessKeyId: string; secretAccessKey: string; region: string };
  ai: {
    provider: "gemini" | "fake";
    /** false when the provider is gemini and no key is set: the api reports it and refuses to create games. */
    configured: boolean;
    apiKey: string | null;
    videoModel: string;
    textModel: string;
    ttsModel: string;
    scriptProvider: "gemini" | "claude";
    /** Set when ANTHROPIC_API_KEY is: the writer when SCRIPT_PROVIDER=claude, and scripts/compare-writers.ts. */
    claude: { apiKey: string; model: string; fallbackModel: string; effort: "low" | "medium" | "high" | "xhigh" | "max" } | null;
    /** Set when announcers can be picked: voices are mapped and (unless AI is fake) ELEVENLABS_API_KEY is set. */
    elevenlabs: { apiKey: string | null; model: string; voices: Partial<Record<AnnouncerId, string>> } | null;
    prices: PriceTable;
    maxGameUsd: number;
    maxDailyUsd: number;
    callTimeoutMs: number;
  };
  mail: { smtpUrl: string | null; from: string | null };
  retentionDays: number;
  stuckAfterMin: number;
  analysis: { windowSec: number; overlapSec: number; fps: number; mediaResolution: "low" | "medium" | "high"; pool: number };
  commentatePool: number;
  ttsSlots: number;
  modelSlots: number;
  ffmpegPath: string;
  ffprobePath: string;
  dbPoolMax: number;
}

export function loadConfig(source: Record<string, string | undefined>, role: Role): Config {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const vars = [...new Set(parsed.error.issues.map((i) => String(i.path[0])))];
    const detail = parsed.error.issues.map((i) => `${String(i.path[0])}: ${source[String(i.path[0])] === undefined ? "is not set" : i.message}`);
    throw new ConfigError(`Invalid configuration. ${detail.join("; ")}`, vars);
  }
  const e = parsed.data;
  const missing: string[] = [];

  if (e.AI_PROVIDER === "fake" && e.NODE_ENV === "production") {
    throw new ConfigError("AI_PROVIDER=fake is refused when NODE_ENV=production", ["AI_PROVIDER"]);
  }
  const claudeWrites = e.AI_PROVIDER !== "fake" && e.SCRIPT_PROVIDER === "claude";
  const aiConfigured = e.AI_PROVIDER === "fake" || (Boolean(e.GEMINI_API_KEY) && (!claudeWrites || Boolean(e.ANTHROPIC_API_KEY)));
  if (!aiConfigured && (role === "worker" || role === "dev")) {
    if (!e.GEMINI_API_KEY) missing.push("GEMINI_API_KEY");
    if (claudeWrites && !e.ANTHROPIC_API_KEY) missing.push("ANTHROPIC_API_KEY");
  }

  if (e.STORAGE_DRIVER === "s3") {
    for (const k of ["STORAGE_ENDPOINT", "STORAGE_BUCKET", "STORAGE_ACCESS_KEY_ID", "STORAGE_SECRET_ACCESS_KEY"] as const) {
      if (!e[k]) missing.push(k);
    }
  }
  if (e.NODE_ENV === "production") {
    if (!e.SMTP_URL) missing.push("SMTP_URL");
    if (!e.MAIL_FROM) missing.push("MAIL_FROM");
  }
  if (missing.length) {
    throw new ConfigError(`Missing required environment variable(s): ${missing.join(", ")}`, missing);
  }

  let prices: PriceTable;
  try {
    prices = priceSchema.parse(JSON.parse(e.AI_PRICES_JSON));
  } catch {
    throw new ConfigError("AI_PRICES_JSON is not a valid price table", ["AI_PRICES_JSON"]);
  }
  // A process that calls models must be able to price every call, or the spend ceilings cannot hold (RB-070).
  if (e.AI_PROVIDER !== "fake" && (role === "worker" || role === "dev")) {
    const writerModels = claudeWrites ? [e.CLAUDE_SCRIPT_MODEL, e.CLAUDE_FALLBACK_MODEL] : [e.GEMINI_TEXT_MODEL];
    const unpriced = [...new Set([e.GEMINI_VIDEO_MODEL, ...writerModels, e.GEMINI_TTS_MODEL])].filter((m) => !hasPrice(m, prices));
    if (unpriced.length) {
      throw new ConfigError(`AI_PRICES_JSON has no price for model(s): ${unpriced.join(", ")}`, ["AI_PRICES_JSON"]);
    }
  }
  let voices: Partial<Record<AnnouncerId, string>>;
  try {
    voices = voicesSchema.parse(JSON.parse(e.ELEVENLABS_VOICES_JSON));
  } catch {
    throw new ConfigError(`ELEVENLABS_VOICES_JSON must map announcer ids (${ANNOUNCER_IDS.join(", ")}) to ElevenLabs voice IDs`, ["ELEVENLABS_VOICES_JSON"]);
  }
  const elevenlabs =
    Object.keys(voices).length > 0 && (e.AI_PROVIDER === "fake" || Boolean(e.ELEVENLABS_API_KEY))
      ? { apiKey: e.ELEVENLABS_API_KEY ?? null, model: e.ELEVENLABS_TTS_MODEL, voices }
      : null;
  if (elevenlabs && e.AI_PROVIDER !== "fake" && (role === "worker" || role === "dev") && !hasPrice(e.ELEVENLABS_TTS_MODEL, prices)) {
    throw new ConfigError(`AI_PRICES_JSON has no price for model(s): ${e.ELEVENLABS_TTS_MODEL}`, ["AI_PRICES_JSON"]);
  }
  if (e.ANALYSIS_OVERLAP_SEC >= e.ANALYSIS_WINDOW_SEC) {
    throw new ConfigError("ANALYSIS_OVERLAP_SEC must be smaller than ANALYSIS_WINDOW_SEC", ["ANALYSIS_OVERLAP_SEC"]);
  }

  return {
    role,
    env: e.NODE_ENV,
    port: e.PORT,
    appUrl: e.APP_URL.replace(/\/+$/, ""),
    appOrigin: new URL(e.APP_URL).origin,
    authSecret: e.AUTH_SECRET,
    databaseUrl: e.DATABASE_URL,
    inviteEmails: e.INVITE_EMAILS,
    adminEmails: e.ADMIN_EMAILS,
    storage:
      e.STORAGE_DRIVER === "s3"
        ? {
            driver: "s3",
            dataDir: e.DATA_DIR,
            endpoint: e.STORAGE_ENDPOINT!,
            bucket: e.STORAGE_BUCKET!,
            accessKeyId: e.STORAGE_ACCESS_KEY_ID!,
            secretAccessKey: e.STORAGE_SECRET_ACCESS_KEY!,
            region: e.STORAGE_REGION,
          }
        : { driver: "local", dataDir: e.DATA_DIR },
    ai: {
      provider: e.AI_PROVIDER,
      configured: aiConfigured,
      apiKey: e.GEMINI_API_KEY ?? null,
      videoModel: e.GEMINI_VIDEO_MODEL,
      textModel: e.GEMINI_TEXT_MODEL,
      ttsModel: e.GEMINI_TTS_MODEL,
      scriptProvider: e.SCRIPT_PROVIDER,
      claude:
        e.ANTHROPIC_API_KEY
          ? { apiKey: e.ANTHROPIC_API_KEY, model: e.CLAUDE_SCRIPT_MODEL, fallbackModel: e.CLAUDE_FALLBACK_MODEL, effort: e.CLAUDE_EFFORT }
          : null,
      elevenlabs,
      prices,
      maxGameUsd: e.MAX_GAME_AI_USD,
      maxDailyUsd: e.MAX_DAILY_AI_USD,
      callTimeoutMs: e.AI_CALL_TIMEOUT_MS,
    },
    mail: { smtpUrl: e.SMTP_URL ?? null, from: e.MAIL_FROM ?? null },
    retentionDays: e.RETENTION_DAYS,
    stuckAfterMin: e.STUCK_AFTER_MIN,
    analysis: {
      windowSec: e.ANALYSIS_WINDOW_SEC,
      overlapSec: e.ANALYSIS_OVERLAP_SEC,
      fps: e.ANALYSIS_FPS,
      mediaResolution: e.ANALYSIS_MEDIA_RESOLUTION,
      pool: e.ANALYSIS_POOL,
    },
    commentatePool: e.COMMENTATE_POOL,
    ttsSlots: e.TTS_SLOTS,
    modelSlots: e.MODEL_SLOTS,
    ffmpegPath: e.FFMPEG_PATH,
    ffprobePath: e.FFPROBE_PATH,
    dbPoolMax: e.DB_POOL_MAX,
  };
}
