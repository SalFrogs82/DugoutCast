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

## Model retired or renamed

Set `GEMINI_VIDEO_MODEL`, `GEMINI_TEXT_MODEL` or `GEMINI_TTS_MODEL`, add its price to `AI_PRICES_JSON` (a model with
no price is refused before any call), restart the worker, and run `npm run test:live` plus
`node scripts/feasibility.ts` on a reference film before re-enabling uploads.

## Deploy

`npm run db:migrate` runs as the pre-deploy command. Redeploying the api never interrupts jobs; redeploying the worker
lets running jobs finish (graceful stop, 60 s) and pg-boss retries any that were cut off.
