import type { ErrorRequestHandler, Express, Request, RequestHandler, Response } from "express";
import { createJsonConsoleLogger, type Logger } from "@jini-ai/core/primitives";
import { ClientFacingError, statusForError } from "@jini-ai/core/contracts/server";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { isAbortError } from "@jini-ai/core/text";
import { RouteRefusalError } from "@jini-ai/core/errors/route-refusal";
import { logCompletedRequest } from "@jini-ai/http-kit/observability";
import type { Tracker, TrackerSpan } from "@jini-ai/core/contracts/site/diagnostics-observability";
import type { RequestTrackingOutcome } from "@jini-ai/core/contracts/observability";
import { runWithErrorReportScope } from "@jini-ai/observability/node";
import { REQUEST_ID_HEADER, resolveRequestId } from "@jini-ai/http-kit/request-id";
import { runWithRequestOccurrence } from "#src/platform/observability/request-occurrence";
import { createRequestReportScope, markTerminalResponse } from "./request-admissions.js";
import { sendAdminFailure } from "./admin-failure.js";
import { failureReporterOf, methodFor, recordHttpFailure, reportServerFailure, routeTemplate } from "./failure-recording.js";
import { writeVisitorFailure } from "./visitor-failure.js";
import { writeInvalidJson } from "./json-body-parsers.js";
import { writeRefusal, writeReturnedFailure } from "./route-mount-support.js";

export { recordHttpFailure } from "./failure-recording.js";
export { sendVisitorFailureHtml, visitorFailureHtml, visitorRenderFailure, writeVisitorFailure } from "./visitor-failure.js";

type Surface = "admin" | "api" | "visitor";
type Reporter = Pick<ErrorReporter, "record">;
type TrackingDeps = {
  tracker: Tracker;
  reporter?: Reporter;
  logger?: Pick<Logger, "info">;
  env?: Pick<NodeJS.ProcessEnv, "TOVU_LOG_REQUESTS" | "TOVU_LOG_SLOW_REQUESTS">;
  now?: () => number;
};

/** Add a fixed template at the router that owns it. Express's baseUrl holds concrete parameters. */
export function bindHttpMount({ surface }: { surface?: Surface }, { template }: { template?: string } = {}): RequestHandler {
  return (_req, res, next) => {
    if (surface) res.locals.httpSurface = surface;
    if (template) res.locals.httpMountTemplate = `${res.locals.httpMountTemplate ?? ""}${template}`;
    next();
  };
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

/** Slow-request line threshold when the host sets none. */
const DEFAULT_SLOW_REQUEST_MS = 3_000;
const requestLogger = createJsonConsoleLogger({ event: "http.request" });

// Expected misses would bury real failures: public-page 404s (crawlers) and a signed-out admin's 401s.
function isNoteworthyFailure({ req, res }: { req: Request; res: Response }): boolean {
  if (res.statusCode < 400) return false;
  if (res.statusCode === 404) return surfaceFor({ req, res }) !== "visitor";
  if (res.statusCode === 401) return !/^\/api\/(?:admin|auth)(?:\/|$)/i.test(req.originalUrl);
  return true;
}

// A stream stays open by design, so its duration says nothing about slowness.
function isStreamResponse({ res }: { res: Response }): boolean {
  return /event-stream|ag-ui/i.test(String(res.getHeader("content-type") ?? ""));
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
      }, {
        logger: deps.logger ?? requestLogger,
        logRequests: deps.logRequests || isNoteworthyFailure({ req, res }),
        slowRequestMs: isStreamResponse({ res }) ? undefined : deps.slowRequestMs,
      });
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
  const slowRequestMs = env.TOVU_LOG_SLOW_REQUESTS?.trim() ? Number(env.TOVU_LOG_SLOW_REQUESTS) : DEFAULT_SLOW_REQUEST_MS;
  const now = deps.now ?? (() => performance.now());
  app.use((req, res, next) => {
    // Management transfers carry bearer coordinates that stay outside request telemetry.
    if (/^\/_share(?:\/|$)|\/site-shares\/artifacts\//i.test(req.path)) { next(); return; }
    const startedAt = now();
    const requestId = resolveRequestId({ header: req.headers[REQUEST_ID_HEADER] });
    res.setHeader(REQUEST_ID_HEADER, requestId);
    res.locals.requestId = requestId;
    const scope = createRequestReportScope({});
    res.locals.adminFailureReportScope = scope;
    const spanDeps = { ...deps, now, startedAt, logRequests, slowRequestMs };
    void deps.tracker.trace({ name: "http.request", run: span => new Promise<void>(complete => {
      observeResponse({ req, res, span, complete, deps: spanDeps });
      runWithRequestOccurrence({ occurrence: scope, work: () => runWithErrorReportScope({ scope, work: next }) });
    }) }, { request: { method: methodFor({ req }), path: "http", requestId } }).catch(next);
  });
}

const RECOVERY = "Try again. If the problem continues, report this error ID.";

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
  if (!res.locals.terminalResponse) {
    const incident = recordHttpFailure({ req, res, error, operation: "http.stream" }, { reporter });
    markTerminalResponse({ res }, incident);
  }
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
    const failure = unavailable ? UNAVAILABLE_FAILURE : INTERNAL_FAILURE;
    const { errorId } = recordHttpFailure({ req, res, error, operation: failure.operation }, { reporter: bound, status: failure.status });
    if (family === "visitor") { writeVisitorFailure({ res, errorId }); return; }
    markTerminalResponse({ res }, { errorId });
    res.status(failure.status).set("Cache-Control", "no-store").json({
      code: failure.code, error: failure.message, action: RECOVERY, errorId,
    });
  };
}

/** The public reply for a fault in an unavailable daemon scope, and for any other uncaught public fault. */
const UNAVAILABLE_FAILURE = { status: 503, operation: "daemon.scope.open", code: "ASSISTANT_SCOPE_UNAVAILABLE", message: "The assistant site is unavailable." } as const;
const INTERNAL_FAILURE = { status: 500, operation: "public.http", code: "INTERNAL_ERROR", message: "The site could not complete this request." } as const;

export const captureRouteError: ErrorRequestHandler = createClosingResponder({});
