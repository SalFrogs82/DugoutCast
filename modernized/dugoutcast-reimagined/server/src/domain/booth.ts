// Who is in a game's booth (RB-056). The setup may pick two announcers, each a named persona with its own voice on
// ElevenLabs; then their names are what the script, the captions and the player show, and their voices read every
// line of their seat all game (RB-050). Without a pick, the booth is the default talent (Dan Miller, Jessica Vance)
// in the style's Gemini voices. Names and descriptions are product content and live here; the ElevenLabs voice IDs
// are configuration (ELEVENLABS_VOICES_JSON), like model IDs. The names are invented personas, not real people.

import { BOOTH_TALENT, styleById, voiceFor } from "./styles.ts";
import type { AnnouncerId, GameSetup, Speaker } from "./types.ts";

export interface Announcer {
  id: AnnouncerId;
  displayName: string;
  /** What the voice sounds like, for the picker. */
  description: string;
  /** The seat the voice was designed for; the picker suggests it, but either seat is allowed. */
  suggestedRole: Speaker;
}

export const ANNOUNCERS: Record<AnnouncerId, Announcer> = {
  ray_donnelly: {
    id: "ray_donnelly",
    displayName: "Ray Donnelly",
    description: "Classic American softball TV play-by-play voice.",
    suggestedRole: "play_by_play",
  },
  gary_lindell: {
    id: "gary_lindell",
    displayName: "Gary Lindell",
    description: "A second classic softball TV play-by-play voice, a little different in tone.",
    suggestedRole: "play_by_play",
  },
  kelsey_ward: {
    id: "kelsey_ward",
    displayName: "Kelsey Ward",
    description: "Energetic, upbeat softball TV broadcaster.",
    suggestedRole: "color",
  },
  erin_matthews: {
    id: "erin_matthews",
    displayName: "Erin Matthews",
    description: "Excited, conversational broadcaster with a College World Series feel.",
    suggestedRole: "color",
  },
  walt_hensley: {
    id: "walt_hensley",
    displayName: "Walt Hensley",
    description: "Deep, raspy, gravelly hall-of-fame old-timer.",
    suggestedRole: "play_by_play",
  },
  hank_purcell: {
    id: "hank_purcell",
    displayName: "Hank Purcell",
    description: "Deep, drawn-out old-timer with an easy, conversational pace.",
    suggestedRole: "color",
  },
};

/** The pair the setup screen starts with when both are available. */
export const DEFAULT_PICK: Record<Speaker, AnnouncerId> = { play_by_play: "ray_donnelly", color: "erin_matthews" };

export type SeatVoice = { provider: "gemini"; name: string } | { provider: "elevenlabs"; announcer: AnnouncerId };

export interface BoothSeat {
  role: Speaker;
  displayName: string;
  roleLabel: string;
  voice: SeatVoice;
}

export type Booth = Record<Speaker, BoothSeat>;

/** The booth a game's setup describes: the picked announcers, or the default talent in the style's voices. */
export function boothFor(setup: Pick<GameSetup, "announcerStyle" | "voices">): Booth {
  const style = styleById(setup.announcerStyle);
  const seat = (role: Speaker): BoothSeat => {
    const pick = setup.voices?.[role];
    if (pick) return { role, displayName: ANNOUNCERS[pick].displayName, roleLabel: BOOTH_TALENT[role].roleLabel, voice: { provider: "elevenlabs", announcer: pick } };
    return { role, displayName: BOOTH_TALENT[role].displayName, roleLabel: BOOTH_TALENT[role].roleLabel, voice: { provider: "gemini", name: voiceFor(style, role) } };
  };
  return { play_by_play: seat("play_by_play"), color: seat("color") };
}

/** The announcers whose voices are configured, in catalog order. */
export function availableAnnouncers(configured: ReadonlySet<string>): Announcer[] {
  return Object.values(ANNOUNCERS).filter((a) => configured.has(a.id));
}

/** The pair to preselect: DEFAULT_PICK when both are available, else the first available voice suggested for each
 *  seat (two different voices); null when fewer than two voices are available. */
export function defaultPick(available: readonly Announcer[]): Record<Speaker, AnnouncerId> | null {
  if (available.length < 2) return null;
  const ids = new Set(available.map((a) => a.id));
  if (ids.has(DEFAULT_PICK.play_by_play) && ids.has(DEFAULT_PICK.color)) return { ...DEFAULT_PICK };
  const pbp = available.find((a) => a.suggestedRole === "play_by_play") ?? available[0]!;
  const color = available.find((a) => a.id !== pbp.id && a.suggestedRole === "color") ?? available.find((a) => a.id !== pbp.id)!;
  return { play_by_play: pbp.id, color: color.id };
}
