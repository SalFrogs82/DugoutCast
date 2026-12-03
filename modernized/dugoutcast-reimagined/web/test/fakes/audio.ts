// A Web Audio stand-in that records the graph (jsdom has no AudioContext).

import type { AudioContextLike, AudioNodeLike, GainNodeLike } from "../../src/player/mixer.ts";

export class FakeGainNode implements GainNodeLike {
  readonly gain = { value: 1 };
  connections: unknown[] = [];
  connect(destination: unknown) {
    this.connections.push(destination);
    return destination;
  }
  disconnect() {
    this.connections = [];
  }
}

export class FakeSourceNode implements AudioNodeLike {
  readonly element: HTMLMediaElement;
  connections: unknown[] = [];
  constructor(element: HTMLMediaElement) {
    this.element = element;
  }
  connect(destination: unknown) {
    this.connections.push(destination);
    return destination;
  }
  disconnect() {
    this.connections = [];
  }
}

export class FakeAudioContext implements AudioContextLike {
  state = "suspended";
  readonly destination = { kind: "destination" };
  readonly sources: FakeSourceNode[] = [];
  readonly gains: FakeGainNode[] = [];

  createMediaElementSource(element: HTMLMediaElement) {
    const s = new FakeSourceNode(element);
    this.sources.push(s);
    return s;
  }

  createGain() {
    const g = new FakeGainNode();
    this.gains.push(g);
    return g;
  }

  resume() {
    this.state = "running";
    return Promise.resolve();
  }

  close() {
    this.state = "closed";
    return Promise.resolve();
  }

  /** The gain node an element's source feeds (source -> gain), or undefined. */
  gainFor(element: unknown): FakeGainNode | undefined {
    const source = this.sources.find((s) => s.element === element);
    return source?.connections.find((c): c is FakeGainNode => c instanceof FakeGainNode);
  }
}
