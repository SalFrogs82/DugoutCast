// Worker process: pg-boss consumers for the stage jobs, game deletion and the crons. Exits with a configuration error
// naming the variable when GEMINI_API_KEY is missing (RB-060) or AI_PROVIDER=fake in production (RB-070).

import { ConfigError, loadConfig } from "./config.ts";
import { ensureQueues } from "./jobs/queue.ts";
import { registerWorkers } from "./jobs/worker.ts";
import { createLogger } from "./logger.ts";
import { createMailer } from "./mail.ts";
import { createInfra, createWorkerContext } from "./wiring.ts";

const log = createLogger();

async function main() {
  const config = loadConfig(process.env, "worker");
  const infra = createInfra(config);
  infra.boss.on("error", (e: Error) => log.error({ err: { name: e.name, message: e.message } }, "pg-boss error"));
  await infra.boss.start();
  await ensureQueues(infra.boss);
  const { ctx } = createWorkerContext(config, infra, log);
  await registerWorkers(infra.boss, { ctx, mailer: createMailer(config, log) });
  log.info({ provider: config.ai.provider }, "worker started");

  const shutdown = async () => {
    await infra.boss.stop({ graceful: true, timeout: 60_000 });
    await infra.pool.end();
    process.exit(0);
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

main().catch((e) => {
  if (e instanceof ConfigError) log.fatal({ variables: e.variables }, e.message);
  else log.fatal({ err: { name: (e as Error).name, message: (e as Error).message } }, "worker failed to start");
  process.exit(1);
});
