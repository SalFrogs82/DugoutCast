// RB-113 · web · P0 · new (critique H5) · A long film keeps playing after its links expire
// Given a 2-hour film whose signed media URLs expire after 1 hour, when a media request fails with 403, or a URL is
// within 5 minutes of its `expiresAt`, then the player fetches fresh URLs from /api/games/{id}/media/{kind} (JSON
// form) and restores the position and play/pause state of both film and commentary.

import { waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { createApiClient } from "../../src/api/client.ts";
import { REFRESH_MARGIN_MS, createMediaUrlManager, needsRefresh, refreshDelayMs } from "../../src/player/urls.ts";
import { FakeMedia } from "../fakes/media.ts";
import { MEDIA, ORIGIN } from "../fixtures.ts";
import { api, requests, server } from "../msw.ts";

const ID = "game-long-1";
const T0 = Date.parse("2026-12-03T19:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

/** Each call signs a new URL, valid for one hour from "now". */
function signingServer(now: () => number) {
  let generation = 0;
  server.use(
    http.get(api(`/api/games/${ID}/media/:kind`), ({ params, request }) => {
      if (request.headers.get("accept") !== "application/json") return new HttpResponse(null, { status: 302 });
      generation += 1;
      return HttpResponse.json({ url: `${MEDIA}/${ID}/${String(params.kind)}?gen=${generation}`, expiresAt: iso(now() + 3_600_000) });
    }),
  );
}

/** A controllable clock and timer queue. */
function fakeClock() {
  let now = T0;
  const timers: Array<{ at: number; fn: () => void }> = [];
  return {
    now: () => now,
    setTimeout: (fn: () => void, ms: number) => {
      const t = { at: now + ms, fn };
      timers.push(t);
      return t;
    },
    clearTimeout: (h: unknown) => {
      const i = timers.indexOf(h as (typeof timers)[number]);
      if (i >= 0) timers.splice(i, 1);
    },
    advance(ms: number) {
      now += ms;
      for (const t of [...timers].sort((a, b) => a.at - b.at)) {
        if (t.at <= now) {
          timers.splice(timers.indexOf(t), 1);
          t.fn();
        }
      }
    },
  };
}

describe("RB-113 a long film keeps playing after its links expire", () => {
  it("RB-113 a URL within 5 minutes of its expiresAt is due for refresh", () => {
    expect(REFRESH_MARGIN_MS).toBe(5 * 60_000);
    expect(needsRefresh(iso(T0 + 6 * 60_000), T0)).toBe(false);
    expect(needsRefresh(iso(T0 + 5 * 60_000), T0)).toBe(true);
    expect(needsRefresh(iso(T0 - 1), T0)).toBe(true);
    expect(needsRefresh("not a date", T0)).toBe(true);
    expect(refreshDelayMs(iso(T0 + 3_600_000), T0)).toBe(55 * 60_000);
  });

  it("RB-113 fresh URLs come from the JSON form of the media endpoint", async () => {
    signingServer(() => T0);
    const signed = await createApiClient({ baseUrl: ORIGIN }).getSignedMedia(ID, "playback");
    expect(signed).toEqual({ url: `${MEDIA}/${ID}/playback?gen=1`, expiresAt: iso(T0 + 3_600_000) });
    expect(requests.at(-1)?.headers.get("accept")).toBe("application/json");
  });

  it.fails("RB-113 near expiry, fresh URLs are fetched and both elements keep their position and play state", async () => {
    const clock = fakeClock();
    signingServer(clock.now);
    const film = new FakeMedia();
    const commentary = new FakeMedia();
    const manager = createMediaUrlManager({ gameId: ID, api: createApiClient({ baseUrl: ORIGIN }), film, commentary, ...clock });
    await manager.start();
    expect(film.src).toMatch(new RegExp(`^${MEDIA}/${ID}/playback\\?gen=\\d+$`));
    expect(commentary.src).toMatch(new RegExp(`^${MEDIA}/${ID}/commentary_audio\\?gen=\\d+$`));
    const before = { film: film.src, commentary: commentary.src };

    await film.play();
    await commentary.play();
    film.currentTime = 3_300.5;
    commentary.currentTime = 3_300.5;
    clock.advance(55 * 60_000); // 5 minutes before expiry

    await waitFor(() => expect(film.src).not.toBe(before.film));
    await waitFor(() => expect(commentary.src).not.toBe(before.commentary));
    expect(film.src).toContain(`/${ID}/playback?`);
    expect(commentary.src).toContain(`/${ID}/commentary_audio?`);
    expect(film.currentTime).toBeCloseTo(3_300.5, 1);
    expect(commentary.currentTime).toBeCloseTo(3_300.5, 1);
    expect(film.paused).toBe(false);
    expect(commentary.paused).toBe(false);
    manager.dispose();
  });

  it.fails("RB-113 a failed media request (403) triggers a refresh and a paused film stays paused where it was", async () => {
    const clock = fakeClock();
    signingServer(clock.now);
    const film = new FakeMedia();
    const commentary = new FakeMedia();
    const manager = createMediaUrlManager({ gameId: ID, api: createApiClient({ baseUrl: ORIGIN }), film, commentary, ...clock });
    await manager.start();
    const before = { film: film.src, commentary: commentary.src };
    expect(before.film).toContain(`/${ID}/playback?`);
    film.currentTime = 4_000;
    commentary.currentTime = 4_000;

    film.fail();

    await waitFor(() => expect(film.src).not.toBe(before.film));
    await waitFor(() => expect(commentary.src).not.toBe(before.commentary));
    expect(film.currentTime).toBe(4_000);
    expect(commentary.currentTime).toBe(4_000);
    expect(film.paused).toBe(true);
    expect(commentary.paused).toBe(true);
    manager.dispose();
  });
});
