// RB-112 · web · P0 · new (CAP-10) · Download
// Given a ready game with a rendered broadcast, then a Download button fetches the broadcast MP4 through the signed
// media URL; before rendering finishes it shows progress instead.

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import { DownloadButton } from "../../src/components/DownloadButton.tsx";
import { game } from "../fixtures.ts";
import { api, server } from "../msw.ts";
import { renderApp } from "../render.tsx";

const ID = "game-download-1";
const href = `/api/games/${ID}/media/broadcast_mp4`;

function serveReadyGame(broadcast: ReturnType<typeof game>["broadcast"]) {
  server.use(
    http.get(api(`/api/games/${ID}`), () => HttpResponse.json(game({ id: ID, status: "ready", broadcast }))),
    http.get(api(`/api/games/${ID}/plays`), () => HttpResponse.json([])),
    http.get(api(`/api/games/${ID}/commentary`), () => HttpResponse.json([])),
  );
}

describe("RB-112 download", () => {
  it("RB-112 a rendered broadcast offers Download through the signed media URL", () => {
    render(<DownloadButton href={href} broadcast={{ status: "done" }} fileName="Hawks at Eagles.mp4" onRender={() => {}} />);
    const link = screen.getByRole("link", { name: "Download MP4" });
    expect(link).toHaveAttribute("href", href);
    expect(link).toHaveAttribute("download", "Hawks at Eagles.mp4");
  });

  it("RB-112 before rendering finishes it shows progress instead of the button", () => {
    render(<DownloadButton href={href} broadcast={{ status: "rendering", done: 40, total: 100 }} fileName="x.mp4" onRender={() => {}} />);
    expect(screen.queryByRole("link", { name: "Download MP4" })).not.toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Rendering the broadcast MP4" })).toHaveAttribute("value", "40");
    expect(screen.getByText("Rendering 40%")).toBeInTheDocument();
  });

  it("RB-112 a queued render shows that it is waiting, not a button", () => {
    render(<DownloadButton href={href} broadcast={{ status: "queued" }} fileName="x.mp4" onRender={() => {}} />);
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.getByText("Waiting to render…")).toBeInTheDocument();
  });

  it("RB-112 a failed render says so and can be started again", async () => {
    const user = userEvent.setup();
    const onRender = vi.fn();
    render(<DownloadButton href={href} broadcast={{ status: "failed" }} fileName="x.mp4" onRender={onRender} />);
    expect(screen.getByRole("alert")).toHaveTextContent("The MP4 couldn't be made.");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRender).toHaveBeenCalledOnce();
  });

  it("RB-112 the game page shows Download for a ready game whose MP4 is done", async () => {
    serveReadyGame({ status: "done" });
    renderApp(`/games/${ID}`);
    expect(await screen.findByRole("link", { name: "Download MP4" })).toHaveAttribute("href", href);
  });

  it("RB-112 the game page shows render progress while the MP4 is being made", async () => {
    serveReadyGame({ status: "rendering", done: 3, total: 10 });
    renderApp(`/games/${ID}`);
    expect(await screen.findByText("Rendering 30%")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Download MP4" })).not.toBeInTheDocument();
  });
});
