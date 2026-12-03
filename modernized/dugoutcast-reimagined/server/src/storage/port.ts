// Object storage port. Production uses Cloudflare R2 through the S3 API (s3.ts); tests and offline development use
// the local disk driver (local.ts), which signs URLs and serves ranges and multipart parts the same way, so the
// browser path is tested the same way. Keys are always server-generated.

import type { Readable } from "node:stream";

export interface SignedUrl {
  url: string;
  expiresAt: Date;
}

export interface StoredPart {
  partNumber: number;
  etag: string;
  sizeBytes: number;
}

export interface ObjectHead {
  sizeBytes: number;
  contentType: string | null;
}

export interface StoragePort {
  readonly driver: "local" | "s3";
  put(key: string, body: Uint8Array | Readable, contentType: string): Promise<void>;
  getStream(key: string, range?: { start: number; end?: number }): Promise<Readable>;
  head(key: string): Promise<ObjectHead | null>;
  delete(key: string): Promise<void>;
  /** Deletes every object under the prefix; returns how many were deleted. */
  deletePrefix(prefix: string): Promise<number>;
  signedGetUrl(key: string, expiresInSec: number, opts?: { downloadName?: string }): Promise<SignedUrl>;
  /** A path ffmpeg can read directly: a local file, or a presigned URL (range requests). */
  readableLocation(key: string, expiresInSec?: number): Promise<string>;

  createMultipart(key: string, contentType: string): Promise<{ uploadId: string }>;
  signPartUrl(key: string, uploadId: string, partNumber: number, expiresInSec: number): Promise<string>;
  listParts(key: string, uploadId: string): Promise<StoredPart[]>;
  completeMultipart(key: string, uploadId: string, parts: readonly { partNumber: number; etag: string }[]): Promise<void>;
  abortMultipart(key: string, uploadId: string): Promise<void>;
  listMultipartUploads(prefix: string): Promise<{ key: string; uploadId: string }[]>;

  ping(): Promise<boolean>;
}

/** Signed GET URLs for media never live longer than this (RB-064). */
export const MAX_SIGNED_URL_SEC = 3600;
export const PART_URL_SEC = 3600;

export function gamePrefix(gameId: string): string {
  return `games/${gameId}/`;
}

export const CONTENT_TYPE_EXT: Record<string, string> = {
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
  "video/x-matroska": "mkv",
  "audio/mp4": "m4a",
  "audio/wav": "wav",
  "text/vtt": "vtt",
  "image/jpeg": "jpg",
};

export function contentTypeForKey(key: string): string {
  const ext = key.split(".").pop()?.toLowerCase() ?? "";
  for (const [type, e] of Object.entries(CONTENT_TYPE_EXT)) if (e === ext) return type;
  return "application/octet-stream";
}

export function assertSafeKey(key: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9/_.-]*$/.test(key) || key.includes("..") || key.includes("//")) {
    throw new Error("unsafe storage key");
  }
}
