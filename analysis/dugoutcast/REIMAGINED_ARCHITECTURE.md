# DugoutCast reimagined: target architecture

**Status: build-out authorized, owner review pending.** The owner said "build it" on 2026-12-03 before stepping away,
before this document existed. That authorizes scaffolding; it is not a review of this design. Checkpoint 1 was
delegated too (`AI_NATIVE_SPEC.md`). An independent architecture critique ran on 2026-12-03 and its findings are
folded in below (marked *critique B1–B3, H1–H8, M1–M8, C1–C10*). Inputs: `INTENT.md` (shape: *one app + background
worker*), `AI_NATIVE_SPEC.md` (capabilities, contracts, 71 behavior rules), `DATA_OBJECTS.md`.

### Decisions taken on the owner's behalf

| Decision | Cost of reversing it later |
|---|---|
| Google Gemini as the only AI vendor (video, text, speech) | Medium: adapters sit behind three ports (`VideoObserver`, `ScriptWriter`, `Voice`); a second vendor is one adapter each plus prompt tuning. **Revised by the owner on 2026-12-03:** Gemini keeps the video; the script writer is a setting (Gemini or Claude, chosen by comparison); custom voices are planned (see "Script and voice providers"). |
| Cloudflare R2 for film storage | Low: S3 API; any S3-compatible store is a config change plus bucket CORS/lifecycle setup. |
| Railway to host the api and worker, with Railway's Postgres 18 | Low: one Docker image and env vars; any container host with a persistent volume and always-on worker works. |
| Email sign-in only (magic link plus 6-digit code), invite list until payments ship | Low: better-auth adds OAuth providers as plugins. |
| Payments (CAP-14) in P1, not P0 | Low: the payment check point is named (`upload/complete`). |
| Node.js 26 + TypeScript for everything | High, but it matches the legacy code and the owner's tooling. |
| An optional line score in setup as the scoring anchor (P0) | Low: optional field. |
| Burned-in scorebug in the MP4 moved to P1 | Low: one more render filter once wanted. |

## The idea in one paragraph

The owner uploads a whole game film once. A background worker cuts it into overlapping windows and asks a video model
to **observe** each window (every pitch, every ball in play, outs and runs on the play, jersey numbers, any on-screen
scoreboard), all with timestamps in seconds and a confidence. Deterministic **softball rules code** then keeps score:
it merges the windows, replays every event through a game-state engine (count, outs, inning, bases, score), and
corrects itself against the on-screen scorebug or the owner's line score when there is one. A text model writes a
**two-person booth script** half-inning by half-inning from that play log; it refers to players and facts only
through **slots** (`{batter}`, `{score}`) that code fills from the roster and the engine, so it cannot name the wrong
child or state the wrong score. A TTS model voices each line. Code lays the voiced lines onto one commentary track at
their timestamps; FFmpeg renders a downloadable broadcast MP4. The web app shows progress live, then plays the film
with the commentary in sync, captions, and a scorebug driven by the real game state.

**Model observes, code keeps score, model writes, code fills the facts and times the lines.** That split is the core
fix: the legacy app asked the model to do everything from six stills and faked the rest.

## Phase 0: feasibility gate (before launch, not before scaffolding)

*Critique B2.* Everything rests on one unproven assumption: that the video model can produce a pitch-by-pitch log
from amateur film. The scaffold and the engine are needed either way, so they go ahead now; **launching does not**
until this gate passes.

1. Run `server/scripts/feasibility.ts` (observe.v1 prompt + schema, no services, no database) on **3 real films**:
   at least one phone-in-the-stands film and one stream with a scorebug. Hand-label each film's pitch log first
   (pitch result, outs, runs, batter jersey, timestamp).
2. Measure per film: pitch recall and precision; out and run accuracy per half-inning; jersey read rate; timestamp
   error p50/p90; wall time and AI cost per 2-hour game.
3. **Go** if, on the phone film: pitch recall ≥ 85 %, outs correct in ≥ 90 % of half-innings, runs correct in ≥ 95 %
   with a line score, timestamp p90 ≤ 1.5 s, cost ≤ US$3 per 2-hour game (NFR-05), wall time within NFR-04.
   These thresholds are proposals for the owner to confirm.
