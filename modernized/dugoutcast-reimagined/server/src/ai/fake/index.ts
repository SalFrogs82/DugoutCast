// Deterministic fakes for the three AI ports. `AI_PROVIDER=fake` runs the whole pipeline locally with no key and
// no cost (refused in production, RB-070); every call is recorded with model "fake".

import { FAKE_MODEL } from "../../domain/cost.ts";
import type { AiPorts, ModelCall, ObserveInput, ScriptWriter, SynthesizedAudio, Voice, VideoObserver } from "../ports.ts";
import type { ScriptRequest } from "../prompts/script.v1.ts";
import type { VoiceRequest } from "../prompts/voice.v1.ts";

export interface FakeObserver extends VideoObserver {
  readonly uploadedFiles: string[];
  readonly deletedFiles: string[];
  readonly calls: ObserveInput[];
}

/** Default observation: a short, plausible at-bat every 30 s of film (ball, strike, foul, then a groundout). */
export function defaultObservation(durationSec: number): unknown {
  const events: unknown[] = [];
  const results = ["ball", "called_strike", "foul", "in_play"] as const;
  let i = 0;
  for (let t = 5; t + 2 < durationSec; t += 7.5) {
    const r = results[i % results.length]!;
    events.push({
      t: Math.round(t * 10) / 10,
      t_end: Math.round((t + 2) * 10) / 10,
      kind: "pitch",
      pitch_result: r,
      outcome: null,
      batter_jersey: null,
      fielders: [],
      runner_moves: [],
      runs: 0,
      outs_on_play: 0,
      bunt_attempt: false,
      confidence: 0.9,
      description: `pitch: ${r}`,
    });
    if (r === "in_play") {
      events.push({
        t: Math.round((t + 0.5) * 10) / 10,
        t_end: Math.round((t + 4) * 10) / 10,
        kind: "ball_in_play",
        pitch_result: null,
        outcome: "groundout",
        batter_jersey: null,
        fielders: [],
        runner_moves: [{ from: "batter", to: "out" }],
        runs: 0,
        outs_on_play: 1,
        bunt_attempt: false,
        confidence: 0.85,
        description: "ground ball, out at first",
      });
    }
    i++;
  }
  return { events, scoreboard: [] };
}

export function createFakeObserver(
  options: { output?: (input: ObserveInput) => unknown | Promise<unknown>; usage?: { tokensIn: number; tokensOut: number } } = {},
): FakeObserver {
  const uploadedFiles: string[] = [];
  const deletedFiles: string[] = [];
  const calls: ObserveInput[] = [];
  let n = 0;
  return {
    model: FAKE_MODEL,
    uploadedFiles,
    deletedFiles,
    calls,
    async observeWindow(input) {
      calls.push(input);
      const fileId = `files/fake-${input.request.clip.windowIdx}-${++n}`;
      uploadedFiles.push(fileId);
      await input.onProviderFile?.(fileId);
      const output = options.output ? await options.output(input) : defaultObservation(input.request.clip.durationSec);
      return { output, model: FAKE_MODEL, usage: options.usage ?? { tokensIn: 1000, tokensOut: 200 } } satisfies ModelCall<unknown>;
    },
    async deleteFile(id) {
      deletedFiles.push(id);
    },
  };
}

function templateFor(kind: string, pitchResult: string | null, outcome: string | null): string {
  if (kind === "pitch") {
    switch (pitchResult) {
      case "ball":
        return "Just missed, ball.";
      case "called_strike":
        return "Strike, caught looking.";
      case "swinging_strike":
        return "Swing and a miss!";
      case "foul":
        return "Fouled back out of play.";
      case "foul_tip":
        return "Tipped and held!";
      case "hit_by_pitch":
        return "That one got {batter.last}!";
      default:
        return "Here's the pitch to {batter}.";
    }
  }
  if (kind === "ball_in_play") return outcome === "groundout" ? "Bouncer to short, and {batter.last} is out at first." : "Put in play by {batter}!";
  return "Runners on the move!";
}

export function createFakeWriter(options: { output?: (request: ScriptRequest) => unknown | Promise<unknown> } = {}): ScriptWriter & { calls: ScriptRequest[] } {
  const calls: ScriptRequest[] = [];
  return {
    model: FAKE_MODEL,
    calls,
    async writeHalfInning({ request }) {
      calls.push(request);
      if (options.output) return { output: await options.output(request), model: FAKE_MODEL, usage: { tokensIn: 800, tokensOut: 300 } };
      const data = JSON.parse(request.data.split("\n")[1]!.replace(/\\u003c/g, "<").replace(/\\u003e/g, ">").replace(/\\u0026/g, "&")) as {
        plays: { play_id: string; kind: string; pitch_result: string | null; outcome: string | null }[];
      };
      const lines = data.plays
        .filter((p) => p.kind === "pitch" || p.kind === "ball_in_play" || p.kind === "baserunning")
        .map((p) => ({ speaker: "play_by_play", play_id: p.play_id, text: templateFor(p.kind, p.pitch_result, p.outcome), energy: 0.6 }));
      return { output: { lines }, model: FAKE_MODEL, usage: { tokensIn: 800, tokensOut: 300 } };
    },
  };
}

/** 16-bit mono PCM of a quiet tone, as long as the words take to say at 2.8 words per second. */
export function fakePcm(text: string, sampleRate = 24_000): Uint8Array {
  const words = text.split(/\s+/).filter(Boolean).length;
  const seconds = Math.max(0.4, words / 2.8);
  const samples = Math.round(seconds * sampleRate);
  const buf = new Uint8Array(samples * 2);
  const view = new DataView(buf.buffer);
  for (let i = 0; i < samples; i++) view.setInt16(i * 2, Math.round(3000 * Math.sin((2 * Math.PI * 220 * i) / sampleRate)), true);
  return buf;
}

export function createFakeVoice(): Voice & { calls: VoiceRequest[] } {
  const calls: VoiceRequest[] = [];
  return {
    model: FAKE_MODEL,
    calls,
    async synthesize({ request }) {
      calls.push(request);
      const audio = fakePcm(request.text);
      const out: SynthesizedAudio = { audio, mimeType: "audio/L16;codec=pcm;rate=24000" };
      return { output: out, model: FAKE_MODEL, usage: { tokensIn: 50, tokensOut: 0, audioSec: audio.length / 2 / 24_000 } };
    },
  };
}

/** Fakes for every port; customVoice stands in for ElevenLabs (whether announcers are offered is config, RB-056). */
export function createFakeAi(): AiPorts & {
  observer: FakeObserver;
  writer: ReturnType<typeof createFakeWriter>;
  voice: ReturnType<typeof createFakeVoice>;
  customVoice: ReturnType<typeof createFakeVoice>;
} {
  return { observer: createFakeObserver(), writer: createFakeWriter(), voice: createFakeVoice(), customVoice: createFakeVoice() };
}
