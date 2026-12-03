// HTTP errors (RB-064, RB-066): 422 { error, fields } for validation, 404 for a game the caller does not own,
// 401 without a session, 409 for a state conflict, 429 with Retry-After, 503 when a dependency is unconfigured.
// No endpoint answers 200 with `success: false`; 5xx bodies never carry internal or provider messages.

import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

export class HttpError extends Error {
  readonly statusCode: number;
  readonly fields: Record<string, string> | undefined;
  readonly headers: Record<string, string> | undefined;
  constructor(statusCode: number, message: string, opts: { fields?: Record<string, string>; headers?: Record<string, string> } = {}) {
    super(message);
    this.name = "HttpError";
    this.statusCode = statusCode;
    this.fields = opts.fields;
    this.headers = opts.headers;
  }
}

export const unauthorized = () => new HttpError(401, "Sign in to continue");
export const notFound = () => new HttpError(404, "Not found");
export const conflict = (message: string) => new HttpError(409, message);
export const unavailable = (message: string) => new HttpError(503, message);
export const unprocessable = (message: string, fields: Record<string, string>) => new HttpError(422, message, { fields });

export function fieldsFromZod(error: z.ZodError): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.length ? issue.path.join(".") : "body";
    fields[key] ??= issue.message;
  }
  return fields;
}

/** Parses with a zod schema or throws 422 naming each failing field. */
export function parseOr422<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const r = schema.safeParse(value);
  if (!r.success) throw unprocessable("Some fields are not valid", fieldsFromZod(r.error));
  return r.data;
}

export const tooManyRequests = (retryAfterSec: number) =>
  new HttpError(429, "Too many requests. Try again shortly.", { headers: { "retry-after": String(Math.max(1, Math.ceil(retryAfterSec))) } });
export const notImplemented = (what: string) => new HttpError(501, `${what} is not available yet`);

export interface ErrorHandlerOptions {
  /** Called for unknown non-API GET paths (the web app's client-side routes); defaults to a JSON 404. */
  spaFallback?: ((req: FastifyRequest, reply: FastifyReply) => unknown) | undefined;
}

export function installErrorHandler(app: FastifyInstance, opts: ErrorHandlerOptions = {}): void {
  app.setErrorHandler((err: FastifyError | HttpError | Error, req, reply) => {
    if (err instanceof HttpError) {
      if (err.headers) reply.headers(err.headers);
      return reply.code(err.statusCode).send({ error: err.message, ...(err.fields ? { fields: err.fields } : {}) });
    }
    const fe = err as FastifyError;
    if (fe.code === "FST_ERR_CTP_INVALID_MEDIA_TYPE") {
      return reply.code(415).send({ error: "Send JSON (Content-Type: application/json)" });
    }
    if (fe.code === "FST_ERR_CTP_EMPTY_JSON_BODY" || fe.code === "FST_ERR_CTP_INVALID_JSON_BODY" || (fe.statusCode === 400 && err instanceof SyntaxError)) {
      return reply.code(422).send({ error: "The request body is not valid JSON", fields: { body: "invalid JSON" } });
    }
    if (fe.code === "FST_ERR_CTP_BODY_TOO_LARGE") return reply.code(413).send({ error: "Request body too large" });
    if (fe.statusCode && fe.statusCode >= 400 && fe.statusCode < 500) {
      return reply.code(fe.statusCode).send({ error: "Bad request" });
    }
    req.log.error({ err: { name: err.name, message: err.message, stack: err.stack } }, "unhandled error");
    return reply.code(500).send({ error: "Something went wrong on our side" });
  });
  app.setNotFoundHandler((req, reply) => {
    const path = req.url.split("?")[0] ?? "";
    if (opts.spaFallback && req.method === "GET" && !path.startsWith("/api/") && !path.startsWith("/storage/")) {
      return opts.spaFallback(req, reply);
    }
    return reply.code(404).send({ error: "Not found" });
  });
}
