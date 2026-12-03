// RB-101 (fixes BR-056, BR-059): the commentary track follows the film by itself.
//
// The film element is the clock. On play / pause / seek / rate change of the film, the commentary element does the
// same (same position, same rate). On every timeupdate, if the two differ by more than MAX_DRIFT_SEC the commentary
// is re-seeked to the film's position. `seek(t)` moves both and keeps the current play/pause state (RB-105).
//
// PENDING: REIMAGINED_ARCHITECTURE.md asks for a one-day iOS Safari prototype of two-element sync before the player
// is built (critique H5). The interface is fixed; the behavior lands after that prototype.

import { NotImplementedError } from "../pending.ts";
import type { MediaLike } from "./media.ts";

export const MAX_DRIFT_SEC = 0.25;

export interface PlaybackSync {
  /** Seek film and commentary together; playing stays playing, paused stays paused. */
  seek(t: number): void;
  /** Detach all listeners. */
  dispose(): void;
}

export interface SyncOptions {
  maxDriftSec?: number;
}

export function keepInSync(_film: MediaLike, _commentary: MediaLike, _opts: SyncOptions = {}): PlaybackSync {
  throw new NotImplementedError(["RB-101", "RB-105"], "film/commentary sync");
}
