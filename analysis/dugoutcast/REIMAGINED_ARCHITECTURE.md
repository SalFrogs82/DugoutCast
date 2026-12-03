# DugoutCast reimagined: target architecture

Status: **approved for build-out by the owner on 2026-12-03** ("build it", given before they stepped away; Checkpoint 1
decisions were delegated and are recorded in `AI_NATIVE_SPEC.md`). Inputs: `INTENT.md` (shape: *one app + background
worker*), `AI_NATIVE_SPEC.md` (capabilities, contracts, behavior contract), `DATA_OBJECTS.md`.

## The idea in one paragraph

The owner uploads a whole game film once. A background worker cuts it into overlapping windows and asks a video model
to **observe** each window (every pitch, every ball in play, outs and runs on the play, jersey numbers, any on-screen
scoreboard), all with timestamps and confidence. Deterministic **softball rules code** then keeps score: it merges the
windows, replays every event through a game-state engine (count, outs, inning, bases, score), and cross-checks against
the on-screen scorebug when the film has one. A text model writes a **two-person booth script** half-inning by
half-inning from that verified play log, timed to fit between plays and naming players from the roster. A TTS model
voices each line. FFmpeg lays the voiced lines onto a commentary track at their timestamps and renders a downloadable
broadcast MP4. The web app shows progress live, then plays the film with the commentary in sync, captions, and a
scorebug driven by the real game state.

**Model observes, code keeps score, model writes, code times.** That split is the core fix: the legacy app asked the
model to do everything from six stills and faked the rest.

## C4: containers

```mermaid
C4Container
    title DugoutCast reimagined - containers
    Person(owner, "Parent / coach", "Uploads a game film, watches and downloads the broadcast")
    System_Boundary(dc, "DugoutCast") {
        Container(web, "Web app", "React 19, Vite, Tailwind", "Sign-in, game setup, resumable upload, live progress, broadcast player, download")
        Container(api, "API process", "Node.js 26, Fastify 5", "Auth, games, plays, commentary, signed media URLs, progress stream (SSE)")
        Container(worker, "Worker process", "Node.js 26, pg-boss, FFmpeg", "Ingest, windowed analysis, scoring engine, script writing, voicing, track assembly, render")
        ContainerDb(db, "PostgreSQL 18", "Drizzle ORM", "Users, sessions, games, plays, commentary, media index, job queue (pg-boss schema)")
        ContainerDb(store, "Object storage", "S3-compatible (local disk in dev)", "Original film, playback copy, analysis windows, line audio, commentary track, captions, broadcast MP4")
    }
    System_Ext(gemini, "Google Gemini API", "Video understanding, text generation, text-to-speech")
    System_Ext(mail, "Email (SMTP)", "Magic-link sign-in emails")

    Rel(owner, web, "Uses", "HTTPS")
    Rel(web, api, "JSON + SSE", "HTTPS /api")
    Rel(web, store, "Uploads parts, streams media", "HTTPS signed URLs")
    Rel(api, db, "Reads/writes; enqueues jobs", "SQL")
    Rel(api, store, "Signs URLs; deletes", "S3 API")
    Rel(api, mail, "Sends sign-in link", "SMTP")
    Rel(worker, db, "Jobs, plays, lines, progress", "SQL")
    Rel(worker, store, "Reads film; writes derived media", "S3 API")
    Rel(worker, gemini, "Analyze windows, write script, synthesize speech", "HTTPS")
```

## Service boundaries

Two deployable services from one repository, matching the owner's chosen shape (*one app + background worker*):

