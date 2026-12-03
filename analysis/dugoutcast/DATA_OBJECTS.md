# DugoutCast (legacy): data objects

Source: `legacy/dugoutcast` (snapshot of commit 56dc652). Citations are relative to that folder. Produced 2026-12-03
by the legacy-analyst agent during `/code-modernization:modernize-reimagine`.

## Data stores

**Nothing is persisted.** The legacy app has no database, no server-side file storage, and no browser persistence
(no localStorage, sessionStorage, IndexedDB or cookies). `multer` is listed in package.json but never imported.
Every piece of data is lost on page reload or server restart.

| Store | Location | Holds | Lifetime |
|---|---|---|---|
| Hard-coded module constants | `src/data/mockScenarios.ts` | 2 `GameClipScenario`s, 4 `CommentatorPersonality`s | Build artifact; mutated in memory when TTS audio is cached on seed lines (`src/components/CommentatorBoothPanel.tsx:79`) |
| React state (App root) | `src/App.tsx:28-61` | Current scenario, uploaded video ref, playback clock, persona and voice settings, commentary timeline, last analysis result | Browser tab session |
| React state (Live booth) | `src/components/LiveVoiceBoothModal.tsx:32` | Chat messages | Browser tab session |
| Browser blob / object URL | `src/components/VideoUploadModal.tsx:63` | Uploaded video file | Tab session; never revoked; never uploaded |
| Audio engine singleton | `src/utils/audioEngine.ts:349` | AudioContext, current audio element | Tab session |
| Server process memory | `server.ts:563` | One Gemini Live session per WebSocket connection | Connection-scoped |
| Static assets | `src/assets/images/*.jpg` | 4 images (thumbnails, avatars) | Build artifact |
| External: Google Gemini API | `server.ts:22-31` | Receives sampled frames, prompts, commentary text, mic audio | Outside the app's control |

## Data objects

| Object | Defined | Source | Lifetime | Real or mock |
|---|---|---|---|---|
| GameClipScenario (+ GameSituation, PitchDetails, HitDetails, TrackingKeyframe, BallPoint, PlayerBounding, DeepThinkingInsight) | `src/types/broadcast.ts:1-83` | Hard-coded (`src/data/mockScenarios.ts:50-326`) | Module constant / React state | Mock only |
| CommentaryLine | `src/types/broadcast.ts:34-46` | Mock seed, AI analysis, fast call, manual entry | React state | Real |
| CommentatorPersonality | `src/types/broadcast.ts:85-95` | Hard-coded catalog of 4 (`src/data/mockScenarios.ts:3-48`) | Module constant / React state | Real config, hard-coded |
| On-air talent "Dan Miller" (PBP) / "Jessica Vance" (color) | strings at `src/App.tsx:118,160,184`, `server.ts:505-534` | Hard-coded | Constant | Real config, hard-coded |
| Uploaded video + Frames | `src/App.tsx:32-33`, `src/components/VideoUploadModal.tsx:87-101` | User upload | Tab / request | Real (6 frames from first 9 s) |
| Video analysis request/response | `server.ts:38, 83-118, 244-250` (untyped) | Gemini or canned fallback | Request; last result in React state | Real call, canned fallback |
| Fast commentary, broadcast script, TTS audio | `server.ts:297-557` (untyped) | Gemini or canned fallback | Request; TTS cached on the line in memory | Real call, canned fallback |
| Live booth session, ChatMessage | `server.ts:561-641`, `src/components/LiveVoiceBoothModal.tsx:19-24` | WebSocket + Gemini Live | Connection / tab | Real, not tied to the current game |

### Key field notes

- **GameSituation** (`src/types/broadcast.ts:1-14`) is a static snapshot: inning and count are display strings
  ("▲ 7th", "0 - 0"); `outs` and `pitchCount` are never read; pitcher/batter are strings with jersey and stat line
  packed in. Nothing derives the next state from a play.
