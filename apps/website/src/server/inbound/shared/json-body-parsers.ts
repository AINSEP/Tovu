import express, { type ErrorRequestHandler, type NextFunction, type Request, type RequestHandler, type Response } from "express";
import { MEDIA_JSON_UPLOAD_MAX_BYTES } from "@tovu/contracts/upload-limits";

/**
 * @file The app's JSON body parsers and their size limits.
 *
 * One blanket `express.json({ limit: "75mb" })` used to run ahead of every route, so any anonymous
 * caller could make a public route (form submit, members sign-in, the analytics beacon) buffer and
 * parse up to 75 MB before a single check ran. Limits are now split by who is calling:
 *
 * - {@link parsePublicJsonBody} runs ahead of every route at {@link PUBLIC_JSON_BODY_LIMIT}, but
 *   leaves session-gated paths ({@link isAuthenticatedBodyPath}) unparsed.
 * - {@link parseAuthenticatedJsonBody} runs INSIDE `requireAdminSession`, after the caller has
 *   authenticated, at {@link AUTHENTICATED_JSON_BODY_LIMIT} — or {@link LARGE_UPLOAD_JSON_BODY_LIMIT}
 *   (publish-content) / {@link MEDIA_UPLOAD_JSON_BODY_LIMIT} (media upload + replace, which may carry a video)
 *   for the few routes that carry base64 file bytes.
 *
 * `body-parser` marks a request once it has parsed it, so whichever parser runs first wins and a
 * later one is a no-op — which is why the public parser must skip gated paths rather than parse
 * them small.
 */

/** Largest legitimate public body: the site assistant's chat turn plus its bounded history
 *  (13 turns x 2000 chars, up to 4 UTF-8 bytes each, ~104 KB). Form posts are far smaller. */
export const PUBLIC_JSON_BODY_LIMIT = "128kb";

/** {@link PUBLIC_JSON_BODY_LIMIT} in bytes, for a route list that derives its own body limit from the parser above it (a test pins that the two agree). */
export const PUBLIC_JSON_BODY_LIMIT_BYTES = 128 * 1024;

/** The admin API's ceiling for an authenticated caller — the app-wide limit before uploads needed more. */
export const AUTHENTICATED_JSON_BODY_LIMIT = "15mb";

/** Decoded streamed telemetry bytes, enforced before any larger authenticated parser. */
const TELEMETRY_JSON_BODY_LIMIT = "16kb";

/** Covers `TOVU_MAX_UPLOAD_BYTES` (50 MiB) once base64 inflates it ~1.33x, plus headroom. This is the limit for publish-content
 *  blob/bundle bodies — unchanged since before the video cap, because those routes never carry a video. */
export const LARGE_UPLOAD_JSON_BODY_LIMIT = "75mb";

/** Covers the 192 MiB JSON video limit (`MEDIA_JSON_UPLOAD_MAX_BYTES`) once base64 inflates it to 256 MiB, plus headroom.
 *  ONLY media upload and replace get this: every other large-body route stays at {@link LARGE_UPLOAD_JSON_BODY_LIMIT},
 *  so one authenticated caller cannot make any other route buffer 257 MiB. */
export const MEDIA_UPLOAD_JSON_BODY_LIMIT = `${Math.ceil(MEDIA_JSON_UPLOAD_MAX_BYTES * 4 / 3 / 1024 / 1024) + 1}mb`;

/** Every mount prefix of `requireAdminSession` (`modules/core.ts`, `assistant*.ts`). A prefix here
 *  that has no gate would leave its routes with no parsed body at all. */
const AUTHENTICATED_PATH_PREFIXES = [
  "/api/admin",
  "/api/p",
  "/api/assistant/chats",
  "/api/runs",
  "/api/agents",
  "/api/tools",
  "/api/frontend-sessions",
  "/api/attachments",
];

/** `registerAuthRoutes` registers login/logout/boot-session under `/api/admin` BEFORE the gate. */
const UNGATED_ADMIN_AUTH_PREFIX = "/api/admin/v1/auth/";

/** Routes whose JSON carries base64 file bytes: media upload, publish-content blob put, bundle create. Each carries the limit it
 *  may buffer: media upload and replace accept a video (257 MiB), publish-content blob put and bundle create never do (75 MB). */
const LARGE_UPLOAD_ROUTES: ReadonlyArray<{ method: string; pattern: RegExp; limit: string }> = [
  { method: "POST", pattern: /^\/api\/admin\/v1\/workspaces\/[^/]+\/media\/?$/, limit: MEDIA_UPLOAD_JSON_BODY_LIMIT },
  { method: "POST", pattern: /^\/api\/admin\/v1\/workspaces\/[^/]+\/media\/[^/]+\/replace\/?$/, limit: MEDIA_UPLOAD_JSON_BODY_LIMIT },
  { method: "PUT", pattern: /^\/api\/admin\/v1\/workspaces\/[^/]+\/publish-content\/blobs\/[^/]+\/?$/, limit: LARGE_UPLOAD_JSON_BODY_LIMIT },
  { method: "POST", pattern: /^\/api\/admin\/v1\/workspaces\/[^/]+\/publish-content\/bundles\/?$/, limit: LARGE_UPLOAD_JSON_BODY_LIMIT },
];

