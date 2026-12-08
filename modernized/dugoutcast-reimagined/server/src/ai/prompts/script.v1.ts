// script.v1: the two-person booth script for one half-inning (RB-040 - RB-045). The model writes slot text;
// code fills names and facts. The chosen style is applied in full: description, sample call, tempo and energy
// guidance and the booth's names (RB-043; the picked announcers' names when the setup picks them, RB-056). Team names and the rooting side are user data, so they travel only
// in the data block (RB-013).

import type { Booth } from "../../domain/booth.ts";
import type { AnnouncerStyle } from "../../domain/styles.ts";
import { BOOTH_TALENT } from "../../domain/styles.ts";
import type { GameSetup, Play } from "../../domain/types.ts";
import { battingSide, fieldingSide, teamName } from "../../domain/types.ts";
import type { HalfInning } from "../../domain/engine/replay.ts";
import { describeHalf } from "../../domain/engine/reconcile.ts";
import type { HalfSummary } from "../../domain/script/digest.ts";
import { scriptJsonSchema } from "../schemas.ts";
import { dataBlock, dataBlockNotice } from "./data-block.ts";

export const SCRIPT_PROMPT_VERSION = "script.v1";
const TAG = "game_data";

export interface ScriptRequest {
  promptVersion: string;
  instruction: string;
  data: string;
  responseJsonSchema: unknown;
  halfKey: string;
}

export interface PlayBudget {
  playId: string;
  maxWords: number;
  /** Words available for an optional color line after this play's call; 0 = no room. */
  colorMaxWords: number;
}

const SLOT_RULES = [
  "Refer to players and game facts ONLY through these slots; code replaces them with the right words:",
  "{batter} full name of the batter, {batter.last} the batter's last name, {pitcher} the pitcher,",
  "{fielder:N} the fielder at scoring position N (1 pitcher ... 6 shortstop ... 9 right field),",
  "{runner:N} the runner on base N (1-3), {score} the score after the play, {outs} the outs after the play,",
  "{inning} the half-inning (e.g. 'the top of the 4th'), {count} the count.",
  "Never write a player's name, a jersey number, a score, a count, an out total or an inning number yourself.",
  "Team names from the data block may be written directly.",
].join("\n");

function styleSection(style: AnnouncerStyle, booth: Pick<Booth, "play_by_play" | "color"> | undefined): string {
  const pbp = booth?.play_by_play ?? BOOTH_TALENT.play_by_play;
  const color = booth?.color ?? BOOTH_TALENT.color;
  const lines = [
    `Broadcast style: ${style.name} (${style.badge}).`,
    `How it sounds: ${style.description}`,
    `Delivery: ${style.guidance}`,
    `Tempo: ${style.tempo.toFixed(2)}x normal speaking pace; energy: ${style.energy.toFixed(1)}x (rise further on big moments when above 1, stay even when below 1).`,
    `A sample call in this style (slots shown as written): "${style.sampleCall}"`,
    `The booth: ${pbp.displayName} calls play-by-play (speaker "play_by_play"); ${color.displayName} is the color analyst (speaker "color").`,
  ];
  if (style.rootsForOurSide) {
    lines.push(
      "This booth openly roots for the team named in our_team in the data block: celebrate its good plays, " +
        "stay good-natured about the opponent, and never mock a child.",
    );
  }
  return lines.join("\n");
}

export function buildScriptRequest(input: {
  setup: Pick<GameSetup, "homeTeam" | "awayTeam" | "ourSide">;
  style: AnnouncerStyle;
  /** Who is in the booth; default: the default talent. */
  booth?: Booth | undefined;
  half: HalfInning;
  plays: readonly Play[];
  budgets: readonly PlayBudget[];
  gameSoFar: readonly HalfSummary[];
  /** Ask for one shorter line instead of the whole half-inning (RB-041, RB-052). */
  rewrite?: { playId: string; speaker: "play_by_play" | "color"; previous: string; maxWords: number } | undefined;
}): ScriptRequest {
  const { setup, style, half } = input;
  const budgetById = new Map(input.budgets.map((b) => [b.playId, b]));
  const data = dataBlock(TAG, {
    teams: { home: setup.homeTeam, away: setup.awayTeam },
    our_team: style.rootsForOurSide ? teamName(setup, setup.ourSide ?? "home") : null,
    half_inning: describeHalf(half.inning, half.half),
    batting_team: teamName(setup, battingSide(half.half)),
    fielding_team: teamName(setup, fieldingSide(half.half)),
    game_so_far: input.gameSoFar,
    plays: input.plays.map((p) => ({
      play_id: p.id,
      t: p.tStartSec,
      kind: p.kind,
      pitch_result: p.pitchResult,
      outcome: p.outcome,
      batter_known: p.batterJersey !== null,
      runner_moves: p.runnerMoves,
      runs: p.runs,
      outs_on_play: p.outsOnPlay,
      flags: p.flags,
      state_before: p.stateBefore ?? null,
      state_after: p.stateAfter ?? null,
      max_words: budgetById.get(p.id)?.maxWords ?? 0,
      color_max_words: budgetById.get(p.id)?.colorMaxWords ?? 0,
    })),
    rewrite: input.rewrite ?? null,
  });

  const task = input.rewrite
    ? [
        "Rewrite the single line given in rewrite.previous so it is shorter: at most rewrite.maxWords words,",
        "same speaker, same play, same slots rules. Return exactly one line.",
      ].join(" ")
    : [
        "Write the booth script for this half-inning from the plays in the data block, in time order.",
        "Every play gets exactly one play-by-play line with its play_id, within that play's max_words.",
        "A color line is optional: at most one per play, linked to the play it follows, only where color_max_words > 0,",
        "and within color_max_words. Set energy between 0 and 1 to follow the moment.",
      ].join(" ");

  const instruction = [
    "You write the words for a two-person softball broadcast booth.",
    styleSection(style, input.booth),
    SLOT_RULES,
    task,
    dataBlockNotice(TAG),
    "Respond with JSON that matches the response schema exactly.",
  ].join("\n\n");

  return { promptVersion: SCRIPT_PROMPT_VERSION, instruction, data, responseJsonSchema: scriptJsonSchema, halfKey: half.key };
}
