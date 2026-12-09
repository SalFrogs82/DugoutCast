// Fake, same-shape data for the HTTP contract. No value here comes from the legacy code: team names and the roster
// entry are the spec's own examples, booth names are deliberately NOT the server's defaults (so the tests prove the
// UI reads them from data), and URLs point at reserved .test hosts.

import type {
  AnnouncerStyle,
  BoothTalent,
  CommentaryLine,
  Game,
  GameState,
  Play,
  Session,
} from "../src/api/types.ts";
import { INITIAL_GAME_STATE } from "../src/domain/game.ts";

export const ORIGIN = "http://localhost:3000";
export const STORAGE = "https://storage.example.test";
export const MEDIA = "https://media.example.test";

export const TALENT: BoothTalent[] = [
  { role: "play_by_play", displayName: "Morgan Reyes" },
  { role: "color", displayName: "Taylor Brooks" },
];

export const STYLES: AnnouncerStyle[] = [
  {
    id: "national_tv",
    name: "National Championship Broadcast",
    description: "Crisp, dramatic play-by-play that builds on the big moments.",
    sampleCall: "Here's the pitch... driven up the middle! Diving stop, flip to second, not in time!",
    pbpVoice: "Puck",
    colorVoice: "Kore",
    tempo: 1.1,
    energy: 1.2,
  },
  {
    id: "homer_dugout",
    name: "Hometown Booster",
    description: "Loud, loyal and proud of our team.",
    sampleCall: "Put a charge in this one! Through the infield! Dig, dig, dig!",
    pbpVoice: "Fenrir",
    colorVoice: "Zephyr",
    tempo: 1.25,
    energy: 1.5,
  },
  {
    id: "analytical_coach",
    name: "Pitching Lab",
    description: "Count leverage, pitch location and defensive positioning, from what the film shows.",
    sampleCall: "Two strikes, she goes up the ladder and the batter chases above the hands.",
    pbpVoice: "Charon",
    colorVoice: "Kore",
    tempo: 0.95,
    energy: 0.9,
  },
  {
    id: "retro_radio",
    name: "AM Radio Legend",
    description: "Warm, rhythmic radio storytelling.",
    sampleCall: "Dust kicking up around the circle... the wind-up, the delivery, a bouncer toward second!",
    pbpVoice: "Puck",
    colorVoice: "Zephyr",
    tempo: 1.05,
    energy: 1.1,
  },
];

export const SESSION: Session = {
  user: { id: "user-test-1", email: "parent@example.test" },
  session: { id: "session-test-1", expiresAt: "2099-01-01T00:00:00.000Z" },
};

export function gameState(patch: Partial<GameState> = {}): GameState {
  return {
    ...INITIAL_GAME_STATE,
    bases: { ...INITIAL_GAME_STATE.bases },
    score: { ...INITIAL_GAME_STATE.score },
    ...patch,
  };
}

export function game(patch: Partial<Game> = {}): Game {
  return {
    id: "game-test-1",
    setup: {
      homeTeam: "Eagles",
      awayTeam: "Hawks",
      ourSide: "home",
      roster: [{ jersey: "7", name: "Jordan Lee" }],
      scheduledInnings: 7,
      announcerStyle: "national_tv",
    },
    status: "ready",
    progress: [],
    durationSec: 7200,
    error: null,
    failedStage: null,
    reviewItems: [],
    booth: {
      play_by_play: { displayName: "Morgan Reyes", roleLabel: "Play-by-Play" },
      color: { displayName: "Taylor Brooks", roleLabel: "Color Analyst" },
    },
    broadcast: { status: "none" },
    createdAt: "2026-12-01T18:00:00.000Z",
    ...patch,
  };
}

let playSeq = 0;
export function play(patch: Partial<Play> = {}): Play {
  playSeq += 1;
  const t = patch.tStartSec ?? 0;
  return {
    id: `play-${playSeq}`,
    tStartSec: t,
    tEndSec: t + 0.5,
    kind: "pitch",
    pitchResult: "ball",
    outcome: null,
    batter: null,
    fielders: [],
    description: "Ball, low and away",
    confidence: 0.9,
    source: "model",
    stateBefore: gameState(),
    stateAfter: gameState(),
    flags: [],
    ...patch,
  };
}

let lineSeq = 0;
export function line(patch: Partial<CommentaryLine> = {}): CommentaryLine {
  lineSeq += 1;
  const start = patch.startSec ?? 0;
  return {
    id: `line-${lineSeq}`,
    playId: null,
    speaker: "play_by_play",
    text: `Line ${lineSeq}`,
    startSec: start,
    endSec: start + 2,
    energy: 0.5,
    audioReady: true,
    ...patch,
  };
}

/** A small film-like file; size can be faked without allocating (jsdom). */
export function filmFile(opts: { name?: string; type?: string; bytes?: number; lastModified?: number; fakeSize?: number } = {}): File {
  const file = new File([new Uint8Array(opts.bytes ?? 10)], opts.name ?? "game.mp4", {
    type: opts.type ?? "video/mp4",
    lastModified: opts.lastModified ?? 1_764_000_000_000,
  });
  if (opts.fakeSize !== undefined) Object.defineProperty(file, "size", { value: opts.fakeSize });
  return file;
}
