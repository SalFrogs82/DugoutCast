# DugoutCast (reimagined): context for working in this code

DugoutCast takes an uploaded softball game film and returns it with a two-person broadcast booth: play-by-play and
color commentary, voiced and synced to the film, with captions, a live scorebug and a downloadable MP4. This directory
is a from-scratch rebuild of the Gemini-generated prototype in `legacy/dugoutcast/` (kept read-only as the
specification source, never as a template).

## Where the truth lives

| What | File |
|---|---|
| Capabilities, priorities (P0/P1/P2/dropped), domain model, HTTP contract (OpenAPI), NFRs, the 76 behavior rules (RB-###) | `analysis/dugoutcast/AI_NATIVE_SPEC.md` |
| Architecture, job design, status transitions, time budget, Target versions, security, deployment, scaffolding conventions | `analysis/dugoutcast/REIMAGINED_ARCHITECTURE.md` |
| Legacy business rules (BR-###) with citations | `analysis/dugoutcast/BUSINESS_RULES.md` |
| Legacy data objects (nothing was persisted) | `analysis/dugoutcast/DATA_OBJECTS.md` |
| Owner's goal and constraints | `analysis/dugoutcast/INTENT.md` |
| Operations runbook (stuck game, cost spike, quota, model retired) | `server/RUNBOOK.md` |

When the spec and the architecture disagree, the architecture wins (its section "How this supersedes parts of the
spec" lists where).

## Architecture in one breath

**Model observes, code keeps score, model writes, code fills the facts and times the lines.** A worker cuts the film
into overlapping windows; a Gemini video model reports only what it sees (pitches, balls in play, outs and runs on the
play, jerseys, any scoreboard) with times in seconds. A deterministic softball engine derives count, outs, inning,
bases and score, corrected by an on-screen scorebug or the owner's line score. A text model writes a booth script per
half-inning using slots (`{batter}`, `{score}`) that code fills from the roster and engine state. TTS voices each line;
code builds one commentary track; FFmpeg renders the MP4. The web app shows live progress, then plays film and
commentary in sync.

## Services

One npm workspace (this directory), one lockfile, one Docker image (`server/Dockerfile`, build context here).

| Service | Directory | Runs as | Owns | Rules |
|---|---|---|---|---|
| server | `server/` | `api` process (Fastify 5; also serves `web/dist`) and `worker` process (pg-boss 12), TypeScript run directly by Node 26 | auth, HTTP API (`src/api/contract.ts` is the single source of the contract), stage jobs, crons, AI ports/adapters/fakes and spend guard, game-state engine, script slots and validation, media (FFmpeg), storage (R2 / local), Drizzle schema | RB-001 – RB-005, RB-007, RB-008, RB-010 – RB-017, RB-020 – RB-033, RB-040 – RB-049, RB-050 – RB-056, RB-060 – RB-072 |
| web | `web/` | static SPA built by Vite 8 (React 19, Tailwind 4, React Router 8, TanStack Query 5) | sign-in, game setup, resumable upload, live progress, broadcast player (sync, Web Audio mixer, URL refresh), captions, scorebug, play list, download | RB-006, RB-100 – RB-115 |

Processing chain per game (one pg-boss job per stage, per-unit checkpoint rows, status change and next enqueue in one
transaction): `ingest → playback ∥ analyze → score → commentate → assemble → (ready / needs_review) → render`.
Crons: watchdog (stuck games, RB-071), retention (RB-072), alerts.

## Running things

Toolchain: Node ≥ 26.14 (`/opt/node26/bin` in the original build sandbox), FFmpeg on `PATH`, PostgreSQL for the db
suite. From this directory:

```bash
npm install
npm test              # server unit + acceptance, then web acceptance + contract (no network, AI is a fake)
npm run test:db       # server repository tests on real Postgres; needs TEST_DATABASE_URL in the environment
npm run typecheck
npm run build         # web/dist
npm run gate:p0       # release gate: fails while any P0 rule is still it.fails
npm run dev:server    # api + worker in one process (AI_PROVIDER=fake works with no key)
npm run dev:web       # Vite dev server, proxies /api
```

`RUN_LIVE_TESTS=1 npm run test:live -w server` is opt-in and calls the real APIs: Gemini (needs a paid-tier
`GEMINI_API_KEY`) and the Claude script writer (needs `ANTHROPIC_API_KEY`); each part skips without its key.
From `server/`, `node --env-file=.env scripts/compare-writers.ts <gameId>` compares the Gemini and Claude scripts on
one scored game, and `--sample` does it on a scripted seven-inning game with no database (see `server/RUNBOOK.md`,
"Choose the script writer").
`node server/scripts/feasibility.ts` is the Phase 0 harness (see the architecture's feasibility gate).

**Test conventions:** every acceptance test title starts with its rule id. A rule not yet implemented is a real test
wrapped in `it.fails("RB-0xx …")` (it runs and is reported as an expected failure); flipping it to `it` is the
definition of done. Never `it.skip` a rule. AI is always a fake in tests; FFmpeg tests generate tiny `lavfi` fixtures.

**Status (2026-12-09, after mid-game films):** 256 tests (server 141, web 101, db 14; the db suite was last run
2026-12-03, and locally it needs a database role that may create databases): 234 pass, 22 expected failures covering
11 pending rules; all 76 spec rules have a test. The live
suite (4 tests: Gemini, Claude, ElevenLabs ×2) skips without `RUN_LIVE_TESTS=1` and the keys; the ElevenLabs part
passed against the real API on 2026-12-07. The whole server pipeline runs end to end
(`ingest → playback ∥ analyze → score → commentate → assemble → render`), on fakes in the acceptance suite and once on
real FFmpeg with a generated film (E-voice-render, "end to end on real FFmpeg"). `npm run gate:p0 -w server` passes.
Pending:
- server P1: RB-048, RB-049 (regenerate one line / restyle; endpoints answer 501), RB-068 (owner corrections).
- web P0: RB-101, RB-102, RB-104, RB-105, RB-106, RB-107, RB-110, RB-113 (player sync, Web Audio mixer, URL refresh
  and their wiring; prototype on iOS Safari first, as the architecture requires). These keep the overall
  `npm run gate:p0` red.

Server design notes worth knowing before changing the stages:
- `commentate` voices and fits lines before saving them (slot times depend on measured audio), so the guard sees them
  under draft line keys (`line:draft:<half>:<p|c>:<playId>`); `db/ports.ts` `isSavedLineId` makes both repos count
  nothing for those, and the stage itself holds each line to one rewrite and two voice calls, recording the calls in
  the line's `attempts`. Saved lines (RB-048 later) use `line:<uuid>` and the stored counter.
- A half-inning whose script still fails after 3 attempts gets no lines, status `failed` and a `commentate` review
  item; the game still assembles (film plus the commentary that exists) and ends `needs_review` (RB-046).
- `assemble` re-queues itself 30 s later while the playback copy is still being made (RB-071); the track loads every
  line's samples into memory (about 100 MB for a long game; stream per chunk if that becomes a problem).
- `render` ducks the field audio from a gain schedule passed to FFmpeg's volume filter through an `asendcmd` commands
  file (works on FFmpeg 6 and 9, no argument-length limit); `MediaPort` now also carries `speedUp`, `encodeTrack` and
  `renderBroadcast`, so pipeline tests run without FFmpeg (`test/support/media.ts`).
- **Script writer is a setting** (`SCRIPT_PROVIDER`, owner decision 2026-12-03): Gemini (default) or Claude
  (`src/ai/claude/index.ts`, same `ScriptWriter` port and unchanged `script.v1` request; structured output, adaptive
  thinking, a refusal fallback model; SDK retries off so the guard owns them). `createAi` in `src/wiring.ts` swaps only
  the writer; Gemini still watches the film and voices the lines. The stage's planning and checks are exported
  (`planHalfInnings`, `scriptRequestFor`, `checkScript`) so `src/jobs/compare-writers.ts` judges both writers exactly
  as the stage would.
- **Every configured model needs a price:** `loadConfig` refuses to start a worker while the video, writer (and Claude
  fallback) or TTS model has no entry in `AI_PRICES_JSON`. If one goes missing anyway, `analyze` stops at once and
  fails the game with `AI_MISCONFIGURED_MESSAGE` and an alert, instead of retrying forever.
- **Announcers are picked per game (RB-056, RB-114, owner decision 2026-12-07):** six named announcers with
  ElevenLabs voices (`src/domain/booth.ts`; voice IDs in `ELEVENLABS_VOICES_JSON`). The setup's `voices` picks one per
  seat; `boothFor(setup)` then drives the script's names, the name check, the captions, `Game.booth` and which voice
  port each seat uses (`AiPorts.customVoice` = `src/ai/elevenlabs/`, 24 kHz PCM, priced per character). No pick: the
  default talent in the style's Gemini voices. A picked voice that is no longer configured fails the game at
  `commentate` with the setup message; it is never swapped for another voice. See the architecture's "Picked
  announcer voices".
- **Films that start mid-game (RB-032, RB-033, RB-115, owner decision 2026-12-09):** the setup's optional
  `startingSituation` (inning, half, outs, score, occupied bases) seeds `scoreGame` through `startState`
  (`src/domain/engine/state.ts`) instead of the top of the 1st; with a line score, the half the film starts in is not
  corrected. `scoreGame` also adds `score` review items, so the game ends `needs_review`, for a model-reported break
  between innings while the engine's half still has outs to go (first one, later ones counted; the break never changes
  the state) and, per half-inning, for runner moves from bases the engine had empty. Changing the situation after
  scoring waits for RB-068. See the architecture's "Films that start mid-game".

## Configuration (names only)

Values come only from the environment; `server/.env.example` and `web/.env.example` list every name with fake values.
In production they are Railway service variables; the R2 keys come from the Cloudflare dashboard, the Gemini key from a
paid-tier Google AI project, the Claude key (only needed when `SCRIPT_PROVIDER=claude` or for the writer comparison)
from the Claude Console, the ElevenLabs key from the ElevenLabs workspace that owns the announcer voices, the SMTP URL
from Resend.

`NODE_ENV`, `PORT`, `APP_URL`, `AUTH_SECRET`, `INVITE_EMAILS`, `ADMIN_EMAILS`, `DATABASE_URL`, `TEST_DATABASE_URL`,
`STORAGE_DRIVER`, `DATA_DIR`, `STORAGE_ENDPOINT`, `STORAGE_BUCKET`, `STORAGE_ACCESS_KEY_ID`,
`STORAGE_SECRET_ACCESS_KEY`, `AI_PROVIDER`, `GEMINI_API_KEY`, `GEMINI_VIDEO_MODEL`, `GEMINI_TEXT_MODEL`,
`GEMINI_TTS_MODEL`, `SCRIPT_PROVIDER`, `ANTHROPIC_API_KEY`, `CLAUDE_SCRIPT_MODEL`, `CLAUDE_FALLBACK_MODEL`,
`CLAUDE_EFFORT`, `ELEVENLABS_API_KEY`, `ELEVENLABS_TTS_MODEL`, `ELEVENLABS_VOICES_JSON`, `AI_PRICES_JSON`, `MAX_GAME_AI_USD`, `MAX_DAILY_AI_USD`, `SMTP_URL`, `MAIL_FROM`,
`RETENTION_DAYS`, `STUCK_AFTER_MIN`; web (development only): `API_PROXY_TARGET`. Docker build args: `FFMPEG_URL`, `FFMPEG_SHA256` (the pinned FFmpeg 9.0.2 static
build; the build fails without them).

## Legacy-to-modern traceability

| Legacy (`legacy/dugoutcast/`) | What it did | Now |
|---|---|---|
| `server.ts:34` `POST /api/analyze-video` | Sent 6 frames from the first 9 s to Gemini without the prompt; canned fallback labelled as AI | `POST /api/games/{id}/upload` + `/upload/complete` → `game.ingest` → `game.analyze` (`server/src/jobs/stages/`, `server/src/ai/prompts/observe.v1.ts`); RB-001 – RB-017 |
| `server.ts:297` `POST /api/fast-commentary` | One-off "fast call" line | `POST /api/games/{id}/commentary/{lineId}/regenerate` (P1, RB-048) |
| `server.ts:360` `POST /api/broadcast-script` | Script from canned or partial data | `game.commentate` stage, `server/src/ai/prompts/script.v1.ts`, `server/src/domain/script/`; RB-040 – RB-049 |
| `server.ts:433`, `:492` `POST /api/generate-tts`, `/generate-dual-tts` | TTS returned raw PCM labelled as playable; dual version unused | `Voice` port (`server/src/ai/ports.ts`), `server/src/media/audio.ts`, `track.ts`; RB-050 – RB-053 |
| `server.ts:16`, `:561` WebSocket `/api/live-booth` | Real-time voice booth (broken) | Dropped (CAP-21) |
| No persistence anywhere | Everything lived in browser memory | PostgreSQL via Drizzle (`server/src/db/schema.ts`), R2 storage (`server/src/storage/`); RB-060 – RB-072 |
| `src/data/mockScenarios.ts:3-48` personas, booth talent, voices | Hard-coded demo personas with demo team and player names | `server/src/domain/styles.ts` (slots instead of names; analytical style rewritten around what film shows); picked announcers in `server/src/domain/booth.ts` |
| `src/components/VideoUploadModal.tsx` | Upload capped at a 14 s clip in the browser | `web/src/upload/`, `web/src/components/Uploader.tsx`, `web/src/pages/NewGame.tsx`; RB-006, RB-008 |
| `src/components/VideoTrackingPlayer.tsx`, `src/utils/audioEngine.ts` | Player with faked tracking overlays; audio not synced to video | `web/src/player/` (`sync.ts`, `mixer.ts`, `urls.ts`, `captions.ts`, `scorebug.ts`, `seek.ts`), `web/src/components/BroadcastPlayer.tsx`; RB-100 – RB-106, RB-113 |
| `src/components/CommentatorBoothPanel.tsx`, `BroadcastTeamShowcase.tsx` | Caption banner and booth cards | `web/src/components/CaptionBanner.tsx`, `StylePicker.tsx`; RB-109, RB-110 |
| `src/components/TrackingTelemetryDashboard.tsx` | Fake pitch speed, spin and exit velocity | Dropped (CAP-19) |
| `src/components/LiveVoiceBoothModal.tsx` | Live voice booth UI | Dropped (CAP-21) |
| `src/components/DeepThinkingAnalysisModal.tsx` | "Deep thinking" recap | Deferred (CAP-16, P2) |
| `src/components/TopNavigation.tsx` | Navigation hidden below `md` | `web/src/router.tsx`, pages; mobile-first (NFR-13) |
| `src/utils/api.ts` | Fetch helpers with silent canned fallbacks | `web/src/api/client.ts`, `queries.ts`, `events.ts`; honest errors (RB-066, RB-107) |
| `src/types/broadcast.ts` | Loose shared types | `server/src/api/contract.ts` (zod) and `web/src/api/types.ts` (mirror, to be replaced by an import) |

## Open items for the next session

1. **Implement the pending rules**: the web player P0 rules next, then the server P1 endpoints (RB-048, RB-049, RB-068).
2. **Replace `web/src/api/types.ts` with types imported from `server/src/api/contract.ts`** now that the workspace is
   wired, and settle the three contract gaps the web scaffold found: the `GET /api/announcers` response shape (talent
   as a list or keyed by role); whether style sample calls are sent with slots filled; and one email carrying both the
   magic link and the 6-digit code (better-auth issues them from separate plugins).
3. **Pin FFmpeg 9.0.2**: choose the static build, record its URL and sha256 in the Dockerfile build args, and run the
   media tests in CI on that binary (this sandbox had 6.1.1).
4. **Phase 0 feasibility gate** on three real, hand-labelled films before launch.
5. **Choose the script writer:**
   - Verify the Claude writer live with a valid Console key (`RUN_LIVE_TESTS=1 npm run test:live -w server`). It has
     been tested only against a fake client; the one live attempt was rejected for an invalid key.
   - Then run `scripts/compare-writers.ts --sample --halves all` (no film needed), confirm on a scored real game when
     one exists, and set `SCRIPT_PROVIDER`.
   - In the cloud environment, `ANTHROPIC_API_KEY` was saved as an environment variable on 2026-12-03, but neither
     this session nor a new one could see it. Check that first in a new session, using a presence check that never
     prints the value.
6. **Announcer voices:** hear one real game voiced by picked announcers, end to end, and adjust the intensity mapping
   (`voiceSettings` in `src/ai/elevenlabs/index.ts`) by ear. The ElevenLabs quota and rate-limit error shapes are
   assumed from the docs, not seen live. Changing a game's announcers after voicing waits for RB-049 (restyle).
7. Known limits:
   - The RB-067 rate limiter is per api process (fine for one replica).
   - Cost ceilings are checked before each call, so a pool can overshoot by up to pool − 1 calls.
   - `@pg-boss/dashboard` at `/admin/jobs` is not wired yet.
   - The name backstop flags an uncommon word at the start of a sentence ("Bouncer to short") as an unknown name and
     costs a regeneration (deliberate).
8. Then run `/code-modernization:modernize-harden dugoutcast`.
