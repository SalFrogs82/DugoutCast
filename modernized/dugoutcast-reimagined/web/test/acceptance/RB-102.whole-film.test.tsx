// RB-102 · web · P0 · fix BR-058, BR-030 · The whole film is playable
// Given a 2-hour film, when it is opened, then the scrubber spans the full duration, and nothing from any demo or
// other game is shown.

import { screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { BroadcastPlayer } from "../../src/components/BroadcastPlayer.tsx";
import { MEDIA, TALENT, game, line, play } from "../fixtures.ts";
import { api, requests, server } from "../msw.ts";
import { renderWithServices } from "../render.tsx";

const ID = "game-two-hours";
const expiresAt = () => new Date(Date.now() + 60 * 60_000).toISOString();

function mediaHandler() {
  return http.get(api("/api/games/:id/media/:kind"), ({ params }) =>
    HttpResponse.json({ url: `${MEDIA}/${String(params.id)}/${String(params.kind)}?X-Signature=fake`, expiresAt: expiresAt() }),
  );
}

describe("RB-102 the whole film is playable", () => {
  it.fails("RB-102 the scrubber spans the full 2-hour film", async () => {
    server.use(mediaHandler());
    renderWithServices(
      <BroadcastPlayer game={game({ id: ID, durationSec: 7200 })} plays={[play({ tStartSec: 7100 })]} lines={[]} talent={TALENT} />,
    );
    const scrubber = await screen.findByRole("slider", { name: /seek/i });
    expect(scrubber).toHaveAttribute("min", "0");
    expect(scrubber).toHaveAttribute("max", "7200");
    expect(scrubber).toHaveAttribute("aria-valuetext", expect.stringContaining("2:00:00"));
  });

  it.fails("RB-102 only this game's film and commentary are loaded; nothing from a demo or another game", async () => {
    server.use(mediaHandler());
    const { container } = renderWithServices(
      <BroadcastPlayer
        game={game({ id: ID, durationSec: 7200 })}
        plays={[]}
        lines={[line({ startSec: 0, text: "And we are under way" })]}
        talent={TALENT}
      />,
    );
    await waitFor(() => {
      const video = container.querySelector("video");
      const audio = container.querySelector("audio");
      expect(video?.getAttribute("src")).toBe(`${MEDIA}/${ID}/playback?X-Signature=fake`);
      expect(audio?.getAttribute("src")).toBe(`${MEDIA}/${ID}/commentary_audio?X-Signature=fake`);
    });
    const mediaRequests = requests.filter((r) => r.path.includes("/media/"));
    expect(mediaRequests.length).toBeGreaterThan(0);
    expect(mediaRequests.every((r) => r.path.startsWith(`/api/games/${ID}/media/`))).toBe(true);
    for (const el of Array.from(container.querySelectorAll("video, audio"))) {
      expect(el).toHaveAttribute("crossorigin", "anonymous"); // Web Audio can read it (RB-106)
    }
  });
});
