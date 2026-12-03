// CAP-02 / RB-031: optional line score (runs per half-inning) used as a scoring anchor. Blank = unknown (null).

import type { LineScore } from "../api/types.ts";

export interface LineScoreEditorProps {
  innings: number;
  awayTeam: string;
  homeTeam: string;
  value: LineScore | undefined;
  onChange: (value: LineScore | undefined) => void;
}

function cell(row: Array<number | null> | undefined, i: number): string {
  const v = row?.[i];
  return v === null || v === undefined ? "" : String(v);
}

function setCell(row: Array<number | null> | undefined, i: number, innings: number, raw: string): Array<number | null> {
  const next = Array.from({ length: innings }, (_, j) => row?.[j] ?? null);
  const n = raw.trim() === "" ? null : Number.parseInt(raw, 10);
  next[i] = n === null || Number.isNaN(n) || n < 0 ? null : n;
  return next;
}

function isEmpty(ls: LineScore): boolean {
  return [...(ls.away ?? []), ...(ls.home ?? [])].every((v) => v === null);
}

export function LineScoreEditor({ innings, awayTeam, homeTeam, value, onChange }: LineScoreEditorProps) {
  const cols = Array.from({ length: innings }, (_, i) => i);
  const change = (side: "away" | "home", i: number, raw: string) => {
    const next: LineScore = { away: value?.away, home: value?.home, [side]: setCell(value?.[side], i, innings, raw) };
    onChange(isEmpty(next) ? undefined : next);
  };
  return (
    <table className="text-sm">
      <caption className="text-left font-semibold">Line score (optional)</caption>
      <thead>
        <tr>
          <th scope="col">Team</th>
          {cols.map((i) => (
            <th key={i} scope="col">
              {i + 1}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {(["away", "home"] as const).map((side) => (
          <tr key={side}>
            <th scope="row" className="pr-2 text-left">
              {side === "away" ? awayTeam || "Away" : homeTeam || "Home"}
            </th>
            {cols.map((i) => (
              <td key={i}>
                <input
                  aria-label={`${side === "away" ? "Away" : "Home"} runs, inning ${i + 1}`}
                  inputMode="numeric"
                  maxLength={2}
                  value={cell(value?.[side], i)}
                  onChange={(e) => change(side, i, e.currentTarget.value)}
                  className="w-8 rounded border px-1 text-center"
                />
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
