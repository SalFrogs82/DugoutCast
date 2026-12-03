// Progress is pushed, not waited for (RB-062): one Server-Sent Events stream per open game page. The server polls
// stage_progress every second, sends a heartbeat every 15 s (Railway closes idle HTTP after 5 min), resumes from
// Last-Event-ID (critique C1), and closes after ready, needs_review or failed.

import type { FastifyReply, FastifyRequest } from "fastify";
import type { Repos } from "../db/ports.ts";
import { TERMINAL_STATUSES, type GameStatus } from "../domain/types.ts";

export interface SseOptions {
  pollMs: number;
  heartbeatMs: number;
  now: () => Date;
}

export async function streamGameEvents(repos: Repos, gameId: string, req: FastifyRequest, reply: FastifyReply, opts: SseOptions): Promise<void> {
  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
  let closed = false;
  req.raw.on("close", () => {
    closed = true;
  });

  // Event ids are the newest progress timestamp (ms) the client has seen, so a reconnect skips what it already has.
  let watermark = Number(req.headers["last-event-id"] ?? 0) || 0;
  let lastWrite = Date.now();
  const write = (event: string, data: unknown) => {
    if (closed) return;
    res.write(`id: ${watermark}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    lastWrite = Date.now();
  };

  let lastStatus: GameStatus | null = null;
  let lastPlays = -1;
  try {
    for (;;) {
      if (closed) break;
      const g = await repos.getGameById(gameId);
      if (!g) {
        write("failed", { stage: "delete", error: "This game no longer exists", retryable: false });
        break;
      }
      if (g.status !== lastStatus) {
        write("status", { status: g.status, at: opts.now().toISOString() });
        lastStatus = g.status;
      }
      for (const p of await repos.listProgress(gameId)) {
        const t = p.updatedAt.getTime();
        if (t <= watermark) continue;
        watermark = t;
        write("progress", { stage: p.stage, done: p.done, total: p.total, message: p.message });
      }
      const plays = await repos.countPlays(gameId);
      if (plays !== lastPlays) {
        if (lastPlays !== -1 || plays > 0) write("playsUpdated", { count: plays });
        lastPlays = plays;
      }
      if ((TERMINAL_STATUSES as readonly GameStatus[]).includes(g.status)) {
        if (g.status === "failed") write("failed", { stage: g.failedStage ?? "unknown", error: g.error ?? "Processing failed", retryable: true });
        break;
      }
      if (Date.now() - lastWrite >= opts.heartbeatMs) {
        res.write(": heartbeat\n\n");
        lastWrite = Date.now();
      }
      await new Promise((r) => setTimeout(r, opts.pollMs));
    }
  } finally {
    if (!res.writableEnded) res.end();
  }
}
