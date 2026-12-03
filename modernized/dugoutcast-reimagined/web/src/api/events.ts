// EventSource wrapper for GET /api/games/{id}/events (RB-062, RB-107).
//
// The server sends a `status` event immediately, `progress` / `playsUpdated` as work completes, `failed` on
// failure, a heartbeat every 15 s, and closes after ready / needs_review / failed. EventSource reconnects by itself
// (sending Last-Event-ID); when the browser gives up (readyState CLOSED, e.g. after a proxy timeout), this wrapper
// re-opens the stream with backoff until the game reaches a final status or the caller unsubscribes.

import { isFinal } from "../domain/game.ts";
import type { FailedEvent, PlaysUpdatedEvent, ProgressEvent, StatusEvent } from "./types.ts";

/** The subset of EventSource used here (lets tests supply a fake; jsdom has no EventSource). */
export interface EventSourceLike {
  readonly readyState: number;
  addEventListener(type: string, listener: (ev: MessageEvent) => void): void;
  removeEventListener(type: string, listener: (ev: MessageEvent) => void): void;
  close(): void;
  onerror: ((ev: Event) => void) | null;
}

export type EventSourceFactory = (url: string) => EventSourceLike;

export const browserEventSource: EventSourceFactory = (url) =>
  new EventSource(url, { withCredentials: false }) as unknown as EventSourceLike;

export interface GameEventHandlers {
  onStatus?(e: StatusEvent): void;
  onProgress?(e: ProgressEvent): void;
  onPlaysUpdated?(e: PlaysUpdatedEvent): void;
  onFailed?(e: FailedEvent): void;
  /** The stream is down and being re-opened; callers fall back to polling meanwhile. */
  onDisconnected?(): void;
  onConnected?(): void;
}

export interface SubscribeOptions {
  createEventSource: EventSourceFactory;
  /** Backoff before re-opening a CLOSED stream: attempt n waits min(maxMs, baseMs * 2^n). */
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
}

const CLOSED = 2;

function parse<T>(ev: MessageEvent): T | null {
  try {
    return JSON.parse(String(ev.data)) as T;
  } catch {
    return null;
  }
}

/** Returns an unsubscribe function. */
export function subscribeToGame(url: string, handlers: GameEventHandlers, opts: SubscribeOptions): () => void {
  const baseMs = opts.reconnectBaseMs ?? 1_000;
  const maxMs = opts.reconnectMaxMs ?? 30_000;
  const setT = opts.setTimeout ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
  const clearT = opts.clearTimeout ?? ((h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>));

  let source: EventSourceLike | null = null;
  let stopped = false;
  let attempt = 0;
  let timer: unknown = null;

  const listeners: Record<string, (ev: MessageEvent) => void> = {
    status: (ev) => {
      const data = parse<StatusEvent>(ev);
      if (!data) return;
      attempt = 0;
      handlers.onConnected?.();
      handlers.onStatus?.(data);
      if (isFinal(data.status)) stop();
    },
    progress: (ev) => {
      const data = parse<ProgressEvent>(ev);
      if (data) handlers.onProgress?.(data);
    },
    playsUpdated: (ev) => {
      const data = parse<PlaysUpdatedEvent>(ev);
      if (data) handlers.onPlaysUpdated?.(data);
    },
    failed: (ev) => {
      const data = parse<FailedEvent>(ev);
      if (data) handlers.onFailed?.(data);
      stop();
    },
  };

  function open() {
    if (stopped) return;
    const es = opts.createEventSource(url);
    source = es;
    for (const [type, fn] of Object.entries(listeners)) es.addEventListener(type, fn);
    es.onerror = () => {
      if (stopped || es.readyState !== CLOSED) return; // the browser is already reconnecting
      detach(es);
      handlers.onDisconnected?.();
      const wait = Math.min(maxMs, baseMs * 2 ** attempt);
      attempt += 1;
      timer = setT(open, wait);
    };
  }

  function detach(es: EventSourceLike) {
    for (const [type, fn] of Object.entries(listeners)) es.removeEventListener(type, fn);
    es.onerror = null;
    es.close();
    if (source === es) source = null;
  }

  function stop() {
    stopped = true;
    if (timer !== null) clearT(timer);
    timer = null;
    if (source) detach(source);
  }

  open();
  return stop;
}
