// RB-107: each processing stage with its live progress (fed by the SSE stream through the game query).

import type { StageProgress as StageProgressItem } from "../api/types.ts";
import { PIPELINE_STAGES, stageLabel } from "../domain/game.ts";

export interface StageProgressProps {
  progress: readonly StageProgressItem[];
}

export function StageProgress({ progress }: StageProgressProps) {
  const byStage = new Map(progress.map((p) => [p.stage, p]));
  const known = new Set<string>(PIPELINE_STAGES.map((s) => s.stage));
  const extra = progress.filter((p) => !known.has(p.stage)).map((p) => p.stage);
  const stages = [...PIPELINE_STAGES.map((s) => s.stage), ...extra];
  return (
    <ol aria-label="Processing" className="flex flex-col gap-3">
      {stages.map((stage) => {
        const p = byStage.get(stage);
        const label = stageLabel(stage);
        return (
          <li key={stage} data-stage={stage} className="flex flex-col gap-1">
            <span className="flex justify-between text-sm">
              <span>{label}</span>
              <span className="tabular-nums text-slate-500">{p && p.total > 0 ? `${p.done} of ${p.total}` : "waiting"}</span>
            </span>
            <progress aria-label={label} max={p && p.total > 0 ? p.total : 1} value={p ? p.done : 0} className="h-2 w-full" />
            {p?.message ? <span className="text-xs text-slate-500">{p.message}</span> : null}
          </li>
        );
      })}
    </ol>
  );
}
