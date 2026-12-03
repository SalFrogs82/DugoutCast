// De-duplication of plays seen by two overlapping windows (RB-015) and low-confidence flagging (RB-016).
// The surviving play keeps its own stable key (window index, event index), so re-scoring the same
// observations yields the same keys and therefore the same play ids (RB-063).

import type { PitchResult, PlayFlag, PlayKind, Outcome } from "./types.ts";

export interface MergeCandidate {
  windowIdx: number;
  eventIdx: number;
  tStartSec: number;
  kind: PlayKind;
  pitchResult: PitchResult | null;
  outcome: Outcome | null;
  confidence: number;
  flags: PlayFlag[];
}

export interface MergeOptions {
  /** Same kind and result within this many seconds (inclusive) from different windows are one play. */
  toleranceSec?: number;
  /** Plays below this confidence are kept and flagged `low_confidence`. */
  lowConfidence?: number;
}

export const DEFAULT_MERGE_TOLERANCE_SEC = 3.0;
export const LOW_CONFIDENCE = 0.5;

function resultKey(c: MergeCandidate): string {
  if (c.kind === "pitch") return `pitch:${c.pitchResult ?? ""}:${c.outcome ?? ""}`;
  if (c.kind === "ball_in_play" || c.kind === "baserunning") return `${c.kind}:${c.outcome ?? ""}`;
  return c.kind;
}

export function mergeWindowPlays<T extends MergeCandidate>(candidates: readonly T[], options: MergeOptions = {}): T[] {
  const tol = options.toleranceSec ?? DEFAULT_MERGE_TOLERANCE_SEC;
  const low = options.lowConfidence ?? LOW_CONFIDENCE;
  const sorted = [...candidates].sort(
    (a, b) => a.tStartSec - b.tStartSec || a.windowIdx - b.windowIdx || a.eventIdx - b.eventIdx,
  );
  const kept: { play: T; windows: Set<number> }[] = [];
  const eps = 1e-9;

  for (const e of sorted) {
    const key = resultKey(e);
    let best = -1;
    let bestDt = Infinity;
    for (let k = kept.length - 1; k >= 0; k--) {
      const kc = kept[k]!;
      const dt = Math.abs(e.tStartSec - kc.play.tStartSec);
      if (e.tStartSec - kc.play.tStartSec > 2 * tol) break;
      if (dt > tol + eps) continue;
      if (kc.windows.has(e.windowIdx)) continue; // one window never reports the same play twice
      if (resultKey(kc.play) !== key) continue;
      if (dt < bestDt) {
        best = k;
        bestDt = dt;
      }
    }
    if (best === -1) {
      kept.push({ play: e, windows: new Set([e.windowIdx]) });
      continue;
    }
    const current = kept[best]!;
    const winner =
      e.confidence > current.play.confidence ||
      (e.confidence === current.play.confidence && e.windowIdx < current.play.windowIdx)
        ? e
        : current.play;
    current.windows.add(e.windowIdx);
    current.play = winner;
  }

  return kept
    .map(({ play }) => {
      const flags = new Set<PlayFlag>(play.flags);
      if (play.confidence < low) flags.add("low_confidence");
      return { ...play, flags: [...flags] };
    })
    .sort((a, b) => a.tStartSec - b.tStartSec || a.windowIdx - b.windowIdx || a.eventIdx - b.eventIdx);
}