4. The results set window length, fps, media resolution and model (all env), and choose between per-window clips and
   one proxy upload analysed by offsets (*critique C2*: the SDK's `videoMetadata.startOffset/endOffset` supports it).
5. **No-go on outs:** promote CAP-11 (fix-the-call editor, RB-068) to P0 and ask the owner. **No-go on cost:** try the
   cheaper model and lower fps before anything else.

## C4: containers

```mermaid
C4Container
    title DugoutCast reimagined - containers
    Person(owner, "Parent / coach", "Uploads a game film, watches and downloads the broadcast")
    System_Boundary(dc, "DugoutCast (one repo, one Docker image)") {
        Container(web, "Web app", "React 19, Vite, Tailwind", "Sign-in, game setup, resumable upload, live progress, broadcast player, download. Static files served by the api.")
        Container(api, "API process", "Node.js 26, Fastify 5", "Auth, games, plays, commentary, signed media URLs, progress stream (SSE)")
        Container(worker, "Worker process", "Node.js 26, pg-boss, FFmpeg", "Stage jobs per game: ingest, playback copy, analyze, score, commentate, assemble, render; watchdog and retention crons")
        ContainerDb(db, "PostgreSQL 18", "Drizzle ORM", "Users, sessions, games, plays, commentary, media index, AI call ledger, job queue (pg-boss schema)")
        ContainerDb(store, "Object storage", "Cloudflare R2 (S3 API)", "Original film, playback copy, line audio, commentary track, captions, broadcast MP4")
    }
    System_Ext(gemini, "Google Gemini API (paid tier)", "Video understanding, text generation, text-to-speech")
    System_Ext(mail, "Resend (SMTP)", "Sign-in emails; founder alerts")

    Rel(owner, web, "Uses", "HTTPS")
    Rel(web, api, "JSON + SSE", "HTTPS /api")
    Rel(web, store, "Uploads parts, streams media", "HTTPS signed URLs, CORS")
    Rel(api, db, "Reads/writes; enqueues jobs in the same transaction", "SQL")
    Rel(api, store, "Signs URLs; lists parts; deletes", "S3 API")
    Rel(api, mail, "Sends sign-in link and code", "SMTP")
    Rel(worker, db, "Jobs, plays, lines, progress, ledger", "SQL")
    Rel(worker, store, "Reads film by range; writes derived media", "S3 API")
    Rel(worker, gemini, "Observe windows, write script, synthesize speech", "HTTPS")
    Rel(worker, mail, "Failed-game and daily cost alerts", "SMTP")
```

## Service boundaries

Two deployable services from one repository, matching the owner's chosen shape (*one app + background worker*):

| Service | Directory | Runs as | Owns | Why this boundary |
|---|---|---|---|---|
| **server** | `modernized/dugoutcast-reimagined/server/` | two processes from one image: `api` (Fastify; also serves `web/dist`) and `worker` (pg-boss consumers) | all domain logic, the game-state engine, AI ports and adapters, media processing, persistence, HTTP API, auth. Rules **RB-001 – RB-005, RB-007, RB-008, RB-010 – RB-017, RB-020 – RB-031, RB-040 – RB-049, RB-050 – RB-055, RB-060 – RB-072** | API and worker share the domain model, schema and engine. They are separate *processes* because FFmpeg and the worker's CPU use would starve HTTP requests on a shared CPU (NFR-03), and because redeploying the api must not kill a 20-minute job. |
| **web** | `modernized/dugoutcast-reimagined/web/` | static SPA (`web/dist`), Vite dev server in development | every screen and the browser-side playback logic. Rules **RB-006, RB-100 – RB-113** | Its own toolchain (Vite, jsdom tests); it talks to the server only through the HTTP contract. |

**Packaging** (*critique: two lockfiles and hand-copied types are over-engineered*): the two directories become one
**npm workspace** rooted at `modernized/dugoutcast-reimagined/` with one lockfile and one `npm test` (wired in Phase F,
after the parallel scaffold, so scaffolding agents never write outside their own directory). The API contract's
single source is `server/src/api/contract.ts` (zod schemas). During scaffolding the web mirrors it in
`web/src/api/types.ts` from the spec's OpenAPI fragment; replacing that file with an import from the server's
contract is the first implementation task after the workspace is wired.

There is deliberately **no** separate service for AI, media, or auth: each is a module behind a port inside `server`.

## server: internal design

```
server/
  package.json            scripts: dev (api+worker in one process), start:api, start:worker, test, test:db, test:live,
                          gate:p0, typecheck, db:generate, db:migrate
  drizzle.config.ts
  scripts/feasibility.ts  Phase 0 harness: observe.v1 on a local film, prints the measured log (needs GEMINI_API_KEY)
  src/
    config.ts             env parsing with zod; fails fast on missing vars (RB-060); refuses AI_PROVIDER=fake in production (RB-070)
    main-api.ts           builds the Fastify app and listens; graceful shutdown
    main-worker.ts        starts pg-boss consumers and crons; graceful shutdown (stop taking jobs, finish or release)
    main-dev.ts           api + worker in one process for local development
    domain/               pure TypeScript, no I/O
      types.ts            Game, Play, GameState, CommentaryLine, RosterEntry, ScorebugReading, LineScore, enums from the spec
      status.ts           allowed game status transitions (table below); assertTransition()
      styles.ts           the 4 announcer styles + booth talent (migrated from legacy, see Data migration)
      windows.ts          planWindows(duration, W, O, startAt) (RB-010); toAbsolute(windowStart, seconds) (RB-011)
      merge.ts            mergeWindowPlays(...) de-duplication across overlaps; stable play key (window, event index) (RB-015, RB-016, RB-063)
      engine/             the softball game-state engine (RB-020 – RB-033)
        state.ts          initialState(); startState(setup) for a mid-game film (RB-032); applyPlay(state, play) -> { state, flags }
        rules.ts          count, walk, strikeout, foul, HBP, forced runners, outs, half-inning, game end, tiebreaker
        reconcile.ts      scorebug readings (RB-029) and owner line score / final score (RB-031) as anchors
        replay.ts         scoreGame(plays, anchors, setup) -> plays with stateBefore/stateAfter and review items for evidence it cannot follow (RB-033); rescoreFrom(seq) (RB-068)
      script/             no model calls
        digest.ts         "game so far" digest per half-inning, built from the play log (critique M7)
        slots.ts          fill {batter} {batter.last} {fielder:N} {runner:N} {pitcher} {score} {outs} {inning} {count} from roster + state (RB-044, RB-045)
        validate.ts       backstop: capitalised words not on the allow-list, bare digits near score/out/inning words, unknown slots, measurement units (mph, rpm, degrees) (RB-044, RB-045, critique M1)
        budget.ts         words budget per slot (RB-041)
        schedule.ts       place lines, no overlaps, color-line rules, overrun fitting (RB-042, RB-052)
      captions.ts         WebVTT writer, HH:MM:SS.mmm (RB-055)
      cost.ts             price table x usage -> USD; attempt and cost budget checks (RB-070)
    ai/
      ports.ts            VideoObserver.observeWindow(), ScriptWriter.writeHalfInning(), Voice.synthesize()
      schemas.ts          zod schemas for model output (observation: times in seconds, one decimal; script: slot text); JSON Schema derived
      prompts/            versioned prompt builders: observe.v1.ts, script.v1.ts, voice.v1.ts (RB-012, RB-013, RB-043)
      gemini/             adapters on @google/genai: files upload + delete, generateContent with JSON schema, TTS
      fake/               deterministic fakes; output recorded with model "fake"
      guard.ts            every model call goes through here: unit attempt budget, game + daily cost ceilings,
                          global concurrency slot (Postgres advisory locks), ledger row, timeout (RB-061, RB-070)
      retry.ts            network-level retries only: backoff with jitter, Retry-After, no retry on 4xx;
                          a daily-quota 429 is not retried, it pauses the game (critique M2)
    media/
      ffmpeg.ts           spawn wrapper (no shell), progress parsing, timeouts, kill on abort
      probe.ts            duration, streams, codecs, rotation (RB-003, RB-004)
      playback.ts         remux (-c copy, faststart) when H.264/AAC without rotation; else transcode (RB-005); poster frame
      clip.ts             cut one analysis window from the original by presigned range URL, low-res with audio
      audio.ts            PCM -> WAV, duration measure (RB-051), atempo fitting (RB-052)
      track.ts            commentary track built in Node: lines in order, silence between, one AAC encode (RB-053, critique M5)
      render.ts           broadcast MP4: -c:v copy from the playback copy, field audio ducked by the known line times, commentary mixed (RB-054)
    storage/
      port.ts             put/get/stream/delete/deletePrefix, signedGetUrl (with expiresAt), multipart: create, sign part, list parts, complete, abort, head
      s3.ts               S3-compatible driver (R2)
      local.ts            disk driver for tests and offline dev: HMAC-signed URLs served by the api, range requests,
                          multipart with ETag + CORS expose headers like R2 (so the browser path is tested the same way)
    db/
      schema.ts           Drizzle tables (below)
      migrations/         generated by drizzle-kit
      client.ts           one pg Pool per process, shared by Drizzle and pg-boss (pg-boss `db` adapter) (critique C7)
      repos.ts            repository functions; ownership in the SQL (`where owner_id = $user`)
    jobs/
      queue.ts            pg-boss setup, queue names and policies, expireInSeconds per queue, crons
      pipeline.ts         nextStage(game): status change + enqueue of the next stage in ONE transaction (critique H3)
      stages/
        ingest.ts         probe, limits, plan windows from filmStartsAt; enqueue playback + analyze (no transcode here) (critique H1)
        playback.ts       playback copy + poster, in parallel with analysis; `ready` waits for it
        analyze.ts        all windows of a game with a bounded pool; per-window checkpoint rows; skips finished windows (RB-014, RB-017, RB-063, RB-069)
        score.ts          merge + engine + anchors; upserts plays by stable key (RB-063)
        commentate.ts     per half-inning (bounded pool): digest -> write -> fill slots -> validate -> voice -> measure -> fit or rewrite once (RB-052);
                          replaces the half-inning's lines in one transaction, bumps generation (RB-063)
        assemble.ts       commentary track + captions; game -> ready / needs_review
        render.ts         broadcast MP4 with its own progress (RB-054, RB-112); auto after ready, or on request
        delete-game.ts    cancel queued jobs, delete storage prefix, abort unfinished multipart uploads, delete provider files, delete rows (RB-065)
      cron/
        watchdog.ts       every 5 min: stuck games -> failed + retryable (RB-071)
        retention.ts      daily: games older than RETENTION_DAYS -> delete-game (RB-072)
        alerts.ts         failed-game email to the founder; daily cost summary (critique M6)
      guard.ts            every stage re-reads the game at start and before each write; exits if deleted or superseded
      progress.ts         writes stage_progress rows
    api/
      contract.ts         zod request/response schemas: the single source of the HTTP contract
      app.ts              buildApp({ config, repos, storage, auth, queue }) for production and tests
      auth.ts             better-auth: magic link + email OTP, invite allow-list (INVITE_EMAILS) until payments, cookie prefix "dc"
      csrf.ts             mutating routes require JSON and a matching Origin (critique C9)
      routes/             games, upload (start, resume, complete), retry, plays, commentary, media, render, announcers, health, events (SSE), admin
      sse.ts              polls stage_progress every 1 s per open stream; heartbeat every 15 s; Last-Event-ID resume (critique C1)
      errors.ts           422 { error, fields }, 404 for not-owned, 401, 409, 429, 503 (RB-064, RB-066)
  test/
    acceptance/           one file per spec section; every test title starts with its RB id
    db/                   repository tests on real Postgres (${TEST_DATABASE_URL}): ownership, idempotency, deletion, retention, watchdog (critique M3)
    live/                 opt-in: one 60-second fixture through the real Gemini adapters (npm run test:live)
    fixtures/             tiny generated films (FFmpeg lavfi testsrc + sine), fake model outputs
```

### Persistence (Drizzle, PostgreSQL)

| Table | Key columns | Notes |
|---|---|---|
| `user`, `session`, `verification` | better-auth's schema | magic link + email OTP |
| `game` | id uuid, owner_id, setup jsonb (incl. lineScore, finalScore anchor, filmStartsAt), status, failed_stage, error, review_items jsonb, paused_until, broadcast_status, duration_sec, final_score jsonb, ai_cost_usd numeric, stage_timings jsonb, created_at, updated_at | `status` changes only through `pipeline.ts` |
| `upload` | game_id pk, upload_id, file_name, size_bytes, last_modified, content_type, part_size, created_at | resume (RB-008); size check at complete (RB-007) |
| `media_asset` | id, game_id, kind, ref, storage_key, content_type, size_bytes, duration_sec | unique (game_id, kind, ref); `ref` is '' for one-per-game kinds and `lineId:generation` for line audio (RB-063) |
| `analysis_window` | game_id, idx, start_sec, end_sec, status, attempts, provider_file_id, diagnostics jsonb, error, observed jsonb | unique (game_id, idx); `diagnostics` counts discarded events (RB-011) |
| `play` | id, game_id, window_idx, event_idx, seq, t_start, t_end, kind, pitch_result, outcome, batter_jersey, fielders text[], runner_moves jsonb, runs, outs_on_play, description, confidence, source, flags text[], state_before jsonb, state_after jsonb, model, prompt_version | unique (game_id, window_idx, event_idx): re-scoring keeps ids (RB-063); user-inserted plays use window_idx -1 |
| `scorebug_reading` | game_id, t_sec, state jsonb | |
| `commentary_line` | id, game_id, half_key, slot_idx, play_id, speaker, template, text, start_sec, end_sec, energy, generation, audio_duration_sec, attempts, model, prompt_version | unique (game_id, half_key, slot_idx); `template` keeps the slot text, `text` the filled text |
| `ai_call` | id, game_id, stage, unit, model, prompt_version, tokens_in, tokens_out, audio_sec, cost_usd, latency_ms, status, error, created_at | the ledger behind RB-047, RB-070, NFR-05, NFR-14 |
| `stage_progress` | game_id, stage, done, total, message, updated_at | read by the SSE poller (RB-062) |

pg-boss keeps its own schema in the same database (no Redis).

### Game status transitions

| From | To | By |
|---|---|---|
| `draft` | `uploading` | upload start (RB-001) |
| `uploading` | `queued` | upload complete, size verified (RB-002, RB-007) |
| `uploading` | `draft` | size check failed (RB-007) |
| `queued` | `ingesting` → `analyzing` → `scoring` → `commentating` → `assembling` | each stage job, through `pipeline.ts` |
| `assembling` | `ready` or `needs_review` | assemble, once the playback copy exists (`needs_review` when `review_items` is not empty) |
| any non-final | `failed` | a stage error after its retries (RB-003, RB-004, RB-017) or the watchdog (RB-071) |
| `analyzing`, `commentating` | `needs_review` | cost ceiling reached (RB-070): later stages still run on what exists |
| `failed`, `needs_review` | `queued` | `POST /retry` (RB-069) |
| `ready`, `needs_review` | `commentating` | style change / regenerate (P1, RB-048, RB-068) |

`delete` is allowed from every status. The broadcast MP4 has its own `broadcast_status` (`none → queued → rendering →
done | failed`) so a slow render never holds `ready` back (*critique H1*).

### Processing pipeline

```mermaid
sequenceDiagram
    participant W as web
    participant A as api
    participant Q as pg-boss
    participant K as worker
    participant S as storage (R2)
    participant G as Gemini
    W->>A: POST /games, POST /upload
    A-->>W: signed part URLs (GET /upload resumes)
    W->>S: PUT parts (4 parallel, retried)
    W->>A: POST /upload/complete
    A->>S: list parts, complete, HEAD size
    A->>Q: status queued + game.ingest (one transaction)
    A-->>W: 202 (then SSE /events)
    Q->>K: ingest: probe, limits, plan windows
    K->>Q: game.playback and game.analyze (one transaction)
    par playback copy
        K->>S: remux or transcode; poster
    and analysis (bounded pool, checkpoint per window)
        K->>S: range-read one window, cut low-res clip with audio
        K->>G: upload clip, observe (JSON schema), delete file
        K->>K: validate; store observations
    end
    K->>Q: game.score
    K->>K: merge, engine, scorebug + line-score anchors
    K->>Q: game.commentate
    par each half-inning (bounded pool)
        K->>K: game-so-far digest
        K->>G: write booth script with slots (JSON schema)
        K->>K: fill slots, validate, budget, schedule
        K->>G: TTS per line (role voice, global slot limit)
        K->>K: measure, fit; rewrite once if still too long
    end
    K->>Q: game.assemble
    K->>K: commentary track + captions -> ready / needs_review
    K->>Q: game.render (broadcast MP4, own progress)
    A-->>W: SSE (server polls stage_progress) status + progress
```

**Model observes, code keeps score.** The observation schema asks the model only for what is visible or audible in
the window: each pitch with its result, each ball in play with its outcome, outs recorded and runs scored on the
play, runner moves, the batter's jersey if readable, any `inning_break` it sees, and any on-screen scoreboard it can
read, with times in **seconds** from the window start (one decimal; `m:ss` would be too coarse for RB-041's 1.5 s
window). It never asks the model for the count, the inning or the score as conclusions; the engine derives those
(RB-020 – RB-031). Windows are analysed without state, which is what makes the engine's single sequential pass
possible and cheap.

**Jobs** (*critique: eight queues with two unspecified fan-in steps were the most failure-prone part*): one chain of
stage jobs per game (`game.ingest → game.playback ∥ game.analyze → game.score → game.commentate → game.assemble →
game.render`, plus `game.delete`). Parallelism inside a game comes from a bounded pool inside the stage job (windows
and TTS calls mostly wait on Gemini); scale comes from more worker replicas taking different games. Each stage keeps
per-unit checkpoint rows, so a retry or `POST /retry` skips finished units (RB-017, RB-063, RB-069) without any fan-in
step. The status change and the enqueue of the next stage are one transaction (pg-boss 12 can create jobs inside an
existing Drizzle transaction, per its README). `expireInSeconds` is set per queue to the worst case (pg-boss's
default is 900 s, read from `pg-boss@12.40.1`): ingest 600, playback 10,800, analyze 7,200, score 300, commentate
3,600, assemble 1,800, render 5,400. CPU-heavy queues (playback, render) run one job at a time per worker. A job
re-reads its game at start and before each write and exits quietly if the game was deleted or the stage superseded.

**AI spend guard** (*critique H2*). Every model call goes through `ai/guard.ts`: it checks the unit's attempt budget
(window 3, half-inning 3, line 2, stored in the `attempts` columns), the game ceiling `MAX_GAME_AI_USD` and the daily
ceiling `MAX_DAILY_AI_USD` from the `ai_call` ledger, takes a global concurrency slot per model (Postgres advisory
locks, so limits hold across worker replicas, *critique M2*), then writes the ledger row. `retry.ts` handles only
network-level retries inside one attempt; pg-boss retries only infrastructure crashes. Prices per model are config.

**SDK facts verified** in `@google/genai` 3.7.0's type definitions: `Part.videoMetadata` has `startOffset`,
`endOffset`, `fps` in (0, 24] and `contentLayers`; `Part.speechMetadata` carries `speaker` and `style`;
`ai.files.upload` / `ai.files.delete` exist; `speechConfig` supports `voiceConfig` and `multiSpeakerVoiceConfig`;
responses carry `usageMetadata`. P0 cuts each window into a small local clip so it uploads, retries and is deleted
independently (provider files live minutes, not days); Phase 0 decides whether one proxy upload with offsets is
better (*critique C2*). P0 voices one line per TTS call so each line can be placed exactly; voicing a whole exchange
per call with `multiSpeakerVoiceConfig` is the quota optimisation if Phase 0 shows TTS request caps bind.

**Defaults** (all env, recorded per game): window 480 s, overlap 20 s, 2 frames per second, low media resolution,
analysis pool 4, commentate pool 4, TTS slots 6, speaking rate 2.8 words/s (play-by-play) and 2.5 (color) at tempo
1.0, overrun speed-up cap 1.15x, field-audio duck 12 dB with 150 ms ramps, `MAX_GAME_AI_USD` 5,
`MAX_DAILY_AI_USD` 50, `STUCK_AFTER_MIN` 30, `RETENTION_DAYS` 180.

### Time budget (NFR-04: ready within 45 minutes of upload for a 2-hour film)

*Critique H1.* Worker size: **4 vCPU, 8 GB RAM, 50 GB volume** for scratch. These are **estimates, not
measurements**; Phase 0 replaces them.

| Stage | 2 h, 1080p H.264 | 3 h, 1080p H.264 | 2 h, 4K HEVC (phone) |
|---|---|---|---|
| ingest (probe, plan) | < 1 min | < 1 min | < 1 min |
| playback copy (parallel, off the analysis path) | remux, 3–6 min | remux, 5–9 min | transcode to 1080p H.264, 60–120 min |
| analyze (16 / 24 / 16 windows; clip cut + Gemini, pool 4) | 10–15 min | 15–22 min | 35–50 min (HEVC decode bound) |
| score | < 1 min | < 1 min | < 1 min |
| commentate (~14–20 half-innings, pool 4) | 5–8 min | 7–11 min | 5–8 min |
| assemble | 1–2 min | 2–3 min | 1–2 min |
| **ready** | **~20–27 min** | **~26–38 min** | **playback-bound: 60–120 min** |
| render MP4 (after ready; video copied) | 3–6 min | 5–9 min | 3–6 min |

4K HEVC misses NFR-04 on this worker size. The levers, in order: tell uploaders that 1080p films finish fastest;
split the HEVC transcode by the same windows across the pool and concatenate; a larger worker for that job.
Phase 0 measures which is needed.

### Script and voice providers (owner decisions, 2026-12-03)

The owner reviewed the vendor decision after the build-out: *"Claude doesn't have to do all 3, Gemini can watch the
film. I don't have the announcers' voices yet."* Two answers followed: try both script writers and then decide, and
plan for custom announcer voices now. Gemini still watches the film (it takes long video with its audio, and nothing
else in the design changes).

**Script writer: a setting, chosen by comparison (built).** `SCRIPT_PROVIDER` is `gemini` (default) or `claude`.
- **Claude writer:** `src/ai/claude/index.ts` on `@anthropic-ai/sdk`, behind the same `ScriptWriter` port.
  - It sends the unchanged `script.v1` request: the instruction is the system prompt and the data block is the user
    turn.
  - It uses structured output (the script schema as `output_config.format`), adaptive thinking, and `CLAUDE_EFFORT`
    (default `medium`).
  - Server-side refusal fallback names `CLAUDE_FALLBACK_MODEL`, so one false-positive refusal is not an outage.
  - SDK retries are off; the guard owns retries, timeouts and the ledger row.
  - The ledger records the model that actually served the call, so both the main and the fallback model need a price.
- **The worker refuses to start** while any configured model (video, writer and fallback, TTS) has no price in
  `AI_PRICES_JSON`, and it names the missing models. This closes the loop that used to retry `analyze` without end on
  an unpriced model. If a price disappears while the worker runs, `analyze` stops at once: the game fails at that
  stage with an honest message and an alert.
- **Comparison:** `scripts/compare-writers.ts <gameId>` sends each half-inning's identical request to both writers.
  - It puts every script through the stage's own checks (`checkScript`) and writes a Markdown report: the filled lines
    side by side, usable scripts, tokens, cost and time.
  - It defaults to two half-innings, to keep a first run cheap.
  - `--sample` runs it on a scripted seven-inning game (`src/jobs/sample-game.ts`) that the engine scores, with
    invented teams, five lead changes and a walk-off. It needs no database, so the writers can be compared before any
    film has been processed.
  - It saves nothing to the game and is outside the ledger; the report is the record. The report holds roster names,
    so it is git-ignored.
  - The decision rule: the writer whose scripts pass the checks more often wins; on a tie, the one the owner prefers to
    listen to, then the cheaper one.
- **Known limit, visible in the report:** the name backstop flags an uncommon word at the start of a sentence (for
  example "Bouncer to short") as an unknown name. That costs a regeneration and is deliberate (a wrong name on a
  child's highlight is worse than a retry).

**Picked announcer voices (built 2026-12-07, RB-056, RB-114).** The owner made six voices with ElevenLabs Voice
Design (generated voices, not clones of real people) and chose to let the person setting up a game pick the two
announcers, rather than tie voices to a style. Each voice is a named announcer; picking the voice picks the name, and
the script, captions and player follow. Gemini's prebuilt voices remain the booth when no voices are set up.

| Piece | As built |
|---|---|
| Catalog | `server/src/domain/booth.ts`: six announcers (id, display name, description, suggested seat) and the default pair (Ray Donnelly, Erin Matthews). Names are invented personas and product content, so they live in code; the owner can rename them there. |
| Settings | `ELEVENLABS_API_KEY`; `ELEVENLABS_TTS_MODEL` (default `eleven_multilingual_v2`); `ELEVENLABS_VOICES_JSON` maps an announcer id to an ElevenLabs voice ID. Voice IDs are config, like model IDs. Announcers are offered only when the key and a voice are both set (with `AI_PROVIDER=fake`, the map alone, for tests). There is no `VOICE_PROVIDER` switch: the choice is per game. |
| The game's booth | `GameSetup.voices` = `{ play_by_play, color }`, two different announcer ids, stored in the setup jsonb (no migration). `boothFor(setup)` gives each seat a display name, role label and voice: the picked announcer's ElevenLabs voice, or without a pick the default talent in the style's Gemini voice. The script prompt, the name check's allow-list, the WebVTT voice tags and `Game.booth` all read it. |
| Validation | The API refuses (422) a pick of one announcer twice or of one whose voice is not configured, on create and on a patch that changes `voices`. `GET /api/announcers` returns the configured announcers (never voice IDs) and the preselected pair. |
| No silent fallback | `commentate` checks both seats before writing anything; a picked voice that is no longer configured throws `VoiceNotConfiguredError`, which fails the game with `AI_MISCONFIGURED_MESSAGE` and alerts (same path as an unpriced model). A line is never voiced by someone else. |
| Adapter | `server/src/ai/elevenlabs/index.ts` behind the existing `Voice` port, wired as `AiPorts.customVoice` next to the Gemini voice; `commentate` picks the port per seat. It asks for `output_format=pcm_24000` and returns `audio/L16;codec=pcm;rate=24000`, so `decodeTtsAudio`, `fitLine` and the track builder are unchanged (checked live 2026-12-07). |
| Delivery | TTS takes no stage direction, so `voice.v1` gained `intensity` = line energy × style energy (0–1): stability = 0.7 − 0.4·i, style = 0.4·i, similarity boost 0.75, speaker boost on. Tempo stays in code. The Gemini adapter ignores `intensity`. |
| Cost | Per character: `ModelPrice.inPerKChar`, `Usage.charsIn`; `eleven_multilingual_v2` is $0.08 per 1,000 characters on every plan (checked 2026-12-07). The worker refuses to start while the configured ElevenLabs model has no price. A seven-inning game is roughly 25,000–30,000 characters, about $2–2.50. |
| Errors and quotas | Same `ModelHttpError` mapping as the other adapters: 429 with retry-after and 5xx retried, other 4xx fail the line. `quota_exceeded` is treated as a daily quota: the game pauses until 00:00 UTC. The ElevenLabs allowance is monthly, so a paused game keeps pausing until credits are added. These error shapes were not verified against a real refusal. |
| Sample clips | `GET /api/announcers/{id}/sample` fetches the voice's `preview_url` from the ElevenLabs API, only from `storage.googleapis.com` or `*.elevenlabs.io` over https, never sending the key to that host, and keeps it in memory per process. |
| Web | `web/src/components/VoicePicker.tsx` on the new-game screen: a select per seat (choosing the other seat's announcer swaps them), and a list with each announcer's description and a play button. The style's own voices are hidden while announcers are picked; captions use `Game.booth`. |
| Tests | Adapter unit tests with a fake fetch; config and booth unit tests; RB-056 acceptance tests through the pipeline on fakes; RB-114 web acceptance tests; one opt-in live test (`test/live/elevenlabs.test.ts`). |

Not built: changing a game's announcers after it is voiced (that is RB-049's restyle, still pending), and a picker on
the game page.

**Films that start mid-game (built 2026-12-09, RB-032, RB-033, RB-115).** The engine used to start every film at the
top of the 1st, 0-0, and only an on-screen scoreboard could correct it. A phone film that starts in the 4th inning
then had every half-inning labelled wrong, and an outs offset that never healed: halves end on the third out, so an
offset of one out puts every later switch of batting team one out late, giving plays and runs to the wrong team and
looking batters up on the wrong roster. Nothing told the owner.

| Part | How |
|---|---|
| Setup | Optional `startingSituation` (inning, half, outs 0–2, score, optional occupied bases) on `GameSetup` (`src/api/contract.ts`); the web's "Scoring help" has a "The film starts mid-game" box (`web/src/components/StartingSituationEditor.tsx`). |
| Engine | `startState(setup)` seeds `scoreGame`; runners already on are `"?"`. A situation equal to the top of the 1st counts as none. With a line score, the half the film starts in is not corrected (its earlier runs are in the entered score). The commentary does not call the first batter on film the leadoff hitter when the half had outs or runners already (`leadoffPlays`). |
| Review | `scoreGame` lists, as `score` review items: the first break between innings the model reports while the engine's half still has outs to go (no play within `inningBreakSettleSec`, default 10 s, ends it), counting later ones; and, per half-inning, plays that moved a runner from a base the engine had empty. Any review item ends the game `needs_review`. Breaks never change the state: a mound visit or a pitching change could be mistaken for one, and Phase 0 should show how often. |

Not built: re-scoring when the situation is changed after a game is scored (it is stored; re-scoring is RB-068), and
telling the script writer that earlier innings are not on film.

## web: internal design

```
web/
  package.json            scripts: dev, build, test, typecheck
  vite.config.ts          proxies /api to the server in dev
  src/
    main.tsx, router.tsx  React Router (data routes); auth guard redirects to /sign-in?next= (RB-111)
    api/
      types.ts            mirrors the spec's OpenAPI fragment until the shared contract import is wired
      client.ts           fetch wrapper: JSON, 401 -> sign-in, 409, 422 field errors, 429 Retry-After
      queries.ts          TanStack Query hooks (games, plays, commentary)
      events.ts           EventSource wrapper for /api/games/{id}/events; reconnects (RB-062, RB-107)
    upload/
      multipart.ts        part slicing, 4 parallel PUTs, 3 retries per part, resume via GET /upload (RB-006, RB-008)
      validate.ts         type and 20 GiB checks before upload (RB-006)
    player/
      time.ts             formatTime(sec) (RB-103)
      captions.ts         activeLineAt(lines, t) on lines sorted by start (RB-100)
      scorebug.ts         stateAt(plays, t, setup) (RB-104)
      sync.ts             keepInSync(video, audio): play/pause/seek/rate mirroring, drift > 0.25 s re-seek (RB-101)
      mixer.ts            Web Audio graph: one GainNode per source; mute sets both to 0 (RB-106, works on iOS)
      urls.ts             signed URL refresh before expiresAt and on 403, position restored (RB-113)
      seek.ts             seekToPlay(t) = max(0, t - 3) (RB-105)
    components/
      Scorebug.tsx, CaptionBanner.tsx, PlayList.tsx, VolumeMixer.tsx, BroadcastPlayer.tsx,
      StylePicker.tsx, RosterEditor.tsx, LineScoreEditor.tsx, Uploader.tsx, StageProgress.tsx, ReviewList.tsx,
      DownloadButton.tsx
    pages/
      SignIn.tsx (link or 6-digit code), Games.tsx, NewGame.tsx, Game.tsx (progress, then player), NotFound.tsx
  test/                   Vitest + Testing Library (jsdom); MSW for the HTTP contract; every title starts with its RB id
```

Mobile-first layout (parents upload from phones), keyboard-operable player controls, captions on by default.
Typography and color are a fresh design, not a copy of the legacy look; the scorebug is a clean SVG. Media elements
use `crossorigin="anonymous"` so Web Audio can read them (bucket CORS below). **Before building the player, spend one
day prototyping two-element sync and the Web Audio mixer on iOS Safari** (*critique H5*).

## Technology choices

| Choice | Why (one line) |
|---|---|
| TypeScript end to end | One language for web, API and worker; the legacy team's language; strong typing for the spec's contracts. |
| Node.js 26 LTS | Newest LTS line (supported to 2029-04-30). Runs the server's TypeScript directly with built-in type stripping (checked on 26.14.0), so the server has no build step; TypeScript 7 is used for `tsc --noEmit` only (*critique C4*). |
| Fastify 5 | Mature, schema-first HTTP server with first-class streaming (SSE, ranged media) and a published LTS policy. |
| PostgreSQL 18 | One database for data, the AI ledger and the job queue; JSONB for setup and states. |
| pg-boss 12 | Durable Postgres-backed jobs with retries, singleton keys, crons and transactional enqueue, without Redis (needs Node ≥ 22.12, Postgres ≥ 13). |
| Drizzle ORM | Typed SQL with plain migrations; better-auth's Drizzle adapter; pg-boss can share its pool. |
| better-auth (magic link + email OTP) | Maintained auth with sessions in our own Postgres; the code option fixes magic links opening in an email app's browser (*critique C5*). Telemetry disabled. |
| Cloudflare R2 | S3 API with signed multipart uploads for multi-GB films, and no egress fees for video playback. |
| FFmpeg 9 (pinned static build) | The standard for probe, remux/transcode and render; spawned without a shell. |
| Google Gemini API (paid tier) via `@google/genai` | Accepts long video with audio natively; one vendor for video, script and TTS. Paid tier because the films show minors (*critique M4*). Models are config (NFR-12). |
| Claude API via `@anthropic-ai/sdk` (optional script writer) | The owner asked to compare writers; same port, same request, structured output and a refusal fallback. Off unless `SCRIPT_PROVIDER=claude`. |
| Railway | Always-on worker with a persistent volume, managed Postgres 18 image, one Docker image for both services; lowest operations load for one founder. |
| Resend (SMTP) | Sign-in and alert emails over plain SMTP, so changing provider is an env change. |
| React 19 + Vite 8 + Tailwind 4 | Current, fast toolchain; Tailwind keeps the UI small and consistent. |
| React Router 8 + TanStack Query 5 | Routing with auth guards; server-state caching and polling fallback. |
| Vitest 5 | One test runner for both services; `it.fails` marks pending rules so they still execute. |

## Target versions

Checked 2026-12-03 following the plugin's `target-versions.md`. `endoflife.date`, `postgresql.org`, `fastify.dev`
and `ai.google.dev` were refused by this session's network, so support dates come from the sources named (vendor
schedule files through GitHub, the npm packages themselves, or vendor pages quoted in search results). Package
versions come from the npm registry.

| Component | Version | Support ends | Checked (source, date) | Status |
|---|---|---|---|---|
| Node.js | 26.14.0 (26.x LTS) | 2029-04-30 | github.com/nodejs/Release `schedule.json` + nodejs.org/dist/index.json, 2026-12-03 | supported |
| Container base image | `node:26-trixie-slim` (Debian 13 "trixie"), pinned by digest at build | Debian security 2028-08-09; Debian LTS 2030-06-30 | debian.org/releases/trixie via search; Docker Hub tag API (pushed 2026-12-01), 2026-12-03 | supported |
| TypeScript | 7.0.2 (type-check only) | none published | npm registry, 2026-12-03 | supported |
| Fastify | 5.12.8 | none published (v5 "End of LTS: TBD") | `docs/Reference/LTS.md` in the fastify@5.12.8 npm package, 2026-12-03 | supported |
| PostgreSQL | 18.7 | 2030-11 | postgresql.org 18.7 release notes (2026-11-12) via search; 5-year policy, 2026-12-03 | supported |
| pg-boss | 12.40.1 | none published | npm registry; README and defaults read from the package, 2026-12-03 | supported |
| Drizzle ORM / drizzle-kit | 0.45.4 / 0.31.11 | none published | npm registry (`latest`; 1.0.0-rc.6 on the `rc` tag), 2026-12-03 | supported |
| better-auth | 1.7.29 | none published | npm registry (peers: drizzle-orm ^0.45.2 or ≥1.0.0-rc.1, react ^18 or ^19, vitest ≤ ^5, pg ^8), 2026-12-03 | supported |
| React | 19.3.1 | none published | npm registry, 2026-12-03 | supported |
| React Router | 8.5.3 | none published | npm registry, 2026-12-03 | supported |
| Vite | 8.4.1 | rolling (current minor gets fixes) | vite.dev/releases via search + npm registry, 2026-12-03 | supported |
| Tailwind CSS | 4.3.5 | none published | npm registry, 2026-12-03 | supported |
| TanStack Query | 5.108.4 | none published | npm registry, 2026-12-03 | supported |
| Vitest | 5.1.2 | none published | npm registry, 2026-12-03 | supported |
| `@google/genai` SDK | 3.7.0 | none published | npm registry (engines node >=22), 2026-12-03 | supported |
| `@anthropic-ai/sdk` (optional script writer) | 1.16.0 | none published | npm registry (installed and type-checked), 2026-12-03 | supported |
| Claude script model / refusal fallback | `claude-opus-5-5` / `claude-opus-4-8` | no retirement announced | Anthropic model and pricing tables (claude-api reference, 2026-11), 2026-12-03; not yet called live from this project | supported |
| FFmpeg | 9.0.2 static build, sha256 recorded in the Dockerfile | none published | ubuntuhandbook.org, phoronix.com, archlinux.org package page via search (9.0 2026-08-04; 9.0.2 2026-09-19), 2026-12-03 | supported |
| Gemini video + text model | `gemini-4-hydrogen` | no retirement announced | 9to5google.com, vercel.com changelog via search (GA 2026-11-12; third-party sources), 2026-12-03 | supported |
| Gemini TTS model | `gemini-3.8-flash-tts` | no shutdown date announced | ai.google.dev deprecations page via search (released 2026-09-22; named replacement for the retired TTS previews), 2026-12-03 | supported |
| Hosting | Railway (managed platform) | none published | docs.railway.com guides via search (HTTP request cap 15 min, idle 5 min; Postgres 18 image), 2026-12-03 | supported |
| Object storage | Cloudflare R2 (managed, S3 API) | none published | developers.cloudflare.com R2 CORS and presigned-URL pages via search, 2026-12-03 | supported |
| Email | Resend SMTP relay (managed) | none published | resend.com pricing page via search (free tier 3,000/month, 100/day), 2026-12-03 | supported |

Notes:
- **No row needs the owner to pin a version.** The TTS row was `unverified` in the draft; the deprecations page now
  shows `gemini-3.8-flash-tts` with no shutdown date.
- **PostgreSQL 19** was released on 2026-11-19 (postgresql.org via search). 18 is chosen because Railway's Postgres
  image is 18 and pg-boss and Drizzle have not been checked on 19; nothing in the design needs 19. Move when the host
  offers it.
- **Drizzle 1.0** is in release candidate (rc.6). Expect a migration once it is `latest`; better-auth already accepts it.
- **`gemini-4-hydrogen`'s GA status** comes from third-party sources; confirm on ai.google.dev at Phase 0. The legacy
  model IDs are not reused: `gemini-2.5-*` retired 2026-10-20 and `gemini-3.6/3.7-flash` retire 2027-01-28.
- **FFmpeg:** CI and the image run the same pinned static build. This sandbox has FFmpeg 6.1.1, Node 26.14.0 and
  PostgreSQL 16, so the scaffold's tests run on those; nothing in the design depends on PostgreSQL 18 or FFmpeg 9.
- **Gemini quotas** (requests per minute and per day, per model) are recorded at Phase 0 from the project's quota page.

## Data migration

**There is no data to migrate.** The legacy app persisted nothing: no database, no files, no browser storage
(`DATA_OBJECTS.md`). What moves across is configuration, rewritten as code:

| Legacy item | Destination | Change |
|---|---|---|
| 4 personas (`src/data/mockScenarios.ts:3-48`, BR-038 – BR-041) | `server/src/domain/styles.ts` | Names, voices, tempo and energy kept. Sample calls rewritten with slots (`{pitcher}`, `{batter}`). The homer style roots for `ourSide` and is renamed "Hometown Booster" (the legacy name carried the demo team). **The analytical style is rewritten around what film shows** (pitch location, count leverage, defensive positioning, base-running reads); the legacy text about spin rate, launch angle and exit velocity is dropped, because putting it in every prompt would make the model invent measurements (*critique M1*). |
| Booth talent "Dan Miller" (play-by-play) and "Jessica Vance" (color) | `styles.ts` talent defaults | Names kept; Live booth's inconsistent voice dropped; headshots not carried (AI-generated). |
| Voice catalog Puck, Charon, Kore, Fenrir, Zephyr (BR-042) | `styles.ts` | Kept as the allowed prebuilt voices. |
| Demo games, keyframes, telemetry, canned analyses | none | Dropped (CAP-19, CAP-20). |

## Security and privacy

- **Auth:** every `/api/games/**` route requires a session; ownership is in the repository SQL
  (`where owner_id = $user`), so a foreign id is indistinguishable from a missing one (`404`, RB-064). That SQL is
  tested on real Postgres, not only through in-memory repositories (*critique M3*). Until payments ship, sign-in is
  limited to `INVITE_EMAILS`.
- **CSRF:** cookie-authenticated mutating routes accept only `application/json` and a matching `Origin`.
- **Secrets:** only from the environment (`config.ts`); never logged; `.env.example` holds names and fake values only.
- **Uploads:** type and declared size checked before signing (RB-001); the stored size is checked at completion
  (RB-007); FFprobe decides what the file really is (RB-003); storage keys are server-generated; FFmpeg is spawned
  with an argument array, never a shell string.
- **Prompts:** user text only inside a delimited, JSON-escaped data block (RB-013); outputs validated against schemas
  (RB-014); names and facts come from slots (RB-044, RB-045).
- **Media:** private bucket; signed GET URLs expire within 1 hour and the player refreshes them (RB-064, RB-113);
  deleting a game deletes the storage prefix, unfinished multipart uploads and provider files (RB-065); provider files
  are also deleted right after each window is analysed.
- **Cost and abuse:** per-user rate limits (RB-067), attempt budgets and cost ceilings per game and per day (RB-070),
  invite list; `AI_PROVIDER=fake` refused in production (RB-070).
- **Minors:** films are private, no public sharing in P0. Gemini **paid tier only**: its terms say paid-tier prompts
  and files are not used to improve Google's products and are logged only for a limited period for abuse detection
  (ai.google.dev Gemini API Additional Terms, archived 2025-10-07 version via search; re-check the live terms at
  Phase 0). Roster names and prompt bodies are never logged. Games are deleted after `RETENTION_DAYS` (RB-072);
  database backups keep a deleted game until the host's backup window ends (look it up when choosing the Railway
  plan and state it in the privacy notice).

