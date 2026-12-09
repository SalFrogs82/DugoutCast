// RB-006: picking a file validates it before anything is uploaded; a non-video or a file over 20 GiB gets a
// plain message. Used on the new-game screen and on a draft game's page (re-pick the same file to resume, RB-008).

import { useId, useState } from "react";
import { UPLOAD_CONTENT_TYPES, type UploadContentType } from "../api/types.ts";
import { validateFilm } from "../upload/validate.ts";

export interface PickedFilm {
  file: File;
  contentType: UploadContentType;
}

export interface FilmPickerProps {
  onPick: (film: PickedFilm | null) => void;
  label?: string;
}

const ACCEPT = [...UPLOAD_CONTENT_TYPES, ".mp4", ".m4v", ".mov", ".webm", ".mkv"].join(",");

export function FilmPicker({ onPick, label = "Game film" }: FilmPickerProps) {
  const id = useId();
  const [message, setMessage] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="font-semibold">
        {label}
      </label>
      <input
        id={id}
        type="file"
        accept={ACCEPT}
        aria-describedby={message ? `${id}-msg` : undefined}
        onChange={(e) => {
          const input = e.currentTarget;
          const file = input.files?.[0];
          if (!file) {
            setMessage(null);
            onPick(null);
            return;
          }
          const check = validateFilm(file);
          if (!check.ok) {
            setMessage(check.message);
            input.value = "";
            onPick(null);
            return;
          }
          setMessage(null);
          onPick({ file, contentType: check.contentType });
        }}
      />
      <span className="text-xs text-slate-500">MP4, MOV, WebM or MKV, up to 3 hours and 20 GB. 1080p finishes fastest.</span>
      {message ? (
        <p id={`${id}-msg`} role="alert" className="text-sm text-red-700">
          {message}
        </p>
      ) : null}
    </div>
  );
}
