// The HTTP and SSE contract as the browser sees it.
//
// Mirrors the OpenAPI 3.1 and AsyncAPI 3 fragments in analysis/dugoutcast/AI_NATIVE_SPEC.md ("Interface Contracts").
// The single source of truth is the server's `server/src/api/contract.ts` (zod). Replacing this file with an import
// from that contract is the first implementation task once the npm workspace is wired (REIMAGINED_ARCHITECTURE.md,
// "Packaging"). Until then, keep this file a faithful mirror: no web-only fields, no renamed fields.
//
// Shapes the spec leaves open are marked "ASSUMPTION" and must be confirmed against contract.ts.
// No enums (erasableSyntaxOnly): closed sets are `as const` arrays plus a union type.

// ---------------------------------------------------------------------------------------------------------------
// Setup

export const TEAM_SIDES = ["home", "away"] as const;
export type TeamSide = (typeof TEAM_SIDES)[number];

export interface RosterEntry {
  /** 1-2 digits, as printed on the jersey ("7", "07" and "7" are different jerseys). */
  jersey: string;
  name: string;
  position?: string;
}

export const ANNOUNCER_STYLE_IDS = ["national_tv", "homer_dugout", "analytical_coach", "retro_radio"] as const;
export type AnnouncerStyleId = (typeof ANNOUNCER_STYLE_IDS)[number];
export const DEFAULT_ANNOUNCER_STYLE: AnnouncerStyleId = "national_tv";

/** Announcers the setup can put in the booth's two seats (RB-056); which ones are offered comes from GET /api/announcers. */
export const ANNOUNCER_IDS = ["ray_donnelly", "gary_lindell", "kelsey_ward", "erin_matthews", "walt_hensley", "hank_purcell"] as const;
export type AnnouncerId = (typeof ANNOUNCER_IDS)[number];

/** The announcer in each seat; two different announcers. */
export interface AnnouncerPick {
  play_by_play: AnnouncerId;
  color: AnnouncerId;
}

export interface Score {
  home: number;
  away: number;
}

/** Where the game stands at the film's first pitch when the film starts mid-game (RB-032, RB-115). */
export interface StartingSituation {
  inning: number;
  half: Half;
  /** 0-2. */
  outs: number;
  score: Score;
  /** Occupied bases; absent when nobody is on. */
  runners?: { first: boolean; second: boolean; third: boolean };
}

/** Optional scoring anchor (RB-031). `null` = unknown, or not played. */
export interface LineScore {
  away?: Array<number | null>;
  home?: Array<number | null>;
}

export interface GameSetup {
  title?: string;
  homeTeam: string;
  awayTeam: string;
  ourSide?: TeamSide;
  roster?: RosterEntry[];
  opponentRoster?: RosterEntry[];
  scheduledInnings?: number;
  announcerStyle?: AnnouncerStyleId;
  /** The picked announcers (RB-056); absent: the default booth in the style's voices. */
  voices?: AnnouncerPick;
  /** MM:SS or H:MM:SS where the first pitch happens; analysis starts here. */
  filmStartsAt?: string;
  /** Absent: the film starts at the top of the 1st. */
  startingSituation?: StartingSituation;
  lineScore?: LineScore;
  finalScore?: Score;
}

/** Field limits from the GameSetup / RosterEntry schemas, used for client-side form validation. */
export const SETUP_LIMITS = {
  titleMaxLength: 120,
  teamNameMaxLength: 60,
  rosterMaxItems: 40,
  playerNameMaxLength: 60,
  positionMaxLength: 4,
  jerseyPattern: /^[0-9]{1,2}$/,
  scheduledInningsMin: 1,
  scheduledInningsMax: 12,
  scheduledInningsDefault: 7,
  filmStartsAtPattern: /^(?:\d+:)?[0-5]?\d:[0-5]\d$/,
  startingInningMax: 30,
  scoreMax: 999,
} as const;

// ---------------------------------------------------------------------------------------------------------------
// Game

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

export interface StageProgress {
  stage: string;
  done: number;
  total: number;
  message?: string;
}

/** A time range that needs a person's eye (RB-017, RB-031, RB-046, RB-070). */
export interface ReviewItem {
  stage: string;
  fromSec: number;
  toSec: number;
  reason: string;
}

export const BROADCAST_STATUSES = ["none", "queued", "rendering", "done", "failed"] as const;
export type BroadcastStatus = (typeof BROADCAST_STATUSES)[number];

