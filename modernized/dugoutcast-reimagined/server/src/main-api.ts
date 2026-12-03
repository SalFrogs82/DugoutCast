// API process: Fastify (also serves web/dist). Never runs AI work in a request.

import { fileURLToPath } from "node:url";
import { buildApp } from "./api/app.ts";
import { createBetterAuthPort } from "./api/auth.ts";
import { ConfigError, loadConfig } from "./config.ts";
import { ensureQueues } from "./jobs/queue.ts";
import { createLogger } from "./logger.ts";
import { createMailer } from "./mail.ts";
import { createInfra } from "./wiring.ts";

const log = createLogger();

async function main() {
  const config = loadConfig(process.env, "api");
  const infra = createInfra(config);
  await infra.boss.start();
  await ensureQueues(infra.boss);
  const auth = createBetterAuthPort(config, infra.db, createMailer(config, log));
  const app = await buildApp({
    config,
    repos: infra.repos,
    tx: infra.tx,
    storage: infra.storage,
    auth,
    queue: infra.queue,
    logger: log,
    webDist: process.env.WEB_DIST ?? fileURLToPath(new URL("../../web/dist", import.meta.url)),
  });
  await app.listen({ host: "0.0.0.0", port: config.port });

  const shutdown = async () => {
    await app.close();
    await infra.boss.stop({ graceful: true, timeout: 10_000 });
    await infra.pool.end();
    process.exit(0);
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

main().catch((e) => {
  if (e instanceof ConfigError) log.fatal({ variables: e.variables }, e.message);
  else log.fatal({ err: { name: (e as Error).name, message: (e as Error).message } }, "api failed to start");
  process.exit(1);
});
