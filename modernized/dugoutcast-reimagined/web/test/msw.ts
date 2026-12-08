// MSW stands in for the server's HTTP contract. Default handlers: a signed-in session and the announcer catalog.
// Tests add per-case handlers with server.use(...). Unhandled requests fail the test.

import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { Session } from "../src/api/types.ts";
import { ORIGIN, SESSION, STYLES, TALENT } from "./fixtures.ts";

export const api = (path: string) => `${ORIGIN}${path}`;

export const auth = { session: SESSION as Session | null };

export const defaultHandlers = [
  http.get(api("/api/auth/get-session"), () => HttpResponse.json(auth.session)),
  http.get(api("/api/announcers"), () => HttpResponse.json({ styles: STYLES, talent: TALENT, announcers: [], defaultPick: null })),
];

export const server = setupServer(...defaultHandlers);

export interface LoggedRequest {
  method: string;
  path: string;
  headers: Headers;
  body: unknown;
}

/** Every request that reached the mock network during the current test, in order. */
export const requests: LoggedRequest[] = [];

server.events.on("request:start", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  const entry: LoggedRequest = { method: request.method, path: url.pathname + url.search, headers: request.headers, body: undefined };
  requests.push(entry);
  if (request.method !== "GET" && request.method !== "HEAD") {
    void request
      .clone()
      .text()
      .then((t) => {
        try {
          entry.body = t ? JSON.parse(t) : undefined;
        } catch {
          entry.body = t;
        }
      });
  }
});

export function signedOut() {
  auth.session = null;
}

export function resetMockNetwork() {
  auth.session = SESSION;
  requests.length = 0;
}
