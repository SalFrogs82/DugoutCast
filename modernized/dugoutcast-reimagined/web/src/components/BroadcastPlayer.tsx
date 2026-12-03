// The broadcast player (CAP-08): film + commentary in sync (RB-101), the whole film on the scrubber (RB-102),
// scorebug from the game state with a toggle (RB-104), jump to a play keeping play/pause (RB-105), Web Audio mixer
// (RB-106), caption banner with a toggle and ON AIR while playing (RB-110), signed-URL refresh (RB-113).
//
// PENDING: REIMAGINED_ARCHITECTURE.md requires a one-day iOS Safari prototype of two-element sync and the Web Audio
// mixer before the player is built (critique H5). The props are the contract the Game page feeds; the building
// blocks (captions.ts, scorebug.ts, seek.ts, time.ts, Scorebug, CaptionBanner, PlayList, VolumeMixer) are ready.
//
// Build notes for the implementation:
// - <video crossOrigin="anonymous" playsInline preload="metadata"> for the playback copy and <audio
//   crossOrigin="anonymous"> for the commentary track; src from createMediaUrlManager (RB-113), never another game's.
// - Scrubber: <input type="range" min=0 max={durationSec}> labelled "Seek", aria-valuetext "m:ss of h:mm:ss".
// - Controls are keyboard-operable buttons: Play/Pause, Captions (aria-pressed, on by default), Scorebug
//   (aria-pressed, on by default), speed.

import type { BoothTalent, CommentaryLine, Game, Play } from "../api/types.ts";

export interface BroadcastPlayerProps {
  game: Game;
  plays: readonly Play[];
  lines: readonly CommentaryLine[];
  talent: readonly BoothTalent[];
}

export const PLAYER_PENDING_RULES = ["RB-101", "RB-102", "RB-104", "RB-105", "RB-106", "RB-110", "RB-113"] as const;

export function BroadcastPlayer({ game }: BroadcastPlayerProps) {
  return (
    <section
      aria-label="Broadcast player"
      data-game-id={game.id}
      data-pending={PLAYER_PENDING_RULES.join(" ")}
      className="flex aspect-video w-full items-center justify-center rounded-lg bg-slate-900 p-6 text-center text-slate-300"
    >
      <p>The broadcast player is not built yet.</p>
    </section>
  );
}
