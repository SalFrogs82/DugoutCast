import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    // Same origin the production app runs on relative to its API: everything under /api.
    environmentOptions: { jsdom: { url: "http://localhost:3000/" } },
    setupFiles: ["./test/setup.ts"],
    include: ["test/**/*.test.{ts,tsx}"],
    restoreMocks: true,
    unstubGlobals: true,
    // A pending rule is written as it.fails("RB-xxx ...") so it still executes (REIMAGINED_ARCHITECTURE.md,
    // "Conventions for scaffolding"). Never it.skip a rule.
    allowOnly: false,
  },
});
