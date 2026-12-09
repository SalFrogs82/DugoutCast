// RB-106: separate commentary and field-audio volume, plus a mute that silences both. Presentational only: the
// levels drive the Web Audio gain nodes in player/mixer.ts, never HTMLMediaElement.volume.

import { useId } from "react";
import type { MixerLevels } from "../player/mixer.ts";

export interface VolumeMixerProps {
  levels: MixerLevels;
  onChange: (levels: MixerLevels) => void;
}

export function VolumeMixer({ levels, onChange }: VolumeMixerProps) {
  const id = useId();
  return (
    <div role="group" aria-label="Volume" className="flex flex-wrap items-center gap-4 text-sm">
      <button
        type="button"
        aria-pressed={levels.muted}
        onClick={() => onChange({ ...levels, muted: !levels.muted })}
        className="rounded border border-slate-300 px-2 py-1"
      >
        {levels.muted ? "Unmute" : "Mute"}
      </button>
      <label htmlFor={`${id}-c`} className="flex items-center gap-2">
        Commentary
        <input
          id={`${id}-c`}
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={levels.commentary}
          onChange={(e) => onChange({ ...levels, commentary: Number(e.currentTarget.value) })}
        />
      </label>
      <label htmlFor={`${id}-f`} className="flex items-center gap-2">
        Field audio
        <input
          id={`${id}-f`}
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={levels.field}
          onChange={(e) => onChange({ ...levels, field: Number(e.currentTarget.value) })}
        />
      </label>
    </div>
  );
}