## Deployment and operations

- **One image** (`node:26-trixie-slim` + the pinned FFmpeg 9.0.2 static build) runs as two Railway services: `api`
  (`node src/main-api.ts`, also serves `web/dist`) and `worker` (`node src/main-worker.ts`, with a 50 GB volume
  mounted at `${DATA_DIR}` for scratch). Railway's HTTP limits (15 min per request, 5 min idle) suit the design: the
  SSE stream sends a heartbeat every 15 s and `EventSource` reconnects; uploads and media go straight to R2.
- **Database:** Railway Postgres 18 (`${DATABASE_URL}`), direct connection (no transaction pooler: pg-boss needs
  session features). One pool per process: api 10, worker 10 connections.
- **Object storage:** R2 (`${STORAGE_ENDPOINT}`, `${STORAGE_BUCKET}`, `${STORAGE_ACCESS_KEY_ID}`,
  `${STORAGE_SECRET_ACCESS_KEY}`). Bucket **CORS**: origin `${APP_URL}`; methods GET, HEAD, PUT; allowed headers
  `Content-Type`, `Range`; exposed headers `ETag`, `Content-Length`, `Content-Range`, `Accept-Ranges`. Bucket
  **lifecycle**: abort unfinished multipart uploads after 7 days. `STORAGE_DRIVER=local` with `${DATA_DIR}` for tests
  and offline development; a free R2 dev bucket is the recommended dev setup.
