// Resumable multipart upload of the original film straight to object storage (RB-006, RB-008; NFR-02).
//
// Flow (REIMAGINED_ARCHITECTURE.md, "Processing pipeline"):
//   1. GET /api/games/{id}/upload. If an upload is in progress for the SAME file (same name, size and
//      lastModified), resume: keep `uploaded` parts and PUT only the `missing` ones with their fresh URLs.
//      Otherwise POST /api/games/{id}/upload { fileName, sizeBytes, lastModified, contentType }.
//   2. Slice the file by `partSizeBytes`; PUT parts to their signed URLs, CONCURRENCY at a time. A failed part is
//      retried up to MAX_PART_RETRIES times with backoff; the ETag comes from the response header (the bucket's
//      CORS exposes ETag).
//   3. POST /api/games/{id}/upload/complete { uploadId, parts: all parts sorted by partNumber }.
//   4. Progress is reported as bytes stored / file size (resumed parts count as done) and never goes backwards.
//   5. On final failure throw UploadFailedError carrying the server's plain error text (never spin forever).

import { ApiError } from "../api/client.ts";
import type { ApiClient } from "../api/client.ts";
import type { SignedPart, UploadContentType, UploadedPart } from "../api/types.ts";

export const CONCURRENCY = 4;
export const MAX_PART_RETRIES = 3;
/** Backoff before retry n (1-based): BASE * 2^(n-1) plus up to 50 % jitter. */
export const RETRY_BASE_MS = 1_000;

export interface UploadProgress {
  uploadedBytes: number;
  totalBytes: number;
  /** 0-100, whole number. */
  percent: number;
}

/** PUT one part to a signed storage URL; resolves with the part's ETag. The default implementation uses XHR so a
 * part can report its own upload progress. */
export type PutPart = (
  url: string,
  body: Blob,
  opts: { signal?: AbortSignal; onBytes?: (sent: number) => void },
) => Promise<{ etag: string }>;

export interface UploadFilmOptions {
  api: Pick<ApiClient, "getUpload" | "startUpload" | "completeUpload">;
  gameId: string;
  file: File;
  contentType: UploadContentType;
  putPart?: PutPart;
  onProgress?: (p: UploadProgress) => void;
  signal?: AbortSignal;
  /** Waits between retries of a part (tests pass a no-op). */
  sleep?: (ms: number) => Promise<void>;
  concurrency?: number;
  maxPartRetries?: number;
}

export interface UploadResult {
  uploadId: string;
  /** True when parts already stored on the server were reused (RB-008). */
  resumed: boolean;
  partsSent: number;
}

export class UploadFailedError extends Error {
  /** Plain text safe to show the user (the server's error text when there is one). */
  readonly userMessage: string;
  readonly retryable: boolean;
  constructor(userMessage: string, retryable: boolean, options?: { cause?: unknown }) {
    super(userMessage, options);
    this.name = "UploadFailedError";
    this.userMessage = userMessage;
    this.retryable = retryable;
  }
}

/** A storage PUT answered with a non-2xx status. */
export class PartHttpError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`Storage answered ${status}`);
    this.name = "PartHttpError";
    this.status = status;
  }
}

export const PART_FAILED_MESSAGE = "The upload stopped. Check your connection, then press Retry.";

/** True when a stored upload belongs to this exact file (RB-006: same name, size and last-modified time). */
export function isSameFile(
  stored: { fileName: string; sizeBytes: number; lastModified: number },
  file: Pick<File, "name" | "size" | "lastModified">,
): boolean {
  return stored.fileName === file.name && stored.sizeBytes === file.size && stored.lastModified === file.lastModified;
}

/** Byte range [start, end) of part `partNumber` (1-based). */
export function partRange(partNumber: number, partSizeBytes: number, totalBytes: number): [number, number] {
  const start = (partNumber - 1) * partSizeBytes;
  return [start, Math.min(start + partSizeBytes, totalBytes)];
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function isAbort(err: unknown, signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted) || (err instanceof DOMException && err.name === "AbortError");
}

function toUploadError(err: unknown): UploadFailedError {
  if (err instanceof UploadFailedError) return err;
  if (err instanceof ApiError) {
    // 422 at complete (RB-007): the server deleted the object and the game is back in draft; a retry starts over.
    const retryable = err.status >= 500 || err.status === 408 || err.status === 422 || err.status === 429;
    return new UploadFailedError(err.message, retryable, { cause: err });
  }
  return new UploadFailedError(PART_FAILED_MESSAGE, true, { cause: err });
}

