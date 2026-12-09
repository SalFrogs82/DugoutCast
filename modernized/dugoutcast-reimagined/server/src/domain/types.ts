// Domain model (AI_NATIVE_SPEC.md "Domain Model"). Pure TypeScript, no I/O.
// Enumerations are `as const` arrays (erasableSyntaxOnly: no TS enums), so zod schemas and
// the database reuse the same lists.

export const TEAM_SIDES = ["home", "away"] as const;
export type TeamSide = (typeof TEAM_SIDES)[number];

export const HALVES = ["top", "bottom"] as const;
export type Half = (typeof HALVES)[number];

export const GAME_STATUSES = [
  "draft",
  "uploading",
  "queued",
  "ingesting",
  "analyzing",
  "scoring",
  "commentating",
  "assembling",
  "ready",
  "needs_review",
  "failed",
] as const;
export type GameStatus = (typeof GAME_STATUSES)[number];

/** Statuses in which a worker stage owns the game (watched by the watchdog, RB-071). */
export const PROCESSING_STATUSES = [
  "queued",
  "ingesting",
  "analyzing",
  "scoring",
  "commentating",
  "assembling",
] as const satisfies readonly GameStatus[];

/** Statuses after which the progress stream closes (RB-062). */
export const TERMINAL_STATUSES = ["ready", "needs_review", "failed"] as const satisfies readonly GameStatus[];

export const BROADCAST_STATUSES = ["none", "queued", "rendering", "done", "failed"] as const;
export type BroadcastStatus = (typeof BROADCAST_STATUSES)[number];

export const STAGES = ["upload", "ingest", "playback", "analyze", "score", "commentate", "assemble", "render", "delete"] as const;
export type Stage = (typeof STAGES)[number];

export const ANNOUNCER_STYLE_IDS = ["national_tv", "homer_dugout", "analytical_coach", "retro_radio"] as const;
export type AnnouncerStyleId = (typeof ANNOUNCER_STYLE_IDS)[number];

/** Announcers the game setup can put in the booth's two seats (RB-056); see domain/booth.ts. */
export const ANNOUNCER_IDS = ["ray_donnelly", "gary_lindell", "kelsey_ward", "erin_matthews", "walt_hensley", "hank_purcell"] as const;
export type AnnouncerId = (typeof ANNOUNCER_IDS)[number];

export const PLAY_KINDS = ["pitch", "ball_in_play", "baserunning", "substitution", "dead_time", "inning_break"] as const;
export type PlayKind = (typeof PLAY_KINDS)[number];

export const PITCH_RESULTS = [
  "ball",
  "called_strike",
  "swinging_strike",
  "foul",
  "foul_tip",
  "in_play",
  "hit_by_pitch",
] as const;
export type PitchResult = (typeof PITCH_RESULTS)[number];

export const OUTCOMES = [
  "single",
  "double",
  "triple",
  "home_run",
  "groundout",
  "flyout",
  "lineout",
  "popout",
  "strikeout",
  "walk",
  "hbp",
  "error",
  "fielders_choice",
  "sac_bunt",
  "sac_fly",
  "double_play",
  "triple_play",
  "stolen_base",
  "caught_stealing",
  "wild_pitch",
  "passed_ball",
  "pickoff",
  "other",
] as const;
export type Outcome = (typeof OUTCOMES)[number];

export const BASE_NAMES = ["first", "second", "third"] as const;
export type BaseName = (typeof BASE_NAMES)[number];

export const RUNNER_FROM = ["batter", "first", "second", "third"] as const;
export type RunnerFrom = (typeof RUNNER_FROM)[number];
export const RUNNER_TO = ["first", "second", "third", "home", "out"] as const;
export type RunnerTo = (typeof RUNNER_TO)[number];

export interface RunnerMove {
  from: RunnerFrom;
  to: RunnerTo;
}

export const PLAY_FLAGS = [
  "low_confidence",
  "inconsistent",
  "scorebug_mismatch",
  "line_score_mismatch",
  "after_game_end",
] as const;
export type PlayFlag = (typeof PLAY_FLAGS)[number];

export const PLAY_SOURCES = ["model", "user"] as const;
export type PlaySource = (typeof PLAY_SOURCES)[number];

export const SPEAKERS = ["play_by_play", "color"] as const;
export type Speaker = (typeof SPEAKERS)[number];

export const MEDIA_KINDS = [
  "original",
  "playback",
  "analysis_window",
  "line_audio",
  "commentary_track",
  "captions",
  "broadcast_mp4",
  "poster",
] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

/** Media kinds the HTTP API serves (`GET /api/games/{id}/media/{kind}`) and the stored kind behind each. */
export const API_MEDIA_KINDS = {
  playback: "playback",
  commentary_audio: "commentary_track",
  captions_vtt: "captions",
  broadcast_mp4: "broadcast_mp4",
  poster: "poster",
} as const satisfies Record<string, MediaKind>;
export type ApiMediaKind = keyof typeof API_MEDIA_KINDS;

export const WINDOW_STATUSES = ["pending", "running", "done", "failed"] as const;
export type WindowStatus = (typeof WINDOW_STATUSES)[number];

/** Occupant of a base: the runner's jersey when known, "?" otherwise. `null` = empty. */
export interface Bases {
  first: string | null;
  second: string | null;
  third: string | null;
}

