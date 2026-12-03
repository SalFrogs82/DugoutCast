// Spawn wrapper for ffmpeg/ffprobe: an argument array (never a shell string), a timeout, kill on abort,
// progress parsing from `-progress pipe:2`, and only the tail of stderr kept for diagnostics.

import { spawn } from "node:child_process";

export class FfmpegError extends Error {
  readonly exitCode: number | null;
  readonly stderrTail: string;
  constructor(message: string, exitCode: number | null, stderrTail: string) {
    super(message);
    this.name = "FfmpegError";
    this.exitCode = exitCode;
    this.stderrTail = stderrTail;
  }
}

export interface RunOptions {
  timeoutMs?: number;
  signal?: AbortSignal | undefined;
  /** Called with seconds of output processed, parsed from `out_time_us=` progress lines. */
  onProgress?: (outTimeSec: number) => void;
  stdin?: Uint8Array | undefined;
}

export interface RunResult {
  stdout: Buffer;
  stderr: string;
}

export function run(bin: string, args: readonly string[], options: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { shell: false, stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let err = "";
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      fn();
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(() => reject(new FfmpegError(`${bin} timed out`, null, err.slice(-4000))));
    }, options.timeoutMs ?? 3_600_000);
    const onAbort = () => {
      child.kill("SIGKILL");
      finish(() => reject(options.signal?.reason ?? new Error("aborted")));
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout.on("data", (d: Buffer) => out.push(d));
    child.stderr.on("data", (d: Buffer) => {
      const s = d.toString("utf8");
      err = (err + s).slice(-16_000);
      if (options.onProgress) {
        for (const m of s.matchAll(/out_time_us=(\d+)/g)) options.onProgress(Number(m[1]) / 1e6);
      }
    });
    child.on("error", (e) => finish(() => reject(new FfmpegError(`${bin} could not start: ${e.message}`, null, ""))));
    child.on("close", (code) => {
      if (code === 0) finish(() => resolve({ stdout: Buffer.concat(out), stderr: err }));
      else finish(() => reject(new FfmpegError(`${bin} exited with code ${code}`, code, err.slice(-4000))));
    });
    if (options.stdin) child.stdin.end(options.stdin);
    else child.stdin.end();
  });
}