- **CommentaryLine** (`src/types/broadcast.ts:34-46`): `speaker` ∈ play_by_play | color_analyst | dugout_reporter
  (the last never produced); `emotion` and `crowdEnergy` are never read; `soundEffect` is assigned by array index for
  AI lines (`src/App.tsx:122`); audio is cached by mutating the object (`src/components/CommentatorBoothPanel.tsx:79`).
  The timeline is never sorted, so the active caption can stick (`src/App.tsx:68-76`).
- **CommentatorPersonality** (`src/types/broadcast.ts:85-95`): reaches the model only as its free-text `name`;
  `colorVoice` is display-only; `sampleCall` is never read.
- **Tracking entities** (TrackingKeyframe, BallPoint, PlayerBounding): mock keyframes, step-function rendered, only
  on the canvas when no real video is loaded (`src/components/VideoTrackingPlayer.tsx:177-182, 668-684`). The model's
  `visualCoordinates` are never read.

## Relationships (as the code actually is)

Solid lines are containment; dotted lines are couplings by copied value or free-text string only.

```mermaid
erDiagram
    BROADCAST_WORKSPACE ||--|| GAME_CLIP_SCENARIO : "currentScenario"
    BROADCAST_WORKSPACE ||--o| UPLOADED_VIDEO : "customVideoFile and Url"
    BROADCAST_WORKSPACE ||--|| COMMENTATOR_PERSONALITY : "selectedPersonality"
    BROADCAST_WORKSPACE ||--o{ COMMENTARY_LINE : "commentaryTimeline"
    BROADCAST_WORKSPACE ||--o| VIDEO_ANALYSIS_RESULT : "deepAnalysisResult"
    GAME_CLIP_SCENARIO ||--|| GAME_SITUATION : "situation"
    GAME_CLIP_SCENARIO ||--|| PITCH_DETAILS : "pitchDetails"
    GAME_CLIP_SCENARIO ||--|| HIT_DETAILS : "hitDetails"
    GAME_CLIP_SCENARIO ||--|{ TRACKING_KEYFRAME : "trackingKeyframes"
    GAME_CLIP_SCENARIO ||--|{ COMMENTARY_LINE : "defaultScript seeds"
    TRACKING_KEYFRAME ||--|| BALL_POINT : "ball"
    TRACKING_KEYFRAME ||--|{ PLAYER_BOUNDING : "players"
    UPLOADED_VIDEO ||--o{ FRAME : "samples 0 to 6"
    VIDEO_ANALYSIS_REQUEST ||--o{ FRAME : "videoFrames max 10"
    COMMENTATOR_PERSONALITY ||..o{ VIDEO_ANALYSIS_REQUEST : "name as commentatorStyle"
    VIDEO_ANALYSIS_REQUEST ||--|| VIDEO_ANALYSIS_RESULT : "returns"
    VIDEO_ANALYSIS_RESULT ||--o{ COMMENTARY_EVENT : "commentaryEvents"
    COMMENTARY_EVENT ||--|| COMMENTARY_LINE : "mapped, replaces timeline"
    COMMENTARY_LINE ||--o| TTS_AUDIO : "audioBase64 cache"
    LIVE_BOOTH_SESSION ||--o{ CHAT_MESSAGE : "client side only"
```

## Concepts the purpose implies but the code lacks

Game spanning many plays; pitch and plate appearance as sequenced records with an outcome vocabulary; game-state
transitions (count, outs, bases, score); teams, rosters, players and batting order; a stored video asset with
metadata and timecodes; analysis as a job with provenance; a commentary track as a deliverable (mixed audio, export);
users and ownership; persistence.

Configuration (environment): `GEMINI_API_KEY` (read at `server.ts:24`), `PORT`, `NODE_ENV`, `DISABLE_HMR`.
`APP_URL` appears in `.env.example` but is never read. `.env.example` holds placeholders only.
