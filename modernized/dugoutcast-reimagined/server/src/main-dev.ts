// Development: api and worker in one process (npm run dev). Set AI_PROVIDER=fake to run the pipeline with no key and
// no cost; STORAGE_DRIVER=local keeps files under ${DATA_DIR}.

import { buildApp } from "./api/app.ts";
import { createBetterAuthPort } from "./api/auth.ts";
import { ConfigError, loadConfig } from "./config.ts";
import { runMigrations } from "./db/client.ts";
import { ensureQueues } from "./jobs/queue.ts";
import { registerWorkers } from "./jobs/worker.ts";
import { createLogger } from "./logger.ts";
import { createMailer } from "./mail.ts";
import { createInfra, createWorkerContext } from "./wiring.ts";

const log = createLogger(process.env.LOG_LEVEL ?? "debug");

async function main() {
  const config = loadConfig(process.env, "dev");
  if (config.env === "production") throw new ConfigError("main-dev.ts is for development only", ["NODE_ENV"]);
  const infra = createInfra(config);
  await runMigrations(infra.db);
  await infra.boss.start();
  await ensureQueues(infra.boss);
  const mailer = createMailer(config, log);
  const { ctx } = createWorkerContext(config, infra, log);
  await registerWorkers(infra.boss, { ctx, mailer });
  const app = await buildApp({
    config,
    repos: infra.repos,
    tx: infra.tx,
    storage: infra.storage,
    auth: createBetterAuthPort(config, infra.db, mailer),
    queue: infra.queue,
    logger: log,
  });
  await app.listen({ host: "127.0.0.1", port: config.port });
}

main().catch((e) => {
  if (e instanceof ConfigError) log.fatal({ variables: e.variables }, e.message);
  else log.fatal({ err: { name: (e as Error).name, message: (e as Error).message } }, "dev server failed to start");
  process.exit(1);
});
