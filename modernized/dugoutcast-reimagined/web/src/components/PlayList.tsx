// RB-105: pick a play to jump 3 s before it. RB-108 (P1): flagged plays show a marker with a short explanation.

import type { Play, PlayFlag } from "../api/types.ts";
import { seekToPlay } from "../player/seek.ts";
import { formatTime } from "../player/time.ts";

export const FLAG_EXPLANATIONS: Readonly<Record<string, string>> = {
  low_confidence: "Unsure: the film was hard to read here",
  inconsistent: "Runner moves didn't add up",
  scorebug_mismatch: "Differs from the on-screen scoreboard",
  line_score_mismatch: "Differs from your line score",
  after_game_end: "After the game ended",
};

export function explainFlag(flag: PlayFlag): string {
  return FLAG_EXPLANATIONS[flag] ?? flag.replaceAll("_", " ");
}

export interface PlayListProps {
  plays: readonly Play[];
  /** Called with the seek target (play start minus the lead-in, never below 0). */
  onJump: (seconds: number, play: Play) => void;
  currentPlayId?: string | null;
}

export function PlayList({ plays, onJump, currentPlayId }: PlayListProps) {
  if (plays.length === 0) return <p className="text-sm text-slate-500">No plays yet.</p>;
  return (
    <ol aria-label="Plays" className="divide-y divide-slate-200">
      {plays.map((play) => (
        <li key={play.id} data-play-id={play.id} className="py-1">
          <button
            type="button"
            onClick={() => onJump(seekToPlay(play.tStartSec), play)}
            aria-current={play.id === currentPlayId ? "true" : undefined}
            className="flex w-full items-baseline gap-3 rounded px-2 py-1 text-left hover:bg-slate-100 focus-visible:outline-2"
          >
            <time className="shrink-0 font-mono text-xs tabular-nums text-slate-500">{formatTime(play.tStartSec)}</time>{" "}
            <span className="text-sm">{play.description}</span>
          </button>
          {play.flags.length > 0 ? (
            <ul className="ml-14 flex flex-wrap gap-2" aria-label="Flags">
              {play.flags.map((flag) => (
                <li key={flag} data-flag={flag} className="text-xs text-amber-700">
                  <span aria-hidden="true">⚑ </span>
                  {explainFlag(flag)}
                </li>
              ))}
            </ul>
          ) : null}
        </li>
      ))}
    </ol>
  );
}
