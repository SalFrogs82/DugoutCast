// game.render: broadcast MP4 with its own progress and status (broadcast_status queued -> rendering -> done | failed),
// so a slow render never holds `ready` back (critique H1). Queued by assemble, or on request (POST /render). The video
// is copied from the playback copy; field audio is ducked under every line and the commentary mixed on top (RB-054).
// A render that fails after its retries sets broadcast_status failed (jobs/worker.ts); the game itself stays ready.

import { createReadStream } from "node:fs";
import { mkdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { gamePrefix } from "../../storage/port.ts";
import type { StageContext } from "../context.ts";
import { loadGameFor } from "../guard.ts";
import { progress } from "../progress.ts";
import type { GameJobData } from "../queue.ts";

const FINISHED = ["ready", "needs_review"] as const;

export async function runRender(ctx: StageContext, data: GameJobData): Promise<void> {
  const { repos } = ctx;
  const game = await loadGameFor(repos, data.gameId, FINISHED);
  if (!game || (game.broadcastStatus !== "queued" && game.broadcastStatus !== "rendering")) return;
  const playback = await repos.getMedia(game.id, "playback");
  const track = await repos.getMedia(game.id, "commentary_track");
  if (!playback || !track) throw new Error("playback copy or commentary track missing");

  await repos.patchGame(game.id, { broadcastStatus: "rendering" });
  await progress(repos, game.id, "render", 0, 100, "Rendering the broadcast");
  const dir = join(ctx.workDir, game.id, "render");
  await mkdir(dir, { recursive: true });
  try {
    const playbackPath = await ctx.storage.readableLocation(playback.storageKey);
    const probed = await ctx.media.probe(playbackPath, ctx.signal);
    const lines = await repos.listLines(game.id);
    const out = join(dir, "broadcast.mp4");
    let last = 0;
    await ctx.media.renderBroadcast({
      playbackPath,
      commentaryTrackPath: await ctx.storage.readableLocation(track.storageKey),
      lineTimes: lines.map((l) => ({ startSec: l.startSec, endSec: l.endSec })),
      outputPath: out,
      fieldAudio: probed.audio !== null,
      durationSec: probed.durationSec,
      signal: ctx.signal,
      onProgress: (f) => {
        const pct = Math.floor(f * 100);
        if (pct >= last + 5 && pct < 100) {
          last = pct;
          void progress(repos, game.id, "render", pct, 100, "Rendering the broadcast");
        }
      },
    });

    // Commentary rewritten while this ran (the game went back to commentating): the next assemble queues a new render.
    if (!(await loadGameFor(repos, game.id, FINISHED))) return;
    const key = `${gamePrefix(game.id)}broadcast.mp4`;
    await ctx.storage.put(key, createReadStream(out), "video/mp4");
    await repos.upsertMedia({ gameId: game.id, kind: "broadcast_mp4", ref: "", storageKey: key, contentType: "video/mp4", sizeBytes: (await stat(out)).size, durationSec: probed.durationSec });
    await repos.patchGame(game.id, { broadcastStatus: "done" });
    await progress(repos, game.id, "render", 100, 100, "Broadcast ready to download");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