| Service | Directory | Runs as | Owns | Why this boundary |
|---|---|---|---|---|
| **server** | `modernized/dugoutcast-reimagined/server/` | two processes from one codebase: `api` (Fastify) and `worker` (pg-boss consumers) | all domain logic, the game-state engine, AI ports and adapters, media processing, persistence, HTTP API, auth. Rules **RB-001 – RB-005, RB-010 – RB-017, RB-020 – RB-030, RB-040 – RB-049, RB-050 – RB-055, RB-060 – RB-068** | API and worker share the domain model, schema and engine; splitting them into separate services would duplicate those or force a shared library before there is a second consumer. They are still separate *processes* so a long FFmpeg render or model call never blocks an HTTP request (NFR-03), and the worker can be scaled on its own. |
| **web** | `modernized/dugoutcast-reimagined/web/` | static SPA, served by the api process in production (`/` → `web/dist`), Vite dev server in development | every screen and the browser-side playback logic. Rules **RB-006, RB-100 – RB-112** | The browser app has its own toolchain and test runner; it talks to the server only through the HTTP contract in `AI_NATIVE_SPEC.md`, so it can be built, tested and later replaced (e.g. by a mobile app) independently. |

There is deliberately **no** separate service for AI, media, or auth: each is a module behind a port inside `server`,
so a later split is a move, not a rewrite.

## server: internal design

```
server/
  package.json            scripts: dev (api+worker in one process), start:api, start:worker, test, typecheck, db:migrate
  drizzle.config.ts
  src/
    config.ts             env parsing with zod; fails fast on missing required vars (RB-060)
    main-api.ts           builds the Fastify app and listens
    main-worker.ts        starts pg-boss consumers; exits if AI config is missing (RB-060)
    main-dev.ts           api + worker in one process for local development
    domain/               pure TypeScript, no I/O
      types.ts            Game, Play, GameState, CommentaryLine, RosterEntry, ScorebugReading, enums from the spec
      styles.ts           the 4 announcer styles + booth talent (migrated from legacy, see Data migration)
      windows.ts          planWindows(duration, W, O) (RB-010); toAbsolute(windowStart, "MM:SS") (RB-011)
      merge.ts            mergeWindowPlays(...) de-duplication across overlaps (RB-015, RB-016)
      engine/             the softball game-state engine (RB-020 – RB-030)
        state.ts          initialState(setup); applyPlay(state, play) -> { state, flags }
        rules.ts          count, walk, strikeout, foul, HBP, forced runners, outs, half-inning, game end, tiebreaker
        reconcile.ts      scorebug reconciliation (RB-029)
        replay.ts         scoreGame(plays, readings, setup) -> plays with stateBefore/stateAfter; rescoreFrom(seq) (RB-068)
      script/             commentary scheduling and validation, no model calls
        budget.ts         words budget per slot (RB-041)
        schedule.ts       place lines, no overlaps, color-line rules, overrun fitting (RB-042, RB-052)
        validate.ts       roster-name check, score/outs/inning consistency (RB-044, RB-045)
      captions.ts         WebVTT writer, HH:MM:SS.mmm (RB-055)
    ai/
      ports.ts            VideoObserver.observeWindow(), ScriptWriter.writeHalfInning(), Voice.synthesize()
      schemas.ts          zod schemas for model output (observation, script); JSON Schema derived from them
      prompts/            versioned prompt builders: observe.v1.ts, script.v1.ts, voice.v1.ts (RB-012, RB-013, RB-043)
      gemini/             adapters on @google/genai: files upload + delete, generateContent with JSON schema, TTS
      fake/               deterministic fakes used by every test and by `AI_PROVIDER=fake` local runs
      retry.ts            timeout + exponential backoff with jitter, Retry-After, non-retryable 4xx (RB-061)
    media/
      ffmpeg.ts           spawn wrapper (no shell), progress parsing, timeouts
      probe.ts            duration, streams, rotation (RB-003, RB-004)
      transcode.ts        playback copy (RB-005), analysis window clips (low-res, with audio)
      audio.ts            PCM -> WAV/AAC, duration measure (RB-051), atempo fitting (RB-052)
      track.ts            commentary track assembly at offsets (RB-053)
      render.ts           broadcast MP4: video + ducked field audio + commentary (RB-054)
    storage/
      port.ts             put/get/stream/delete/deletePrefix, signedGetUrl, multipart upload with signed part URLs
      s3.ts               S3-compatible driver (R2, S3, MinIO)
      local.ts            disk driver for dev/tests; HMAC-signed URLs served by the api (range requests)
    db/
      schema.ts           Drizzle tables (below)
      migrations/         generated by drizzle-kit
      repos.ts            repository functions; interfaces so API tests can use in-memory versions
    jobs/
      queue.ts            pg-boss setup; queue names; singletonKey per (game, unit) for idempotency (RB-063)
      ingest.ts           probe, limits, playback copy, plan windows, fan out analyze-window
      analyze-window.ts   cut clip, observe, validate, store raw observations; fan-in -> score (RB-014, RB-017)
      score.ts            merge + engine + reconcile; persist states; fan out write-half per half-inning
      write-half.ts       build script request, call writer, validate, schedule; fan out voice-half
      voice-half.ts       synthesize lines, measure, fit; fan-in -> assemble
      assemble.ts         commentary track + captions; status ready / needs_review
      render.ts           broadcast MP4 on request or automatically after assemble
      delete-game.ts      remove storage prefix and provider files (RB-065)
      progress.ts         progress rows + LISTEN/NOTIFY so the api can push SSE
    api/
      app.ts              buildApp({ config, repos, storage, auth, queue }) for production and tests
      auth.ts             better-auth (magic link) mounted at /api/auth/*; requireUser hook; AuthPort for tests
      routes/             games, upload, plays, commentary, media, render, announcers, health, events (SSE)
      errors.ts           422 { error, fields }, 404 for not-owned, 401, 429, 503 (RB-064, RB-066)
  test/
    acceptance/           one file per spec section; every test title starts with its RB id
    fixtures/             tiny generated films (FFmpeg lavfi testsrc + sine), fake model outputs
```

