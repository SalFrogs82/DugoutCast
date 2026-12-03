// observe.v1: what the video model is asked to report for one analysis window (RB-012, RB-013).
// Model observes, code keeps score: the model reports only what is visible or audible in the clip.

import type { GameSetup } from "../../domain/types.ts";
import { rosterFor } from "../../domain/types.ts";
import { observationJsonSchema } from "../schemas.ts";
import { dataBlock, dataBlockNotice } from "./data-block.ts";

export const OBSERVE_PROMPT_VERSION = "observe.v1";
const TAG = "game_setup";

export interface ObserveRequest {
  promptVersion: string;
  /** Fixed instruction text. Contains no user-supplied text. */
  instruction: string;
  /** The delimited setup data block (teams, sides, rosters). */
  data: string;
  responseJsonSchema: unknown;
  clip: { windowIdx: number; startSec: number; endSec: number; durationSec: number; fps: number; mediaResolution: "low" | "medium" | "high" };
}

const INSTRUCTION = [
  "You are watching one clip of a fastpitch softball game film (a parent's phone in the stands or a stream).",
  "Report what is visible or audible in THIS clip only:",
  "- every pitch, with its result (ball, called_strike, swinging_strike, foul, foul_tip, in_play, hit_by_pitch);",
  "- every ball put in play, as a separate ball_in_play event with its outcome;",
  "- stolen bases, caught stealing, wild pitches, passed balls and pickoffs as baserunning events;",
  "- the outs recorded and the runs that crossed the plate on each play, and where each runner ended up;",
  "- the batter's jersey number when you can read it, and the jersey numbers of fielders who handled the ball;",
  "- any inning break you see, and every reading of an on-screen scoreboard (inning, half, outs, count, score).",
  "Report a strikeout or a walk only as the pitch that caused it; do not add a separate event for it.",
  "Times are seconds from the start of this clip with one decimal (for example 65.0), never minutes:seconds.",
  "Do not work out the count, the inning, the outs so far or the score yourself: report only what happens on each play.",
  "When unsure, lower the confidence. Never invent an event you did not see; an empty list is a valid answer.",
  "Never estimate speeds, spin, angles or distances.",
].join("\n");

export function buildObserveRequest(input: {
  setup: Pick<GameSetup, "homeTeam" | "awayTeam" | "ourSide" | "roster" | "opponentRoster">;
  window: { idx: number; startSec: number; endSec: number };
  fps: number;
  mediaResolution: "low" | "medium" | "high";
}): ObserveRequest {
  const { setup, window } = input;
  const durationSec = Math.round((window.endSec - window.startSec) * 10) / 10;
  const data = dataBlock(TAG, {
    home: { team: setup.homeTeam, roster: rosterFor(setup, "home").map((r) => ({ jersey: r.jersey, name: r.name, position: r.position ?? null })) },
    away: { team: setup.awayTeam, roster: rosterFor(setup, "away").map((r) => ({ jersey: r.jersey, name: r.name, position: r.position ?? null })) },
    note: "The top half of each inning is the away team batting.",
  });
  const instruction = [
    INSTRUCTION,
    `This clip is ${durationSec.toFixed(1)} seconds long, sampled at ${input.fps} frames per second.`,
    dataBlockNotice(TAG),
    "Respond with JSON that matches the response schema exactly.",
  ].join("\n\n");
  return {
    promptVersion: OBSERVE_PROMPT_VERSION,
    instruction,
    data,
    responseJsonSchema: observationJsonSchema,
    clip: { windowIdx: window.idx, startSec: window.startSec, endSec: window.endSec, durationSec, fps: input.fps, mediaResolution: input.mediaResolution },
  };
}
