// RB-109 · web · P0 · keep BR-038, BR-039, BR-040, BR-041, BR-042 · Style picker
// Given the game setup screen, then the four styles are offered with their names, descriptions and sample calls
// (National Championship Broadcast is the default), and the chosen style's voices are shown.

import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { STYLES, filmFile, game } from "../fixtures.ts";
import { api, requests, server } from "../msw.ts";
import { renderApp } from "../render.tsx";

describe("RB-109 style picker", () => {
  it("RB-109 the setup screen offers the four styles with names, descriptions and sample calls", async () => {
    renderApp("/games/new");
    const radios = await screen.findAllByRole("radio");
    expect(radios).toHaveLength(4);
    for (const style of STYLES) {
      expect(screen.getByRole("radio", { name: style.name })).toBeInTheDocument();
      expect(screen.getByText(style.description)).toBeInTheDocument();
      expect(screen.getByText(style.sampleCall)).toBeInTheDocument();
    }
  });

  it("RB-109 National Championship Broadcast is the default and its voices are shown", async () => {
    renderApp("/games/new");
    expect(await screen.findByRole("radio", { name: "National Championship Broadcast" })).toBeChecked();
    expect(screen.getByLabelText("Booth voices")).toHaveTextContent("Play-by-play voice: Puck · Color voice: Kore");
  });

  it("RB-109 choosing another style shows that style's voices", async () => {
    const user = userEvent.setup();
    renderApp("/games/new");
    await user.click(await screen.findByRole("radio", { name: "AM Radio Legend" }));
    expect(screen.getByRole("radio", { name: "AM Radio Legend" })).toBeChecked();
    expect(screen.getByLabelText("Booth voices")).toHaveTextContent("Play-by-play voice: Puck · Color voice: Zephyr");
  });

  it("RB-109 the chosen style is saved with the game", async () => {
    server.use(http.post(api("/api/games"), () => HttpResponse.json(game({ id: "game-new-1", status: "draft" }), { status: 201 })));
    const user = userEvent.setup();
    renderApp("/games/new");

    await user.upload(await screen.findByLabelText("Game film"), filmFile());
    await user.type(screen.getByRole("textbox", { name: "Away team" }), "Hawks");
    await user.type(screen.getByRole("textbox", { name: "Home team" }), "Eagles");
    await user.click(screen.getByRole("radio", { name: "Pitching Lab" }));
    await user.click(screen.getByRole("button", { name: "Create game and upload" }));

    await waitFor(() => expect(requests.find((r) => r.method === "POST" && r.path === "/api/games")?.body).toBeDefined());
    expect(requests.find((r) => r.method === "POST" && r.path === "/api/games")?.body).toMatchObject({
      awayTeam: "Hawks",
      homeTeam: "Eagles",
      announcerStyle: "analytical_coach",
      scheduledInnings: 7,
    });
  });
});
