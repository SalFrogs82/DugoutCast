// Phase 0 feasibility harness (REIMAGINED_ARCHITECTURE.md "Phase 0"): observe.v1 on a local film with the real
// Gemini video adapter. No services, no database. Prints the scored play log and, given a hand-labelled pitch log,
// pitch recall/precision, timestamp error p50/p90, wall time and AI cost scaled to a 2-hour game.
//
//   GEMINI_API_KEY=... AI_PRICES_JSON='{...}' node scripts/feasibility.ts film.mp4 [labels.json] [--home Eagles --away Hawks]
//
// labels.json: [{ "t": 65.0, "pitchResult": "ball" }, ...] (seconds from the start of the film).
// The API key is read from the environment only and never printed.

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createGeminiObserver } from "../src/ai/gemini/index.ts";
import { buildObserveRequest } from "../src/ai/prompts/observe.v1.ts";
import { withRetry } from "../src/ai/retry.ts";
import { observationSchema, parseModelOutput } from "../src/ai/schemas.ts";
import { costUsd, hasPrice, type PriceTable } from "../src/domain/cost.ts";
import { scoreGame } from "../src/domain/engine/replay.ts";
import { mergeWindowPlays } from "../src/domain/merge.ts";
import type { GameSetup, Play } from "../src/domain/types.ts";
import { planWindows } from "../src/domain/windows.ts";
import { mapObservation } from "../src/jobs/stages/analyze.ts";
import { eventToPlay } from "../src/jobs/stages/score.ts";
import { cutWindowClip } from "../src/media/clip.ts";
import { probe } from "../src/media/probe.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    home: { type: "string", default: "Home" },
    away: { type: "string", default: "Away" },
    window: { type: "string", default: process.env.ANALYSIS_WINDOW_SEC ?? "480" },
    overlap: { type: "string", default: process.env.ANALYSIS_OVERLAP_SEC ?? "20" },
    fps: { type: "string", default: process.env.ANALYSIS_FPS ?? "2" },
    resolution: { type: "string", default: process.env.ANALYSIS_MEDIA_RESOLUTION ?? "low" },
    tolerance: { type: "string", default: "1.5" },
  },
});

const [filmPath, labelsPath] = positionals;
const apiKey = process.env.GEMINI_API_KEY;
if (!filmPath || !apiKey) {
  console.error("usage: GEMINI_API_KEY=... node scripts/feasibility.ts film.mp4 [labels.json] (GEMINI_API_KEY must be set)");
  process.exit(2);
}
const model = process.env.GEMINI_VIDEO_MODEL ?? "gemini-4-hydrogen";
const prices = JSON.parse(process.env.AI_PRICES_JSON ?? "{}") as PriceTable;
const observer = createGeminiObserver({ apiKey, videoModel: model, textModel: model, ttsModel: model });
const setup: GameSetup = {
  homeTeam: values.home!,
  awayTeam: values.away!,
  roster: [],
  opponentRoster: [],
  scheduledInnings: 7,
  announcerStyle: "national_tv",
  tiebreakerRunner: true,
};

const started = Date.now();
const probed = await probe(filmPath);
const windows = planWindows(probed.durationSec, Number(values.window), Number(values.overlap));
const work = await mkdtemp(join(tmpdir(), "dc-feasibility-"));
const candidates: Play[] = [];
let tokensIn = 0;
let tokensOut = 0;
let failedWindows = 0;
try {
  for (const w of windows) {
    const clip = join(work, `w${w.idx}.mp4`);
    await cutWindowClip(filmPath, clip, w);
    const request = buildObserveRequest({ setup, window: w, fps: Number(values.fps), mediaResolution: values.resolution as "low" });
    let ok = false;
    for (let attempt = 0; attempt < 3 && !ok; attempt++) {
      let fileId: string | null = null;
      try {
        const call = await withRetry((signal) =>
          observer.observeWindow({ request, clipPath: clip, mimeType: "video/mp4", signal, onProviderFile: async (id) => void (fileId = id) }),
        );
        tokensIn += call.usage.tokensIn;
        tokensOut += call.usage.tokensOut;
        const parsed = parseModelOutput(observationSchema, call.output);
        if (!parsed.ok) {
          console.error(`window ${w.idx}: ${parsed.error}`);
          continue;
        }
        const mapped = mapObservation(parsed.value, w);
        mapped.events.forEach((e) => candidates.push(eventToPlay(e, w.idx, call.model, request.promptVersion)));
        ok = true;
      } finally {
        if (fileId) await observer.deleteFile(fileId).catch(() => undefined);
      }
    }
    if (!ok) failedWindows++;
    await rm(clip, { force: true });
    console.error(`window ${w.idx + 1}/${windows.length} ${ok ? "done" : "FAILED"}`);
  }
} finally {
  await rm(work, { recursive: true, force: true });
}

const scored = scoreGame(mergeWindowPlays(candidates), setup, []);
const wallSec = (Date.now() - started) / 1000;
const cost = hasPrice(model, prices) ? costUsd(model, { tokensIn, tokensOut }, prices) : null;
const scale = 7200 / probed.durationSec;
const report: Record<string, unknown> = {
  film: { durationSec: probed.durationSec, windows: windows.length, failedWindows },
  model,
  plays: scored.plays.length,
  pitches: scored.plays.filter((p) => p.kind === "pitch").length,
  finalState: scored.finalState,
  wallSec,
  wallSecPer2h: Math.round(wallSec * scale),
  tokens: { in: tokensIn, out: tokensOut },
  costUsd: cost,
  costUsdPer2h: cost === null ? "set AI_PRICES_JSON for this model" : Math.round(cost * scale * 100) / 100,
  jerseyReadRate: scored.plays.length ? scored.plays.filter((p) => p.batterJersey).length / scored.plays.length : 0,
};

if (labelsPath) {
  const labels = JSON.parse(await readFile(labelsPath, "utf8")) as { t: number; pitchResult: string }[];
  const tol = Number(values.tolerance);
  const detected = scored.plays.filter((p) => p.kind === "pitch");
  const used = new Set<number>();
  const errors: number[] = [];
  let matched = 0;
  for (const l of labels) {
    let best = -1;
    for (let i = 0; i < detected.length; i++) {
      if (used.has(i)) continue;
      const d = Math.abs(detected[i]!.tStartSec - l.t);
      if (d <= tol && (best === -1 || d < Math.abs(detected[best]!.tStartSec - l.t))) best = i;
    }
    if (best >= 0) {
      used.add(best);
      matched++;
      errors.push(Math.abs(detected[best]!.tStartSec - l.t));
    }
  }
  errors.sort((a, b) => a - b);
  const pct = (q: number) => (errors.length ? errors[Math.min(errors.length - 1, Math.floor(q * errors.length))]! : null);
  report.labels = {
    pitchRecall: labels.length ? matched / labels.length : null,
    pitchPrecision: detected.length ? matched / detected.length : null,
    timestampErrorP50: pct(0.5),
    timestampErrorP90: pct(0.9),
  };
}

console.log(JSON.stringify({ report, playLog: scored.plays.map((p) => ({ t: p.tStartSec, kind: p.kind, pitchResult: p.pitchResult, outcome: p.outcome, batter: p.batterJersey, after: p.stateAfter, flags: p.flags })) }, null, 2));
