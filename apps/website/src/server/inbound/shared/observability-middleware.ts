import type { ErrorRequestHandler, Express, Request, RequestHandler, Response } from "express";
import type { Logger } from "@jini-ai/core/primitives";
import { ClientFacingError, statusForError } from "@jini-ai/core/contracts/server";
import { UNAVAILABLE_ERROR_ID, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import { escapeHtml, isAbortError } from "@jini-ai/core/text";
import { RouteRefusalError } from "@jini-ai/core/errors/route-refusal";
import { logCompletedRequest } from "@jini-ai/http-kit/observability";
import type { Tracker, TrackerSpan } from "@jini-ai/core/contracts/site/diagnostics-observability";
import type { RequestTrackingOutcome } from "@jini-ai/core/contracts/observability";
import { runWithErrorReportScope } from "@jini-ai/diagnostics/observability/node";
import { REQUEST_ID_HEADER, resolveRequestId } from "@jini-ai/http-kit/request-id";
import { createRequestReportScope, markTerminalResponse } from "./request-admissions.js";
import { failureReporterOf, reportServerFailure, sendAdminFailure } from "./admin-failure.js";
import { writeInvalidJson } from "./json-body-parsers.js";
import { writeRefusal, writeReturnedFailure } from "./route-mount-support.js";

type Surface = "admin" | "api" | "visitor";
type Reporter = Pick<ErrorReporter, "record">;
type TrackingDeps = {
  tracker: Tracker;
  reporter?: Reporter;
  logger?: Pick<Logger, "info">;
  env?: Pick<NodeJS.ProcessEnv, "TOVU_LOG_REQUESTS" | "TOVU_LOG_SLOW_REQUESTS">;
  now?: () => number;
};

const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "CONNECT", "TRACE"]);

/** Add a fixed template at the router that owns it. Express's baseUrl holds concrete parameters. */
export function bindHttpMount({ surface }: { surface?: Surface }, { template }: { template?: string } = {}): RequestHandler {
  return (_req, res, next) => {
    if (surface) res.locals.httpSurface = surface;
    if (template) res.locals.httpMountTemplate = `${res.locals.httpMountTemplate ?? ""}${template}`;
    next();
  };
}

function routeTemplate({ req, res }: { req: Request; res: Response }): string {
  const path: unknown = req.route?.path;
  const prefix = res.locals.httpMountTemplate as string | undefined;
  if (typeof path === "string") return `${prefix ?? ""}${path}`;
  return prefix ?? "unmatched";
}

function methodFor({ req }: { req: Request }): string {
  return METHODS.has(req.method) ? req.method : "OTHER";
}

function reportServerError({ deps, req, res, route }: { deps: TrackingDeps; req: Request; res: Response; route: string }): void {
  if (res.statusCode < 500 || res.locals.terminalResponse) return;
  const method = methodFor({ req });
  const marker = new Error(`HTTP ${res.statusCode} from ${method} ${route}`);
  marker.name = "ServerErrorResponse";
  marker.stack = `${marker.name}: ${marker.message}`;
  const attributes = { route, method, status: res.statusCode, requestId: String(res.locals.requestId) };
  const reporter = deps.reporter ?? res.locals.failureReporter ?? res.app.locals.failureReporter;
  if (!reporter) {
    // Standalone callers of the older tracker-only API still own their existing reports.
    if (res.locals.adminFailureReportScope?.reported) return;
    deps.tracker.error({ error: marker }, { context: { operation: "http.request", attributes } });
    return;
  }
  markTerminalResponse({ res }, reportServerFailure({ error: marker, operation: "http.request" }, { reporter, attributes }));
}

function observeResponse({ req, res, span, complete, deps }: {
  req: Request; res: Response; span: TrackerSpan<RequestTrackingOutcome>; complete: () => void;
  deps: TrackingDeps & { now: () => number; startedAt: number; logRequests: boolean; slowRequestMs?: number };
}): void {
  res.once("finish", () => {
    const routePattern = routeTemplate({ req, res });
    try {
      span.setOutcome({ statusCode: res.statusCode, routePattern });
      reportServerError({ deps, req, res, route: routePattern });
      logCompletedRequest({
        requestId: res.locals.requestId, method: methodFor({ req }), routePattern,
        statusCode: res.statusCode, durationMs: deps.now() - deps.startedAt,
      }, deps);
    } finally {
      complete();
    }
  });
  res.once("close", () => {
    if (res.writableFinished) return;
    span.setOutcome({ statusCode: res.locals.terminalResponse?.errorId ? 500 : 499, routePattern: routeTemplate({ req, res }) });
    complete();
  });
}

