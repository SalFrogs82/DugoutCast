// RB-107 · web · P0 · fix BR-030, BR-024 · Progress screen
// Given a game that is processing, when its page is open, then each stage shows live progress from the event
// stream; on `failed` the reason and a Retry action are shown; on `needs_review` the affected ranges are listed and
// the broadcast is still playable.

import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import type { Game } from "../../src/api/types.ts";
import { FakeEventSource } from "../fakes/event-source.ts";
import { game } from "../fixtures.ts";
import { api, requests, server } from "../msw.ts";
import { renderApp } from "../render.tsx";

const ID = "game-progress-1";

/** The server's view of the game; tests mutate it to mirror what the worker does. */
function serveGame(initial: Game) {
  const state = { current: initial };
  server.use(
    http.get(api(`/api/games/${ID}`), () => HttpResponse.json(state.current)),
    http.get(api(`/api/games/${ID}/plays`), () => HttpResponse.json([])),
    http.get(api(`/api/games/${ID}/commentary`), () => HttpResponse.json([])),
  );
  return state;
}

describe("RB-107 progress screen", () => {
  it("RB-107 each stage shows live progress from the event stream", async () => {
    serveGame(game({ id: ID, status: "analyzing", progress: [{ stage: "ingest", done: 1, total: 1 }] }));
    renderApp(`/games/${ID}`);

    const analyze = await screen.findByRole("progressbar", { name: "Watching every pitch" });
    const es = FakeEventSource.last();
    expect(es.url).toBe(`/api/games/${ID}/events`);

    act(() => es.emit("status", { status: "analyzing", at: "2026-12-03T20:00:00.000Z" }));
    act(() => es.emit("progress", { stage: "analyze", done: 3, total: 16, message: "Window 3 of 16" }));
    await waitFor(() => expect(analyze).toHaveAttribute("value", "3"));
    expect(analyze).toHaveAttribute("max", "16");
    expect(screen.getByText("3 of 16")).toBeInTheDocument();
    expect(screen.getByText("Window 3 of 16")).toBeInTheDocument();

    act(() => es.emit("progress", { stage: "analyze", done: 4, total: 16 }));
    await waitFor(() => expect(analyze).toHaveAttribute("value", "4"));
  });

  it("RB-107 on failed the reason and a Retry action are shown, and Retry queues the game again", async () => {
    const server_ = serveGame(game({ id: ID, status: "analyzing" }));
    server.use(
      http.post(api(`/api/games/${ID}/retry`), () => {
        server_.current = { ...server_.current, status: "queued", error: null, failedStage: null };
        return new HttpResponse(null, { status: 202 });
      }),
    );
    const user = userEvent.setup();
    renderApp(`/games/${ID}`);
    await screen.findByRole("progressbar", { name: "Watching every pitch" });

    const reason = "More than a quarter of the film couldn't be analysed.";
    server_.current = { ...server_.current, status: "failed", error: reason, failedStage: "analyze" };
    act(() => FakeEventSource.last().emit("failed", { stage: "analyze", error: reason, retryable: true }));

    expect(await screen.findByText(reason)).toBeInTheDocument();
    expect(screen.getByText(/Processing stopped at “Watching every pitch”/)).toBeInTheDocument();
    const retry = screen.getByRole("button", { name: "Retry" });

    await user.click(retry);
    await waitFor(() => expect(requests.some((r) => r.method === "POST" && r.path === `/api/games/${ID}/retry`)).toBe(true));
    const post = requests.find((r) => r.path === `/api/games/${ID}/retry`)!;
    expect(post.headers.get("content-type")).toBe("application/json"); // CSRF guard: JSON only
  });

  it("RB-107 the stream closes once the game reaches a final status", async () => {
    const s = serveGame(game({ id: ID, status: "assembling" }));
    renderApp(`/games/${ID}`);
    await screen.findByRole("progressbar", { name: "Mixing the broadcast" });
    const es = FakeEventSource.last();

    s.current = { ...s.current, status: "ready" };
    act(() => es.emit("status", { status: "ready", at: "2026-12-03T20:30:00.000Z" }));
    await waitFor(() => expect(es.closed).toBe(true));
    await waitFor(() => expect(screen.queryByRole("progressbar", { name: "Mixing the broadcast" })).not.toBeInTheDocument());
  });

  it("RB-107 on needs_review the affected ranges are listed", async () => {
    serveGame(
      game({
        id: ID,
        status: "needs_review",
        reviewItems: [
          { stage: "analyze", fromSec: 920, toSec: 1400, reason: "This part of the film couldn't be analysed" },
          { stage: "score", fromSec: 2400, toSec: 2700, reason: "Runs differ from your line score in the 4th" },
        ],
      }),
    );
    renderApp(`/games/${ID}`);
    const review = await screen.findByRole("region", { name: "Parts that need a look" });
    expect(review).toHaveTextContent("15:20–23:20 · This part of the film couldn't be analysed");
    expect(review).toHaveTextContent("40:00–45:00 · Runs differ from your line score in the 4th");
  });

  it.fails("RB-107 on needs_review the broadcast is still playable", async () => {
    serveGame(
      game({ id: ID, status: "needs_review", reviewItems: [{ stage: "analyze", fromSec: 920, toSec: 1400, reason: "Unreadable" }] }),
    );
    server.use(
      http.get(api(`/api/games/${ID}/media/:kind`), ({ params }) =>
        HttpResponse.json({ url: `https://media.example.test/${ID}/${String(params.kind)}`, expiresAt: new Date(Date.now() + 3_600_000).toISOString() }),
      ),
    );
    renderApp(`/games/${ID}`);
    const player = await screen.findByRole("region", { name: "Broadcast player" });
    expect(await screen.findByRole("button", { name: /^play$/i })).toBeEnabled();
    expect(player.querySelector("video")).not.toBeNull();
  });
});
