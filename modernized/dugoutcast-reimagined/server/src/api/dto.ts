// Storage records -> HTTP shapes (api/contract.ts). States are structured values, never display strings (RB-030).

import type { GameRecord } from "../db/ports.ts";
import { boothFor } from "../domain/booth.ts";
import { initialState } from "../domain/engine/state.ts";
import type { CommentaryLine, GameState, Play, StageProgress } from "../domain/types.ts";
import type { CommentaryLineDto, GameDto, PlayDto } from "./contract.ts";

export function toGameDto(g: GameRecord, progress: readonly StageProgress[]): GameDto {
  const render = progress.find((p) => p.stage === "render");
  return {
    id: g.id,
    setup: g.setup,
    status: g.status,
    progress: progress.map((p) => ({ stage: p.stage, done: p.done, total: p.total, message: p.message })),
    durationSec: g.durationSec,
    error: g.error,
    failedStage: g.failedStage,
    reviewItems: g.reviewItems,
    booth: boothDto(g.setup),
    broadcast: { status: g.broadcastStatus, done: render?.done ?? 0, total: render?.total ?? 0 },
    finalScore: g.finalScore,
    aiCostUsd: Math.round(g.aiCostUsd * 10_000) / 10_000,
    createdAt: g.createdAt.toISOString(),
  };
}

function boothDto(setup: GameRecord["setup"]): GameDto["booth"] {
  const b = boothFor(setup);
  return {
    play_by_play: { displayName: b.play_by_play.displayName, roleLabel: b.play_by_play.roleLabel },
    color: { displayName: b.color.displayName, roleLabel: b.color.roleLabel },
  };
}

function stateDto(s: GameState | undefined): GameState {
  const v = s ?? initialState();
  return {
    inning: v.inning,
    half: v.half,
    outs: v.outs,
    balls: v.balls,
    strikes: v.strikes,
    bases: { first: v.bases.first, second: v.bases.second, third: v.bases.third },
    score: { home: v.score.home, away: v.score.away },
    ...(v.final ? { final: true } : {}),
  };
}

export function toPlayDto(p: Play): PlayDto {
  return {
    id: p.id,
    seq: p.seq,
    tStartSec: p.tStartSec,
    tEndSec: p.tEndSec,
    kind: p.kind,
    pitchResult: p.pitchResult,
    outcome: p.outcome,
    batter: p.batterJersey,
    fielders: p.fielders,
    description: p.description,
    confidence: p.confidence,
    source: p.source,
    stateBefore: stateDto(p.stateBefore),
    stateAfter: stateDto(p.stateAfter),
    flags: p.flags,
  };
}

export function toLineDto(l: CommentaryLine): CommentaryLineDto {
  return {
    id: l.id,
    playId: l.playId,
    speaker: l.speaker,
    text: l.text,
    startSec: l.startSec,
    endSec: l.endSec,
    energy: l.energy,
    audioReady: l.audioDurationSec !== null,
  };
}
