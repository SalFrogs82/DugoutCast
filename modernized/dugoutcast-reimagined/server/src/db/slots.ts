// Global concurrency slots per model, held as Postgres advisory locks so the limit holds across worker replicas
// (critique M2). A slot is (hash(model), i) for i < perModel; the lock lives on a dedicated pooled connection for
// the duration of the call.

import { createHash } from "node:crypto";
import type pg from "pg";
import type { SlotPort } from "../ai/guard.ts";

function modelKey(model: string): number {
  return createHash("sha256").update(`dugoutcast-slot:${model}`).digest().readInt32BE(0);
}

export function createPgSlots(pool: pg.Pool, perModel: (model: string) => number, pollMs = 250): SlotPort {
  return {
    async acquire(model, signal) {
      const client = await pool.connect();
      const key = modelKey(model);
      try {
        for (;;) {
          if (signal?.aborted) throw signal.reason;
          for (let i = 0; i < perModel(model); i++) {
            const r = await client.query<{ ok: boolean }>("select pg_try_advisory_lock($1, $2) as ok", [key, i]);
            if (r.rows[0]?.ok) {
              let released = false;
              return async () => {
                if (released) return;
                released = true;
                try {
                  await client.query("select pg_advisory_unlock($1, $2)", [key, i]);
                } finally {
                  client.release();
                }
              };
            }
          }
          await new Promise((r) => setTimeout(r, pollMs + Math.floor(Math.random() * pollMs)));
        }
      } catch (e) {
        client.release();
        throw e;
      }
    },
  };
}
