// RB-111 · web · P0 · new (CAP-13) · Sign-in gates the app
// Given a visitor with no session, when they open any game or the games list, then they are sent to sign-in and
// returned to that page afterwards.

import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import { UnauthorizedError, createApiClient } from "../../src/api/client.ts";
import { safeNext } from "../../src/auth.ts";
import { ORIGIN, SESSION, game } from "../fixtures.ts";
import { api, auth, requests, server, signedOut } from "../msw.ts";
import { renderApp } from "../render.tsx";

const ID = "game-gated-1";

describe("RB-111 sign-in gates the app", () => {
  it("RB-111 a visitor with no session who opens a game is sent to sign-in", async () => {
    signedOut();
    const { router } = renderApp(`/games/${ID}`);
    expect(await screen.findByRole("heading", { name: "Sign in to DugoutCast" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/sign-in");
    expect(new URLSearchParams(router.state.location.search).get("next")).toBe(`/games/${ID}`);
    expect(requests.some((r) => r.path.startsWith(`/api/games`))).toBe(false); // no game data was requested
  });

  it("RB-111 the games list is gated too", async () => {
    signedOut();
    const { router } = renderApp("/games");
    await screen.findByRole("heading", { name: "Sign in to DugoutCast" });
    expect(router.state.location.pathname).toBe("/sign-in");
    expect(new URLSearchParams(router.state.location.search).get("next")).toBe("/games");
  });

  it("RB-111 after signing in with the 6-digit code the visitor returns to the page they opened", async () => {
    signedOut();
    server.use(
      http.post(api("/api/auth/sign-in/magic-link"), () => HttpResponse.json({ status: true })),
      http.post(api("/api/auth/sign-in/email-otp"), async ({ request }) => {
        const body = (await request.json()) as { email: string; otp: string };
        if (body.otp !== "246810") return HttpResponse.json({ message: "Invalid code", code: "INVALID_OTP" }, { status: 400 });
        auth.session = SESSION; // the server sets the dc.session_token cookie
        return HttpResponse.json({ token: "fake-session-token", user: SESSION.user });
      }),
      http.get(api(`/api/games/${ID}`), () => HttpResponse.json(game({ id: ID, status: "ready", setup: { homeTeam: "Eagles", awayTeam: "Hawks", title: "Saturday final" } }))),
      http.get(api(`/api/games/${ID}/plays`), () => HttpResponse.json([])),
      http.get(api(`/api/games/${ID}/commentary`), () => HttpResponse.json([])),
    );
    const user = userEvent.setup();
    const { router } = renderApp(`/games/${ID}`);

    await user.type(await screen.findByRole("textbox", { name: "Email" }), "parent@example.test");
    await user.click(screen.getByRole("button", { name: "Email me a sign-in link" }));
    await waitFor(() =>
      expect(requests.find((r) => r.path === "/api/auth/sign-in/magic-link")?.body).toEqual({
        email: "parent@example.test",
        callbackURL: `/games/${ID}`, // the magic link also returns to the page
      }),
    );

    await user.type(await screen.findByRole("textbox", { name: "6-digit code" }), "246810");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByRole("heading", { name: "Saturday final" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(`/games/${ID}`);
  });

  it("RB-111 a 'next' that leaves the app is ignored (no open redirect)", () => {
    expect(safeNext("/games/abc?tab=plays#p40")).toBe("/games/abc?tab=plays#p40");
    for (const hostile of [
      "https://evil.example/phish",
      "//evil.example/phish",
      "/\\evil.example",
      "javascript:alert(1)",
      "games",
      "/sign-in?next=/games",
      "/games\n/x",
      "",
      null,
    ]) {
      expect(safeNext(hostile)).toBe("/games");
    }
  });

  it("RB-111 a session that expires mid-visit hands control to the sign-in redirect", async () => {
    server.use(http.get(api("/api/games"), () => HttpResponse.json({ error: "Please sign in." }, { status: 401 })));
    const onUnauthorized = vi.fn();
    const client = createApiClient({ baseUrl: ORIGIN, onUnauthorized });
    await expect(client.listGames()).rejects.toBeInstanceOf(UnauthorizedError);
    expect(onUnauthorized).toHaveBeenCalledOnce();
  });
});
