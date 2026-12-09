// RB-115 · web · P1 · new (owner request 2026-12-09; the server side is RB-032) · Starting situation for a mid-game film
// Given a film that starts after the game's first pitch, then the setup screen lets the owner enter the inning, half,
// outs, score and runners at the film's first pitch and saves them with the game; left alone, nothing is sent.

import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { filmFile, game } from "../fixtures.ts";
import { api, requests, server } from "../msw.ts";
import { renderApp } from "../render.tsx";

async function fillTeams(user: ReturnType<typeof userEvent.setup>) {
  await user.upload(await screen.findByLabelText("Game film"), filmFile());
  await user.type(screen.getByRole("textbox", { name: "Away team" }), "Hawks");
  await user.type(screen.getByRole("textbox", { name: "Home team" }), "Eagles");
}

const postedSetup = () => requests.find((r) => r.method === "POST" && r.path === "/api/games")?.body;

describe("RB-115 starting situation for a mid-game film", () => {
  it("RB-115 the owner enters the inning, half, outs, score and runners at the film's first pitch, and they are saved with the game", async () => {
    server.use(http.post(api("/api/games"), () => HttpResponse.json(game({ id: "game-mid-1", status: "draft" }), { status: 201 })));
    const user = userEvent.setup();
    renderApp("/games/new");
    await fillTeams(user);
    await user.click(screen.getByText("Scoring help (optional)"));
    expect(screen.queryByRole("spinbutton", { name: "Inning" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "The film starts mid-game" }));

    const inning = screen.getByRole("spinbutton", { name: "Inning" });
    await user.clear(inning);
    await user.type(inning, "3");
    await user.selectOptions(screen.getByRole("combobox", { name: "Half" }), "bottom");
    await user.selectOptions(screen.getByRole("combobox", { name: "Outs" }), "1");
    const away = screen.getByRole("spinbutton", { name: "Hawks score" });
    await user.clear(away);
    await user.type(away, "1");
    const home = screen.getByRole("spinbutton", { name: "Eagles score" });
    await user.clear(home);
    await user.type(home, "2");
    await user.click(screen.getByRole("checkbox", { name: "Runner on first" }));

    await user.click(screen.getByRole("button", { name: "Create game and upload" }));
    await waitFor(() => expect(postedSetup()).toBeDefined());
    expect(postedSetup()).toMatchObject({
      startingSituation: { inning: 3, half: "bottom", outs: 1, score: { away: 1, home: 2 }, runners: { first: true, second: false, third: false } },
    });
  });

  it("RB-115 left unticked, or unticked after filling it in, no starting situation is sent", async () => {
    server.use(http.post(api("/api/games"), () => HttpResponse.json(game({ id: "game-mid-2", status: "draft" }), { status: 201 })));
    const user = userEvent.setup();
    renderApp("/games/new");
    await fillTeams(user);
    await user.click(screen.getByText("Scoring help (optional)"));
    const mid = screen.getByRole("checkbox", { name: "The film starts mid-game" });
    await user.click(mid);
    await user.selectOptions(screen.getByRole("combobox", { name: "Outs" }), "2");
    await user.click(mid);
    expect(screen.queryByRole("combobox", { name: "Outs" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Create game and upload" }));
    await waitFor(() => expect(postedSetup()).toBeDefined());
    expect(postedSetup()).not.toHaveProperty("startingSituation");
  });

  it("RB-115 no runners ticked sends no runners", async () => {
    server.use(http.post(api("/api/games"), () => HttpResponse.json(game({ id: "game-mid-3", status: "draft" }), { status: 201 })));
    const user = userEvent.setup();
    renderApp("/games/new");
    await fillTeams(user);
    await user.click(screen.getByText("Scoring help (optional)"));
    await user.click(screen.getByRole("checkbox", { name: "The film starts mid-game" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Half" }), "bottom");
    await user.click(screen.getByRole("button", { name: "Create game and upload" }));
    await waitFor(() => expect(postedSetup()).toBeDefined());
    expect(postedSetup()).toMatchObject({ startingSituation: { inning: 1, half: "bottom", outs: 0, score: { away: 0, home: 0 } } });
    expect((postedSetup() as { startingSituation: object }).startingSituation).not.toHaveProperty("runners");
  });
});
