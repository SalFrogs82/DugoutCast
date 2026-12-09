// RB-109 (keeps BR-038 - BR-042): the four styles with names, descriptions and sample calls; National Championship
// Broadcast (national_tv) is the default; the chosen style's voices are shown. The catalog comes from
// GET /api/announcers (the server's styles.ts), never from constants here. When the announcers are picked instead
// (RB-114), the style no longer chooses the voices, so they are not shown.

import { useId } from "react";
import type { AnnouncerStyle, AnnouncerStyleId } from "../api/types.ts";

export interface StylePickerProps {
  styles: readonly AnnouncerStyle[];
  value: AnnouncerStyleId;
  onChange: (id: AnnouncerStyleId) => void;
  /** Show the style's own voices (false while picked announcers voice the game). Default true. */
  showVoices?: boolean;
}

export function StylePicker({ styles, value, onChange, showVoices = true }: StylePickerProps) {
  const name = useId();
  const chosen = styles.find((s) => s.id === value);
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 font-semibold">Announcer style</legend>
      {styles.map((style) => {
        const id = `${name}-${style.id}`;
        return (
          <label
            key={style.id}
            htmlFor={id}
            className="flex cursor-pointer gap-3 rounded-lg border border-slate-200 p-3 has-[:checked]:border-amber-500 has-[:checked]:bg-amber-50"
          >
            <input
              id={id}
              type="radio"
              name={name}
              value={style.id}
              checked={style.id === value}
              onChange={() => onChange(style.id)}
              aria-labelledby={`${id}-name`}
              aria-describedby={`${id}-desc ${id}-sample`}
              className="mt-1"
            />
            <span className="flex flex-col gap-1">
              <span id={`${id}-name`} className="font-medium">
                {style.name}
              </span>
              <span id={`${id}-desc`} className="text-sm text-slate-600">
                {style.description}
              </span>
              <q id={`${id}-sample`} className="text-sm italic text-slate-700">
                {style.sampleCall}
              </q>
            </span>
          </label>
        );
      })}
      {chosen && showVoices ? (
        <p aria-label="Booth voices" className="text-sm text-slate-700">
          Play-by-play voice: <strong>{chosen.pbpVoice}</strong> · Color voice: <strong>{chosen.colorVoice}</strong>
        </p>
      ) : null}
    </fieldset>
  );
}
