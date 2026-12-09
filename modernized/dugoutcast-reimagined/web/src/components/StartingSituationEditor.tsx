// RB-115: the game situation at the film's first pitch, for a film that starts mid-game. Unticked = the film starts at
// the top of the 1st and nothing is sent (the server scores from there, RB-032).

import { useState } from "react";
import { SETUP_LIMITS, type Half, type StartingSituation } from "../api/types.ts";

export interface StartingSituationEditorProps {
  awayTeam: string;
  homeTeam: string;
  value: StartingSituation | undefined;
  onChange: (value: StartingSituation | undefined) => void;
}

const START: StartingSituation = { inning: 1, half: "top", outs: 0, score: { away: 0, home: 0 } };
const BASES = ["first", "second", "third"] as const;

/** A whole-number box that keeps what is typed while editing (so it can be cleared and retyped) and reports clamped numbers. */
function WholeNumber({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (n: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <label className="flex flex-col gap-1">
      {label}
      <input
        type="number"
        min={min}
        max={max}
        value={draft ?? String(value)}
        onChange={(e) => {
          const raw = e.currentTarget.value;
          setDraft(raw);
          const n = Number.parseInt(raw, 10);
          if (!Number.isNaN(n)) onChange(Math.min(max, Math.max(min, n)));
        }}
        onBlur={() => setDraft(null)}
        className="w-24 rounded border px-3 py-2"
      />
    </label>
  );
}

export function StartingSituationEditor({ awayTeam, homeTeam, value, onChange }: StartingSituationEditorProps) {
  const set = (patch: Partial<StartingSituation>) => onChange({ ...(value ?? START), ...patch });
  const setRunner = (base: (typeof BASES)[number], on: boolean) => {
    const runners = { first: false, second: false, third: false, ...value?.runners, [base]: on };
    const next: StartingSituation = { ...(value ?? START), runners };
    if (!runners.first && !runners.second && !runners.third) delete next.runners;
    onChange(next);
  };
  const awayLabel = `${awayTeam.trim() || "Away"} score`;
  const homeLabel = `${homeTeam.trim() || "Home"} score`;

  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="font-semibold">Game situation at the film's first pitch</legend>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={Boolean(value)} onChange={(e) => onChange(e.currentTarget.checked ? START : undefined)} />
        The film starts mid-game
      </label>
      <p className="text-sm text-slate-600">
        Tick this when the film doesn't begin at the game's first pitch, so the innings, the score and who is batting
        come out right.
      </p>
      {value ? (
        <div className="grid gap-3 sm:grid-cols-3">
          <WholeNumber label="Inning" value={value.inning} min={1} max={SETUP_LIMITS.startingInningMax} onChange={(inning) => set({ inning })} />
          <label className="flex flex-col gap-1">
            Half
            <select value={value.half} onChange={(e) => set({ half: e.currentTarget.value as Half })} className="rounded border px-3 py-2">
              <option value="top">Top ({awayTeam.trim() || "away team"} batting)</option>
              <option value="bottom">Bottom ({homeTeam.trim() || "home team"} batting)</option>
            </select>
          </label>
          <label className="flex flex-col gap-1">
            Outs
            <select value={String(value.outs)} onChange={(e) => set({ outs: Number(e.currentTarget.value) })} className="w-24 rounded border px-3 py-2">
              <option value="0">0</option>
              <option value="1">1</option>
              <option value="2">2</option>
            </select>
          </label>
          <WholeNumber label={awayLabel} value={value.score.away} min={0} max={SETUP_LIMITS.scoreMax} onChange={(away) => set({ score: { ...value.score, away } })} />
          <WholeNumber label={homeLabel} value={value.score.home} min={0} max={SETUP_LIMITS.scoreMax} onChange={(home) => set({ score: { ...value.score, home } })} />
          <fieldset className="flex flex-col gap-1">
            <legend>Runners on base</legend>
            {BASES.map((base) => (
              <label key={base} className="flex items-center gap-2">
                <input type="checkbox" checked={Boolean(value.runners?.[base])} onChange={(e) => setRunner(base, e.currentTarget.checked)} />
                Runner on {base}
              </label>
            ))}
          </fieldset>
        </div>
      ) : null}
    </fieldset>
  );
}