export async function uploadFilm(opts: UploadFilmOptions): Promise<UploadResult> {
  const { api, gameId, file, contentType, signal } = opts;
  const putPart = opts.putPart ?? xhrPutPart;
  const sleep = opts.sleep ?? defaultSleep;
  const concurrency = Math.max(1, opts.concurrency ?? CONCURRENCY);
  const maxRetries = Math.max(0, opts.maxPartRetries ?? MAX_PART_RETRIES);
  const total = file.size;

  try {
    // 1. Resume the same file, or start a new upload.
    const stored = await api.getUpload(gameId, signal);
    let uploadId: string;
    let partSize: number;
    let toSend: SignedPart[];
    let alreadyStored: UploadedPart[];
    let resumed: boolean;
    if (stored && isSameFile(stored, file)) {
      ({ uploadId, partSizeBytes: partSize } = stored);
      alreadyStored = [...stored.uploaded];
      toSend = [...stored.missing];
      resumed = true;
    } else {
      const started = await api.startUpload(gameId, {
        fileName: file.name,
        sizeBytes: file.size,
        lastModified: file.lastModified,
        contentType,
      });
      ({ uploadId, partSizeBytes: partSize } = started);
      alreadyStored = [];
      toSend = [...started.parts];
      resumed = false;
    }
    if (!(partSize > 0)) throw new UploadFailedError("The server sent an unusable part size. Please try again.", true);

    // 2. Progress: bytes of finished parts + bytes in flight (kept at their high-water mark across retries).
    const doneBytes = new Map<number, number>();
    const inflight = new Map<number, number>();
    for (const p of alreadyStored) {
      const [s, e] = partRange(p.partNumber, partSize, total);
      doneBytes.set(p.partNumber, e - s);
    }
    let lastReported = -1;
    const report = () => {
      let sum = 0;
      for (const v of doneBytes.values()) sum += v;
      for (const v of inflight.values()) sum += v;
      const uploadedBytes = Math.min(total, Math.max(sum, lastReported));
      if (uploadedBytes === lastReported) return;
      lastReported = uploadedBytes;
      const percent = total > 0 ? Math.floor((uploadedBytes * 100) / total) : 100;
      opts.onProgress?.({ uploadedBytes, totalBytes: total, percent });
    };
    report();

    // 3. Parts, CONCURRENCY at a time, each retried up to maxRetries times.
    const queue = [...toSend].sort((a, b) => a.partNumber - b.partNumber);
    const sent: UploadedPart[] = [];
    let failure: unknown = null;

    const sendOne = async (part: SignedPart) => {
      const n = part.partNumber;
      const [start, end] = partRange(n, partSize, total);
      const body = file.slice(start, end);
      for (let attempt = 0; ; attempt += 1) {
        signal?.throwIfAborted();
        try {
          const { etag } = await putPart(part.url, body, {
            signal,
            onBytes: (bytes) => {
              inflight.set(n, Math.max(inflight.get(n) ?? 0, Math.min(bytes, end - start)));
              report();
            },
          });
          inflight.delete(n);
          doneBytes.set(n, end - start);
          sent.push({ partNumber: n, etag });
          report();
          return;
        } catch (err) {
          if (isAbort(err, signal) || attempt >= maxRetries) throw err;
          const wait = RETRY_BASE_MS * 2 ** attempt;
          await sleep(wait + Math.floor(Math.random() * wait * 0.5));
        }
      }
    };

    const worker = async () => {
      while (failure === null) {
        const part = queue.shift();
        if (!part) return;
        try {
          await sendOne(part);
        } catch (err) {
          failure ??= err;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, () => worker()));
    if (failure !== null) throw failure;

    // 4. Complete: the server lists the parts itself and checks the stored size (RB-007).
    const parts = [...alreadyStored, ...sent].sort((a, b) => a.partNumber - b.partNumber);
    await api.completeUpload(gameId, { uploadId, parts });
    return { uploadId, resumed, partsSent: sent.length };
  } catch (err) {
    if (isAbort(err, signal)) throw err;
    throw toUploadError(err);
  }
}

/** PUT a part with XHR (fetch has no upload progress). No Content-Type header: the server signed the URL for
 * UploadPart only. The bucket's CORS must expose ETag. */
export const xhrPutPart: PutPart = (url, body, { signal, onBytes } = {}) =>
  new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const onAbort = () => xhr.abort();
    xhr.open("PUT", url);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onBytes?.(e.loaded);
    };
    xhr.onload = () => {
      signal?.removeEventListener("abort", onAbort);
      if (xhr.status < 200 || xhr.status >= 300) return reject(new PartHttpError(xhr.status));
      const etag = xhr.getResponseHeader("ETag");
      if (!etag) return reject(new Error("Storage did not expose the part's ETag (check the bucket's CORS)"));
      resolve({ etag });
    };
    xhr.onerror = () => {
      signal?.removeEventListener("abort", onAbort);
      reject(new TypeError("Network error while uploading a part"));
    };
    xhr.onabort = () => reject(new DOMException("The upload was cancelled", "AbortError"));
    if (signal) {
      if (signal.aborted) return reject(new DOMException("The upload was cancelled", "AbortError"));
      signal.addEventListener("abort", onAbort, { once: true });
    }
    xhr.send(body);
  });
