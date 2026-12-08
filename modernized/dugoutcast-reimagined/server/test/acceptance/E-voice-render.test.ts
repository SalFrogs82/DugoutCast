// Behavior contract section E: voice and render.

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFakeAi, fakePcm } from "../../src/ai/fake/index.ts";
import { buildVoiceRequest } from "../../src/ai/prompts/voice.v1.ts";
import { AI_MISCONFIGURED_MESSAGE } from "../../src/ai/retry.ts";
import { boothFor } from "../../src/domain/booth.ts";
import { buildWebVtt, formatVttTime } from "../../src/domain/captions.ts";
import { STYLES, voiceFor } from "../../src/domain/styles.ts";
import { ANNOUNCER_STYLE_IDS } from "../../src/domain/types.ts";
import { decodeTtsAudio, fitLine, MAX_SPEED_UP, pcmToWav, readWavInfo, speedUpWav, UnsupportedAudioError, wavSamples } from "../../src/media/audio.ts";
import { duckRegions, duckSchedule, renderBroadcast } from "../../src/media/render.ts";
import { encodeTrack, TRACK_SAMPLE_RATE, writeTrackWav } from "../../src/media/track.ts";
import { QUEUES } from "../../src/jobs/queue.ts";
import { tempDir } from "../support/env.ts";
import { createHarness, SETUP, USER_A } from "../support/harness.ts";
import { fakeMedia } from "../support/media.ts";
import { ffprobeJson, makeFilm, meanVolumeDb } from "../support/films.ts";

function tone(seconds: number, rate = TRACK_SAMPLE_RATE): Int16Array {
  const n = Math.round(seconds * rate);
  const s = new Int16Array(n);
  for (let i = 0; i < n; i++) s[i] = Math.round(8000 * Math.sin((2 * Math.PI * 330 * i) / rate)) || 1;
  return s;
}

