// Auth: better-auth with magic link + 6-digit email code (the code fixes links that open in an email app's browser,
// critique C5), sessions in our own Postgres, cookie prefix "dc" (session cookie dc.session_token), telemetry off.
// Until payments ship, sign-in is limited to INVITE_EMAILS (and ADMIN_EMAILS): nobody else gets an email and no
// account is created for them. Routes depend only on AuthPort, so API tests use a fake.

import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { fromNodeHeaders } from "better-auth/node";
import { emailOTP } from "better-auth/plugins/email-otp";
import { magicLink } from "better-auth/plugins/magic-link";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Config } from "../config.ts";
import type { Db } from "../db/client.ts";
import { account, session, user, verification } from "../db/schema.ts";
import type { Mailer } from "../mail.ts";

export const SESSION_COOKIE = "dc.session_token";

export interface SessionUser {
  userId: string;
  email: string;
}

export interface AuthPort {
  getSession(req: FastifyRequest): Promise<SessionUser | null>;
  /** Mounts /api/auth/* when the implementation serves its own endpoints. */
  register?(app: FastifyInstance): Promise<void>;
}

export function isInvited(config: Pick<Config, "inviteEmails" | "adminEmails">, email: string): boolean {
  const e = email.trim().toLowerCase();
  return config.inviteEmails.includes(e) || config.adminEmails.includes(e);
}

export function createBetterAuth(config: Config, db: Db, mailer: Mailer) {
  return betterAuth({
    appName: "DugoutCast",
    baseURL: config.appUrl,
    basePath: "/api/auth",
    secret: config.authSecret,
    trustedOrigins: [config.appOrigin],
    database: drizzleAdapter(db, { provider: "pg", schema: { user, session, account, verification } }),
    advanced: { cookiePrefix: "dc", useSecureCookies: config.env === "production" },
    telemetry: { enabled: false },
    emailAndPassword: { enabled: false },
    databaseHooks: {
      user: {
        create: {
          before: async (u) => (isInvited(config, u.email) ? undefined : false),
        },
      },
    },
    plugins: [
      magicLink({
        expiresIn: 600,
        sendMagicLink: async ({ email, url }) => {
          if (!isInvited(config, email)) return;
          await mailer.send({ to: email, subject: "Your DugoutCast sign-in link", text: `Sign in to DugoutCast: ${url}\n\nThe link works for 10 minutes.` });
        },
      }),
      emailOTP({
        otpLength: 6,
        expiresIn: 600,
        sendVerificationOTP: async ({ email, otp, type }) => {
          if (type !== "sign-in" || !isInvited(config, email)) return;
          await mailer.send({ to: email, subject: "Your DugoutCast sign-in code", text: `Your DugoutCast sign-in code is ${otp}. It works for 10 minutes.` });
        },
      }),
    ],
  });
}

export function createBetterAuthPort(config: Config, db: Db, mailer: Mailer): AuthPort {
  const auth = createBetterAuth(config, db, mailer);
  return {
    async getSession(req) {
      const s = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
      return s ? { userId: s.user.id, email: s.user.email } : null;
    },
    async register(app) {
      app.route({
        method: ["GET", "POST"],
        url: "/api/auth/*",
        async handler(req, reply) {
          const url = new URL(req.url, config.appUrl);
          const headers = fromNodeHeaders(req.headers);
          const body = req.method === "GET" || req.body === undefined ? undefined : JSON.stringify(req.body);
          const res = await auth.handler(new Request(url, { method: req.method, headers, ...(body ? { body } : {}) }));
          reply.status(res.status);
          res.headers.forEach((value, key) => {
            if (key.toLowerCase() !== "set-cookie") reply.header(key, value);
          });
          const cookies = res.headers.getSetCookie();
          if (cookies.length) reply.header("set-cookie", cookies);
          return reply.send(res.body ? await res.text() : null);
        },
      });
    },
  };
}

/** Test double: the session cookie value maps to a user. Never used outside tests and local tooling. */
export function createFakeAuth(users: Record<string, SessionUser> = {}): AuthPort & { users: Record<string, SessionUser> } {
  return {
    users,
    async getSession(req) {
      const cookie = req.headers.cookie ?? "";
      const m = new RegExp(`(?:^|;\\s*)${SESSION_COOKIE.replace(".", "\\.")}=([^;]+)`).exec(cookie);
      return m ? (users[decodeURIComponent(m[1]!)] ?? null) : null;
    },
  };
}
