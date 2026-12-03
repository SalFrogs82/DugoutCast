// Cookie-authenticated mutating routes accept only application/json and a matching Origin (critique C9).
// The text/plain parser is removed so a cross-site "simple" form POST cannot reach a handler (Fastify answers 415).
// /api/auth/* is exempt: better-auth checks origins itself (trustedOrigins = APP_URL).

import type { FastifyInstance } from "fastify";
import { HttpError } from "./errors.ts";

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function installCsrfGuard(app: FastifyInstance, appOrigin: string): void {
  app.removeContentTypeParser("text/plain");
  app.addHook("onRequest", async (req) => {
    if (!MUTATING.has(req.method)) return;
    const path = req.url.split("?")[0] ?? "";
    if (!path.startsWith("/api/") || path.startsWith("/api/auth/")) return;
    const origin = req.headers.origin;
    if (origin !== appOrigin) throw new HttpError(403, "Cross-site request refused");
    const hasBody = Number(req.headers["content-length"] ?? 0) > 0 || req.headers["transfer-encoding"] !== undefined;
    const type = (req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
    if (hasBody && type !== "application/json") throw new HttpError(415, "Send JSON (Content-Type: application/json)");
  });
}
