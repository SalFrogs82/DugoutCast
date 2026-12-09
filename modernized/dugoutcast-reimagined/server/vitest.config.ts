import { defineConfig } from "vitest/config";

// Three projects, matching the package scripts:
//   unit -> npm test         acceptance tests (one file per spec section) on in-memory ports and fakes
//   db   -> npm run test:db   repository tests on real PostgreSQL (${TEST_DATABASE_URL})
//   live -> npm run test:live opt-in, real Gemini adapters (${GEMINI_API_KEY})
// AI is always a fake in unit and db; nothing there needs the network.
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "unit",
          include: ["test/acceptance/**/*.test.ts", "test/unit/**/*.test.ts"],
          environment: "node",
          testTimeout: 30_000,
          setupFiles: ["test/support/setup.ts"],
        },
      },
      {
        test: {
          name: "db",
          include: ["test/db/**/*.test.ts"],
          environment: "node",
          testTimeout: 60_000,
          hookTimeout: 60_000,
          fileParallelism: false,
        },
      },
      {
        test: {
          name: "live",
          include: ["test/live/**/*.test.ts"],
          environment: "node",
          setupFiles: ["test/support/setup.ts"],
          testTimeout: 600_000,
        },
      },
    ],
  },
});
