// RB-113: a long film keeps playing after its links expire.
//
// Signed media URLs expire within 1 hour (RB-064). The player asks GET /api/games/{id}/media/{kind} for the JSON
// form `{ url, expiresAt }`, and fetches fresh URLs for film AND commentary when either
//   - a URL is within REFRESH_MARGIN_MS of its expiresAt (timer), or
//   - a media request fails (the element fires `error`; a 403 from the bucket surfaces this way),
// then restores the position and play/pause state of both elements.

import type { ApiClient } from "../api/client.ts";
import type { MediaKind, SignedMediaUrl } from "../api/types.ts";
import { NotImplementedError } from "../pending.ts";
import type { MediaLike } from "./media.ts";

export const REFRESH_MARGIN_MS = 5 * 60_000;

/** True when the URL is expired, unparseable, or within the margin of expiring. */
export function needsRefresh(expiresAt: string, nowMs: number, marginMs: number = REFRESH_MARGIN_MS): boolean {
  const at = Date.parse(expiresAt);
  if (!Number.isFinite(at)) return true;
  return at - nowMs <= marginMs;
}

/** Milliseconds until a refresh is due (0 when due now). */
export function refreshDelayMs(expiresAt: string, nowMs: number, marginMs: number = REFRESH_MARGIN_MS): number {
  const at = Date.parse(expiresAt);
  if (!Number.isFinite(at)) return 0;
  return Math.max(0, at - marginMs - nowMs);
}

export interface MediaUrlManagerOptions {
  gameId: string;
  api: Pick<ApiClient, "getSignedMedia">;
  film: MediaLike;
  commentary: MediaLike;
  filmKind?: Extract<MediaKind, "playback">;
  commentaryKind?: Extract<MediaKind, "commentary_audio">;
  now?: () => number;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
}

export interface MediaUrlManager {
  /** Fetch URLs, set both `src`s, schedule the next refresh, listen for media errors. */
  start(): Promise<void>;
  /** Fetch fresh URLs for both elements and restore position and play/pause state. */
  refresh(): Promise<void>;
  readonly current: { film: SignedMediaUrl | null; commentary: SignedMediaUrl | null };
  dispose(): void;
}

export function createMediaUrlManager(_opts: MediaUrlManagerOptions): MediaUrlManager {
  throw new NotImplementedError(["RB-113"], "signed URL refresh with position restore");
}
