import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterAll, afterEach, beforeAll } from "vitest";
import { FakeEventSource } from "./fakes/event-source.ts";
import { FakeSampleAudio } from "./fakes/sample-audio.ts";
import { resetMockNetwork, server } from "./msw.ts";

// MSW 3 renamed onUnhandledRequest to onUnhandledFrame. "error": a request the contract mock does not know fails.
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  cleanup();
  server.resetHandlers();
  resetMockNetwork();
  FakeEventSource.reset();
  FakeSampleAudio.reset();
});
afterAll(() => server.close());
