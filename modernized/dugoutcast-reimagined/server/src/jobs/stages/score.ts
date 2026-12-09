// game.score: merge the windows' observations (RB-015, RB-016), run the engine with the scorebug and line-score
// anchors (RB-020 - RB-031), and upsert plays by their stable key so re-scoring keeps play ids (RB-063).

import { mergeWindowPlays } from "../../domain/merge.ts";
import { scoreGame } from "../../domain/engine/replay.ts";
import type { Play, ScorebugReading } from "../../domain/types.ts";
import type { StageContext } from "../context.ts";
import { loadGameFor } from "../guard.ts";
import { advance } from "../pipeline.ts";
import { progress } from "../progress.ts";
import { QUEUES, type GameJobData } from "../queue.ts";
import { replaceReviewItems, type StoredEvent, type StoredObservation } from "./analyze.ts";

export function eventToPlay(e: StoredEvent, windowIdx: number, model: string, promptVersion: string): Play {
  return {
    id: `w${windowIdx}e${e.eventIdx}`,
    seq: 0,
    windowIdx,
    eventIdx: e.eventIdx,
    tStartSec: e.tAbs,
    tEndSec: e.tEndAbs,
    kind: e.kind,
    pitchResult: e.pitch_result,
    outcome: e.outcome,
    batterJersey: e.batter_jersey,
    fielders: e.fielders,
    runnerMoves: e.runner_moves,
    runs: e.runs,
    outsOnPlay: e.outs_on_play,
    buntAttempt: e.bunt_attempt,
    description: e.description,
    confidence: e.confidence,
    source: "model",
    flags: [],
    model,
    promptVersion,
  };
}

export async function runScore(ctx: StageContext, data: GameJobData): Promise<void> {
  const { repos } = ctx;
  const game = await loadGameFor(repos, data.gameId, ["scoring"]);
  if (!game) return;
  await progress(repos, game.id, "score", 0, 1, "Keeping score");

  const candidates: Play[] = [];
  const readings: ScorebugReading[] = [];
  for (const w of await repos.listWindows(game.id)) {
    if (w.status !== "done" || !w.observed) continue;
    const obs = w.observed as StoredObservation;
    for (const e of obs.events) candidates.push(eventToPlay(e, w.idx, obs.model, obs.promptVersion));
    readings.push(...obs.scoreboard);
  }
  const merged = mergeWindowPlays(candidates);
  const userPlays = (await repos.listPlays(game.id)).filter((p) => p.source === "user");
  const scored = scoreGame([...merged, ...userPlays], game.setup, readings);

  if (!(await loadGameFor(repos, game.id, ["scoring"]))) return;
  await repos.upsertPlays(game.id, scored.plays);
  await repos.replaceScorebug(game.id, readings);
  await progress(repos, game.id, "score", 1, 1, `${scored.plays.length} plays scored`);

  await advance(ctx, game.id, "scoring", "commentating", { name: QUEUES.commentate, data: { gameId: game.id } }, {
    reviewItems: replaceReviewItems(game.reviewItems, "score", scored.reviewItems),
    finalScore: scored.finalState.score,
  });
}
