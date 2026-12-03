// RB-112 (CAP-10): a Download button fetches the broadcast MP4 through the signed media URL (the redirecting
// GET /api/games/{id}/media/broadcast_mp4); before rendering finishes it shows progress instead.

import type { BroadcastProgress } from "../api/types.ts";

export interface DownloadButtonProps {
  /** GET /api/games/{id}/media/broadcast_mp4 (302 to a short-lived signed URL). */
  href: string;
  broadcast: BroadcastProgress;
  fileName: string;
  onRender: () => void;
  rendering?: boolean;
}

function percent(b: BroadcastProgress): number | null {
  if (!b.total || b.total <= 0 || b.done === undefined) return null;
  return Math.max(0, Math.min(100, Math.round((b.done / b.total) * 100)));
}

export function DownloadButton({ href, broadcast, fileName, onRender, rendering = false }: DownloadButtonProps) {
  switch (broadcast.status) {
    case "done":
      return (
        <a
          href={href}
          download={fileName}
          className="inline-flex items-center gap-2 rounded-md bg-amber-500 px-4 py-2 font-semibold text-slate-950 hover:bg-amber-400"
        >
          Download MP4
        </a>
      );
    case "queued":
    case "rendering": {
      const p = percent(broadcast);
      return (
        <div className="flex items-center gap-2 text-sm">
          <progress
            aria-label="Rendering the broadcast MP4"
            max={100}
            value={p ?? undefined}
            className="h-2 w-40"
          />
          <span>{broadcast.status === "queued" ? "Waiting to render…" : p === null ? "Rendering…" : `Rendering ${p}%`}</span>
        </div>
      );
    }
    case "failed":
      return (
        <div className="flex items-center gap-2 text-sm">
          <span role="alert">The MP4 couldn't be made.</span>
          <button type="button" onClick={onRender} disabled={rendering} className="underline">
            Try again
          </button>
        </div>
      );
    case "none":
    default:
      return (
        <button
          type="button"
          onClick={onRender}
          disabled={rendering}
          className="rounded-md border border-slate-300 px-4 py-2 font-semibold"
        >
          Make the MP4
        </button>
      );
  }
}