- **AI:** `${GEMINI_API_KEY}` (paid-tier project), `${GEMINI_VIDEO_MODEL}`, `${GEMINI_TEXT_MODEL}`,
  `${GEMINI_TTS_MODEL}`, `${AI_PRICES_JSON}`, `${MAX_GAME_AI_USD}`, `${MAX_DAILY_AI_USD}`. `AI_PROVIDER=fake` runs the
  whole pipeline locally on deterministic fakes, with no key and no cost (refused in production).
- **Email:** `${SMTP_URL}`, `${MAIL_FROM}`; without them in development, the sign-in link and code are printed to the
  log.
- **App:** `${APP_URL}`, `${AUTH_SECRET}`, `${PORT}`, `${INVITE_EMAILS}`, `${ADMIN_EMAILS}`, `${RETENTION_DAYS}`,
  `${STUCK_AFTER_MIN}`, `${NODE_ENV}`.
- **Observability and the 3 a.m. page** (*critique M6*): pino JSON logs with `gameId`, `stage` and `job` (never
  roster names or prompt bodies); stage timings on the game; the `ai_call` ledger; `GET /api/health` reports db,
  storage, queue and AI configuration; an email to `${ADMIN_EMAILS}` for every failed game and a daily cost summary;
  `@pg-boss/dashboard` mounted at `/admin/jobs` for admins only; a one-page `RUNBOOK.md` (stuck game, cost spike,
  quota exhausted, model retired).
