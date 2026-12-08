import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router";
import { createApiClient } from "./api/client.ts";
import { browserEventSource } from "./api/events.ts";
import { queryKeys } from "./api/queries.ts";
import { AppProviders, createQueryClient } from "./app.tsx";
import { signInPath } from "./auth.ts";
import { browserAudioContext } from "./player/mixer.ts";
import { createAppRoutes } from "./router.tsx";
import type { Services } from "./services.tsx";
import "./index.css";

const queryClient = createQueryClient();
let router: ReturnType<typeof createBrowserRouter> | undefined;

const api = createApiClient({
  // A session that expires mid-visit: forget it and send the user to sign-in, then back here (RB-111).
  onUnauthorized: () => {
    queryClient.setQueryData(queryKeys.session, null);
    const { pathname, search } = window.location;
    if (pathname !== "/sign-in") void router?.navigate(signInPath(`${pathname}${search}`), { replace: true });
  },
});

const services: Services = {
  api,
  createEventSource: browserEventSource,
  createAudioContext: browserAudioContext,
  createSampleAudio: (url) => new Audio(url),
};
router = createBrowserRouter(createAppRoutes(services, queryClient));

const root = document.getElementById("root");
if (!root) throw new Error("#root missing from index.html");

createRoot(root).render(
  <StrictMode>
    <AppProviders services={services} queryClient={queryClient}>
      <RouterProvider router={router} />
    </AppProviders>
  </StrictMode>,
);