/** The broadcast MP4 has its own status so a slow render never holds `ready` back. */
export interface BroadcastProgress {
  status: BroadcastStatus;
  done?: number;
  total?: number;
}

export interface Game {
  id: string;
  setup: GameSetup;
  status: GameStatus;
  progress: StageProgress[];
  durationSec?: number | null;
  error: string | null;
  failedStage: string | null;
  reviewItems: ReviewItem[];
  /** Who calls this game: the picked announcers or the default booth (RB-056, RB-110). */
  booth: Booth;
  broadcast: BroadcastProgress;
  finalScore?: Score;
  aiCostUsd?: number;
  createdAt: string;
}

/** PATCH /api/games/{id}: edit setup (names, roster, style). */
export type GameSetupPatch = Partial<GameSetup>;

// ---------------------------------------------------------------------------------------------------------------
// Game state and plays (derived by the server's rules engine, never by the model)

export const HALVES = ["top", "bottom"] as const;
export type Half = (typeof HALVES)[number];

export interface Bases {
  first: string | null;
  second: string | null;
  third: string | null;
}

export interface GameState {
  inning: number;
  half: Half;
  outs: number;
  balls: number;
  strikes: number;
  bases: Bases;
  score: Score;
}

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

/** Flags the server sets on plays (RB-016, RB-026, RB-028, RB-029, RB-031). Open set: unknown flags still render. */
export const KNOWN_PLAY_FLAGS = [
  "low_confidence",
  "inconsistent",
  "scorebug_mismatch",
  "line_score_mismatch",
  "after_game_end",
] as const;
export type KnownPlayFlag = (typeof KNOWN_PLAY_FLAGS)[number];
export type PlayFlag = KnownPlayFlag | (string & {});

export const PLAY_SOURCES = ["model", "user"] as const;
export type PlaySource = (typeof PLAY_SOURCES)[number];

export interface Play {
  id: string;
  tStartSec: number;
  tEndSec: number;
  kind: PlayKind;
  pitchResult: PitchResult | null;
  /** single|double|...|passed_ball|... (open set in the spec). */
  outcome: string | null;
  /** Jersey number if seen. */
  batter: string | null;
  fielders: string[];
  description: string;
  confidence: number;
  source: PlaySource;
  stateBefore: GameState;
  stateAfter: GameState;
  flags: PlayFlag[];
}

/** POST /api/games/{id}/plays (P1, CAP-11). ASSUMPTION: the server derives state; the client sends the event only. */
export type PlayInput = Pick<Play, "tStartSec" | "tEndSec" | "kind"> &
  Partial<Pick<Play, "pitchResult" | "outcome" | "batter" | "fielders" | "description">>;

/** PATCH /api/games/{id}/plays/{playId} (P1, CAP-11). */
export type PlayPatch = Partial<PlayInput>;

// ---------------------------------------------------------------------------------------------------------------
// Commentary and the booth

export const BOOTH_ROLES = ["play_by_play", "color"] as const;
export type BoothRole = (typeof BOOTH_ROLES)[number];

export interface CommentaryLine {
  id: string;
  playId: string | null;
  speaker: BoothRole;
  text: string;
  startSec: number;
  endSec: number;
  energy: number;
  audioReady: boolean;
}

export interface CommentaryRegenerateRequest {
  fromSec?: number;
  toSec?: number;
  announcerStyle?: AnnouncerStyleId;
}

/** The allowed prebuilt TTS voices (BR-042, kept in the server's styles.ts). */
export const PREBUILT_VOICES = ["Puck", "Charon", "Kore", "Fenrir", "Zephyr"] as const;
export type PrebuiltVoice = (typeof PREBUILT_VOICES)[number];

/**
 * One entry of GET /api/announcers.
 * ASSUMPTION: the spec only says "Announcer styles and the voice assigned to each booth role"; field names follow the
 * spec's AnnouncerStyle domain entity (id, name, description, pbpVoice, colorVoice, tempo, energy) plus the sample
 * call RB-109 requires the picker to show.
 */
export interface AnnouncerStyle {
  id: AnnouncerStyleId;
  name: string;
  description: string;
  sampleCall: string;
  pbpVoice: PrebuiltVoice;
  colorVoice: PrebuiltVoice;
  tempo: number;
  energy: number;
}

/** The two on-air voices (BoothTalent entity). Voice per role comes from the chosen style. */
export interface BoothTalent {
  role: BoothRole;
  displayName: string;
}

