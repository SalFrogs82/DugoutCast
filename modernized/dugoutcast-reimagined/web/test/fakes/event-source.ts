// jsdom has no EventSource. This fake lets a test push the server's SSE events (AsyncAPI fragment) by hand.

import type { EventSourceFactory, EventSourceLike } from "../../src/api/events.ts";

const OPEN = 1;
const CLOSED = 2;

export class FakeEventSource implements EventSourceLike {
  static instances: FakeEventSource[] = [];
  static readonly factory: EventSourceFactory = (url) => new FakeEventSource(url);

  static reset() {
    FakeEventSource.instances = [];
  }

  static last(): FakeEventSource {
    const es = FakeEventSource.instances.at(-1);
    if (!es) throw new Error("no EventSource was opened");
    return es;
  }

  readonly url: string;
  readyState = OPEN;
  onerror: ((ev: Event) => void) | null = null;
  private readonly listeners = new Map<string, Set<(ev: MessageEvent) => void>>();

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: (ev: MessageEvent) => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  }

  removeEventListener(type: string, listener: (ev: MessageEvent) => void) {
    this.listeners.get(type)?.delete(listener);
  }

  /** Deliver one named SSE event with a JSON payload. */
  emit(type: string, data: unknown) {
    this.emitRaw(type, JSON.stringify(data));
  }

  /** Deliver one named SSE event with the payload exactly as given. */
  emitRaw(type: string, data: string) {
    const ev = new MessageEvent(type, { data });
    for (const fn of this.listeners.get(type) ?? []) fn(ev);
  }

  /** The browser gave up on the connection. */
  drop() {
    this.readyState = CLOSED;
    this.onerror?.(new Event("error"));
  }

  close() {
    this.readyState = CLOSED;
  }

  get closed(): boolean {
    return this.readyState === CLOSED;
  }
}
