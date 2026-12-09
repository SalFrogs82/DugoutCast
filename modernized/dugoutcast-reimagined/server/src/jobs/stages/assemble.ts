// game.assemble: one commentary track for the whole film (RB-053, media/track.ts) and WebVTT captions (RB-055,
// domain/captions.ts), stored as media assets; then, once the playback copy exists, game -> ready, or needs_review
// when review_items is not empty (RB-017, RB-046), and the broadcast render is queued (broadcast_status -> queued).
// Re-running it replaces the track and captions in place (RB-063).

import { mkdir, rm, stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { join } from "node:path";
import { boothFor } from "../../domain/booth.ts";
import { buildWebVtt } from "../../domain/captions.ts";
import type { CommentaryLine } from "../../domain/types.ts";
import { wavSamples } from "../../media/audio.ts";
import { writeTrackWav, type TrackLine } from "../../media/track.ts";
import { gamePrefix, type StoragePort } from "../../storage/port.ts";
import type { StageContext } from "../context.ts";
import { loadGameFor } from "../guard.ts";
import { advance } from "../pipeline.ts";
import { progress } from "../progress.ts";
import { QUEUES, type GameJobData } from "../queue.ts";

/** How long assemble waits before looking again for the playback copy, which runs in parallel with analysis. */
export const PLAYBACK_RECHECK_SEC = 30;

async function readAll(storage: StoragePort, key: string): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  for await (const c of await storage.getStream(key)) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c as Uint8Array));
  return new Uint8Array(Buffer.concat(chunks));
}

/** Each line's current audio (its `generation`), placed at its start time. Lines without audio are left silent. */
async function trackLines(ctx: StageContext, gameId: string, lines: readonly CommentaryLine[]): Promise<{ track: TrackLine[]; voiced: CommentaryLine[] }> {
  const track: TrackLine[] = [];
  const voiced: CommentaryLine[] = [];
  for (const line of lines) {
    const asset = await ctx.repos.getMedia(gameId, "line_audio", `${line.id}:${line.generation}`);
    if (!asset) {
      ctx.log.warn({ gameId, lineId: line.id, generation: line.generation }, "line audio missing; line left out of the track");
      continue;
    }
    track.push({ startSec: line.startSec, samples: wavSamples(await readAll(ctx.storage, asset.storageKey)).samples });
    voiced.push(line);
  }
  return { track, voiced };
}

export async function runAssemble(ctx: StageContext, data: GameJobData): Promise<void> {
  const { repos } = ctx;
  const game = await loadGameFor(repos, data.gameId, ["assembling"]);
  if (!game) return;

  const playback = await repos.getMedia(game.id, "playback");
  if (!playback) {
    // `ready` means the film plays; the playback copy is still being made, so look again shortly.
    await ctx.queue.send(QUEUES.assemble, { gameId: game.id }, { startAfter: new Date(ctx.now().getTime() + PLAYBACK_RECHECK_SEC * 1000) });
    return;
  }
  const durationSec = playback.durationSec ?? game.durationSec;
  if (!durationSec) throw new Error("film duration unknown");
  await progress(repos, game.id, "assemble", 0, 2, "Mixing the commentary");

  const dir = join(ctx.workDir, game.id, "assemble");
  await mkdir(dir, { recursive: true });
  try {
    const { track, voiced } = await trackLines(ctx, game.id, await repos.listLines(game.id));
    const wavPath = join(dir, "commentary.wav");
    const m4aPath = join(dir, "commentary.m4a");
    await writeTrackWav(track, durationSec, wavPath);
    await ctx.media.encodeTrack(wavPath, m4aPath, ctx.signal);
    const vtt = new TextEncoder().encode(buildWebVtt(voiced, boothFor(game.setup)));
    await progress(repos, game.id, "assemble", 1, 2, "Mixing the commentary");

    const fresh = await loadGameFor(repos, game.id, ["assembling"]);
    if (!fresh) return;
    const prefix = gamePrefix(game.id);
    await ctx.storage.put(`${prefix}commentary.m4a`, createReadStream(m4aPath), "audio/mp4");
    await ctx.storage.put(`${prefix}captions.vtt`, vtt, "text/vtt");
    await repos.upsertMedia({
      gameId: game.id,
      kind: "commentary_track",
      ref: "",
      storageKey: `${prefix}commentary.m4a`,
      contentType: "audio/mp4",
      sizeBytes: (await stat(m4aPath)).size,
      durationSec,
    });
    await repos.upsertMedia({ gameId: game.id, kind: "captions", ref: "", storageKey: `${prefix}captions.vtt`, contentType: "text/vtt", sizeBytes: vtt.length, durationSec: null });
    await progress(repos, game.id, "assemble", 2, 2, "Commentary ready");

    await advance(ctx, game.id, "assembling", fresh.reviewItems.length ? "needs_review" : "ready", { name: QUEUES.render, data: { gameId: game.id } }, {
      broadcastStatus: "queued",
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
