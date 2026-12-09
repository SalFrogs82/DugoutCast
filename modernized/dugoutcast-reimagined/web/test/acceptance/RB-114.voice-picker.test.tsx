// RB-114 · web · P1 · new (owner request 2026-12-07; the server side is RB-056) · Announcer voice picker
// Given announcer voices set up on the server, then the setup screen offers those announcers with a description and a
// sample clip each, starts with the server's preselected pair, never puts one announcer in both seats, saves the pair
// with the game, and the player labels lines with the game's own booth. Without such voices there is no picker.

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import type { Announcer, AnnouncersResponse } from "../../src/api/types.ts";
import { CaptionBanner, talentOf } from "../../src/components/CaptionBanner.tsx";
import { FakeSampleAudio } from "../fakes/sample-audio.ts";
import { STYLES, TALENT, filmFile, game, line } from "../fixtures.ts";
import { api, requests, server } from "../msw.ts";
import { renderApp } from "../render.tsx";

const ANNOUNCERS: Announcer[] = [
  { id: "ray_donnelly", name: "Ray Donnelly", description: "Classic American softball TV play-by-play voice.", suggestedRole: "play_by_play", sampleUrl: "/api/announcers/ray_donnelly/sample" },
  { id: "erin_matthews", name: "Erin Matthews", description: "Excited, conversational broadcaster.", suggestedRole: "color", sampleUrl: "/api/announcers/erin_matthews/sample" },
  { id: "walt_hensley", name: "Walt Hensley", description: "Deep, raspy, gravelly old-timer.", suggestedRole: "play_by_play", sampleUrl: null },
];

function withAnnouncers(patch: Partial<AnnouncersResponse> = {}) {
  const body: AnnouncersResponse = { styles: STYLES, talent: TALENT, announcers: ANNOUNCERS, defaultPick: { play_by_play: "ray_donnelly", color: "erin_matthews" }, ...patch };
  server.use(http.get(api("/api/announcers"), () => HttpResponse.json(body)));
}

const seat = (name: "Play-by-play" | "Color analyst") => screen.getByRole("combobox", { name });

