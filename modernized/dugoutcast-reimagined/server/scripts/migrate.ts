// npm run db:migrate: applies src/db/migrations to ${DATABASE_URL} (read from the environment only).

import { createDb, createPool, runMigrations } from "../src/db/client.ts";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}
const pool = createPool(url, 2);
try {
  await runMigrations(createDb(pool));
  console.log("migrations applied");
} finally {
  await pool.end();
}