/**
 * Whether a request path is behind `requireAdminSession`, so its body waits for the gate.
 * Lower-cased because Express routing is case-insensitive: `/API/ADMIN/...` still reaches the gate.
 *
 * @complexity O(prefixes).
 */
export function isAuthenticatedBodyPath({ path }: { path: string }, _optional = {}): boolean {
  const lower = path.toLowerCase();
  if (lower.startsWith(UNGATED_ADMIN_AUTH_PREFIX)) return false;
  return AUTHENTICATED_PATH_PREFIXES.some((prefix) => lower === prefix || lower.startsWith(`${prefix}/`));
}

/**
 * The JSON limit for an already-authenticated request.
 *
 * @complexity O(large routes).
 */
export function jsonBodyLimitForAuthenticatedRequest({ method, path }: { method: string; path: string }, _optional = {}): string {
  const lower = path.toLowerCase();
  if (/^\/api\/admin\/v1\/telemetry\/?$/.test(lower)) return TELEMETRY_JSON_BODY_LIMIT;
  if (lower === "/api/p" || lower.startsWith("/api/p/")) return PUBLIC_JSON_BODY_LIMIT;
  const large = LARGE_UPLOAD_ROUTES.find((route) => route.method === method.toUpperCase() && route.pattern.test(lower));
  return large?.limit ?? AUTHENTICATED_JSON_BODY_LIMIT;
}

const publicParser = express.json({ limit: PUBLIC_JSON_BODY_LIMIT });
// Express treats a zero-byte JSON payload as {}. Only an explicit object can start
// an Open native session, even with chunked transfer or compressed input.
const emptyBootBodies = new WeakSet<object>();
const bootParser = express.json({
  limit: PUBLIC_JSON_BODY_LIMIT,
  verify(req, _res, bytes) { if (bytes.length === 0) emptyBootBodies.add(req); },
});
const authenticatedParser = express.json({ limit: AUTHENTICATED_JSON_BODY_LIMIT });
const telemetryParser = express.json({ limit: TELEMETRY_JSON_BODY_LIMIT });
const largeUploadParser = express.json({ limit: LARGE_UPLOAD_JSON_BODY_LIMIT });
const mediaUploadParser = express.json({ limit: MEDIA_UPLOAD_JSON_BODY_LIMIT });

const parserByLimit = new Map<string, RequestHandler>([
  [PUBLIC_JSON_BODY_LIMIT, publicParser], [TELEMETRY_JSON_BODY_LIMIT, telemetryParser],
  [LARGE_UPLOAD_JSON_BODY_LIMIT, largeUploadParser], [MEDIA_UPLOAD_JSON_BODY_LIMIT, mediaUploadParser],
]);

/** App-level parser for every route; session-gated paths are left for {@link parseAuthenticatedJsonBody}. */
export const parsePublicJsonBody: RequestHandler = (req, res, next) => {
  if (isAuthenticatedBodyPath({ path: req.path })) {
    next();
    return;
  }
  if (/^\/api\/admin\/v1\/auth\/boot-session\/?$/i.test(req.path)) {
    bootParser(req, res, (error) => {
      if (emptyBootBodies.delete(req)) req.body = undefined;
      next(error);
    });
    return;
  }
  publicParser(req, res, next);
};

/** Called by `requireAdminSession` once the caller is authenticated. `req.baseUrl + req.path` is
 *  the full path whichever prefix the gate is mounted under. */
export function parseAuthenticatedJsonBody(req: Request, res: Response, next: NextFunction): void {
  const limit = jsonBodyLimitForAuthenticatedRequest({ method: req.method, path: `${req.baseUrl}${req.path}` });
  (parserByLimit.get(limit) ?? authenticatedParser)(req, res, next);
}

/**
 * Error handler: answers body-parser's "entity too large" with a JSON 413 instead of Express's
 * default HTML page (which includes a stack trace outside production). Anything else passes on.
 */
export const respondToOversizedBody: ErrorRequestHandler = (err, _req, res, next) => {
  const type = (err as { type?: unknown } | null)?.type;
  if (type !== "entity.too.large" || res.headersSent) {
    next(err);
    return;
  }
  res.status(413).json({ error: "Request body is too large.", code: "PAYLOAD_TOO_LARGE" });
};

/** Body-parser exposes a discriminator independently of Express's optional status decoration. */
export function writeInvalidJson({ error, res }: { error: unknown; res: Response }, _optional = {}): boolean {
  if ((error as { type?: unknown } | null)?.type !== "entity.parse.failed") return false;
  res.status(400).json({ code: "INVALID_JSON", message: "The request body must contain valid JSON." });
  return true;
}
