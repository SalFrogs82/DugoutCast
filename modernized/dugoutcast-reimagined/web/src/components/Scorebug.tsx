// RB-104: both team names and scores, ▲/▼ and inning number, the count as balls-strikes, outs as up to two
// filled dots, and the three bases with occupied ones highlighted. Driven only by the engine's GameState.

import type { GameState } from "../api/types.ts";
import { ordinal } from "../player/scorebug.ts";

export interface ScorebugProps {
  state: GameState;
  homeTeam: string;
  awayTeam: string;
}

const BASES = [
  // Diamond on a 40x40 box: second at top, first right, third left.
  { key: "first", label: "First base", x: 28, y: 20 },
  { key: "second", label: "Second base", x: 20, y: 12 },
  { key: "third", label: "Third base", x: 12, y: 20 },
] as const;

export function Scorebug({ state, homeTeam, awayTeam }: ScorebugProps) {
  const halfWord = state.half === "top" ? "Top" : "Bottom";
  const arrow = state.half === "top" ? "▲" : "▼";
  const outs = Math.max(0, Math.min(2, state.outs));
  return (
    <div
      role="group"
      aria-label="Scorebug"
      className="inline-flex items-stretch gap-3 rounded-lg bg-slate-900/85 px-3 py-2 font-mono text-sm text-white shadow-lg"
    >
      <dl className="grid grid-cols-[auto_auto] gap-x-3 leading-tight">
        <dt className="truncate font-sans font-semibold">{awayTeam}</dt>
        <dd aria-label={`${awayTeam} score`} className="text-right tabular-nums">
          {state.score.away}
        </dd>
        <dt className="truncate font-sans font-semibold">{homeTeam}</dt>
        <dd aria-label={`${homeTeam} score`} className="text-right tabular-nums">
          {state.score.home}
        </dd>
      </dl>

      <div className="flex flex-col items-center justify-center" aria-label={`${halfWord} of the ${ordinal(state.inning)}`}>
        <span aria-hidden="true">
          {arrow} {state.inning}
        </span>
      </div>

      <svg viewBox="0 0 40 32" width="44" height="34" role="img" aria-label="Bases">
        {BASES.map((b) => {
          const occupied = state.bases[b.key] !== null;
          return (
            <rect
              key={b.key}
              data-base={b.key}
              data-occupied={occupied ? "true" : "false"}
              aria-label={`${b.label}: ${occupied ? "runner" : "empty"}`}
              role="img"
              x={b.x - 5}
              y={b.y - 5}
              width="10"
              height="10"
              transform={`rotate(45 ${b.x} ${b.y})`}
              className={occupied ? "fill-amber-400" : "fill-slate-600"}
            />
          );
        })}
      </svg>

      <div className="flex flex-col items-center justify-center gap-1">
        <span aria-label="Count" className="tabular-nums">
          {state.balls}-{state.strikes}
        </span>
        <span role="img" aria-label={`${outs} ${outs === 1 ? "out" : "outs"}`} className="flex gap-1">
          {[0, 1].map((i) => (
            <span
              key={i}
              data-testid="out-dot"
              data-filled={i < outs ? "true" : "false"}
              className={`inline-block size-2 rounded-full ${i < outs ? "bg-amber-400" : "bg-slate-600"}`}
            />
          ))}
        </span>
      </div>
    </div>
  );
}