### Persistence (Drizzle, PostgreSQL)

| Table | Key columns | Notes |
|---|---|---|
| `user`, `session`, `verification` | better-auth's schema | magic-link sign-in |
| `game` | id uuid, owner_id, setup jsonb, status, stage_error, duration_sec, final_score jsonb, ai_cost_usd numeric, created_at | setup holds teams, sides, innings, tiebreaker flag, style, rosters |
| `media_asset` | id, game_id, kind, storage_key, content_type, size_bytes, duration_sec | unique (game_id, kind) except `analysis_window` and `line_audio` |
| `analysis_window` | game_id, idx, start_sec, end_sec, status, attempts, tokens_in, tokens_out, error, observed jsonb | unique (game_id, idx): idempotent re-runs overwrite (RB-063) |
| `play` | id, game_id, seq, t_start, t_end, kind, pitch_result, outcome, batter_jersey, fielders text[], runner_moves jsonb, runs, outs_on_play, description, confidence, source, window_idx, flags text[], state_before jsonb, state_after jsonb, model, prompt_version | ordered by (game_id, seq) |
| `scorebug_reading` | game_id, t_sec, state jsonb | |
| `commentary_line` | id, game_id, play_id, speaker, text, start_sec, end_sec, energy, generation, audio_asset_id, audio_duration_sec, model, prompt_version | |
| `stage_progress` | game_id, stage, done, total, message, updated_at | NOTIFY on write; drives SSE (RB-062) |

pg-boss keeps its own schema in the same database (no Redis).

### Processing pipeline

