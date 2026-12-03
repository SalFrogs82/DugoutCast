// RB-006: percent progress while uploading; a failed part is retried (in multipart.ts); on final failure the
// server's error text and a Retry button (never an endless spinner). Retry resumes from the parts the server has.

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "../api/client.ts";
import type { UploadContentType } from "../api/types.ts";
import { useApi } from "../services.tsx";
import { UploadFailedError, uploadFilm, type PutPart, type UploadProgress } from "../upload/multipart.ts";

export interface UploaderProps {
  gameId: string;
  file: File;
  contentType: UploadContentType;
  onUploaded: () => void;
  /** Storage PUT implementation (tests inject a fake; default is XHR). */
  putPart?: PutPart;
  sleep?: (ms: number) => Promise<void>;
}

type Phase =
  | { kind: "uploading"; progress: UploadProgress | null }
  | { kind: "failed"; message: string }
  | { kind: "done" };

export const GENERIC_UPLOAD_ERROR = "The upload stopped. Check your connection, then press Retry.";

function userMessage(err: unknown): string {
  if (err instanceof UploadFailedError) return err.userMessage;
  if (err instanceof ApiError) return err.message;
  return GENERIC_UPLOAD_ERROR;
}

export function Uploader({ gameId, file, contentType, onUploaded, putPart, sleep }: UploaderProps) {
  const api = useApi();
  const [phase, setPhase] = useState<Phase>({ kind: "uploading", progress: null });
  const [attempt, setAttempt] = useState(0);
  const onUploadedRef = useRef(onUploaded);
  onUploadedRef.current = onUploaded;

  useEffect(() => {
    const controller = new AbortController();
    setPhase({ kind: "uploading", progress: null });
    uploadFilm({
      api,
      gameId,
      file,
      contentType,
      putPart,
      sleep,
      signal: controller.signal,
      onProgress: (progress) => {
        if (!controller.signal.aborted) setPhase({ kind: "uploading", progress });
      },
    }).then(
      () => {
        if (controller.signal.aborted) return;
        setPhase({ kind: "done" });
        onUploadedRef.current();
      },
      (err: unknown) => {
        if (controller.signal.aborted) return;
        setPhase({ kind: "failed", message: userMessage(err) });
      },
    );
    return () => controller.abort();
  }, [api, gameId, file, contentType, putPart, sleep, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  if (phase.kind === "failed") {
    return (
      <div className="flex flex-col gap-2">
        <p role="alert" className="text-red-700">
          {phase.message}
        </p>
        <button type="button" onClick={retry} className="self-start rounded-md bg-slate-900 px-4 py-2 text-white">
          Retry
        </button>
      </div>
    );
  }
  if (phase.kind === "done") return <p role="status">Upload complete. Processing has started.</p>;

  const percent = phase.progress?.percent ?? 0;
  return (
    <div className="flex flex-col gap-1">
      <progress aria-label="Uploading the film" max={100} value={percent} className="h-2 w-full" />
      <span role="status" className="text-sm tabular-nums">
        Uploading {file.name}: {percent}%
      </span>
    </div>
  );
}
