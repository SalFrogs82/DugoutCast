// The four announcer styles and the booth talent, migrated from the legacy persona catalog
// (REIMAGINED_ARCHITECTURE.md "Data migration"). Names, voices, tempo and energy are kept; sample calls
// are rewritten with slots; the homer style roots for the setup's `ourSide` team and no longer carries a
// demo team's name; the analytical style is rewritten around what film shows (no speeds, spin rates or
// angles, critique M1).

import type { AnnouncerStyleId, Speaker } from "./types.ts";

/** Gemini prebuilt voices the legacy app offered (BR-042). */
export const VOICES = ["Puck", "Charon", "Kore", "Fenrir", "Zephyr"] as const;
export type VoiceName = (typeof VOICES)[number];

export interface BoothTalent {
  role: Speaker;
  displayName: string;
  roleLabel: string;
}

export const BOOTH_TALENT: Record<Speaker, BoothTalent> = {
  play_by_play: { role: "play_by_play", displayName: "Dan Miller", roleLabel: "Play-by-Play" },
  color: { role: "color", displayName: "Jessica Vance", roleLabel: "Color Analyst" },
};

export interface AnnouncerStyle {
  id: AnnouncerStyleId;
  name: string;
  badge: string;
  description: string;
  sampleCall: string;
  pbpVoice: VoiceName;
  colorVoice: VoiceName;
  /** Speaking-rate multiplier applied to the base words-per-second rates (RB-041). */
  tempo: number;
  /** Energy multiplier: how far the booth rises on big moments. */
  energy: number;
  /** How the booth should sound, written for the script model. */
  guidance: string;
  /** True for the style that openly roots for the setup's `ourSide` team (RB-043). */
  rootsForOurSide: boolean;
}

export const DEFAULT_STYLE_ID: AnnouncerStyleId = "national_tv";

export const STYLES: Record<AnnouncerStyleId, AnnouncerStyle> = {
  national_tv: {
    id: "national_tv",
    name: "National Championship Broadcast",
    badge: "National TV Gold Standard",
    description:
      "Crisp, dramatic play-by-play with soaring vocal crescendos on big plays and deep technical collegiate softball jargon.",
    sampleCall:
      "{pitcher} rocks into the windmill... fired in! Driven hard up the middle! Bobbled at short, the flip to second... not in time! Safe!",
    pbpVoice: "Puck",
    colorVoice: "Kore",
    tempo: 1.1,
    energy: 1.2,
    guidance:
      "Measured and authoritative between pitches; build steadily with the count and let the voice soar only on hits, runs and the final out of an inning.",
    rootsForOurSide: false,
  },
  homer_dugout: {
    id: "homer_dugout",
    name: "Hometown Booster",
    badge: "Passionate Dugout Homer",
    description:
      "Energetic, fan-favourite broadcast with open loyalty to our team, high excitement, rallying cheers and loud celebrations.",
    sampleCall: "Here comes {batter}! Put a charge in this one! Through the infield! Dig, dig, dig... she is safe!",
    pbpVoice: "Fenrir",
    colorVoice: "Zephyr",
    tempo: 1.25,
    energy: 1.5,
    guidance:
      "Loud and partisan: celebrate every good thing our team does, groan at the bad breaks, stay good-natured about the opponent and never mock a child.",
    rootsForOurSide: true,
  },
  analytical_coach: {
    id: "analytical_coach",
    name: "Pitching Lab & Analytical Breakdown",
    badge: "Coach & Mechanics Specialist",
    description:
      "Calm, calculated breakdown of what the film shows: pitch location and sequencing, count leverage, defensive positioning and base-running reads.",
    sampleCall:
      "Watch {pitcher} work the outer edge at {count}. The shortstop shaded up the middle before the pitch, and that positioning took the hit away.",
    pbpVoice: "Charon",
    colorVoice: "Kore",
    tempo: 0.95,
    energy: 0.9,
    guidance:
      "Even and instructive. Explain why a play worked from what is visible on film. Never quote speeds, spin rates, angles, distances or any other measurement: the film cannot show them.",
    rootsForOurSide: false,
  },
  retro_radio: {
    id: "retro_radio",
    name: "1980s Ballpark AM Radio Legend",
    badge: "Classic Storyteller Cadence",
    description:
      "Warm, descriptive, rhythmic radio phrasing that paints a vivid picture of the sun, dirt, grip and umpire presence.",
    sampleCall:
      "Dirt kicking up around the rubber as {pitcher} looks in for the sign. Here's the windup, the delivery... swung on, a bounding ball toward second!",
    pbpVoice: "Puck",
    colorVoice: "Zephyr",
    tempo: 1.05,
    energy: 1.1,
    guidance:
      "Paint the picture for a listener who cannot see the field: describe the setting between pitches and keep an easy, rhythmic cadence.",
    rootsForOurSide: false,
  },
};

export function styleById(id: AnnouncerStyleId): AnnouncerStyle {
  return STYLES[id];
}

export function voiceFor(style: AnnouncerStyle, speaker: Speaker): VoiceName {
  return speaker === "play_by_play" ? style.pbpVoice : style.colorVoice;
}

/** Base speaking rates in words per second at tempo 1.0 (architecture "Defaults"). */
export const BASE_WORDS_PER_SEC: Record<Speaker, number> = { play_by_play: 2.8, color: 2.5 };