describe("E. Voice and render", () => {
  it("RB-050 every play-by-play line uses the style's play-by-play voice and every color line its color voice, with energy as direction", () => {
    const style = STYLES.national_tv;
    const pbp = [0.2, 0.6, 1].map((energy) => buildVoiceRequest({ text: "Here it comes.", speaker: "play_by_play", energy, style }));
    const color = [0.2, 0.9].map((energy) => buildVoiceRequest({ text: "Great read.", speaker: "color", energy, style }));
    expect(pbp.map((r) => r.voiceName)).toEqual(["Puck", "Puck", "Puck"]);
    expect(color.map((r) => r.voiceName)).toEqual(["Kore", "Kore"]);
    expect(new Set(pbp.map((r) => r.direction)).size).toBeGreaterThan(1);
    expect(pbp.map((r) => r.energy)).toEqual([0.2, 0.6, 1]);
    for (const id of ANNOUNCER_STYLE_IDS) {
      const s = STYLES[id];
      expect(voiceFor(s, "play_by_play")).toBe(s.pbpVoice);
      expect(voiceFor(s, "color")).toBe(s.colorVoice);
      expect(s.pbpVoice).not.toBe(s.colorVoice);
    }
  });

  it("RB-056 a picked announcer's seat uses that announcer's ElevenLabs voice for every line; an unpicked booth keeps the style's Gemini voices", () => {
    const style = STYLES.national_tv;
    const picked = boothFor({ announcerStyle: "national_tv", voices: { play_by_play: "walt_hensley", color: "kelsey_ward" } });
    expect([picked.play_by_play.displayName, picked.color.displayName]).toEqual(["Walt Hensley", "Kelsey Ward"]);
    expect(picked.play_by_play.voice).toEqual({ provider: "elevenlabs", announcer: "walt_hensley" });
    const ids = { walt_hensley: "WaltVoiceId0001", kelsey_ward: "KelseyVoiceId001" } as const;
    const pbp = [0.2, 1].map((energy) => buildVoiceRequest({ text: "Here it comes.", speaker: "play_by_play", energy, style, voiceName: ids.walt_hensley }));
    const color = [0.2, 0.9].map((energy) => buildVoiceRequest({ text: "Great read.", speaker: "color", energy, style, voiceName: ids.kelsey_ward }));
    expect(pbp.map((r) => r.voiceName)).toEqual(["WaltVoiceId0001", "WaltVoiceId0001"]);
    expect(color.map((r) => r.voiceName)).toEqual(["KelseyVoiceId001", "KelseyVoiceId001"]);
    expect(pbp[1]!.intensity).toBeGreaterThan(pbp[0]!.intensity);

    const plain = boothFor({ announcerStyle: "national_tv" });
    expect([plain.play_by_play.displayName, plain.color.displayName]).toEqual(["Dan Miller", "Jessica Vance"]);
    expect(plain.play_by_play.voice).toEqual({ provider: "gemini", name: "Puck" });
    expect(plain.color.voice).toEqual({ provider: "gemini", name: "Kore" });
  });

  it("RB-056 a game with picked announcers is voiced only in their voices, and its script, captions and booth carry their names", async () => {
    const media = fakeMedia(35);
    const env = { ANALYSIS_WINDOW_SEC: "20", ANALYSIS_OVERLAP_SEC: "5", ELEVENLABS_VOICES_JSON: JSON.stringify({ walt_hensley: "WaltVoiceId0001", kelsey_ward: "KelseyVoiceId001" }) };
    const ai = createFakeAi();
    const h = await createHarness({ env, media, ai });
    try {
      const id = await h.createGame(USER_A, { voices: { play_by_play: "walt_hensley", color: "kelsey_ward" } });
      await h.attachFilm(id);
      const { errors } = await h.drain({ only: [QUEUES.ingest, QUEUES.playback, QUEUES.analyze, QUEUES.score, QUEUES.commentate, QUEUES.assemble] });
      expect(errors).toEqual([]);
      expect(ai.voice.calls).toEqual([]);
      expect(ai.customVoice.calls.length).toBeGreaterThan(0);
      for (const c of ai.customVoice.calls) expect(c.voiceName).toBe(c.speaker === "play_by_play" ? "WaltVoiceId0001" : "KelseyVoiceId001");
      expect(ai.writer.calls[0]!.instruction).toContain("Walt Hensley calls play-by-play");
      expect(ai.writer.calls[0]!.instruction).toContain("Kelsey Ward is the color analyst");
      const captions = await h.repos.getMedia(id, "captions");
      const vtt = await readFile(await h.storage.readableLocation(captions!.storageKey), "utf8");
      expect(vtt).toContain("<v Walt Hensley>");
      expect(vtt).not.toContain("Dan Miller");
      const game = (await h.request("GET", `/api/games/${id}`)).json();
      expect(game.booth).toEqual({
        play_by_play: { displayName: "Walt Hensley", roleLabel: "Play-by-Play" },
        color: { displayName: "Kelsey Ward", roleLabel: "Color Analyst" },
      });
    } finally {
      await h.close();
    }
  });

  it("RB-056 the setup takes only announcers whose voices are set up, and two different ones; the list offers exactly those with a preselected pair", async () => {
    const off = await createHarness();
    try {
      const res = await off.request("POST", "/api/games", { body: { ...SETUP, voices: { play_by_play: "ray_donnelly", color: "erin_matthews" } } });
      expect(res.statusCode).toBe(422);
      expect((await off.request("GET", "/api/announcers")).json()).toMatchObject({ announcers: [], defaultPick: null });
    } finally {
      await off.close();
    }
    const env = { ELEVENLABS_VOICES_JSON: JSON.stringify({ ray_donnelly: "RayVoiceId00001", erin_matthews: "ErinVoiceId0001", hank_purcell: "HankVoiceId0001" }) };
    const h = await createHarness({ env });
    try {
      const list = (await h.request("GET", "/api/announcers")).json();
      expect(list.announcers.map((a: { id: string; name: string }) => [a.id, a.name])).toEqual([
        ["ray_donnelly", "Ray Donnelly"],
        ["erin_matthews", "Erin Matthews"],
        ["hank_purcell", "Hank Purcell"],
      ]);
      expect(list.announcers[0]).toMatchObject({ suggestedRole: "play_by_play", description: expect.any(String) });
      expect(JSON.stringify(list)).not.toContain("RayVoiceId00001");
      expect(list.defaultPick).toEqual({ play_by_play: "ray_donnelly", color: "erin_matthews" });

      const same = await h.request("POST", "/api/games", { body: { ...SETUP, voices: { play_by_play: "ray_donnelly", color: "ray_donnelly" } } });
      expect(same.statusCode).toBe(422);
      const notSetUp = await h.request("POST", "/api/games", { body: { ...SETUP, voices: { play_by_play: "ray_donnelly", color: "kelsey_ward" } } });
      expect(notSetUp.statusCode).toBe(422);
      const ok = await h.request("POST", "/api/games", { body: { ...SETUP, voices: { play_by_play: "hank_purcell", color: "erin_matthews" } } });
      expect(ok.statusCode).toBe(201);
      expect(ok.json().booth.play_by_play.displayName).toBe("Hank Purcell");
      const patched = await h.request("PATCH", `/api/games/${ok.json().id}`, { body: { voices: { play_by_play: "walt_hensley", color: "erin_matthews" } } });
      expect(patched.statusCode).toBe(422);
    } finally {
      await h.close();
    }
  });

  it("RB-056 if a picked announcer's voice is no longer set up when lines are voiced, the game fails with the setup message instead of switching voices", async () => {
    const ai = createFakeAi();
    const h = await createHarness({ env: { ANALYSIS_WINDOW_SEC: "20", ANALYSIS_OVERLAP_SEC: "5" }, media: fakeMedia(35), ai });
    try {
      const g = await h.repos.createGame(USER_A.userId, { ...SETUP, voices: { play_by_play: "ray_donnelly", color: "erin_matthews" } });
      await h.attachFilm(g.id);
      await h.drain();
      const after = (await h.repos.getGameById(g.id))!;
      expect(after.status).toBe("failed");
      expect(after.failedStage).toBe("commentate");
      expect(after.error).toBe(AI_MISCONFIGURED_MESSAGE);
      expect(ai.voice.calls).toEqual([]);
      expect(ai.customVoice.calls).toEqual([]);
    } finally {
      await h.close();
    }
  });

  it("RB-051 raw 16-bit PCM becomes a valid WAV whose measured duration equals samples / rate within 10 ms", async () => {
    const pcm = fakePcm("A sharp ground ball up the middle and into center field for a base hit");
    const samples = pcm.length / 2;
    for (const mime of ["audio/L16;codec=pcm;rate=24000", "audio/L16;rate=24000"]) {
      const decoded = decodeTtsAudio(pcm, mime);
      expect(decoded.sampleRate).toBe(24_000);
      expect(Math.abs(decoded.durationSec - samples / 24_000)).toBeLessThanOrEqual(0.01);
      expect(Math.abs(readWavInfo(decoded.wav).durationSec - samples / 24_000)).toBeLessThanOrEqual(0.01);
      const path = join(tempDir("dc-e-"), "line.wav");
      await writeFile(path, decoded.wav);
      const probed = await ffprobeJson(path);
      expect(Math.abs(Number(probed.format.duration) - samples / 24_000)).toBeLessThanOrEqual(0.01);
    }
  });

  it("RB-051 audio labelled with an unknown format fails the line instead of being stored mislabelled", () => {
    const pcm = fakePcm("Strike three");
    expect(() => decodeTtsAudio(pcm, "audio/x-mystery")).toThrow(UnsupportedAudioError);
    expect(() => decodeTtsAudio(pcm, "audio/L16")).toThrow(UnsupportedAudioError);
    expect(() => decodeTtsAudio(pcm.subarray(0, 3), "audio/L16;rate=24000")).toThrow(UnsupportedAudioError);
  });

  it("RB-052 an overrunning play-by-play line is sped up (at most 1.15x), else rewritten once; a color line that does not fit is dropped", () => {
    const sped = fitLine({ durationSec: 4.6, slotSec: 4.2, speaker: "play_by_play", rewritten: false });
    expect(sped.action).toBe("speed_up");
    expect(sped.action === "speed_up" && sped.tempo).toBeLessThanOrEqual(MAX_SPEED_UP);
    expect(sped.action === "speed_up" && 4.6 / sped.tempo).toBeLessThanOrEqual(4.2 + 1e-6);
    expect(fitLine({ durationSec: 5.2, slotSec: 4.2, speaker: "play_by_play", rewritten: false })).toEqual({ action: "rewrite" });
    const afterRewrite = fitLine({ durationSec: 5.2, slotSec: 4.2, speaker: "play_by_play", rewritten: true });
    expect(afterRewrite.action === "speed_up" && afterRewrite.tempo).toBe(MAX_SPEED_UP);
    expect(fitLine({ durationSec: 5.2, slotSec: 4.2, speaker: "color", rewritten: false })).toEqual({ action: "drop" });
    expect(fitLine({ durationSec: 3.9, slotSec: 4.2, speaker: "color", rewritten: false })).toEqual({ action: "keep", tempo: 1 });
  });

  it("RB-052 a sped-up line keeps its sample rate and lasts duration / tempo (within 30 ms)", async () => {
    const dir = tempDir("dc-e-");
    const input = join(dir, "line.wav");
    await writeFile(input, pcmToWav(new Uint8Array(tone(4.6).buffer), TRACK_SAMPLE_RATE));
    const output = join(dir, "line-fast.wav");
    await speedUpWav(input, output, 1.1);
    const { samples, sampleRate } = wavSamples(new Uint8Array(await readFile(output)));
    expect(sampleRate).toBe(TRACK_SAMPLE_RATE);
    expect(Math.abs(samples.length / sampleRate - 4.6 / 1.1)).toBeLessThanOrEqual(0.03);
  });

  it("RB-053 the commentary track is one file of duration D (±50 ms), each line starting at its startSec (±20 ms), silent elsewhere", async () => {
    const dir = tempDir("dc-e-");
    const D = 12.5;
    const lines = [
      { startSec: 1.25, samples: tone(1.0) },
      { startSec: 6.4, samples: tone(2.0) },
    ];
    const wavPath = join(dir, "track.wav");
    await writeTrackWav(lines, D, wavPath);
    const { samples, sampleRate } = wavSamples(new Uint8Array(await readFile(wavPath)));
    expect(Math.abs(samples.length / sampleRate - D)).toBeLessThanOrEqual(0.05);
    const firstNonZeroAfter = (t: number) => {
      for (let i = Math.max(0, Math.floor(t * sampleRate)); i < samples.length; i++) if (samples[i] !== 0) return i / sampleRate;
      return Infinity;
    };
    expect(Math.abs(firstNonZeroAfter(0) - 1.25)).toBeLessThanOrEqual(0.02);
    expect(Math.abs(firstNonZeroAfter(2.3) - 6.4)).toBeLessThanOrEqual(0.02);
    const silent = samples.subarray(Math.round(2.3 * sampleRate), Math.round(6.3 * sampleRate));
    expect(silent.every((x) => x === 0)).toBe(true);
    expect(samples.subarray(Math.round(8.5 * sampleRate)).every((x) => x === 0)).toBe(true);

    const m4a = join(dir, "track.m4a");
    await encodeTrack(wavPath, m4a);
    const probed = await ffprobeJson(m4a);
    expect(probed.streams[0]!.codec_name).toBe("aac");
    expect(Math.abs(Number(probed.format.duration) - D)).toBeLessThanOrEqual(0.05);
  });

  it("RB-054 the broadcast MP4 has the film's video, the commentary track, field audio ducked >= 10 dB under speech, and the film's duration within 0.1 s", async () => {
    const dir = tempDir("dc-e-");
    const film = await makeFilm(dir, "film.mp4", { durationSec: 6 });
    const wav = join(dir, "track.wav");
    await writeTrackWav([{ startSec: 1, samples: tone(2) }], 6, wav);
    const track = join(dir, "track.m4a");
    await encodeTrack(wav, track);
    const out = join(dir, "broadcast.mp4");
    await renderBroadcast({ playbackPath: film, commentaryTrackPath: track, lineTimes: [{ startSec: 1, endSec: 3 }], outputPath: out });
    const probed = await ffprobeJson(out);
    expect(probed.streams.map((s) => s.codec_type).sort()).toEqual(["audio", "video"]);
    expect(Math.abs(Number(probed.format.duration) - 6)).toBeLessThanOrEqual(0.1);
  });

  it("RB-054 while a line is speaking, the field audio is at least 10 dB quieter than where nobody speaks", async () => {
    const dir = tempDir("dc-e-");
    const film = await makeFilm(dir, "film.mp4", { durationSec: 6 });
    const wav = join(dir, "silent.wav");
    await writeTrackWav([], 6, wav); // a silent track, so what is measured is the field audio alone
    const track = join(dir, "silent.m4a");
    await encodeTrack(wav, track);
    const out = join(dir, "broadcast.mp4");
    await renderBroadcast({ playbackPath: film, commentaryTrackPath: track, lineTimes: [{ startSec: 1, endSec: 3 }], outputPath: out });
    const underSpeech = await meanVolumeDb(out, 1.3, 1.4);
    const clear = await meanVolumeDb(out, 4.0, 1.5);
    expect(clear - underSpeech).toBeGreaterThanOrEqual(10);
  });

  it("RB-054 lines closer than two ramps duck as one region; the gain ramps down before speech and back up after it", () => {
    expect(duckRegions([{ startSec: 5, endSec: 7 }, { startSec: 1, endSec: 2 }, { startSec: 2.2, endSec: 3 }], 0.15)).toEqual([
      { startSec: 1, endSec: 3 },
      { startSec: 5, endSec: 7 },
    ]);
    const g = 10 ** (-12 / 20);
    const steps = duckSchedule([{ startSec: 1, endSec: 2 }], { duckDb: 12, rampMs: 150 });
    expect(steps.every((s) => s.gain >= g - 1e-9 && s.gain <= 1)).toBe(true);
    const ducked = steps.filter((s) => Math.abs(s.gain - g) < 1e-9);
    expect(ducked).toHaveLength(1);
    expect(ducked[0]!.tSec).toBeGreaterThanOrEqual(0.85);
    expect(ducked[0]!.tSec).toBeLessThanOrEqual(1);
    const last = steps[steps.length - 1]!;
    expect(last.gain).toBe(1);
    expect(last.tSec).toBeGreaterThan(2);
    expect(last.tSec).toBeLessThanOrEqual(2.15 + 1e-9);
  });

  it("RB-054 once a game is ready its broadcast renders on its own (queued, then done) with every line's time ducked", async () => {
    const media = fakeMedia(35);
    const h = await createHarness({ env: { ANALYSIS_WINDOW_SEC: "20", ANALYSIS_OVERLAP_SEC: "5" }, media });
    try {
      const id = await h.createGame();
      await h.attachFilm(id);
      await h.drain({ only: [QUEUES.ingest, QUEUES.playback, QUEUES.analyze, QUEUES.score, QUEUES.commentate, QUEUES.assemble] });
      expect((await h.repos.getGameById(id))!.broadcastStatus).toBe("queued");
      await h.drain();
      const g = (await h.repos.getGameById(id))!;
      expect(g.broadcastStatus).toBe("done");
      expect(await h.repos.getMedia(id, "broadcast_mp4")).toMatchObject({ contentType: "video/mp4" });
      const lines = await h.repos.listLines(id);
      expect(lines.length).toBeGreaterThan(0);
      expect(media.renders).toHaveLength(1);
      expect(media.renders[0]!.lineTimes).toEqual(lines.map((l) => ({ startSec: l.startSec, endSec: l.endSec })));
    } finally {
      await h.close();
    }
  });

  it("RB-054 end to end on real FFmpeg: a film becomes a ready game with a commentary track, captions and a broadcast MP4 of the film's length", async () => {
    const dir = tempDir("dc-e-");
    const film = await makeFilm(dir, "game.mp4", { durationSec: 30 });
    const h = await createHarness({ env: { ANALYSIS_WINDOW_SEC: "20", ANALYSIS_OVERLAP_SEC: "5" } });
    try {
      const id = await h.createGame();
      await h.attachFilm(id, film);
      const { errors } = await h.drain();
      expect(errors).toEqual([]);
      const g = (await h.repos.getGameById(id))!;
      expect(["ready", "needs_review"]).toContain(g.status);
      expect(g.broadcastStatus).toBe("done");
      expect((await h.repos.listLines(id)).length).toBeGreaterThan(0);
      for (const kind of ["commentary_track", "captions", "broadcast_mp4"] as const) expect(await h.repos.getMedia(id, kind)).not.toBeNull();
      const mp4 = await h.repos.getMedia(id, "broadcast_mp4");
      const probed = await ffprobeJson(await h.storage.readableLocation(mp4!.storageKey));
      expect(probed.streams.map((s) => s.codec_type).sort()).toEqual(["audio", "video"]);
      expect(Math.abs(Number(probed.format.duration) - 30)).toBeLessThanOrEqual(0.1);
    } finally {
      await h.close();
    }
  }, 60_000);

  it("RB-055 captions are WebVTT with one cue per line, HH:MM:SS.mmm times and the speaker as a voice tag", () => {
    expect(formatVttTime(3725.4)).toBe("01:02:05.400");
    expect(formatVttTime(0)).toBe("00:00:00.000");
    const vtt = buildWebVtt([
      { speaker: "color", text: "Great read on that ball.", startSec: 3725.4, endSec: 3728.0 },
      { speaker: "play_by_play", text: "Grounder to short <and> the throw is in time.", startSec: 3720.0, endSec: 3723.1 },
    ]);
    expect(vtt.startsWith("WEBVTT")).toBe(true);
    const cues = vtt.split("\n\n").slice(1).filter((c) => c.trim());
    expect(cues).toHaveLength(2);
    expect(cues[0]).toContain("01:02:00.000 --> 01:02:03.100");
    expect(cues[0]).toContain("<v Dan Miller>");
    expect(cues[0]).toContain("&lt;and&gt;");
    expect(cues[1]).toContain("01:02:05.400 --> 01:02:08.000");
    expect(cues[1]).toContain("<v Jessica Vance>");
  });
});