```mermaid
sequenceDiagram
    participant W as web
    participant A as api
    participant Q as pg-boss
    participant K as worker
    participant S as storage
    participant G as Gemini
    W->>A: POST /games, POST /upload
    A-->>W: signed part URLs
    W->>S: PUT parts (parallel, retried)
    W->>A: POST /upload/complete
    A->>Q: game.ingest
    A-->>W: 202 (then SSE /events)
    Q->>K: ingest: probe, limits, playback copy, plan windows
    K->>Q: game.analyze-window x N
    par each window (bounded concurrency)
        K->>S: cut low-res clip with audio
        K->>G: upload clip, observe (JSON schema), delete file
        K->>K: validate; store observations
    end
    K->>Q: game.score (when all windows settled)
    K->>K: merge, engine, scorebug reconcile, states
    K->>Q: game.write-half x half-innings
    par each half-inning
        K->>G: write booth script (JSON schema)
        K->>K: validate names/facts, budget, schedule
        K->>G: TTS per line (role voice)
        K->>K: decode, measure, fit
    end
    K->>K: assemble commentary track + captions
    K->>K: render broadcast MP4
    K-->>A: progress via NOTIFY
    A-->>W: SSE status ready / needs_review / failed
```

**Model observes, code keeps score.** The observation schema asks the model only for what is visible or audible in
the window: each pitch with its result, each ball in play with its outcome, outs recorded and runs scored on the
play, runner moves, the batter's jersey if readable, and any on-screen scoreboard it can read. It never asks the model
for the count, the inning or the score as conclusions; the engine derives those (RB-020 – RB-030). Windows are
analysed in parallel without state, which is what makes the engine's single sequential pass both possible and cheap.

**SDK facts verified** in `@google/genai` 3.7.0's type definitions (the vendor docs site was unreachable): `Part.videoMetadata` has `startOffset`, `endOffset`, `fps` in (0, 24] and `contentLayers` (frames, audio); `Part.speechMetadata` carries `speaker` and `style` for TTS; `ai.files.upload` / `ai.files.delete` exist; `speechConfig` supports `voiceConfig` and `multiSpeakerVoiceConfig`; responses carry `usageMetadata` for token counts. Windows are cut locally into small clips (rather than one large upload clipped by offsets) so each window uploads, retries and is deleted independently.

**Defaults** (all configurable through env, recorded per game): window 480 s, overlap 20 s, 2 frames per second, low
media resolution, window concurrency 4, script concurrency 4, TTS concurrency 6, speaking rate 2.8 words/s
(play-by-play) and 2.5 (color) at tempo 1.0, overrun speed-up cap 1.15x, field-audio duck 12 dB.

## web: internal design

```
web/
  package.json            scripts: dev, build, test, typecheck
  vite.config.ts          proxies /api to the server in dev
  src/
    main.tsx, router.tsx  React Router (data routes); auth guard redirects to /sign-in?next= (RB-111)
    api/
      types.ts            TypeScript types matching the OpenAPI fragment in AI_NATIVE_SPEC.md
      client.ts           fetch wrapper: JSON, 401 -> sign-in, 422 field errors, 429 Retry-After
      queries.ts          TanStack Query hooks (games, plays, commentary)
      events.ts           EventSource wrapper for /api/games/{id}/events (RB-062, RB-107)
    upload/
      multipart.ts        part slicing, 4 parallel PUTs, 3 retries per part, resumable from the server's part list (RB-006)
      validate.ts         type and 20 GiB checks before upload (RB-006)
    player/
      time.ts             formatTime(sec) (RB-103)
      captions.ts         activeLineAt(lines, t) on lines sorted by start (RB-100)
      scorebug.ts         stateAt(plays, t, setup) (RB-104)
      sync.ts             keepInSync(video, audio): play/pause/seek/rate mirroring, drift > 0.25 s re-seek (RB-101)
      seek.ts             seekToPlay(t) = max(0, t - 3) (RB-105)
    components/
      Scorebug.tsx, CaptionBanner.tsx, PlayList.tsx, VolumeMixer.tsx, BroadcastPlayer.tsx,
      StylePicker.tsx, RosterEditor.tsx, Uploader.tsx, StageProgress.tsx, DownloadButton.tsx
    pages/
      SignIn.tsx, Games.tsx, NewGame.tsx, Game.tsx (progress, then player), NotFound.tsx
  test/                   Vitest + Testing Library (jsdom); MSW for the HTTP contract; every title starts with its RB id
```