/** A game's booth as GET /api/games/{id} reports it. */
export type Booth = Record<BoothRole, { displayName: string; roleLabel: string }>;

/** An announcer whose voice is set up on the server (RB-056). */
export interface Announcer {
  id: AnnouncerId;
  name: string;
  description: string;
  /** The seat the voice was made for; either seat is allowed. */
  suggestedRole: BoothRole;
  /** Same-origin path of the voice's sample clip, or null when the server cannot fetch one. */
  sampleUrl: string | null;
}

/** ASSUMPTION: response shape of GET /api/announcers. */
export interface AnnouncersResponse {
  styles: AnnouncerStyle[];
  talent: BoothTalent[];
  /** Empty when no announcer voices are set up: the booth is then the default talent. */
  announcers: Announcer[];
  /** The pair to preselect; null with fewer than two announcers. */
  defaultPick: AnnouncerPick | null;
}

// ---------------------------------------------------------------------------------------------------------------
// Upload (RB-001, RB-002, RB-006, RB-007, RB-008)

export const UPLOAD_CONTENT_TYPES = ["video/mp4", "video/quicktime", "video/webm", "video/x-matroska"] as const;
export type UploadContentType = (typeof UPLOAD_CONTENT_TYPES)[number];

/** 20 GiB: the largest film the server accepts (sizeBytes maximum in the contract). */
export const MAX_UPLOAD_BYTES = 21_474_836_480;

export interface UploadStartRequest {
  fileName: string;
  lastModified?: number;
  sizeBytes: number;
  contentType: UploadContentType;
}

export interface SignedPart {
  partNumber: number;
  url: string;
}

export interface UploadedPart {
  partNumber: number;
  etag: string;
}

export interface UploadStartResponse {
  uploadId: string;
  partSizeBytes: number;
  parts: SignedPart[];
}

/** GET /api/games/{id}/upload (RB-008). 404 = no upload in progress. */
export interface UploadResumeResponse {
  uploadId: string;
  fileName: string;
  sizeBytes: number;
  /** File.lastModified the client declared. */
  lastModified: number;
  partSizeBytes: number;
  uploaded: UploadedPart[];
  missing: SignedPart[];
}

export interface UploadCompleteRequest {
  uploadId: string;
  parts: UploadedPart[];
}

// ---------------------------------------------------------------------------------------------------------------
// Media (RB-064, RB-112, RB-113)

export const MEDIA_KINDS = ["playback", "commentary_audio", "captions_vtt", "broadcast_mp4", "poster"] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

/** GET /api/games/{id}/media/{kind} with `Accept: application/json`. */
export interface SignedMediaUrl {
  url: string;
  /** ISO 8601. Signed URLs expire within 1 hour (RB-064). */
  expiresAt: string;
}

// ---------------------------------------------------------------------------------------------------------------
// Errors (RB-066): 422 { error, fields }; 401; 404 for not-owned; 409; 429 with Retry-After; 503

/** ASSUMPTION: `fields` maps a field path (e.g. "sizeBytes", "roster.3.jersey") to a plain message. */
export interface ValidationErrorBody {
  error: string;
  fields: Record<string, string>;
}

export interface ErrorBody {
  error: string;
}

// ---------------------------------------------------------------------------------------------------------------
// Progress events: GET /api/games/{gameId}/events (Server-Sent Events, RB-062)

export interface StatusEvent {
  status: GameStatus;
  at: string;
}

export interface ProgressEvent {
  stage: string;
  done: number;
  total: number;
  message?: string;
}

export interface PlaysUpdatedEvent {
  count: number;
}

export interface FailedEvent {
  stage: string;
  error: string;
  retryable: boolean;
}

export type GameEvent =
  | { type: "status"; data: StatusEvent }
  | { type: "progress"; data: ProgressEvent }
  | { type: "playsUpdated"; data: PlaysUpdatedEvent }
  | { type: "failed"; data: FailedEvent };

export const GAME_EVENT_TYPES = ["status", "progress", "playsUpdated", "failed"] as const;

// ---------------------------------------------------------------------------------------------------------------
// Auth (better-auth 1.7.29 under /api/auth; endpoint paths read from the package, cookie "dc.session_token")

export interface User {
  id: string;
  email: string;
  createdAt?: string;
}

/** GET /api/auth/get-session: `null` when signed out. */
export interface Session {
  user: User;
  session: { id: string; expiresAt: string };
}