describe("RB-114 announcer voice picker", () => {
  it("RB-114 the setup screen offers the set-up announcers with descriptions and samples, starts with the server's pair, and stops showing the style's voices", async () => {
    withAnnouncers();
    renderApp("/games/new");
    expect(await screen.findByRole("group", { name: "Announcers" })).toBeInTheDocument();
    expect(seat("Play-by-play")).toHaveValue("ray_donnelly");
    expect(seat("Color analyst")).toHaveValue("erin_matthews");
    expect(within(seat("Play-by-play")).getAllByRole("option").map((o) => o.textContent)).toEqual(["Ray Donnelly", "Erin Matthews", "Walt Hensley"]);
    const list = screen.getByRole("list", { name: "Announcer voices" });
    for (const a of ANNOUNCERS) expect(within(list).getByRole("listitem", { name: a.name })).toHaveAccessibleDescription(a.description);
    expect(screen.getByRole("button", { name: "Hear Ray Donnelly" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Hear Walt Hensley" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Booth voices")).not.toBeInTheDocument();
  });

  it("RB-114 putting the other seat's announcer in a seat swaps the two, so one voice never fills both seats", async () => {
    withAnnouncers();
    const user = userEvent.setup();
    renderApp("/games/new");
    await screen.findByRole("group", { name: "Announcers" });
    await user.selectOptions(seat("Play-by-play"), "erin_matthews");
    expect(seat("Play-by-play")).toHaveValue("erin_matthews");
    expect(seat("Color analyst")).toHaveValue("ray_donnelly");
    await user.selectOptions(seat("Color analyst"), "walt_hensley");
    expect([seat("Play-by-play"), seat("Color analyst")].map((s) => (s as HTMLSelectElement).value)).toEqual(["erin_matthews", "walt_hensley"]);
  });

  it("RB-114 the picked pair is saved with the game, the preselected pair included", async () => {
    withAnnouncers();
    server.use(http.post(api("/api/games"), () => HttpResponse.json(game({ id: "game-new-1", status: "draft" }), { status: 201 })));
    const user = userEvent.setup();
    renderApp("/games/new");
    await user.upload(await screen.findByLabelText("Game film"), filmFile());
    await user.type(screen.getByRole("textbox", { name: "Away team" }), "Hawks");
    await user.type(screen.getByRole("textbox", { name: "Home team" }), "Eagles");
    await user.selectOptions(seat("Color analyst"), "walt_hensley");
    await user.click(screen.getByRole("button", { name: "Create game and upload" }));
    await waitFor(() => expect(requests.find((r) => r.method === "POST" && r.path === "/api/games")?.body).toBeDefined());
    expect(requests.find((r) => r.method === "POST" && r.path === "/api/games")?.body).toMatchObject({
      voices: { play_by_play: "ray_donnelly", color: "walt_hensley" },
    });
  });

  it("RB-114 a sample plays one clip at a time and can be stopped; a clip that will not play is marked unavailable", async () => {
    withAnnouncers();
    const user = userEvent.setup();
    renderApp("/games/new");
    await user.click(await screen.findByRole("button", { name: "Hear Ray Donnelly" }));
    expect(FakeSampleAudio.created.map((a) => a.url)).toEqual(["/api/announcers/ray_donnelly/sample"]);
    expect(screen.getByRole("button", { name: "Stop Ray Donnelly" })).toHaveAttribute("aria-pressed", "true");

    await user.click(screen.getByRole("button", { name: "Hear Erin Matthews" }));
    expect(FakeSampleAudio.created[0]!.playing).toBe(false);
    expect(FakeSampleAudio.created[1]!.playing).toBe(true);
    expect(screen.getByRole("button", { name: "Hear Ray Donnelly" })).toHaveAttribute("aria-pressed", "false");
    await user.click(screen.getByRole("button", { name: "Stop Erin Matthews" }));
    expect(FakeSampleAudio.created[1]!.playing).toBe(false);

    FakeSampleAudio.failNext = true;
    await user.click(screen.getByRole("button", { name: "Hear Ray Donnelly" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /Ray Donnelly/ })).not.toBeInTheDocument());
    expect(within(screen.getByRole("listitem", { name: "Ray Donnelly" })).getByText("No sample")).toBeInTheDocument();
  });

  it("RB-114 without announcer voices on the server there is no picker, the style's voices show, and no voices are sent", async () => {
    server.use(http.post(api("/api/games"), () => HttpResponse.json(game({ id: "game-new-2", status: "draft" }), { status: 201 })));
    const user = userEvent.setup();
    renderApp("/games/new");
    expect(await screen.findByLabelText("Booth voices")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Announcers" })).not.toBeInTheDocument();
    await user.upload(screen.getByLabelText("Game film"), filmFile());
    await user.type(screen.getByRole("textbox", { name: "Away team" }), "Hawks");
    await user.type(screen.getByRole("textbox", { name: "Home team" }), "Eagles");
    await user.click(screen.getByRole("button", { name: "Create game and upload" }));
    await waitFor(() => expect(requests.find((r) => r.method === "POST" && r.path === "/api/games")?.body).toBeDefined());
    expect(requests.find((r) => r.method === "POST" && r.path === "/api/games")?.body).not.toHaveProperty("voices");
  });

  it("RB-114 the player labels each line with the game's own booth", () => {
    const g = game({
      booth: { play_by_play: { displayName: "Walt Hensley", roleLabel: "Play-by-Play" }, color: { displayName: "Erin Matthews", roleLabel: "Color Analyst" } },
    });
    const { rerender } = render(<CaptionBanner line={line({ speaker: "play_by_play", text: "Here's the pitch." })} talent={talentOf(g.booth)} playing captionsOn />);
    expect(screen.getByRole("figure", { name: "Caption" })).toHaveTextContent("Walt Hensley · Play-by-Play");
    rerender(<CaptionBanner line={line({ speaker: "color", text: "Great read." })} talent={talentOf(g.booth)} playing captionsOn />);
    expect(screen.getByRole("figure", { name: "Caption" })).toHaveTextContent("Erin Matthews · Color Analyst");
  });
});