Mobile-first layout (parents upload from phones), keyboard-operable player controls, captions on by default.
Typography and color are a fresh design, not a copy of the legacy look; the scorebug is a clean SVG.

## Technology choices

| Choice | Why (one line) |
|---|---|
| TypeScript end to end | One language for web, API and worker; the legacy team's language; strong typing for the spec's contracts. |
| Node.js 26 LTS | Current Active LTS (supported to 2029-04-30); required by pg-boss 12 and the newest tooling. |
| Fastify 5 | Mature, fast, schema-first HTTP server with first-class streaming (SSE, ranged media) and a published LTS policy. |
| PostgreSQL 18 | One database for data and the job queue; JSONB for setup and states; managed everywhere. |
| pg-boss 12 | Durable Postgres-backed jobs with retries, backoff, singleton keys and fan-out, without adding Redis. |
| Drizzle ORM | Typed SQL with plain migrations; better-auth has a first-class Drizzle adapter. |
| better-auth (magic link) | Maintained, framework-agnostic auth with sessions in our own Postgres; avoids hand-rolled auth. Telemetry disabled. |
| S3-compatible object storage (Cloudflare R2 suggested) | Multi-GB films need object storage with signed multipart uploads; R2 has no egress fees for video playback. |
| FFmpeg 9 (system binary) | The standard for probe, transcode, audio mixing and render; spawned without a shell. |
| Google Gemini API via `@google/genai` | The only mainstream API that accepts long video with audio natively; same vendor for script and TTS keeps one key and one bill. Models are config (NFR-12). |
| React 19 + Vite 8 + Tailwind 4 | Current, fast toolchain; Tailwind keeps the UI small and consistent. |
| React Router 8 + TanStack Query 5 | Routing with auth guards; server-state caching and polling fallback. |
| Vitest 5 | One test runner for both services; `test.fails` marks pending rules so they still execute. |

## Target versions

Checked 2026-12-03 following the plugin's `target-versions.md`. `endoflife.date`, `postgresql.org`, `fastify.dev`
and `ai.google.dev` were refused by this session's network, so support dates come from the sources named (vendor
schedule files reachable through GitHub or the npm package itself, or dates quoted in search results from the vendor
pages). Package versions come from the npm registry.

| Component | Version | Support ends | Checked (source, date) | Status |
|---|---|---|---|---|
| Node.js | 26.14.0 (26.x LTS "Lithium") | 2029-04-30 | github.com/nodejs/Release `schedule.json` + nodejs.org/dist/index.json, 2026-12-03 | supported |
| TypeScript | 7.0.2 | none published | npm registry, 2026-12-03 | supported |
| Fastify | 5.12.8 | none published (v5 "End of LTS: TBD") | `docs/Reference/LTS.md` in the fastify@5.12.8 npm package, 2026-12-03 | supported |
| PostgreSQL | 18 (newest minor) | 2030-11 | postgresql.org release-18 notes (2025-09-25) + 5-year policy, via search; AWS RDS calendar via search, 2026-12-03 | supported |
| pg-boss | 12.40.1 | none published | npm registry, 2026-12-03 | supported |
| Drizzle ORM / drizzle-kit | 0.45.4 / 0.31.11 | none published | npm registry, 2026-12-03 | supported |
| better-auth | 1.7.29 | none published | npm registry (peer: drizzle-orm ^0.45.2, react ^19, vitest ^5), 2026-12-03 | supported |
| React | 19.3.1 | none published | npm registry, 2026-12-03 | supported |
| React Router | 8.5.3 | none published | npm registry, 2026-12-03 | supported |
| Vite | 8.4.1 | rolling (current minor gets fixes) | vite.dev/releases via search + npm registry, 2026-12-03 | supported |
| Tailwind CSS | 4.3.5 | none published | npm registry, 2026-12-03 | supported |
| TanStack Query | 5.108.4 | none published | npm registry, 2026-12-03 | supported |
| Vitest | 5.1.2 | none published | npm registry, 2026-12-03 | supported |
| `@google/genai` SDK | 3.7.0 | none published | npm registry (engines node >=22), 2026-12-03 | supported |
| FFmpeg | 9.0.x | none published | phoronix.com / opensourceforu.com release reports via search (9.0 released 2026-08), 2026-12-03 | supported |
| Gemini video + text model | `gemini-4-hydrogen` | no retirement announced | ai.google.dev models page and Cloud model-versions page via search (released 2026-11-12; recommended for new projects), 2026-12-03 | supported |
| Gemini TTS model | `gemini-3.8-flash-tts` | not found | ai.google.dev speech-generation page via search, 2026-12-03 | **unverified** |

