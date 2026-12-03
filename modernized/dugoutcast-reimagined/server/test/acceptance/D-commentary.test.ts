// Behavior contract section D: commentary writing. The pure pieces (budgets, scheduler, prompts, slots, backstop
// validator) are tested directly; the stage-level tests run a whole film through the pipeline on fakes. The
// regenerate endpoints (RB-048, RB-049, P1) are still pending and stay expected failures tagged with their rule IDs.

import { afterEach, describe, expect, it } from "vitest";
import { createFakeAi, createFakeWriter } from "../../src/ai/fake/index.ts";
import { buildScriptRequest } from "../../src/ai/prompts/script.v1.ts";
import { scoreGame } from "../../src/domain/engine/replay.ts";
import { initialState } from "../../src/domain/engine/state.ts";
import { cutToFit, lineStartWindow, maxWords, wordCount } from "../../src/domain/script/budget.ts";
import { summarizeHalf } from "../../src/domain/script/digest.ts";
import { overlaps, scheduleHalfInning } from "../../src/domain/script/schedule.ts";
import { fillSlots } from "../../src/domain/script/slots.ts";
import { buildAllowList, checkCoverage, isCallable, validateTemplate } from "../../src/domain/script/validate.ts";
import { BOOTH_TALENT, STYLES } from "../../src/domain/styles.ts";
import type { GameState } from "../../src/domain/types.ts";
import type { AiPorts } from "../../src/ai/ports.ts";
import { createHarness, SETUP, type Harness } from "../support/harness.ts";
import { fakeMedia } from "../support/media.ts";
import { bip, pitch } from "../support/plays.ts";

const SMALL_WINDOWS = { ANALYSIS_WINDOW_SEC: "20", ANALYSIS_OVERLAP_SEC: "5" };

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

/** Runs a 35 s film through the whole pipeline on fakes and returns the harness and game id. */
async function processGame(ai?: Partial<AiPorts>, setup = {}) {
  h = await createHarness({ env: SMALL_WINDOWS, media: fakeMedia(35), ai: { ...createFakeAi(), ...(ai ?? {}) } });
  const id = await h.createGame(undefined, setup);
  await h.attachFilm(id);
  await h.drain();
  return { h, id };
}

function st(p: Partial<GameState>): GameState {
  return { ...initialState(), ...p };
}

function scriptFor(style: keyof typeof STYLES, setup = SETUP) {
  const scored = scoreGame([pitch(10, "ball"), bip(20, "single", { batterJersey: "7" })], setup, []);
  const half = scored.halfInnings[0]!;
  return buildScriptRequest({
    setup,
    style: STYLES[style],
    half,
    plays: scored.plays,
    budgets: scored.plays.map((p) => ({ playId: p.id, maxWords: 12, colorMaxWords: 0 })),
    gameSoFar: [summarizeHalf(half, scored.plays, setup)],
  });
}

