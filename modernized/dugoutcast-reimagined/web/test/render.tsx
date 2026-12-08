import { QueryClient } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import type { ReactElement } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { createApiClient } from "../src/api/client.ts";
import { AppProviders } from "../src/app.tsx";
import { createAppRoutes } from "../src/router.tsx";
import type { Services } from "../src/services.tsx";
import { FakeAudioContext } from "./fakes/audio.ts";
import { FakeEventSource } from "./fakes/event-source.ts";
import { FakeSampleAudio } from "./fakes/sample-audio.ts";
import { ORIGIN } from "./fixtures.ts";

export function testQueryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Number.POSITIVE_INFINITY }, mutations: { retry: false } } });
}

export function testServices(patch: Partial<Services> = {}): Services {
  return {
    api: createApiClient({ baseUrl: ORIGIN }),
    createEventSource: FakeEventSource.factory,
    createAudioContext: () => new FakeAudioContext(),
    createSampleAudio: FakeSampleAudio.factory,
    ...patch,
  };
}

/** The whole app at `path`, with the real routes and guards, against the MSW contract. */
export function renderApp(path: string, patch: Partial<Services> = {}) {
  const services = testServices(patch);
  const queryClient = testQueryClient();
  const router = createMemoryRouter(createAppRoutes(services, queryClient), { initialEntries: [path] });
  const view = render(
    <AppProviders services={services} queryClient={queryClient}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  return { ...view, router, services, queryClient };
}

/** One component with the app's providers (no router). */
export function renderWithServices(ui: ReactElement, patch: Partial<Services> = {}) {
  const services = testServices(patch);
  const queryClient = testQueryClient();
  const view = render(
    <AppProviders services={services} queryClient={queryClient}>
      {ui}
    </AppProviders>,
  );
  return { ...view, services, queryClient };
}
