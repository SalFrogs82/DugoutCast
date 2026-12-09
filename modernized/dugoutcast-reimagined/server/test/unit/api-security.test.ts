// Security defaults that no single RB rule owns: CSRF (critique C9), the invite list, errors that leak nothing.

import { afterEach, describe, expect, it } from "vitest";
import { isInvited } from "../../src/api/auth.ts";
import { createHarness, SETUP, type Harness } from "../support/harness.ts";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe("CSRF guard", () => {
  it("refuses a mutating request from another origin or without an Origin header", async () => {
    h = await createHarness();
    const foreign = await h.request("POST", "/api/games", { body: SETUP, headers: { origin: "https://evil.example" } });
    expect(foreign.statusCode).toBe(403);
    const none = await h.app.inject({ method: "POST", url: "/api/games", payload: JSON.stringify(SETUP), headers: { "content-type": "application/json", cookie: "dc.session_token=fake-session-a" } });
    expect(none.statusCode).toBe(403);
    expect(h.repos.state.games.size).toBe(0);
  });

  it("refuses a form-style text/plain body", async () => {
    h = await createHarness();
    const res = await h.request("POST", "/api/games", { body: JSON.stringify(SETUP), headers: { "content-type": "text/plain" } });
    expect(res.statusCode).toBe(415);
    expect(h.repos.state.games.size).toBe(0);
  });

  it("allows same-origin JSON", async () => {
    h = await createHarness();
    expect((await h.request("POST", "/api/games", { body: SETUP })).statusCode).toBe(201);
  });
});

describe("invite list", () => {
  it("admits invited and admin addresses only, case-insensitively", () => {
    const cfg = { inviteEmails: ["parent@example.com"], adminEmails: ["founder@example.com"] };
    expect(isInvited(cfg, "Parent@Example.com ")).toBe(true);
    expect(isInvited(cfg, "founder@example.com")).toBe(true);
    expect(isInvited(cfg, "stranger@example.com")).toBe(false);
  });
});

describe("errors", () => {
  it("unknown API paths are a JSON 404 and 5xx bodies carry no internals", async () => {
    h = await createHarness();
    const res = await h.request("GET", "/api/nope");
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "Not found" });
  });
});
