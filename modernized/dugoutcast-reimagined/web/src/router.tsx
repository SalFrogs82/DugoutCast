// React Router 8 data routes. Every route except /sign-in is behind the session guard (RB-111).

import type { QueryClient } from "@tanstack/react-query";
import { Outlet, redirect, type LoaderFunctionArgs, type RouteObject } from "react-router";
import { queryKeys } from "./api/queries.ts";
import { safeNext, signInPath } from "./auth.ts";
import { AppShell } from "./pages/AppShell.tsx";
import { GamePage } from "./pages/Game.tsx";
import { GamesPage } from "./pages/Games.tsx";
import { NewGamePage } from "./pages/NewGame.tsx";
import { NotFoundPage } from "./pages/NotFound.tsx";
import { SignInPage } from "./pages/SignIn.tsx";
import type { Services } from "./services.tsx";

export function createAppRoutes(services: Services, queryClient: QueryClient): RouteObject[] {
  const loadSession = () =>
    queryClient.fetchQuery({
      queryKey: queryKeys.session,
      queryFn: ({ signal }) => services.api.getSession(signal),
      staleTime: 60_000,
    });

  async function requireSession({ request }: LoaderFunctionArgs) {
    const session = await loadSession();
    if (!session) {
      const url = new URL(request.url);
      throw redirect(signInPath(`${url.pathname}${url.search}`));
    }
    return null;
  }

  async function redirectIfSignedIn({ request }: LoaderFunctionArgs) {
    const session = await loadSession();
    if (session) throw redirect(safeNext(new URL(request.url).searchParams.get("next")));
    return null;
  }

  return [
    { path: "/sign-in", loader: redirectIfSignedIn, element: <SignInPage /> },
    {
      id: "protected",
      loader: requireSession,
      element: (
        <AppShell>
          <Outlet />
        </AppShell>
      ),
      children: [
        { index: true, loader: () => redirect("/games") },
        { path: "/games", element: <GamesPage /> },
        { path: "/games/new", element: <NewGamePage /> },
        { path: "/games/:id", element: <GamePage /> },
        { path: "*", element: <NotFoundPage /> },
      ],
    },
  ];
}
