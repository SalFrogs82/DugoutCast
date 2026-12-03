// A MediaPort stand-in for pipeline tests that do not need real FFmpeg: probe reports a fixed film, clips, the
// encoded track and the broadcast are placeholder files, and a speed-up drops samples. Media behaviour itself is tested with real FFmpeg in A-upload-ingest and E-voice-render.

import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MediaPort } from "../../src/jobs/context.ts";
import { pcmToWav, wavSamples } from "../../src/media/audio.ts";
import type { ProbeResult } from "../../src/media/probe.ts";
import type { RenderInput } from "../../src/media/render.ts";

export function fakeProbe(durationSec: number): ProbeResult {
  return {
    durationSec,
    container: "mov,mp4,m4a,3gp,3g2,mj2",
    video: { codec: "h264", width: 1920, height: 1080, rotation: 0, fps: 30 },
    audio: { codec: "aac", sampleRate: 48_000, channels: 2 },
  };
}

export function fakeMedia(durationSec: number): MediaPort & { clips: number[]; renders: RenderInput[] } {
  const clips: number[] = [];
  const renders: RenderInput[] = [];
  return {
    clips,
    renders,
    async probe() {
      return fakeProbe(durationSec);
    },
    async playbackCopy(_input, output) {
      await writeFile(output, "placeholder playback copy");
    },
    async poster(_input, output) {
      await writeFile(output, "placeholder poster");
    },
    async cutClip(_game, window) {
      clips.push(window.idx);
      const dir = await mkdtemp(join(tmpdir(), "dc-clip-"));
      const path = join(dir, "window.mp4");
      await writeFile(path, `placeholder clip ${window.idx}`);
      return { path, mimeType: "video/mp4", cleanup: () => rm(dir, { recursive: true, force: true }) };
    },
    async speedUp(input, output, tempo) {
      // Drops samples instead of time-stretching: right duration, no FFmpeg.
      const { samples, sampleRate } = wavSamples(new Uint8Array(await readFile(input)));
      const out = new Int16Array(Math.round(samples.length / tempo));
      for (let i = 0; i < out.length; i++) out[i] = samples[Math.min(samples.length - 1, Math.floor(i * tempo))]!;
      await writeFile(output, pcmToWav(new Uint8Array(out.buffer), sampleRate));
    },
    async encodeTrack(wavPath, outPath) {
      await copyFile(wavPath, outPath);
    },
    async renderBroadcast(input) {
      renders.push(input);
      await writeFile(input.outputPath, "placeholder broadcast");
    },
  };
}