Notes:
- The legacy model IDs are not reused: `gemini-2.5-*` retired 2026-10-20, and `gemini-3.6/3.7-flash` retire
  2027-01-28 (Cloud model-versions page via search). `gemini-3.8-flash` (retirement on or after 2027-09-02) is a
  cheaper alternative for the video model if cost demands it; it would be `ends soon`.
- **Owner to pin:** the TTS model row is `unverified` (the ID is confirmed, the support end is not). It is config
  (`GEMINI_TTS_MODEL`), so pinning means checking ai.google.dev's deprecations page once and recording the date here.
- Tests in this workspace run on Node 26.14.0 (installed at `/opt/node26`), PostgreSQL 16 and FFmpeg 6.1.1, the
  versions available in the sandbox. Nothing in the design depends on PostgreSQL 18 or FFmpeg 9 specific features.

## Data migration

**There is no data to migrate.** The legacy app persisted nothing: no database, no files, no browser storage
(`DATA_OBJECTS.md`). What moves across is configuration, rewritten as code:

| Legacy item | Destination | Change |
|---|---|---|
| 4 personas (`src/data/mockScenarios.ts:3-48`, BR-038 – BR-041) | `server/src/domain/styles.ts` | Names, descriptions, voices, tempo and energy kept. Sample calls rewritten with placeholders (`[pitcher]`, `[batter]`) because the originals use demo player names that RB-044 forbids in output. The homer style roots for `ourSide` instead of "Firecrackers". |
| Booth talent "Dan Miller" (play-by-play) and "Jessica Vance" (color) | `styles.ts` talent defaults | Names kept; Live booth's inconsistent voice dropped; headshots not carried (AI-generated). |
| Voice catalog Puck, Charon, Kore, Fenrir, Zephyr (BR-042) | `styles.ts` | Kept as the allowed prebuilt voices. |
| Demo games, keyframes, telemetry, canned analyses | none | Dropped (CAP-19, CAP-20). |

## Security and privacy

- **Auth:** every `/api/games/**` route requires a session; ownership is checked in the repository query
  (`where owner_id = $user`), so a foreign id is indistinguishable from a missing one (`404`, RB-064).
- **Secrets:** only from the environment (`config.ts`); never logged; `.env.example` holds names and fake values only.
- **Uploads:** type and size checked before signing (RB-001); FFprobe decides what the file really is (RB-003);
  FFmpeg is spawned with an argument array, never a shell string; storage keys are server-generated.
- **Prompts:** user text only inside a delimited, JSON-escaped data block (RB-013); outputs validated against
  schemas (RB-014) and name/fact validators (RB-044, RB-045).
- **Media:** private bucket; signed GET URLs expire within 1 hour; deleting a game deletes the storage prefix and any
  files still held by the AI provider (RB-065); provider files are also deleted right after each window is analysed.
- **Abuse and cost:** per-user rate limits on create, upload and regenerate (RB-067); per-game AI cost recorded
  (RB-047); a configurable maximum games per user per day; P1 payments add an entitlement check before processing.
