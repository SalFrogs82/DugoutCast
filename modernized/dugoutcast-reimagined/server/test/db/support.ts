// Real-Postgres test support (critique M3). Each test file gets a fresh, migrated database created from
// ${TEST_DATABASE_URL} (read from the environment only; the role needs CREATEDB) and dropped afterwards.

import { randomBytes } from "node:crypto";
import pg from "pg";
import { createDb, createPool, runMigrations, type Db } from "../../src/db/client.ts";
import type { Repos, TxRunner } from "../../src/db/ports.ts";
import { createDrizzleRepos, createTxRunner } from "../../src/db/repos.ts";
import type { GameSetup } from "../../src/domain/types.ts";

export interface TestDb {
  pool: pg.Pool;
  db: Db;
  repos: Repos;
  tx: TxRunner;
  drop(): Promise<void>;
}

function adminUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("TEST_DATABASE_URL is not set. Export it (see .env.example) before `npm run test:db`.");
  return url;
}

export async function createTestDb(): Promise<TestDb> {
  const base = adminUrl();
  const name = `dc_test_${process.pid}_${randomBytes(4).toString("hex")}`;
  const admin = new pg.Client({ connectionString: base });
  await admin.connect();
  try {
    await admin.query(`create database "${name}"`);
  } finally {
    await admin.end();
  }
  const u = new URL(base);
  u.pathname = `/${name}`;
  const pool = createPool(u.toString(), 6);
  const db = createDb(pool);
  await runMigrations(db);
  return {
    pool,
    db,
    repos: createDrizzleRepos(db),
    tx: createTxRunner(db),
    async drop() {
      await pool.end();
      const a = new pg.Client({ connectionString: base });
      await a.connect();
      try {
        await a.query(`drop database if exists "${name}" with (force)`);
      } finally {
        await a.end();
      }
    },
  };
}

/** better-auth user rows the games reference (owner_id is a foreign key). */
export async function createUser(pool: pg.Pool, id: string, email = `${id}@example.com`): Promise<string> {
  await pool.query(`insert into "user" (id, name, email, email_verified, created_at, updated_at) values ($1, $2, $3, true, now(), now())`, [id, id, email]);
  return id;
}

export const DB_SETUP: GameSetup = {
  homeTeam: "Eagles",
  awayTeam: "Hawks",
  ourSide: "home",
  roster: [{ jersey: "7", name: "Jordan Lee" }],
  opponentRoster: [],
  scheduledInnings: 7,
  announcerStyle: "national_tv",
  tiebreakerRunner: true,
};
