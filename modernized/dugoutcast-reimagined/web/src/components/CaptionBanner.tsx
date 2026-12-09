// RB-110 (keeps BR-096, fixes BR-045): "<lead name> · Play-by-Play" / "<color name> · Color Analyst", captions can
// be turned off, and the ON AIR badge shows only while playing. Names come from the booth talent, never from the
// voice id or the style title.

import type { Booth, BoothRole, BoothTalent, CommentaryLine } from "../api/types.ts";

export const ROLE_LABEL: Readonly<Record<BoothRole, string>> = {
  play_by_play: "Play-by-Play",
  color: "Color Analyst",
};

/** The game's own booth (RB-056: the picked announcers' names) as the talent list the player shows. */
export function talentOf(booth: Booth): BoothTalent[] {
  return [
    { role: "play_by_play", displayName: booth.play_by_play.displayName },
    { role: "color", displayName: booth.color.displayName },
  ];
}

export function speakerLabel(speaker: BoothRole, talent: readonly BoothTalent[]): string {
  const name = talent.find((t) => t.role === speaker)?.displayName;
  return name ? `${name} · ${ROLE_LABEL[speaker]}` : ROLE_LABEL[speaker];
}

export interface CaptionBannerProps {
  line: Pick<CommentaryLine, "speaker" | "text"> | null;
  talent: readonly BoothTalent[];
  playing: boolean;
  captionsOn: boolean;
}

export function CaptionBanner({ line, talent, playing, captionsOn }: CaptionBannerProps) {
  return (
    <div className="pointer-events-none flex flex-col gap-2">
      {playing ? (
        <span className="self-start rounded bg-red-600 px-2 py-0.5 text-xs font-bold tracking-wider text-white">
          ON AIR
        </span>
      ) : null}
      {captionsOn && line ? (
        // Captions are a visual track of audio that is already playing: not announced again (aria-live off).
        <figure aria-label="Caption" aria-live="off" className="rounded-md bg-slate-950/80 px-3 py-2 text-white">
          <figcaption className="text-xs font-semibold uppercase tracking-wide text-amber-300">
            {speakerLabel(line.speaker, talent)}
          </figcaption>
          <blockquote className="text-base leading-snug">{line.text}</blockquote>
        </figure>
      ) : null}
    </div>
  );
}
