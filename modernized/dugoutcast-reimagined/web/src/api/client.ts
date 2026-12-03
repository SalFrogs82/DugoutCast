// fetch wrapper and one typed function per endpoint of the HTTP contract (AI_NATIVE_SPEC.md, OpenAPI fragment).
//
// - JSON in and out; cookies are first-party (`credentials: "same-origin"`), the session cookie is HttpOnly and
//   never read here.
// - Mutating requests always send `Content-Type: application/json` with a body (`{}` when there is nothing to
//   send): the server's CSRF guard accepts only JSON plus a matching Origin (REIMAGINED_ARCHITECTURE.md, csrf.ts).
// - 401 -> UnauthorizedError and the `onUnauthorized` hook (the router sends the user to sign-in, RB-111);
//   404 -> NotFoundError (also "not yours", RB-064); 409 -> ConflictError; 422 -> ValidationError with field
//   errors (RB-066); 429 -> RateLimitError with Retry-After; anything else -> ApiError with the server's plain text.

import type {
  AnnouncersResponse,
  CommentaryLine,
  CommentaryRegenerateRequest,
  Game,
  GameSetup,
  GameSetupPatch,
  MediaKind,
  Play,
  PlayInput,
  PlayPatch,
  Session,
  SignedMediaUrl,
  UploadCompleteRequest,
  UploadResumeResponse,
  UploadStartRequest,
  UploadStartResponse,
} from "./types.ts";

