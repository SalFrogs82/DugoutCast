// RB-111: visitors without a session go to /sign-in?next=<page> and come back to that page afterwards.
// `next` is attacker-controllable (it arrives in a link), so only same-origin app paths are honoured; anything else
// (absolute URLs, protocol-relative //host, backslash tricks, control characters, the sign-in page itself) falls
// back to the games list.

export const SIGN_IN_PATH = "/sign-in";
export const DEFAULT_AFTER_SIGN_IN = "/games";

const PROBE_ORIGIN = "https://app.invalid";

export function safeNext(next: string | null | undefined, fallback: string = DEFAULT_AFTER_SIGN_IN): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return fallback;
  for (let i = 0; i < next.length; i += 1) {
    const c = next.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return fallback;
  }
  let url: URL;
  try {
    url = new URL(next, PROBE_ORIGIN);
  } catch {
    return fallback;
  }
  if (url.origin !== PROBE_ORIGIN) return fallback;
  if (url.pathname === SIGN_IN_PATH || url.pathname.startsWith(`${SIGN_IN_PATH}/`)) return fallback;
  return `${url.pathname}${url.search}${url.hash}`;
}

export function signInPath(next: string): string {
  return `${SIGN_IN_PATH}?next=${encodeURIComponent(safeNext(next))}`;
}

/** better-auth's email OTP length. */
export const SIGN_IN_CODE_PATTERN = /^\d{6}$/;
