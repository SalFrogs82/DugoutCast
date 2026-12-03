// CAP-02: roster (jersey -> name) the booth may use. Names reach the model only as data (RB-013) and commentary
// names players only through slots filled from this roster (RB-044).

import { useId } from "react";
import { SETUP_LIMITS, type RosterEntry } from "../api/types.ts";

export interface RosterEditorProps {
  label: string;
  value: readonly RosterEntry[];
  onChange: (roster: RosterEntry[]) => void;
  /** Field errors from a 422, keyed "<index>.jersey" / "<index>.name". */
  errors?: Readonly<Record<string, string>>;
}

export function RosterEditor({ label, value, onChange, errors = {} }: RosterEditorProps) {
  const id = useId();
  const update = (i: number, patch: Partial<RosterEntry>) =>
    onChange(value.map((row, j) => (j === i ? { ...row, ...patch } : row)));
  const remove = (i: number) => onChange(value.filter((_, j) => j !== i));
  const add = () => onChange([...value, { jersey: "", name: "" }]);
  const full = value.length >= SETUP_LIMITS.rosterMaxItems;

  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="font-semibold">{label}</legend>
      {value.map((row, i) => {
        const jerseyBad = row.jersey !== "" && !SETUP_LIMITS.jerseyPattern.test(row.jersey);
        return (
          <div key={i} className="flex items-start gap-2">
            <label className="flex flex-col text-xs">
              #
              <input
                aria-label={`${label} player ${i + 1} jersey`}
                inputMode="numeric"
                maxLength={2}
                value={row.jersey}
                aria-invalid={jerseyBad || Boolean(errors[`${i}.jersey`])}
                onChange={(e) => update(i, { jersey: e.currentTarget.value.trim() })}
                className="w-12 rounded border px-2 py-1"
              />
            </label>
            <label className="flex grow flex-col text-xs">
              Name
              <input
                aria-label={`${label} player ${i + 1} name`}
                maxLength={SETUP_LIMITS.playerNameMaxLength}
                value={row.name}
                onChange={(e) => update(i, { name: e.currentTarget.value })}
                className="rounded border px-2 py-1"
              />
            </label>
            <label className="flex flex-col text-xs">
              Pos
              <input
                aria-label={`${label} player ${i + 1} position`}
                maxLength={SETUP_LIMITS.positionMaxLength}
                value={row.position ?? ""}
                onChange={(e) => update(i, { position: e.currentTarget.value || undefined })}
                className="w-14 rounded border px-2 py-1"
              />
            </label>
            <button
              type="button"
              onClick={() => remove(i)}
              aria-label={`Remove ${label} player ${i + 1}`}
              className="mt-4 px-2"
            >
              ×
            </button>
            {errors[`${i}.jersey`] || errors[`${i}.name`] ? (
              <span id={`${id}-${i}-err`} className="text-xs text-red-700">
                {errors[`${i}.jersey`] ?? errors[`${i}.name`]}
              </span>
            ) : null}
          </div>
        );
      })}
      <button type="button" onClick={add} disabled={full} className="self-start text-sm underline">
        Add player
      </button>
    </fieldset>
  );
}
