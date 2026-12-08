# DugoutCast runbook (server)

One page for the 3 a.m. page. Every alert email names a game id and stage; nothing in logs or alerts names a child.

## A game is stuck or failed

1. `GET /api/health` (db, storage, queue, ai). Anything `down` is the cause; fix it first.
2. Logs: filter on `gameId`. Each line carries `stage` and `job`.
3. The watchdog fails a game after `${STUCK_AFTER_MIN}` minutes without progress ("Processing stopped unexpectedly").
   The owner can press Retry (`POST /api/games/{id}/retry`): finished windows and half-innings are kept, failed ones
   get a fresh attempt budget.
4. A game failed at `ingest` with "We couldn't read this video file" is a bad upload; nothing to retry.

## Cost spike

1. `ai_call` is the ledger: `select stage, model, sum(cost_usd), count(*) from ai_call where created_at > now() - interval '1 day' group by 1, 2;`
2. Per game: `select id, ai_cost_usd from game order by ai_cost_usd desc limit 20;`
3. Ceilings: `MAX_GAME_AI_USD` (game goes to needs_review, "cost ceiling reached") and `MAX_DAILY_AI_USD` (new games
   stay queued until 00:00 UTC). Lower them and restart the worker to stop spend immediately.

## Quota exhausted (Gemini 429 with a daily quota)

Not retried: the game pauses (`paused_until`, plain message to the owner) and its resume job is scheduled for
00:00 UTC, when it continues from the windows it had not finished. There is no manual early resume yet.

## Announcer voices (ElevenLabs)

- **Which voices are offered:** announcer ids and names are in `src/domain/booth.ts`; `ELEVENLABS_VOICES_JSON` maps
  each id to an ElevenLabs voice ID. An announcer is offered only when its voice ID and `ELEVENLABS_API_KEY` are set.
  Remove one by deleting its entry and restarting the api and worker. Rename one in `booth.ts`.
- **Check after a change:** with the worker's variables in the shell, `RUN_LIVE_TESTS=1 npm run test:live` voices one
  short line in the first configured voice and fetches its sample clip (a fraction of a cent).
- **A game failed with "the AI service is not configured" at `commentate`:** a voice it picked is no longer set up
  (or the key is missing). Restore the entry and press Retry; nothing has been written for that game yet.
- **Credits ran out:** ElevenLabs answers `quota_exceeded`; the game pauses until 00:00 UTC and tries again. The
  allowance is monthly, so add credits or enable usage-based billing in ElevenLabs, or the game keeps pausing.
- **Cost:** about $0.08 per 1,000 characters (`eleven_multilingual_v2`), roughly $2–2.50 for a seven-inning game. It
  counts towards `MAX_GAME_AI_USD` and `MAX_DAILY_AI_USD` like every other model call.

## Model retired or renamed

Set `GEMINI_VIDEO_MODEL`, `GEMINI_TEXT_MODEL` or `GEMINI_TTS_MODEL`, add its price to `AI_PRICES_JSON` (the worker
refuses to start while a configured model has no price, naming the model; `ELEVENLABS_TTS_MODEL` too), restart the worker, and run `npm run test:live` plus
`node scripts/feasibility.ts` on a reference film before re-enabling uploads. The same applies to `CLAUDE_SCRIPT_MODEL`
and `CLAUDE_FALLBACK_MODEL` when Claude writes the script: both need a price, because the ledger records whichever
one served the call.

## Choose the script writer (Gemini or Claude)

1. Set `ANTHROPIC_API_KEY` on the worker (a Claude Console API key) and add prices for `CLAUDE_SCRIPT_MODEL` and
   `CLAUDE_FALLBACK_MODEL` to `AI_PRICES_JSON`. `.env.example` shows both.
2. Check the key: with the worker's variables in the shell (`set -a; . ./.env; set +a`),
   `RUN_LIVE_TESTS=1 npm run test:live` runs one half-inning through the real Claude writer (a few cents) and the
   Gemini live tests if `GEMINI_API_KEY` is set.
3. Compare, from `server/`:
   - Before any film has been processed: `node --env-file=.env scripts/compare-writers.ts --sample --halves all`. The
     scripted sample game (`src/jobs/sample-game.ts`: seven innings, lead changes, a walk-off) needs no database.
   - On a game that has been scored: `node --env-file=.env scripts/compare-writers.ts <gameId>`.
   - Two half-innings by default; `--halves all` for the whole game (14 on the sample). Each half-inning is one paid
     call per writer.
   - It writes `compare-sample.md` or `compare-<gameId>.md`. A real game's report holds roster names: keep it local.
4. Switch by setting `SCRIPT_PROVIDER=claude` and restarting the worker. Games already past `commentate` keep their
   script. Switch back by setting it to `gemini`.

If Claude scripts start failing after a switch, the worker alert names the stage. Set `SCRIPT_PROVIDER=gemini`,
restart, and press retry on the failed games.

## Deploy

`npm run db:migrate` runs as the pre-deploy command. Redeploying the api never interrupts jobs; redeploying the worker
lets running jobs finish (graceful stop, 60 s) and pg-boss retries any that were cut off.