export interface Score {
  home: number;
  away: number;
}

/** Derived by the rules engine, never by the model (RB-030). */
export interface GameState {
  inning: number;
  half: Half;
  outs: number;
  balls: number;
  strikes: number;
  bases: Bases;
  score: Score;
  /** Set once the game is over (RB-026). Additive to the spec's GameState schema. */
  final?: boolean;
}

export interface RosterEntry {
  jersey: string;
  name: string;
  position?: string | undefined;
}

export interface LineScore {
  /** Runs per inning in the top halves; null = unknown. */
  away: (number | null)[];
  /** Runs per inning in the bottom halves; null = unknown or not played. */
  home: (number | null)[];
}

/**
 * Where the game stands at the film's first pitch (RB-032): the engine starts here instead of the top of the 1st.
 * Runners are known only as occupied bases.
 */
export interface StartingSituation {
  inning: number;
  half: Half;
  outs: number;
  score: Score;
  runners?: { first: boolean; second: boolean; third: boolean } | undefined;
}

export interface GameSetup {
  title?: string | undefined;
  homeTeam: string;
  awayTeam: string;
  ourSide?: TeamSide | undefined;
  roster: RosterEntry[];
  opponentRoster: RosterEntry[];
  scheduledInnings: number;
  announcerStyle: AnnouncerStyleId;
  /** The announcers picked for the two seats (RB-056). Absent: the style's Gemini voices and the default booth. */
  voices?: { play_by_play: AnnouncerId; color: AnnouncerId } | undefined;
  /** "MM:SS" or "H:MM:SS" of the first pitch; analysis starts there. */
  filmStartsAt?: string | undefined;
  /** The game situation at the film's first pitch, when the film starts mid-game (RB-032). Absent: top of the 1st. */
  startingSituation?: StartingSituation | undefined;
  lineScore?: LineScore | undefined;
  finalScore?: Score | undefined;
  /** International tiebreaker: runner on second from the first extra inning (RB-027). Default on. */
  tiebreakerRunner: boolean;
}

/** One event on the game timeline, detected by the model or entered by the owner. */
export interface Play {
  id: string;
  seq: number;
  /** Stable key (RB-063): window index and the event's index in that window's model output. User plays use window -1. */
  windowIdx: number;
  eventIdx: number;
  tStartSec: number;
  tEndSec: number;
  kind: PlayKind;
  pitchResult: PitchResult | null;
  outcome: Outcome | null;
  batterJersey: string | null;
  fielders: string[];
  runnerMoves: RunnerMove[];
  /** Runs scored on the play as observed; null = derive from runner moves. */
  runs: number | null;
  /** Outs recorded on the play as observed; null = derive from the outcome. */
  outsOnPlay: number | null;
  buntAttempt: boolean;
  description: string;
  confidence: number;
  source: PlaySource;
  flags: PlayFlag[];
  stateBefore?: GameState | undefined;
  stateAfter?: GameState | undefined;
  model?: string | null | undefined;
  promptVersion?: string | null | undefined;
}

/** What an on-screen scoreboard showed at a moment; every field is optional because only visible parts are read. */
export interface ScorebugReading {
  tSec: number;
  inning?: number | null | undefined;
  half?: Half | null | undefined;
  outs?: number | null | undefined;
  balls?: number | null | undefined;
  strikes?: number | null | undefined;
  score?: Score | null | undefined;
}

export interface ReviewItem {
  stage: Stage;
  fromSec: number;
  toSec: number;
  reason: string;
}

export interface CommentaryLine {
  id: string;
  gameId: string;
  /** e.g. "4-top" */
  halfKey: string;
  slotIdx: number;
  playId: string | null;
  speaker: Speaker;
  /** The model's text with slots, as written. */
  template: string;
  /** The text after code filled the slots; what is voiced and captioned. */
  text: string;
  startSec: number;
  endSec: number;
  energy: number;
  generation: number;
  audioDurationSec: number | null;
  attempts: number;
  model: string | null;
  promptVersion: string | null;
}

export interface StageProgress {
  stage: Stage;
  done: number;
  total: number;
  message: string;
  updatedAt: Date;
}

export interface AnalysisWindow {
  gameId: string;
  idx: number;
  startSec: number;
  endSec: number;
  status: WindowStatus;
  attempts: number;
  providerFileId: string | null;
  diagnostics: { discardedOutOfWindow: number; invalidOutputs: number };
  error: string | null;
  /** Validated observation (times relative to the window, as the model wrote them). */
  observed: unknown | null;
}

export function halfKey(inning: number, half: Half): string {
  return `${inning}-${half}`;
}

export function battingSide(half: Half): TeamSide {
  return half === "top" ? "away" : "home";
}

export function fieldingSide(half: Half): TeamSide {
  return half === "top" ? "home" : "away";
}

export function teamName(setup: Pick<GameSetup, "homeTeam" | "awayTeam">, side: TeamSide): string {
  return side === "home" ? setup.homeTeam : setup.awayTeam;
}

/** The roster belongs to `ourSide` (home when unset); `opponentRoster` to the other side. */
export function rosterFor(setup: Pick<GameSetup, "ourSide" | "roster" | "opponentRoster">, side: TeamSide): RosterEntry[] {
  const ours = setup.ourSide ?? "home";
  return side === ours ? setup.roster : setup.opponentRoster;
}