- **Scale path:** more worker replicas (each takes different games; global AI slots keep the shared quota). Split
  one game across machines only if a measured run misses NFR-04 for reasons other than Gemini latency.

## How this supersedes parts of the spec

*Critique M8.* Where they differ, this document wins and the spec is updated to match: the job design (the spec's
six-queue table is kept as intent only), game statuses (`commentating` and `assembling` replace `writing`, `voicing`
and `rendering`; the MP4 has its own status), the session cookie (`dc.session_token`, better-auth's cookie with prefix
`dc`), and two-speaker TTS (one line per call in P0, see above). The spec's behavior rules RB-007, RB-008, RB-031,
RB-069 – RB-072 and RB-113 were added from this critique, and RB-006, RB-011, RB-044, RB-045, RB-063 and RB-106 were
tightened.

## Conventions for scaffolding (binding for Phase E)

- Each service is its own npm package in its own directory during scaffolding (`npm install` there); the workspace
  root and single lockfile are added afterwards (Phase F). No scaffolding agent writes outside its directory.
- Use **exactly** the versions in the Target versions table; any other dependency at the newest stable version the npm
  registry reports, never from memory.
- The server runs `.ts` directly on Node 26 (`erasableSyntaxOnly`: no enums, no parameter properties, no namespaces;
  relative imports end in `.ts`). `tsc --noEmit` type-checks. The web is built by Vite.