/** Start with bounded metadata. Express supplies its registered route template at settlement. */
export function applyRequestTracking({ app, deps }: { app: Express; deps: TrackingDeps }, _optional = {}): void {
  const env = deps.env ?? process.env;
  const logRequests = env.TOVU_LOG_REQUESTS === "1";
  const slowRequestMs = env.TOVU_LOG_SLOW_REQUESTS?.trim() ? Number(env.TOVU_LOG_SLOW_REQUESTS) : undefined;
  const now = deps.now ?? (() => performance.now());
  app.use((req, res, next) => {
    // Management transfers carry bearer coordinates that stay outside request telemetry.
    if (/\/site-shares\/artifacts\//i.test(req.path)) { next(); return; }
    const startedAt = now();
    const requestId = resolveRequestId({ header: req.headers[REQUEST_ID_HEADER] });
    res.setHeader(REQUEST_ID_HEADER, requestId);
    res.locals.requestId = requestId;
    const scope = createRequestReportScope({});
    res.locals.adminFailureReportScope = scope;
    const spanDeps = { ...deps, now, startedAt, logRequests, slowRequestMs };
    void deps.tracker.trace({ name: "http.request", run: span => new Promise<void>(complete => {
      observeResponse({ req, res, span, complete, deps: spanDeps });
      runWithErrorReportScope({ scope, work: next });
    }) }, { request: { method: methodFor({ req }), path: "http", requestId } }).catch(next);
  });
}

const RECOVERY = "Try again. If the problem continues, report this error ID.";

/** The same visitor document also serves pinned page adapters that split projection from writing. */
export function visitorFailureHtml(
  { errorId }: { errorId: string },
  { message = "The site could not open this page.", action = "Reload this page. If the problem continues, report this error ID." }: { message?: string; action?: string } = {},
): string {
  const reference = /^ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/.test(errorId) ? errorId : UNAVAILABLE_ERROR_ID;
  return `<!doctype html><html lang="en"><title>Page unavailable</title><h1>${escapeHtml({ text: message })}</h1><p>${escapeHtml({ text: action })}</p><p>${reference}</p></html>`;
}

export function sendVisitorFailureHtml({ res, html }: { res: Response; html: string }, _optional = {}): void {
  if (res.headersSent) { res.destroy(); return; }
  res.status(500).set("Cache-Control", "no-store").type("html").send(html);
}

export function writeVisitorFailure(
  { res, errorId }: { res: Response; errorId: string },
  options: Parameters<typeof visitorFailureHtml>[1] = {},
): void {
  markTerminalResponse({ res }, { errorId });
  sendVisitorFailureHtml({ res, html: visitorFailureHtml({ errorId }, options) });
}

/** The pinned page owners call reportFault immediately before sendFault. */
export function visitorRenderFailure(
  { req, res, operation }: { req: Request; res: Response; operation: string },
  { message }: { message?: string } = {},
): { reportFault: (error: unknown) => void; sendFault: () => void } {
  let errorId = UNAVAILABLE_ERROR_ID;
  return {
    reportFault(error) { ({ errorId } = recordHttpFailure({ req, res, error, operation })); },
    sendFault() { writeVisitorFailure({ res, errorId }, { message }); },
  };
}

/** Report after selecting the terminal response; the same error can reach both a stream and Express. */
export function recordHttpFailure(
  { req, res, error, operation }: { req: Request; res: Response; error: unknown; operation: string },
  { reporter = failureReporterOf({ res }), status = 500 }: { reporter?: Reporter; status?: number } = {},
): { errorId: string } {
  return reportServerFailure({ error, operation }, {
    reporter, res, attributes: { route: routeTemplate({ req, res }), method: methodFor({ req }), status, ...(typeof res.locals.requestId === "string" ? { requestId: res.locals.requestId } : {}) },
  });
}

function writeExpectedFailure({ error, res }: { error: unknown; res: Response }): boolean {
  if (writeInvalidJson({ error, res })) return true;
  if (error instanceof RouteRefusalError) {
    writeRefusal({ res, error });
    return true;
  }
  if (!(error instanceof ClientFacingError)) return false;
  markTerminalResponse({ res });
  writeReturnedFailure({ res, error: error.apiError, status: statusForError({ error: error.apiError }) });
  return true;
}

function surfaceFor({ req, res }: { req: Request; res: Response }): Surface {
  if (res.locals.httpSurface) return res.locals.httpSurface as Surface;
  // Ordinary Express routes expose their registration. Closers with custom routers bind the surface explicitly.
  const route = typeof req.route?.path === "string" ? req.route.path : "";
  if (/^\/api\/admin(?:\/|$)/i.test(route)) return "admin";
  return /^\/(?:api|internal)(?:\/|$)/i.test(route) ? "api" : "visitor";
}

function closeFailedStream({ req, res, error, reporter }: { req: Request; res: Response; error: unknown; reporter: Reporter }): void {
  if (res.destroyed && isAbortError({ error })) return;
  if (!res.locals.terminalResponse) recordHttpFailure({ req, res, error, operation: "http.stream" }, { reporter });
  // The response is already committed. Closing here keeps Express from logging the raw cause again.
  res.destroy();
}

/** Close an already-started response after its fault has been recorded. */
export function createClosingResponder(
  { reporter }: { reporter?: Reporter },
  { surface, unavailable = false }: { surface?: Surface; unavailable?: boolean } = {},
): ErrorRequestHandler {
  return function captureRouteError(error, req, res, _next): void {
    const family = surface ?? surfaceFor({ req, res });
    const bound = reporter ?? failureReporterOf({ res });
    if (res.headersSent) {
      closeFailedStream({ req, res, error, reporter: bound });
      return;
    }
    if (writeExpectedFailure({ error, res })) return;
    if (family === "admin") {
      sendAdminFailure({ res, error, reporter: bound }, { operation: "admin-route.uncaught" });
      return;
    }
    const status = unavailable ? 503 : 500;
    const operation = unavailable ? "daemon.scope.open" : "public.http";
    const { errorId } = recordHttpFailure({ req, res, error, operation }, { reporter: bound, status });
    if (family === "visitor") { writeVisitorFailure({ res, errorId }); return; }
    const message = unavailable ? "The assistant site is unavailable." : "The site could not complete this request.";
    res.status(status).set("Cache-Control", "no-store").json({
      code: unavailable ? "ASSISTANT_SCOPE_UNAVAILABLE" : "INTERNAL_ERROR", error: message, action: RECOVERY, errorId,
    });
  };
}

export const captureRouteError: ErrorRequestHandler = createClosingResponder({});