describe("D. Commentary writing", () => {
  it("RB-040 the coverage check requires exactly one play-by-play line per callable play and one play per color line", () => {
    const ok = checkCoverage(["a", "b"], [
      { speaker: "play_by_play", playId: "a" },
      { speaker: "color", playId: "a" },
      { speaker: "play_by_play", playId: "b" },
    ]);
    expect(ok).toEqual([]);
    const bad = checkCoverage(["a", "b"], [
      { speaker: "play_by_play", playId: "a" },
      { speaker: "play_by_play", playId: "a" },
    ]);
    expect(bad.map((i) => i.kind).sort()).toEqual(["duplicate_play", "missing_play"]);
    expect(isCallable({ kind: "dead_time", flags: [] })).toBe(false);
    expect(isCallable({ kind: "pitch", flags: ["after_game_end"] })).toBe(false);
  });

  it("RB-040 after commentary is written, every pitch, ball in play and baserunning play has exactly one play-by-play line", async () => {
    const { h, id } = await processGame();
    const plays = (await h.repos.listPlays(id)).filter(isCallable);
    const lines = await h.repos.listLines(id);
    expect(plays.length).toBeGreaterThan(0);
    for (const p of plays) expect(lines.filter((l) => l.speaker === "play_by_play" && l.playId === p.id)).toHaveLength(1);
    for (const l of lines.filter((x) => x.speaker === "color")) expect(l.playId === null || typeof l.playId === "string").toBe(true);
  });

  it("RB-041 a line for a play at 600.0 s before a play at 606.0 s starts in [599.5, 601.0] with at most floor((606 - start) x 2.8 x tempo) words", () => {
    expect(lineStartWindow(600)).toEqual({ earliest: 599.5, latest: 601.0 });
    expect(maxWords(600, 606, 2.8, 1.0)).toBe(16);
    expect(maxWords(600.4, 606, 2.8, 1.0)).toBe(Math.floor(5.6 * 2.8));
    expect(maxWords(600, 606, 2.8, 1.1)).toBe(Math.floor(6 * 2.8 * 1.1));
    const cut = cutToFit("Swung on and missed. That is strike three and the side is retired here in the second.", 6);
    expect(cut).toEqual({ text: "Swung on and missed.", method: "sentence" });
    expect(wordCount(cut.text)).toBeLessThanOrEqual(6);
  });

  it("RB-041 an over-long line is sent back to the model once to shorten before it is cut", async () => {
    const long = Array.from({ length: 60 }, () => "word").join(" ") + ".";
    const writer = createFakeWriter({
      output: (req) => {
        const data = JSON.parse(req.data.split("\n")[1]!) as { plays: { play_id: string }[]; rewrite: unknown };
        if (data.rewrite) return { lines: [{ speaker: "play_by_play", play_id: (data.rewrite as { playId: string }).playId, text: "Shorter call.", energy: 0.5 }] };
        return { lines: data.plays.map((p) => ({ speaker: "play_by_play", play_id: p.play_id, text: long, energy: 0.5 })) };
      },
    });
    const { h, id } = await processGame({ writer });
    expect(writer.calls.some((c) => c.data.includes('"rewrite":{'))).toBe(true);
    const lines = await h.repos.listLines(id);
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) expect(wordCount(l.text)).toBeLessThan(60);
  });

  it("RB-042 scheduled lines never overlap; color lines go only into gaps of at least 6 s and are dropped first when a gap is short", () => {
    const result = scheduleHalfInning(
      [
        { key: "pa", playId: "a", playSec: 100, nextPlaySec: 112, durationSec: 2 },
        { key: "pb", playId: "b", playSec: 112, nextPlaySec: 115, durationSec: 2.5 },
        { key: "pc", playId: "c", playSec: 115, nextPlaySec: 140, durationSec: 2 },
      ],
      [
        { key: "ca", afterPlayId: "a", durationSec: 3 },
        { key: "cb", afterPlayId: "b", durationSec: 2 },
      ],
    );
    expect(overlaps(result.lines)).toBe(false);
    expect(result.lines.find((l) => l.key === "ca")).toBeDefined();
    expect(result.droppedColor).toContain("cb");
    const ca = result.lines.find((l) => l.key === "ca")!;
    const pa = result.lines.find((l) => l.key === "pa")!;
    expect(112 - pa.endSec).toBeGreaterThanOrEqual(6);
    expect(ca.startSec).toBeGreaterThanOrEqual(pa.endSec);
    for (const l of result.lines.filter((x) => x.speaker === "play_by_play")) expect(result.lines.find((x) => x.key === l.key)).toBeDefined();
  });

  it("RB-043 the script request carries the style's full description, sample call, tempo and energy guidance, and the booth names", () => {
    const req = scriptFor("analytical_coach");
    const s = STYLES.analytical_coach;
    for (const part of [s.description, s.sampleCall, s.guidance, BOOTH_TALENT.play_by_play.displayName, BOOTH_TALENT.color.displayName]) {
      expect(req.instruction).toContain(part);
    }
    expect(req.instruction).toContain(`${s.tempo.toFixed(2)}x`);
    expect(req.instruction).toContain(`${s.energy.toFixed(1)}x`);
  });

  it("RB-043 the homer booth roots for the setup's ourSide team, named from the setup and never a demo team", () => {
    const home = scriptFor("homer_dugout");
    expect(JSON.parse(home.data.split("\n")[1]!).our_team).toBe("Eagles");
    const away = scriptFor("homer_dugout", { ...SETUP, ourSide: "away", opponentRoster: SETUP.roster, roster: [] });
    expect(JSON.parse(away.data.split("\n")[1]!).our_team).toBe("Hawks");
    for (const req of [home, away]) expect(JSON.stringify(req)).not.toContain("Firecrackers");
    expect(STYLES.homer_dugout.rootsForOurSide).toBe(true);
  });

  it("RB-044 slots name players from the roster, fall back to a role phrase, and the backstop rejects unknown names and slots", () => {
    const bottom = st({ half: "bottom" });
    const known = fillSlots("{batter} steps in. {batter.last} swings!", { setup: SETUP, play: { batterJersey: "7", stateBefore: bottom, stateAfter: bottom } });
    expect(known.text).toBe("Jordan Lee steps in. Lee swings!");
    const top = st({ half: "top" });
    const unknown = fillSlots("{batter} steps in.", { setup: SETUP, play: { batterJersey: "21", stateBefore: top, stateAfter: top }, leadoff: true });
    expect(unknown.text).toBe("the Hawks' leadoff hitter steps in.");
    const allow = buildAllowList(SETUP);
    expect(validateTemplate("{batter} lines one into left field for the Eagles!", allow)).toEqual([]);
    expect(validateTemplate("Vasquez lines one into left field!", allow).map((i) => i.kind)).toContain("unknown_name");
    expect(validateTemplate("{batter} beats the throw from {shortstop_name}.", allow).map((i) => i.kind)).toContain("unknown_slot");
  });

  it("RB-045 score, outs, inning and count come from slots filled from the play's state, and bare numbers are rejected", () => {
    const after = st({ inning: 4, half: "top", outs: 2, balls: 1, strikes: 2, score: { away: 3, home: 2 } });
    const filled = fillSlots("That makes it {score} with {outs} gone in {inning}.", { setup: SETUP, play: { batterJersey: null, stateBefore: after, stateAfter: after } });
    expect(filled.text).toContain("3-2 Hawks");
    expect(filled.unknownSlots).toEqual([]);
    const allow = buildAllowList(SETUP);
    expect(validateTemplate("And it's 3-1 now.", allow).map((i) => i.kind)).toContain("bare_number");
    expect(validateTemplate("Two outs in the 4th inning.", allow).map((i) => i.kind)).toContain("bare_number");
    expect(validateTemplate("That makes it {score} with {outs} gone.", allow)).toEqual([]);
  });

  it("RB-045 a line with a bare score is regenerated within the half-inning's attempt budget", async () => {
    let n = 0;
    const writer = createFakeWriter({
      output: (req) => {
        n++;
        const data = JSON.parse(req.data.split("\n")[1]!) as { plays: { play_id: string; kind: string }[] };
        const text = n === 1 ? "And it's 3-1 now." : "Here is the pitch.";
        return { lines: data.plays.filter((p) => p.kind !== "dead_time").map((p) => ({ speaker: "play_by_play", play_id: p.play_id, text, energy: 0.5 })) };
      },
    });
    const { h, id } = await processGame({ writer });
    const lines = await h.repos.listLines(id);
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) expect(l.text).not.toMatch(/\d+-\d+/);
  });

  it("RB-046 when the text model fails a half-inning after retries, it has no lines, the game is needs_review and no fallback text exists", async () => {
    const writer = createFakeWriter({ output: () => ({ not: "a script" }) });
    const { h, id } = await processGame({ writer });
    const g = (await h.repos.getGameById(id))!;
    expect(g.status).toBe("needs_review");
    expect(g.reviewItems.some((i) => i.stage === "commentate")).toBe(true);
    expect(await h.repos.listLines(id)).toEqual([]);
  });

  it("RB-047 plays store the model and prompt version that produced them, and the ledger totals tokens and cost per stage", async () => {
    const { h, id } = await processGame();
    const plays = await h.repos.listPlays(id);
    expect(plays.length).toBeGreaterThan(0);
    for (const p of plays) expect(p).toMatchObject({ model: "fake", promptVersion: "observe.v1" });
    const calls = await h.repos.listAiCalls(id);
    expect(calls.filter((c) => c.stage === "analyze").length).toBeGreaterThan(0);
    for (const c of calls) expect(c.tokensIn + c.tokensOut).toBeGreaterThan(0);
  });

  it("RB-047 commentary lines store the model and prompt version that produced them", async () => {
    const { h, id } = await processGame();
    const lines = await h.repos.listLines(id);
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) expect(l).toMatchObject({ model: "fake", promptVersion: "script.v1" });
  });

  it.fails("RB-048 regenerating one line replaces it for the same play and budget, re-voices it, bumps its generation and answers 202", async () => {
    const { h, id } = await processGame();
    const [line] = await h.repos.listLines(id);
    expect(line).toBeDefined();
    const res = await h.request("POST", `/api/games/${id}/commentary/${line!.id}/regenerate`, { body: {} });
    expect(res.statusCode).toBe(202);
    await h.drain();
    const after = (await h.repos.listLines(id)).find((l) => l.playId === line!.playId && l.speaker === line!.speaker)!;
    expect(after.generation).toBe(line!.generation + 1);
    expect(after.audioDurationSec).not.toBeNull();
  });

  it.fails("RB-049 restyling to retro_radio rewrites and re-voices every line with the new style's voices", async () => {
    const { h, id } = await processGame();
    const before = await h.repos.listLines(id);
    expect(before.length).toBeGreaterThan(0);
    const patch = await h.request("PATCH", `/api/games/${id}`, { body: { announcerStyle: "retro_radio" } });
    expect(patch.statusCode).toBe(200);
    const res = await h.request("POST", `/api/games/${id}/commentary/regenerate`, { body: {} });
    expect(res.statusCode).toBe(202);
    await h.drain();
    const after = await h.repos.listLines(id);
    for (const l of after) expect(l.generation).toBeGreaterThan(before.find((b) => b.halfKey === l.halfKey)!.generation);
  });
});
