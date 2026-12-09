// RB-006: reject a non-video type or a file over 20 GiB before any upload, with a plain message.
// The server checks again (RB-001) and checks what actually arrived (RB-007); this is the fast, friendly check.

import { MAX_UPLOAD_BYTES, UPLOAD_CONTENT_TYPES, type UploadContentType } from "../api/types.ts";

export interface PickedFile {
  name: string;
  size: number;
  /** File.type; browsers leave it empty for some containers (often .mkv). */
  type: string;
}

export type FilmCheck = { ok: true; contentType: UploadContentType } | { ok: false; message: string };

/** Extension fallback, used only when the browser reports no MIME type at all. */
const BY_EXTENSION: Readonly<Record<string, UploadContentType>> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mkv: "video/x-matroska",
};

export const MESSAGES = {
  notVideo: "That file isn't a video we can use. Choose an MP4, MOV, WebM or MKV game film.",
  tooLarge: "That film is over 20 GB. Trim it or export it at 1080p, then try again.",
  empty: "That file is empty. Choose the game film again.",
} as const;

function isUploadType(t: string): t is UploadContentType {
  return (UPLOAD_CONTENT_TYPES as readonly string[]).includes(t);
}

export function contentTypeOf(file: PickedFile): UploadContentType | null {
  const type = file.type.trim().toLowerCase();
  if (type !== "") return isUploadType(type) ? type : null;
  const ext = file.name.toLowerCase().split(".").pop() ?? "";
  return BY_EXTENSION[ext] ?? null;
}

export function validateFilm(file: PickedFile): FilmCheck {
  const contentType = contentTypeOf(file);
  if (contentType === null) return { ok: false, message: MESSAGES.notVideo };
  if (file.size > MAX_UPLOAD_BYTES) return { ok: false, message: MESSAGES.tooLarge };
  if (file.size <= 0) return { ok: false, message: MESSAGES.empty };
  return { ok: true, contentType };
}
