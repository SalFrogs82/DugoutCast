// Test configuration: fake, same-shape values only. No credential from anywhere real is ever a fixture.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, type Config, type Role } from "../../src/config.ts";

export const TEST_APP_URL = "http://localhost:3000";
/** Fake 40-character secret, used only to sign local storage URLs in tests. */
export const FAKE_AUTH_SECRET = "test-only-fake-auth-secret-0000000000000";

const created: string[] = [];

/** A fresh temp directory, removed by removeTempDirs() after the test file (test/support/setup.ts). */
export function tempDir(prefix = "dc-test-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  created.push(dir);
  return dir;
}

export function removeTempDirs(): void {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export function testEnv(extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    NODE_ENV: "test",
    APP_URL: TEST_APP_URL,
    AUTH_SECRET: FAKE_AUTH_SECRET,
    DATABASE_URL: "postgres://fake-user:fake-password@localhost:5432/fake-db",
    AI_PROVIDER: "fake",
    STORAGE_DRIVER: "local",
    DATA_DIR: tempDir(),
    ADMIN_EMAILS: "founder@example.com",
    INVITE_EMAILS: "parent@example.com",
    ...extra,
  };
}

export function testConfig(extra: Record<string, string | undefined> = {}, role: Role = "dev"): Config {
  return loadConfig(testEnv(extra), role);
}
