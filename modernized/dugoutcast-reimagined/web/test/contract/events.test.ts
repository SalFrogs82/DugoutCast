// The browser side of the progress stream (AsyncAPI fragment; RB-062 is the server's rule).

import { describe, expect, it, vi } from "vitest";
import { subscribeToGame } from "../../src/api/events.ts";
import { FakeEventSource } from "../fakes/event-source.ts";

function timers() {
  const queue: Array<() => void> = [];
  return {
    setTimeout: (fn: () => void) => {
      queue.push(fn);
      return fn;
    },
    clearTimeout: (h: unknown) => {
      const i = queue.indexOf(h as () => void);
      if (i >= 0) queue.splice(i, 1);
    },
    runAll: () => queue.splice(0).forEach((fn) => fn()),
    get pending() {
      return queue.length;
    },
  };
}

describe("game progress stream", () => {
  it("delivers status, progress, playsUpdated and failed events as parsed payloads", () => {
    const h = { onStatus: vi.fn(), onProgress: vi.fn(), onPlaysUpdated: vi.fn(), onFailed: vi.fn() };
    subscribeToGame("/api/games/g1/events", h, { createEventSource: FakeEventSource.factory });
    const es = FakeEventSource.last();
    es.emit("status", { status: "analyzing", at: "2026-12-03T20:00:00Z" });
    es.emit("progress", { stage: "analyze", done: 1, total: 16 });
    es.emit("playsUpdated", { count: 12 });
    es.emit("failed", { stage: "analyze", error: "We couldn't read this video file", retryable: false });
    expect(h.onStatus).toHaveBeenCalledWith({ status: "analyzing", at: "2026-12-03T20:00:00Z" });
    expect(h.onProgress).toHaveBeenCalledWith({ stage: "analyze", done: 1, total: 16 });
    expect(h.onPlaysUpdated).toHaveBeenCalledWith({ count: 12 });
    expect(h.onFailed).toHaveBeenCalledWith({ stage: "analyze", error: "We couldn't read this video file", retryable: false });
    expect(es.closed).toBe(true);
  });

  it("closes on a final status and on unsubscribe", () => {
    const stop = subscribeToGame("/e", {}, { createEventSource: FakeEventSource.factory });
    const first = FakeEventSource.last();
    first.emit("status", { status: "needs_review", at: "2026-12-03T20:00:00Z" });
    expect(first.closed).toBe(true);

    subscribeToGame("/e", {}, { createEventSource: FakeEventSource.factory });
    const second = FakeEventSource.last();
    stop(); // stopping the first subscription does not touch the second
    expect(second.closed).toBe(false);
  });

  it("re-opens a stream the browser gave up on, with backoff, until stopped", () => {
    const t = timers();
    const onDisconnected = vi.fn();
    const stop = subscribeToGame("/e", { onDisconnected }, { createEventSource: FakeEventSource.factory, ...t });
    FakeEventSource.last().drop();
    expect(onDisconnected).toHaveBeenCalledOnce();
    expect(FakeEventSource.instances).toHaveLength(1);
    t.runAll();
    expect(FakeEventSource.instances).toHaveLength(2);

    FakeEventSource.last().drop();
    stop();
    t.runAll();
    expect(FakeEventSource.instances).toHaveLength(2);
    expect(t.pending).toBe(0);
  });

  it("ignores a malformed payload instead of crashing the page", () => {
    const onProgress = vi.fn();
    subscribeToGame("/e", { onProgress }, { createEventSource: FakeEventSource.factory });
    FakeEventSource.last().emitRaw("progress", "{not json");
    expect(onProgress).not.toHaveBeenCalled();
  });
});
