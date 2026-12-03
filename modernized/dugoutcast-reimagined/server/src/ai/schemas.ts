// zod schemas for model output (RB-014). The JSON Schema sent as the structured-output contract is derived
// from these, so what we ask for and what we accept cannot drift apart.
// Times are seconds from the window start with one decimal (RB-011); the model never reports the count, the
// inning or the score as conclusions, only what happened on each play.

import { z } from "zod";
import { OUTCOMES, PITCH_RESULTS, PLAY_KINDS, RUNNER_FROM, RUNNER_TO, SPEAKERS, HALVES } from "../domain/types.ts";

export const observedEventSchema = z
  .object({
    t: z.number().min(0).describe("Seconds from the start of this clip when the event starts, one decimal (e.g. 65.0)"),
    t_end: z.number().min(0).nullable().describe("Seconds from the start of this clip when the event ends, or null"),
    kind: z.enum(PLAY_KINDS),
    pitch_result: z.enum(PITCH_RESULTS).nullable().describe("Required for kind=pitch, otherwise null"),
    outcome: z.enum(OUTCOMES).nullable().describe("Required for kind=ball_in_play; for baserunning the event type"),
    batter_jersey: z.string().regex(/^[0-9]{1,2}$/).nullable().describe("Batter's jersey number if readable, else null"),
    fielders: z.array(z.string().max(4)).max(9).describe("Jersey numbers of fielders who handled the ball, if readable"),
    runner_moves: z
      .array(z.object({ from: z.enum(RUNNER_FROM), to: z.enum(RUNNER_TO) }).strict())
      .max(4)
      .describe("Where each runner (and the batter) ended up on this play"),
    runs: z.number().int().min(0).max(4).describe("Runs that crossed the plate on this play"),
    outs_on_play: z.number().int().min(0).max(3).describe("Outs recorded on this play"),
    bunt_attempt: z.boolean(),
    confidence: z.number().min(0).max(1),
    description: z.string().max(240),
  })
  .strict()
  .superRefine((e, ctx) => {
    if (e.kind === "pitch" && e.pitch_result === null) {
      ctx.addIssue({ code: "custom", path: ["pitch_result"], message: "pitch_result is required when kind is pitch" });
    }
    if (e.kind === "ball_in_play" && e.outcome === null) {
      ctx.addIssue({ code: "custom", path: ["outcome"], message: "outcome is required when kind is ball_in_play" });
    }
    if (e.t_end !== null && e.t_end < e.t) {
      ctx.addIssue({ code: "custom", path: ["t_end"], message: "t_end is before t" });
    }
  });

export const scoreboardReadingSchema = z
  .object({
    t: z.number().min(0),
    inning: z.number().int().min(1).max(30).nullable(),
    half: z.enum(HALVES).nullable(),
    outs: z.number().int().min(0).max(3).nullable(),
    balls: z.number().int().min(0).max(3).nullable(),
    strikes: z.number().int().min(0).max(2).nullable(),
    score_home: z.number().int().min(0).nullable(),
    score_away: z.number().int().min(0).nullable(),
  })
  .strict();

export const observationSchema = z
  .object({
    events: z.array(observedEventSchema).max(800),
    scoreboard: z.array(scoreboardReadingSchema).max(400),
  })
  .strict();

export type ObservedEvent = z.infer<typeof observedEventSchema>;
export type ScoreboardObservation = z.infer<typeof scoreboardReadingSchema>;
export type Observation = z.infer<typeof observationSchema>;

export const scriptLineSchema = z
  .object({
    speaker: z.enum(SPEAKERS),
    play_id: z.string().max(64).nullable(),
    text: z.string().min(1).max(400).describe("Spoken words with slots for every name and game fact"),
    energy: z.number().min(0).max(1),
  })
  .strict();

export const scriptSchema = z.object({ lines: z.array(scriptLineSchema).max(300) }).strict();
export type ScriptOutput = z.infer<typeof scriptSchema>;

/** JSON Schema (draft 2020-12) for the structured-output contract. */
export const observationJsonSchema = z.toJSONSchema(observationSchema, { io: "output", unrepresentable: "any" });
export const scriptJsonSchema = z.toJSONSchema(scriptSchema, { io: "output", unrepresentable: "any" });

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

/** Validates raw model output (a JSON string or an already-parsed value). Never patches or fills in data. */
export function parseModelOutput<T>(schema: z.ZodType<T>, raw: unknown): ParseResult<T> {
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return { ok: false, error: "Model output is not valid JSON" };
    }
  }
  const r = schema.safeParse(value);
  if (r.success) return { ok: true, value: r.data };
  const first = r.error.issues.slice(0, 5).map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`);
  return { ok: false, error: `Model output does not match the schema: ${first.join("; ")}` };
}
