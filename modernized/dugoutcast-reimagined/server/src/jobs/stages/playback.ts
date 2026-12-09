// game.playback: the browser playback copy (RB-005) and a poster frame, in parallel with analysis. `ready` waits for
// it (assemble checks the media asset).

import { mkdir, rm, stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { join } from "node:path";
import { gamePrefix } from "../../storage/port.ts";
import type { StageContext } from "../context.ts";
import { loadGameFor } from "../guard.ts";
import { progress } from "../progress.ts";
import type { GameJobData } from "../queue.ts";

const ACTIVE = ["analyzing", "scoring", "commentating", "assembling", "ready", "needs_review"] as const;

export async function runPlayback(ctx: StageContext, data: GameJobData): Promise<void> {
  const game = await loadGameFor(ctx.repos, data.gameId, ACTIVE);
  if (!game) return;
  if (await ctx.repos.getMedia(game.id, "playback")) return; // idempotent (RB-063)
  const original = await ctx.repos.getMedia(game.id, "original");
  if (!original) throw new Error("original film missing");

  const dir = join(ctx.workDir, game.id, "playback");
  await mkdir(dir, { recursive: true });
  try {
    const input = await ctx.storage.readableLocation(original.storageKey);
    const probed = await ctx.media.probe(input, ctx.signal);
    const out = join(dir, "playback.mp4");
    const poster = join(dir, "poster.jpg");
    await progress(ctx.repos, game.id, "playback", 0, 100, "Preparing the film for playback");
    await ctx.media.playbackCopy(input, out, probed, {
      signal: ctx.signal,
      onProgress: (f) => void progress(ctx.repos, game.id, "playback", Math.round(f * 100), 100, "Preparing the film for playback"),
    });
    await ctx.media.poster(out, poster, probed.durationSec, ctx.signal);
    if (!(await loadGameFor(ctx.repos, game.id, ACTIVE))) return;

    const prefix = gamePrefix(game.id);
    await ctx.storage.put(`${prefix}playback.mp4`, createReadStream(out), "video/mp4");
    await ctx.storage.put(`${prefix}poster.jpg`, createReadStream(poster), "image/jpeg");
    await ctx.repos.upsertMedia({
      gameId: game.id,
      kind: "poster",
      ref: "",
      storageKey: `${prefix}poster.jpg`,
      contentType: "image/jpeg",
      sizeBytes: (await stat(poster)).size,
      durationSec: null,
    });
    await ctx.repos.upsertMedia({
      gameId: game.id,
      kind: "playback",
      ref: "",
      storageKey: `${prefix}playback.mp4`,
      contentType: "video/mp4",
      sizeBytes: (await stat(out)).size,
      durationSec: probed.durationSec,
    });
    await progress(ctx.repos, game.id, "playback", 100, 100, "Film ready for playback");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