- **Minors:** films are private by default; no public sharing in P0; retention period configurable
  (`RETENTION_DAYS`).

## Deployment and operations

- **One image** (Node 26 + a pinned static FFmpeg 9 build) runs as two services: `api` (`node dist/main-api.js`,
  also serves `web/dist`) and `worker` (`node dist/main-worker.js`). Any container host works (Fly.io, Railway,
  Render, Cloud Run with min instances for the worker).
- **Managed PostgreSQL 18** (`${DATABASE_URL}`) and **S3-compatible storage** (`${STORAGE_ENDPOINT}`,
  `${STORAGE_BUCKET}`, `${STORAGE_ACCESS_KEY_ID}`, `${STORAGE_SECRET_ACCESS_KEY}`); `STORAGE_DRIVER=local` with
  `${DATA_DIR}` for development.
- **AI:** `${GEMINI_API_KEY}`, `${GEMINI_VIDEO_MODEL}`, `${GEMINI_TEXT_MODEL}`, `${GEMINI_TTS_MODEL}`;
  `AI_PROVIDER=fake` runs the whole pipeline locally on deterministic fakes, with no key and no cost.
- **Email:** `${SMTP_URL}`, `${MAIL_FROM}`; without them in development, the sign-in link is printed to the log.
- **App:** `${APP_URL}`, `${AUTH_SECRET}`, `${PORT}`.
- **Observability:** pino JSON logs with `gameId` and `job` fields; stage timings, tokens and cost per game stored on
  the game; `GET /api/health` reports db, storage, queue and AI configuration.
- **Scale path:** more worker replicas (pg-boss distributes jobs); window and TTS concurrency are env settings.

## Conventions for scaffolding (binding for Phase E)

- Each service is its own npm package with its own lockfile; no root workspace is needed to build or test one.
- Use **exactly** the versions in the Target versions table; any other dependency at the newest stable version the npm
  registry reports, never from memory.
- Tests: Vitest. Every acceptance test title starts with its rule id, e.g. `it("RB-020 a ball on 3-1 is a walk ...")`.
  A rule whose behavior is not implemented yet is written as a real test wrapped in `it.fails("RB-0xx ...")`, so it
  executes and is reported as pending; flipping it to `it` is the definition of done. Never `it.skip` a rule.
- Pure logic whose behavior the spec states exactly (engine, window planning, merging, budgets, scheduling, captions,
  time formatting, caption selection, scorebug state, seek) should be implemented, not stubbed: those tests pass.
- AI is always a fake in tests; no test needs `GEMINI_API_KEY` or the network. FFmpeg-dependent tests generate tiny
  fixtures with `ffmpeg -f lavfi` and run against the local `ffmpeg`.
- Database tests read `${TEST_DATABASE_URL}`; API tests use `buildApp()` with in-memory repositories and a fake
  AuthPort, so they run without a database.
- Toolchain in this workspace: `PATH=/opt/node26/bin:$PATH`. Commands: `npm install`, `npm test`, `npm run typecheck`.
- Credentials: none from the legacy code; fixtures use fake same-shape values; config reads env only.

## Risks

| Risk | Mitigation |
|---|---|
| Detection accuracy on amateur film (angle, distance, obstructions) | Model observes only; engine + scorebug reconciliation; confidence flags (RB-016); P1 editor (RB-068); tune on real films before pricing |
| Gemini model churn (retirements every few months) | Model IDs are config; adapters behind ports; fake provider for tests; prompt versions recorded per play/line |
| Cost overruns on long films | Low media resolution, 2 fps, per-game cost recorded, daily per-user cap, NFR-05 target measured on real games |
| TTS latency for ~400-700 lines per game | Per-half-inning fan-out with bounded concurrency; lines voiced as soon as their half-inning's script is accepted |
| Privacy of minors in films | Private by default, signed URLs, full deletion including provider copies, retention setting |
