// A stand-in for the announcer sample clip player (jsdom cannot play audio): records what was played and lets a test
// end a clip or fail it.

import type { SampleAudio } from "../../src/services.tsx";

export class FakeSampleAudio implements SampleAudio {
  static readonly created: FakeSampleAudio[] = [];
  static failNext = false;
  readonly url: string;
  playing = false;
  private readonly listeners: Record<"ended" | "error", (() => void)[]> = { ended: [], error: [] };

  constructor(url: string) {
    this.url = url;
    FakeSampleAudio.created.push(this);
  }

  static factory = (url: string): FakeSampleAudio => new FakeSampleAudio(url);

  static reset(): void {
    FakeSampleAudio.created.length = 0;
    FakeSampleAudio.failNext = false;
  }

  play(): Promise<void> {
    if (FakeSampleAudio.failNext) {
      FakeSampleAudio.failNext = false;
      return Promise.reject(new Error("NotSupportedError"));
    }
    this.playing = true;
    return Promise.resolve();
  }

  pause(): void {
    this.playing = false;
  }

  addEventListener(type: "ended" | "error", listener: () => void): void {
    this.listeners[type].push(listener);
  }

  /** The clip reached its end. */
  end(): void {
    this.playing = false;
    for (const l of this.listeners.ended) l();
  }
}
