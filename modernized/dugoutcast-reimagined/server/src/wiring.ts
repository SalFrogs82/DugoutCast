// Builds the production object graph from Config: one pg Pool shared by Drizzle and pg-boss, the storage driver, AI
// adapters (Gemini, or fakes when AI_PROVIDER=fake outside production), the guard, the media port.

import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import type pg from "pg";
import type { PgBoss } from "pg-boss";
import { createClaudeWriter } from "./ai/claude/index.ts";
import { createElevenLabsVoice } from "./ai/elevenlabs/index.ts";
import { createFakeAi } from "./ai/fake/index.ts";
import { createGeminiAi } from "./ai/gemini/index.ts";
import { createGuard, type Guard } from "./ai/guard.ts";
import type { AiPorts } from "./ai/ports.ts";
import type { Config } from "./config.ts";
import { createDb, createPool, type Db } from "./db/client.ts";
import type { Repos, TxRunner } from "./db/ports.ts";
import { createDrizzleRepos, createTxRunner } from "./db/repos.ts";
import { createPgSlots } from "./db/slots.ts";
import type { MediaPort, StageContext } from "./jobs/context.ts";
import { createBoss, createPgBossQueue, type QueuePort } from "./jobs/queue.ts";
import type { Logger } from "./logger.ts";
import { speedUpWav } from "./media/audio.ts";
import { cutWindowClip } from "./media/clip.ts";
import { makePlaybackCopy, makePoster } from "./media/playback.ts";
import { probe } from "./media/probe.ts";
import { renderBroadcast } from "./media/render.ts";
import { encodeTrack } from "./media/track.ts";
import { createLocalStorage, deriveSigningKey } from "./storage/local.ts";
import type { StoragePort } from "./storage/port.ts";
import { createS3Storage } from "./storage/s3.ts";

export interface Infra {
  pool: pg.Pool;
  db: Db;
  repos: Repos;
  tx: TxRunner;
  storage: StoragePort;
  boss: PgBoss;
  queue: QueuePort;
}

export function createStorage(config: Config): StoragePort {
  if (config.storage.driver === "s3") {
    const s = config.storage;
    return createS3Storage({ endpoint: s.endpoint, bucket: s.bucket, accessKeyId: s.accessKeyId, secretAccessKey: s.secretAccessKey, region: s.region });
  }
  return createLocalStorage({ dataDir: join(config.storage.dataDir, "storage"), baseUrl: config.appUrl, signingKey: deriveSigningKey(config.authSecret) });
}

export function createInfra(config: Config): Infra {
  const pool = createPool(config.databaseUrl, config.dbPoolMax);
  const db = createDb(pool);
  const boss = createBoss(pool);
  return { pool, db, repos: createDrizzleRepos(db), tx: createTxRunner(db), storage: createStorage(config), boss, queue: createPgBossQueue(boss) };
}

export function createAi(config: Config): AiPorts {
  if (config.ai.provider === "fake") return createFakeAi();
  if (!config.ai.apiKey) throw new Error("GEMINI_API_KEY is not set");
  const gemini = createGeminiAi({ apiKey: config.ai.apiKey, videoModel: config.ai.videoModel, textModel: config.ai.textModel, ttsModel: config.ai.ttsModel });
  // Picked announcers (RB-056) are voiced on ElevenLabs; every other line keeps Gemini's voices.
  const el = config.ai.elevenlabs;
  const customVoice = el?.apiKey ? createElevenLabsVoice({ apiKey: el.apiKey, model: el.model }) : undefined;
  if (config.ai.scriptProvider === "gemini") return { ...gemini, customVoice };
  // SCRIPT_PROVIDER=claude: Claude writes the booth script; Gemini still watches the film and voices the lines.
  if (!config.ai.claude) throw new Error("ANTHROPIC_API_KEY is not set");
  return { ...gemini, writer: createClaudeWriter(config.ai.claude), customVoice };
}

export function createMediaPort(config: Config, repos: Repos, storage: StoragePort, workDir: string): MediaPort {
  return {
    probe: (input, signal) => probe(input, config.ffprobePath, signal),
    async playbackCopy(input, output, probed, opts) {
      await makePlaybackCopy(input, output, probed, {
        ffmpegPath: config.ffmpegPath,
        ...(opts.signal ? { signal: opts.signal } : {}),
        ...(opts.onProgress ? { onProgress: opts.onProgress } : {}),
      });
    },
    async poster(input, output, durationSec, signal) {
      await makePoster(input, output, durationSec, { ffmpegPath: config.ffmpegPath, ...(signal ? { signal } : {}) });
    },
    async cutClip(game, window, signal) {
      const original = await repos.getMedia(game.id, "original");
      if (!original) throw new Error("original film missing");
      await mkdir(workDir, { recursive: true });
      const dir = await mkdtemp(join(workDir, `clip-${game.id}-${window.idx}-`));
      const out = join(dir, "window.mp4");
      try {
        await cutWindowClip(await storage.readableLocation(original.storageKey), out, window, { ffmpegPath: config.ffmpegPath, ...(signal ? { signal } : {}) });
      } catch (e) {
        await rm(dir, { recursive: true, force: true });
        throw e;
      }
      return { path: out, mimeType: "video/mp4", cleanup: () => rm(dir, { recursive: true, force: true }) };
    },
    speedUp: (input, output, tempo, signal) => speedUpWav(input, output, tempo, { ffmpegPath: config.ffmpegPath, signal }),
    encodeTrack: (wavPath, outPath, signal) => encodeTrack(wavPath, outPath, { ffmpegPath: config.ffmpegPath, ...(signal ? { signal } : {}) }),
    renderBroadcast: (input) => renderBroadcast({ ffmpegPath: config.ffmpegPath, ...input }),
  };
}

export function createWorkerContext(config: Config, infra: Infra, log: Logger): { ctx: StageContext; guard: Guard } {
  const ai = createAi(config);
  const guard = createGuard({
    ledger: infra.repos,
    attempts: infra.repos,
    slots: createPgSlots(infra.pool, (model) => (model === config.ai.ttsModel ? config.ttsSlots : config.modelSlots)),
    prices: config.ai.prices,
    limits: { maxGameUsd: config.ai.maxGameUsd, maxDailyUsd: config.ai.maxDailyUsd },
    retry: { timeoutMs: config.ai.callTimeoutMs },
  });
  const workDir = join(config.storage.dataDir, "work");
  const ctx: StageContext = {
    config,
    repos: infra.repos,
    tx: infra.tx,
    queue: infra.queue,
    storage: infra.storage,
    ai,
    guard,
    media: createMediaPort(config, infra.repos, infra.storage, workDir),
    workDir,
    log,
    now: () => new Date(),
  };
  return { ctx, guard };
}
