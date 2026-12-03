// The browser side of the HTTP contract's error rules (spec "Interface Contracts"; RB-064, RB-066, RB-067 are
// server rules, these check that the web reads their answers correctly) and the CSRF requirement on mutations.

import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import {
  ConflictError,
  NotFoundError,
  RateLimitError,
  ValidationError,
  createApiClient,
  parseRetryAfter,
} from "../../src/api/client.ts";
import { ORIGIN } from "../fixtures.ts";
import { api, requests, server } from "../msw.ts";

const client = () => createApiClient({ baseUrl: ORIGIN, now: () => Date.parse("2026-12-03T20:00:00Z") });

describe("HTTP contract as read by the web", () => {
  it("sends every mutation as JSON with a body, same-origin (server CSRF guard)", async () => {
    server.use(http.post(api("/api/games/g1/render"), () => new HttpResponse(null, { status: 202 })));
    await client().renderBroadcast("g1");
    const req = requests.find((r) => r.path === "/api/games/g1/render")!;
    expect(req.headers.get("content-type")).toBe("application/json");
    await expect.poll(() => req.body).toEqual({});
  });

  it("422 { error, fields } becomes a ValidationError with field messages", async () => {
    server.use(
      http.post(api("/api/games"), () =>
        HttpResponse.json({ error: "Some details need fixing.", fields: { homeTeam: "Required" } }, { status: 422 }),
      ),
    );
    const err = await client().createGame({ homeTeam: "", awayTeam: "Hawks" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).fields).toEqual({ homeTeam: "Required" });
  });

  it("404 for a game that is not the caller's is a NotFoundError (no existence leak)", async () => {
    server.use(http.get(api("/api/games/not-mine"), () => HttpResponse.json({ error: "Not found" }, { status: 404 })));
    await expect(client().getGame("not-mine")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("409 from retry is a ConflictError with the server's text", async () => {
    server.use(http.post(api("/api/games/g1/retry"), () => HttpResponse.json({ error: "This game is not failed." }, { status: 409 })));
    await expect(client().retryGame("g1")).rejects.toThrow(ConflictError);
    await expect(client().retryGame("g1")).rejects.toThrow("This game is not failed.");
  });

  it("429 carries Retry-After in seconds (delta or HTTP date)", async () => {
    server.use(
      http.post(api("/api/games/g1/commentary/l1/regenerate"), () =>
        HttpResponse.json({ error: "Slow down." }, { status: 429, headers: { "Retry-After": "17" } }),
      ),
    );
    const err = (await client().regenerateLine("g1", "l1").catch((e: unknown) => e)) as RateLimitError;
    expect(err).toBeInstanceOf(RateLimitError);
    expect(err.retryAfterSec).toBe(17);
    expect(parseRetryAfter("Thu, 03 Dec 2026 20:00:30 GMT", Date.parse("2026-12-03T20:00:00Z"))).toBe(30);
    expect(parseRetryAfter(null)).toBeNull();
  });

  it("GET /upload 404 means no upload in progress (null), not an error", async () => {
    server.use(http.get(api("/api/games/g1/upload"), () => new HttpResponse(null, { status: 404 })));
    await expect(client().getUpload("g1")).resolves.toBeNull();
  });

  it("ids are URL-encoded into paths", async () => {
    server.use(http.get(api("/api/games/:id"), ({ params }) => HttpResponse.json({ id: params.id })));
    await client().getGame("a/b?c");
    expect(requests.at(-1)?.path).toBe("/api/games/a%2Fb%3Fc");
  });
});