- Tests: Vitest. Every acceptance test title starts with its rule id, e.g. `it("RB-020 a ball on 3-1 is a walk ...")`.
  A rule whose behavior is not implemented yet is written as a real test wrapped in `it.fails("RB-0xx ...")`, so it
  executes and is reported as pending; flipping it to `it` is the definition of done. Never `it.skip` a rule.
  `npm run gate:p0` fails while any P0 rule is still `it.fails` (the release gate, *critique M3*).
- Pure logic whose behavior the spec states exactly (engine and anchors, window planning, merging, slots and the
  backstop validator, budgets, scheduling, captions, status transitions, cost math, time formatting, caption
  selection, scorebug state, seek) should be implemented, not stubbed: those tests pass.
- AI is always a fake in tests; no test needs `GEMINI_API_KEY` or the network (except opt-in `test:live`).
  FFmpeg-dependent tests generate tiny fixtures with `ffmpeg -f lavfi` and run against the local `ffmpeg`.
- Database tests read `${TEST_DATABASE_URL}` and cover ownership, idempotency, deletion, retention and the watchdog
  on real Postgres. API route tests use `buildApp()` with in-memory repositories and a fake AuthPort for speed.
- Toolchain in this workspace: `PATH=/opt/node26/bin:$PATH`. Commands: `npm install`, `npm test`, `npm run typecheck`.
- Credentials: none from the legacy code; fixtures use fake same-shape values; config reads env only.

## Risks

| Risk | Mitigation |
|---|---|
| The video model cannot produce a reliable pitch log from phone film | Phase 0 gate with go/no-go thresholds before launch; line-score anchor in P0; CAP-11 editor promoted if outs are weak |
| Gemini model churn (retirements every few months) | Model IDs and prices are config; adapters behind ports; fake provider for tests; prompt versions recorded per play and line |
| Cost overruns and retry storms | One attempt budget per unit; game and daily ceilings from the ledger; low media resolution, 2 fps |
| Gemini quotas (TTS makes 400–700 requests per game) | Global slots across replicas; daily-quota 429 pauses the game instead of retrying; multi-speaker batching if needed |
| 4K HEVC phone films are slow | Time budget above; upload guidance; segment-parallel transcode as the next lever |
| Games stuck after a deploy or crash | Transactional enqueue, per-queue expiry, graceful shutdown, watchdog, `POST /retry` |
| iOS Safari playback (volume, two-element sync) | Web Audio mixer, URL refresh; one-day iOS prototype before the player is built |
| Privacy of minors in films | Private by default, paid AI tier, signed URLs, full deletion including provider copies, retention job |
| Converting prospects before they upload 20 GB | One real, pre-processed sample game on the landing page (P1, *critique C10*) |
