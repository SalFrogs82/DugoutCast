// pino JSON logs with gameId, stage and job (NFR-14). Never log roster names, prompt bodies, signed URLs or secrets.

import { pino, type Logger } from "pino";

export type { Logger };

export function createLogger(level: string = process.env.LOG_LEVEL ?? "info"): Logger {
  return pino({
    level,
    redact: {
      paths: ["req.headers.cookie", "req.headers.authorization", "*.apiKey", "*.secret", "*.password", "*.url", "*.setup", "*.roster"],
      censor: "[redacted]",
    },
  });
}

export function silentLogger(): Logger {
  return pino({ level: "silent" });
}