export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  constructor(status: number, message: string, body: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

export class UnauthorizedError extends ApiError {
  constructor(message: string, body: unknown) {
    super(401, message, body);
    this.name = "UnauthorizedError";
  }
}

export class NotFoundError extends ApiError {
  constructor(message: string, body: unknown) {
    super(404, message, body);
    this.name = "NotFoundError";
  }
}

export class ConflictError extends ApiError {
  constructor(message: string, body: unknown) {
    super(409, message, body);
    this.name = "ConflictError";
  }
}

export class ValidationError extends ApiError {
  readonly fields: Record<string, string>;
  constructor(message: string, fields: Record<string, string>, body: unknown) {
    super(422, message, body);
    this.name = "ValidationError";
    this.fields = fields;
  }
}

export class RateLimitError extends ApiError {
  /** Seconds to wait, from the Retry-After header (delta-seconds or HTTP date); null if absent. */
  readonly retryAfterSec: number | null;
  constructor(message: string, retryAfterSec: number | null, body: unknown) {
    super(429, message, body);
    this.name = "RateLimitError";
    this.retryAfterSec = retryAfterSec;
  }
}

export interface ApiClientOptions {
  /** Origin the relative /api paths resolve against. Defaults to the page's origin. */
  baseUrl?: string;
  fetch?: typeof fetch;
  /** Called on any 401 from a game endpoint; the app redirects to /sign-in?next=<current page>. */
  onUnauthorized?: () => void;
  /** Clock for Retry-After HTTP dates (tests). */
  now?: () => number;
}

type Method = "GET" | "POST" | "PATCH" | "DELETE";

interface RequestOptions {
  body?: unknown;
  accept404?: boolean;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /** Do not call onUnauthorized (session probe). */
  quiet401?: boolean;
}

const FALLBACK_MESSAGE: Record<number, string> = {
  401: "Please sign in again.",
  403: "You don't have access to that.",
  404: "We couldn't find that game.",
  409: "That can't be done right now.",
  422: "Some details need fixing.",
  429: "Too many requests. Please wait a moment and try again.",
  503: "DugoutCast is temporarily unavailable. Please try again shortly.",
};

export function parseRetryAfter(value: string | null, now: number = Date.now()): number | null {
  if (value === null || value.trim() === "") return null;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  const at = Date.parse(trimmed);
  if (Number.isNaN(at)) return null;
  return Math.max(0, Math.ceil((at - now) / 1000));
}

function messageFrom(status: number, body: unknown): string {
  if (body && typeof body === "object" && "error" in body && typeof (body as { error: unknown }).error === "string") {
    return (body as { error: string }).error;
  }
  if (body && typeof body === "object" && "message" in body && typeof (body as { message: unknown }).message === "string") {
    // better-auth error bodies use { message, code }.
    return (body as { message: string }).message;
  }
  return FALLBACK_MESSAGE[status] ?? "Something went wrong. Please try again.";
}

async function readBody(res: Response): Promise<unknown> {
  if (res.status === 204 || res.status === 202 || res.status === 302) {
    const text = await res.text();
    return text ? safeJson(text) : null;
  }
  const text = await res.text();
  if (!text) return null;
  return safeJson(text);
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

const enc = encodeURIComponent;

export function createApiClient(options: ApiClientOptions = {}) {
  const doFetch = options.fetch ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));
  const now = options.now ?? Date.now;
  const base = () => options.baseUrl ?? globalThis.location?.origin ?? "http://localhost";

  async function request<T>(method: Method, path: string, opts: RequestOptions = {}): Promise<T> {
    const headers: Record<string, string> = { Accept: "application/json", ...opts.headers };
    let body: string | undefined;
    if (method !== "GET") {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(opts.body ?? {});
    }
    const res = await doFetch(new URL(path, base()).toString(), {
      method,
      headers,
      body,
      credentials: "same-origin",
      signal: opts.signal,
    });
    const parsed = await readBody(res);
    if (res.ok) return parsed as T;
    if (res.status === 404 && opts.accept404) return null as T;

    const message = messageFrom(res.status, parsed);
    switch (res.status) {
      case 401:
        if (!opts.quiet401) options.onUnauthorized?.();
        throw new UnauthorizedError(message, parsed);
      case 404:
        throw new NotFoundError(message, parsed);
      case 409:
        throw new ConflictError(message, parsed);
      case 422: {
        const fields =
          parsed && typeof parsed === "object" && "fields" in parsed && parsed.fields && typeof parsed.fields === "object"
            ? (parsed.fields as Record<string, string>)
            : {};
        throw new ValidationError(message, fields, parsed);
      }
      case 429:
        throw new RateLimitError(message, parseRetryAfter(res.headers.get("Retry-After"), now()), parsed);
      default:
        throw new ApiError(res.status, message, parsed);
    }
  }

  const game = (id: string) => `/api/games/${enc(id)}`;

  return {
    request,

    // -- auth (better-auth under /api/auth) ---------------------------------------------------------------------
    /** null when signed out. better-auth answers 200 + null; a 401 is treated the same. */
    async getSession(signal?: AbortSignal): Promise<Session | null> {
      try {
        return await request<Session | null>("GET", "/api/auth/get-session", { signal, quiet401: true });
      } catch (e) {
        if (e instanceof UnauthorizedError) return null;
        throw e;
      }
    },
    /**
     * Sends the sign-in email. CONTRACT NOTE: one request, one email carrying both the magic link and the 6-digit
     * code; the server's sendMagicLink hook mints the code (better-auth createVerificationOTP) so the user can type
     * it when the link opens in an email app's browser (critique C5).
     */
    requestSignIn(email: string, callbackURL: string): Promise<unknown> {
      return request("POST", "/api/auth/sign-in/magic-link", { body: { email, callbackURL } });
    },
    verifySignInCode(email: string, otp: string): Promise<unknown> {
      return request("POST", "/api/auth/sign-in/email-otp", { body: { email, otp } });
    },
    signOut(): Promise<unknown> {
      return request("POST", "/api/auth/sign-out");
    },

    // -- games ---------------------------------------------------------------------------------------------------
    listGames: (signal?: AbortSignal) => request<Game[]>("GET", "/api/games", { signal }),
    createGame: (setup: GameSetup) => request<Game>("POST", "/api/games", { body: setup }),
    getGame: (id: string, signal?: AbortSignal) => request<Game>("GET", game(id), { signal }),
    updateGame: (id: string, patch: GameSetupPatch) => request<Game>("PATCH", game(id), { body: patch }),
    deleteGame: (id: string) => request<null>("DELETE", game(id)),
    retryGame: (id: string) => request<null>("POST", `${game(id)}/retry`),

    // -- upload (RB-001, RB-002, RB-007, RB-008) -----------------------------------------------------------------
    /** null when no upload is in progress (404). */
    getUpload: (id: string, signal?: AbortSignal) =>
      request<UploadResumeResponse | null>("GET", `${game(id)}/upload`, { signal, accept404: true }),
    startUpload: (id: string, body: UploadStartRequest) =>
      request<UploadStartResponse>("POST", `${game(id)}/upload`, { body }),
    completeUpload: (id: string, body: UploadCompleteRequest) =>
      request<null>("POST", `${game(id)}/upload/complete`, { body }),

    // -- plays (RB-030; editing is P1, CAP-11) -------------------------------------------------------------------
    listPlays: (id: string, signal?: AbortSignal) => request<Play[]>("GET", `${game(id)}/plays`, { signal }),
    insertPlay: (id: string, play: PlayInput) => request<Play>("POST", `${game(id)}/plays`, { body: play }),
    updatePlay: (id: string, playId: string, patch: PlayPatch) =>
      request<Play>("PATCH", `${game(id)}/plays/${enc(playId)}`, { body: patch }),
    deletePlay: (id: string, playId: string) => request<null>("DELETE", `${game(id)}/plays/${enc(playId)}`),

    // -- commentary ----------------------------------------------------------------------------------------------
    listCommentary: (id: string, signal?: AbortSignal) =>
      request<CommentaryLine[]>("GET", `${game(id)}/commentary`, { signal }),
    regenerateCommentary: (id: string, body: CommentaryRegenerateRequest = {}) =>
      request<null>("POST", `${game(id)}/commentary/regenerate`, { body }),
    regenerateLine: (id: string, lineId: string) =>
      request<null>("POST", `${game(id)}/commentary/${enc(lineId)}/regenerate`),

    // -- media (RB-064, RB-112, RB-113) --------------------------------------------------------------------------
    /** The redirecting form: the browser follows the 302 to a short-lived signed URL (download links). */
    mediaPath: (id: string, kind: MediaKind) => `${game(id)}/media/${kind}`,
    /** The JSON form: `{ url, expiresAt }`, used by the player to refresh URLs before they expire (RB-113). */
    getSignedMedia: (id: string, kind: MediaKind, signal?: AbortSignal) =>
      request<SignedMediaUrl>("GET", `${game(id)}/media/${kind}`, { signal }),
    renderBroadcast: (id: string) => request<null>("POST", `${game(id)}/render`),

    // -- catalog -------------------------------------------------------------------------------------------------
    listAnnouncers: (signal?: AbortSignal) => request<AnnouncersResponse>("GET", "/api/announcers", { signal }),

    // -- progress stream -----------------------------------------------------------------------------------------
    eventsPath: (id: string) => `${game(id)}/events`,
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
