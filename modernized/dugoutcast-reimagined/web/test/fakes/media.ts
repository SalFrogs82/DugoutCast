// A media element stand-in (jsdom does not play media). Records writes to `volume` so tests can prove the mixer
// never uses it (RB-106: iOS ignores HTMLMediaElement.volume).

import type { MediaLike } from "../../src/player/media.ts";

export class FakeMedia extends EventTarget implements MediaLike {
  private srcValue = "";
  currentTime = 0;
  playbackRate = 1;
  paused = true;
  duration = Number.NaN;
  readonly volumeWrites: number[] = [];
  private volumeValue = 1;

  /**
   * Like a real element's load algorithm: a new src resets the position to 0 and pauses, then metadata arrives
   * asynchronously. So restoring position and play state after a URL swap (RB-113) is real work, not a no-op.
   */
  get src(): string {
    return this.srcValue;
  }

  set src(url: string) {
    this.srcValue = url;
    this.currentTime = 0;
    this.paused = true;
    this.dispatchEvent(new Event("emptied"));
    queueMicrotask(() => {
      this.dispatchEvent(new Event("loadedmetadata"));
      this.dispatchEvent(new Event("canplay"));
    });
  }

  get volume(): number {
    return this.volumeValue;
  }

  set volume(v: number) {
    this.volumeWrites.push(v);
    this.volumeValue = v;
  }

  play(): Promise<void> {
    this.paused = false;
    this.dispatchEvent(new Event("play"));
    this.dispatchEvent(new Event("playing"));
    return Promise.resolve();
  }

  pause(): void {
    this.paused = true;
    this.dispatchEvent(new Event("pause"));
  }

  // -- what the user or the network does ----------------------------------------------------------------------
  userSeek(t: number) {
    this.currentTime = t;
    this.dispatchEvent(new Event("seeking"));
    this.dispatchEvent(new Event("seeked"));
  }

  userRate(rate: number) {
    this.playbackRate = rate;
    this.dispatchEvent(new Event("ratechange"));
  }

  /** Advance this element's own clock and fire timeupdate. */
  advance(seconds: number) {
    this.currentTime += seconds;
    this.dispatchEvent(new Event("timeupdate"));
  }

  /** A media request failed (a 403 from the bucket surfaces as an `error` event). */
  fail() {
    this.dispatchEvent(new Event("error"));
  }
}

export const asElement = (m: FakeMedia) => m as unknown as HTMLMediaElement;
