import { createTracker } from "@jini-ai/diagnostics/observability/node";
import assert from "node:assert/strict";
import test from "node:test";

import express from "express";
import { portFake } from "#src/server/__tests__/helpers/port-fake";
import {
  createNoopObservabilityPort,
  type ErrorReport,
  type ObservabilityPort,
} from "@jini-ai/core/contracts/observability";

import { applyRequestTracking, captureRouteError } from "../observability-middleware.js";
import { createTovuErrorReporter } from "#src/server/runtime/composition/error-reporter";
import { reportServerFailure } from "../admin-failure.js";
import { defineJsonRoute } from "@jini-ai/core/contracts/server";
import { NOOP_OPERATION_TRACKER } from "@jini-ai/core/errors/reporter";
import { mountPublicJsonRoute } from "../../admin-http/admin-json-route-ports.js";
import { startTestServer } from "../../../__tests__/helpers/http-test-server.js";

/**
 * @file The request's error report (provider wave 2): a 5xx response is reported ONCE to
 * `ObservabilityPort.reportError` with the route template, method, status, request id and principal
 * id — and nothing from the request itself (headers, cookies, query, body).
 *
 * Error-report ownership candidates (P4-T5), and what proves each:
 * - The legacy `reportServerFailure` console + tracker arm (`admin-failure.ts`) is mutually exclusive with
 *   reporter mode: a bound reporter never falls back to it, so a bound request logs 0 `console.error`.
 * - The unreported-5xx `http.request` marker (`observability-middleware.ts`) and browser telemetry
 *   (`browser-telemetry.unit.test.ts`) have independent owners: each is the one tracker report of its own
 *   request and writes no host log, so neither is a duplicate of the reporter.
 * - The cookie-consent `diagnostic-unavailable` catches are NOT proven duplicates and are not asserted here.
 */

function recording(): { port: ObservabilityPort; reports: ErrorReport[] } {
  const reports: ErrorReport[] = [];
  // The operation tracker must be a real (non-noop) one so `trackAsyncOperation` reports.
  return { reports, port: { ...createNoopObservabilityPort({}), trackOperation: () => ({ run: fn => fn(), end: () => {} }), reportError: (report) => { reports.push(report); } } };
}

// Built at runtime so no secret-shaped literal sits in the repo.
const secret = ["sk", "live", "R".repeat(12) + "y".repeat(12)].join("_");

async function boot(t: test.TestContext, port: ObservabilityPort): Promise<string> {
  const app = express();
  applyRequestTracking({ app, deps: { tracker: createTracker({ observability: port }), env: { TOVU_LOG_REQUESTS: undefined, TOVU_LOG_SLOW_REQUESTS: undefined } } });
  app.use(express.json());
  app.use((_req, res, next) => { res.locals.principal = { id: "principal-1", email: "owner@example.test" }; next(); });
  app.post("/api/things/:id", () => { throw new Error("handler exploded"); });
  app.get("/api/handled", (_req, res) => { res.status(503).json({ error: "down" }); });
  app.get("/api/missing", (_req, res) => { res.status(404).end(); });
  app.post("/api/publish", async (_req, res) => {
    await createTracker({ observability: port }).trace({ name: "site.publish", run: async () => { throw new Error("publish failed"); } })
      .catch(() => res.status(500).json({ error: "publish failed" }));
  });
  app.use(captureRouteError);
  return startTestServer(app, t);
}

const sensitive = { headers: { authorization: `Bearer ${secret}`, cookie: `session=${secret}`, "content-type": "application/json" }, body: JSON.stringify({ password: secret }) };

test("an unhandled route error is reported once, with the route template and ids only", async (t) => {
  const { port, reports } = recording();
  const baseUrl = await boot(t, port);
  const response = await fetch(`${baseUrl}/api/things/42?token=${secret}`, { method: "POST", ...sensitive });
  assert.equal(response.status, 500);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(reports.length, 1);
  const [report] = reports;
  assert.equal((report!.error as Error).message, "handler exploded");
  assert.deepEqual(report!.context, { operation: "http.request", attributes: {
    route: "/api/things/:id", method: "POST", status: 500, requestId: response.headers.get("x-request-id"), principalId: "principal-1",
  } });
  const sent = JSON.stringify({ context: report!.context, message: (report!.error as Error).message, stack: (report!.error as Error).stack });
  for (const absent of [secret, "owner@example.test", "/api/things/42", "token="]) assert.ok(!sent.includes(absent), `report carries ${absent}`);
});

test("a 5xx a handler answers itself is reported as a stackless marker; a 4xx is not reported", async (t) => {
  const { port, reports } = recording();
  const baseUrl = await boot(t, port);
  assert.equal((await fetch(`${baseUrl}/api/missing`)).status, 404);
  assert.equal((await fetch(`${baseUrl}/api/handled`, { headers: sensitive.headers })).status, 503);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(reports.length, 1);
  assert.equal((reports[0]!.error as Error).name, "ServerErrorResponse");
  assert.equal((reports[0]!.error as Error).message, "HTTP 503 from GET /api/handled");
  assert.ok(!JSON.stringify(reports).includes(secret));
});

test("a request whose tracked operation already reported is not reported again as a 5xx", async (t) => {
  const { port, reports } = recording();
  const baseUrl = await boot(t, port);
  assert.equal((await fetch(`${baseUrl}/api/publish`, { method: "POST" })).status, 500);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(reports.map(({ context }) => context.operation), ["site.publish"]);
});


test("uncaught admin exceptions use one safe correlated incident, including anonymous failures", async t => {
  t.mock.method(console, "error", () => {});
  const { port, reports } = recording();
  const tracker = createTracker({ observability: port });
  const reporter = createTovuErrorReporter({ logger: { warn: () => {}, error: () => {} }, tracker, clock: { nowMs: () => 0 }, versions: { app: "1", jini: "1" } });
  const app = express();
  app.locals.failureReporter = reporter;
  applyRequestTracking({ app, deps: { tracker, env: { TOVU_LOG_REQUESTS: undefined, TOVU_LOG_SLOW_REQUESTS: undefined } } });
  app.get("/api/admin/v1/pages/:id", (_req, res) => {
    res.locals.principal = { id: "owner" };
    throw new Error("PRIVATE_BACKEND password=SECRET_CANARY");
  });
  app.post("/api/admin/v1/auth/login", () => { throw new Error("PRIVATE_LOGIN password=SECRET_CANARY"); });
  app.use(captureRouteError);
  const baseUrl = await startTestServer(app, t);
  const owner = await fetch(`${baseUrl}/api/admin/v1/pages/PRIVATE_ID?token=SECRET_CANARY`);
  assert.equal(owner.status, 500);
  const body = await owner.json() as any;
  assert.equal(body.code, "INTERNAL_ERROR");
  assert.match(body.error, /pages/i);
  assert.equal(body.details.failure.errorId, body.errorId);
  assert.equal(body.details.failure.cause, "The error ID identifies the server report.");
  const anonymous = await fetch(`${baseUrl}/api/admin/v1/auth/login`, { method: "POST" });
  assert.equal(anonymous.status, 500);
  const anonymousBody = await anonymous.json() as any;
  assert.equal(anonymousBody.details, undefined);
  assert.equal(anonymousBody.code, "INTERNAL_ERROR");
  assert.match(anonymousBody.error, new RegExp(anonymousBody.errorId));
  for (const canary of ["PRIVATE_BACKEND", "PRIVATE_LOGIN", "PRIVATE_ID", "SECRET_CANARY"])
    assert.equal(JSON.stringify([body, anonymousBody]).includes(canary), false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reports.length, 2);
  assert.deepEqual(reports.map(report => report.context.attributes?.incidentId), [body.errorId, anonymousBody.errorId]);
});

test("admin error middleware preserves headers-sent delegation", () => {
  const error = new Error("already streaming");
  let delegated: unknown;
  captureRouteError(error, { path: "/api/admin/v1/pages" } as any, { headersSent: true, locals: {} } as any,
    value => { delegated = value; });
  assert.equal(delegated, error);
});

test("an uncaught admin error already reported by a tracked operation is not reported twice", async t => {
  const logged = t.mock.method(console, "error", () => {});
  const { port, reports } = recording();
  const tracker = createTracker({ observability: port });
  const records: unknown[][] = [];
  const reporter = createTovuErrorReporter({ logger: { warn: () => {}, error: (...args: unknown[]) => { records.push(args); } }, tracker, clock: { nowMs: () => 0 }, versions: { app: "1", jini: "1" } });
  const app = express();
  app.locals.failureReporter = reporter;
  applyRequestTracking({ app, deps: { tracker, env: { TOVU_LOG_REQUESTS: undefined, TOVU_LOG_SLOW_REQUESTS: undefined } } });
  app.get("/api/admin/v1/pages", (_req, res, next) => {
    res.locals.principal = { id: "owner" };
    void tracker.trace({ name: "pages.load", run: async () => { throw new Error("PRIVATE_BACKEND password=SECRET_CANARY"); } }).catch(next);
  });
  app.use(captureRouteError);
  const baseUrl = await startTestServer(app, t);
  const response = await fetch(`${baseUrl}/api/admin/v1/pages`);
  assert.equal(response.status, 500);
  const body = await response.json() as any;
  assert.equal(body.details.failure.errorId, body.errorId);
  assert.equal(JSON.stringify(body).includes("SECRET_CANARY"), false);
  assert.equal(logged.mock.callCount(), 0);
  assert.equal(records.length, 1);
  assert.ok(JSON.stringify(records[0]).includes(body.errorId));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(reports.map(report => report.context.operation), ["pages.load"]);
});

test("admin JSON parser 400s retain the expected error responder without incident reporting", async t => {
  const logged = t.mock.method(console, "error", () => {});
  const { port, reports } = recording();
  const app = express();
  applyRequestTracking({ app, deps: { tracker: createTracker({ observability: port }), env: { TOVU_LOG_REQUESTS: undefined, TOVU_LOG_SLOW_REQUESTS: undefined } } });
  app.use(express.json());
  let handled = false;
  app.post("/api/admin/v1/pages", (_req, res) => { handled = true; res.status(204).end(); });
  app.use(captureRouteError);
  const delegated: unknown[] = [];
  app.use((error: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    delegated.push(error);
    res.status(error.status).json({ code: "INVALID_JSON", message: "The request body must contain valid JSON." });
  });
  const baseUrl = await startTestServer(app, t);
  const response = await fetch(`${baseUrl}/api/admin/v1/pages`, {
    method: "POST", headers: { "content-type": "application/json" }, body: '{"title":',
  });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { code: "INVALID_JSON", message: "The request body must contain valid JSON." });
  assert.equal(handled, false);
  assert.equal(delegated.length, 1);
  assert.equal((delegated[0] as any).type, "entity.parse.failed");
  assert.equal((delegated[0] as any).status, 400);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(reports, []);
  assert.equal(logged.mock.callCount(), 0);
});

test("admin errors with statusCode 413 are delegated unchanged before a response is sent", t => {
  const logged = t.mock.method(console, "error", () => {});
  const error = Object.assign(new Error("Request body is too large."), { statusCode: 413 });
  let delegated: unknown;
  let responseStatus: number | undefined;
  const res = { headersSent: false, locals: {}, status: (status: number) => {
    responseStatus = status;
    return { json: () => {} };
  } };
  captureRouteError(error, { path: "/api/admin/v1/pages" } as any, res as any, value => { delegated = value; });
  assert.equal(delegated, error);
  assert.equal(responseStatus, undefined);
  assert.equal(logged.mock.callCount(), 0);
});

test("a valid admin error status takes precedence over a conflicting statusCode", async t => {
  const publicRefusal = Object.assign(new Error("required field missing"), { status: 422, statusCode: 500 });
  const privateFailure = Object.assign(new Error("private backend detail"), { status: 503, statusCode: 422 });
  const delegated: unknown[] = [];
  const incidents: unknown[] = [];
  const app = express();
  app.locals.failureReporter = {
    record(input: unknown) { incidents.push(input); return { errorId: "ERR-1000-2000-3000-4000" }; },
  };
  app.get("/api/admin/v1/client-refusal", (_req, _res, next) => next(publicRefusal));
  app.get("/api/admin/v1/server-failure", (_req, _res, next) => next(privateFailure));
  app.use(captureRouteError);
  const writeDelegated: express.ErrorRequestHandler = (error, _req, res, _next) => {
    delegated.push(error);
    res.status(error.status).json({ code: "EDIT_REFUSED" });
  };
  app.use(writeDelegated);
  const base = await startTestServer(app, t);

  const invalid = await fetch(`${base}/api/admin/v1/client-refusal`);
  assert.equal(invalid.status, 422);
  assert.deepEqual(await invalid.json(), { code: "EDIT_REFUSED" });
  assert.deepEqual(delegated, [publicRefusal]);
  assert.deepEqual(incidents, []);

  const fault = await fetch(`${base}/api/admin/v1/server-failure`);
  assert.equal(fault.status, 500);
  assert.equal((await fault.json() as { errorId: string }).errorId, "ERR-1000-2000-3000-4000");
  assert.deepEqual(delegated, [publicRefusal]);
  assert.equal(incidents.length, 1);
});

/** The bound host shape `createApp` installs: one site reporter over the request's real tracker, on `res.locals`. */
async function bootWithReporter(t: test.TestContext, routes: (app: express.Express, tracker: ReturnType<typeof createTracker>, reporter: ReturnType<typeof createTovuErrorReporter>) => void) {
  const { port, reports } = recording();
  const tracker = createTracker({ observability: port });
  const hostRecords: unknown[][] = [];
  const reporter = createTovuErrorReporter({ logger: { warn: () => {}, error: (...args: unknown[]) => { hostRecords.push(args); } }, tracker,
    clock: { nowMs: () => Date.UTC(2026, 10, 25) }, versions: { app: "1.2.3", jini: "0.7.3" } });
  const app = express();
  app.use((_req, res, next) => { res.locals.failureReporter = reporter; next(); });
  applyRequestTracking({ app, deps: { tracker, env: { TOVU_LOG_REQUESTS: undefined, TOVU_LOG_SLOW_REQUESTS: undefined } } });
  routes(app, tracker, reporter);
  app.use(captureRouteError);
  // A host-only control: the same host logger, a tracker that records nothing. Recording through it
  // establishes the one expected logger call without touching the tracker path under measurement.
  const hostControl = createTovuErrorReporter({ logger: { warn: () => {}, error: (...args: unknown[]) => { hostRecords.push(args); } }, tracker: { error: () => {} },
    clock: { nowMs: () => Date.UTC(2026, 10, 25) }, versions: { app: "1.2.3", jini: "0.7.3" } });
  return { baseUrl: await startTestServer(app, t), reports, hostRecords, hostControl };
}

test("an admin 500 produces one tracker report, not also the http.request 5xx marker", async t => {
  const logged = t.mock.method(console, "error", () => {});
  const { baseUrl, reports, hostRecords } = await bootWithReporter(t, app => {
    app.get("/api/admin/v1/pages/:id", (_req, res) => { res.locals.principal = { id: "owner" }; throw new Error("PRIVATE_BACKEND password=SECRET_CANARY"); });
  });
  const response = await fetch(`${baseUrl}/api/admin/v1/pages/PRIVATE_ID`);
  assert.equal(response.status, 500);
  const body = await response.json() as any;
  assert.equal(body.details.failure.errorId, body.errorId);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(reports.map(report => report.context.operation), ["admin-route.uncaught"]);
  assert.equal(reports[0]!.context.attributes?.incidentId, body.errorId);
  assert.equal(hostRecords.length, 1);
  assert.ok(JSON.stringify(hostRecords[0]).includes(body.errorId));
  assert.equal(logged.mock.callCount(), 0);
  for (const canary of ["SECRET_CANARY", "PRIVATE_ID"]) assert.equal(JSON.stringify([body, reports.map(r => [(r.error as Error).message, (r.error as Error).stack, r.context])]).includes(canary), false);
});

test("a failure already admitted in this request is recorded with tracker skip and keeps its id", async t => {
  t.mock.method(console, "error", () => {});
  const { baseUrl, reports, hostRecords } = await bootWithReporter(t, (app, tracker) => {
    app.get("/api/admin/v1/pages", (_req, res, next) => {
      res.locals.principal = { id: "owner" };
      void tracker.trace({ name: "pages.load", run: async () => { throw new Error("load failed"); } }).catch(next);
    });
  });
  const response = await fetch(`${baseUrl}/api/admin/v1/pages`);
  assert.equal(response.status, 500);
  const body = await response.json() as any;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(reports.map(report => report.context.operation), ["pages.load"]);
  assert.equal(hostRecords.length, 1);
  assert.ok(JSON.stringify(hostRecords[0]).includes(body.errorId));
  assert.equal(body.details.failure.errorId, body.errorId);
});

test("an unrelated earlier report in the request does not skip this failure's tracker report", async t => {
  t.mock.method(console, "error", () => {});
  const { baseUrl, reports } = await bootWithReporter(t, (app, tracker) => {
    app.get("/api/admin/v1/pages", async (_req, res, next) => {
      res.locals.principal = { id: "owner" };
      await tracker.trace({ name: "pages.prefetch", run: async () => { throw new Error("prefetch failed"); } }).catch(() => {});
      next(new Error("render failed"));
    });
  });
  const response = await fetch(`${baseUrl}/api/admin/v1/pages`);
  const body = await response.json() as any;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(reports.map(report => report.context.operation), ["pages.prefetch", "admin-route.uncaught"]);
  assert.equal(reports[1]!.context.attributes?.incidentId, body.errorId);
});

test("a public route failure is reported once", async t => {
  const logged = t.mock.method(console, "error", () => {});
  const { baseUrl, reports, hostRecords } = await bootWithReporter(t, app => {
    app.get("/api/public/things", (_req, res) => {
      const { errorId } = reportServerFailure({ error: new Error("PRIVATE_BACKEND password=SECRET_CANARY"), operation: "public:things" }, { reporter: res.locals.failureReporter });
      res.status(500).json({ errorId });
    });
  });
  const response = await fetch(`${baseUrl}/api/public/things`);
  assert.equal(response.status, 500);
  const body = await response.json() as any;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(logged.mock.callCount(), 0);
  assert.equal(hostRecords.length, 1);
  assert.ok(JSON.stringify(hostRecords[0]).includes(body.errorId));
  // One incident, and request completion added no `http.request` marker.
  assert.deepEqual(reports.map(report => report.context.operation), ["public:things"]);
  assert.equal(reports[0]!.context.attributes?.incidentId, body.errorId);
  assert.equal(JSON.stringify(reports.map(r => [(r.error as Error).message, (r.error as Error).stack, r.context])).includes("SECRET_CANARY"), false);
});

test("an unreported 5xx still produces the http.request marker", async t => {
  const logged = t.mock.method(console, "error", () => {});
  const { baseUrl, reports, hostRecords, hostControl } = await bootWithReporter(t, app => {
    app.get("/api/public/down", (_req, res) => { res.status(503).json({ error: "down" }); });
  });
  hostControl.record({ error: new Error("control"), step: "control", operation: "control" });
  const before = { host: hostRecords.length, tracker: reports.length, console: logged.mock.callCount() };
  assert.deepEqual(before, { host: 1, tracker: 0, console: 0 });
  assert.equal((await fetch(`${baseUrl}/api/public/down`)).status, 503);
  await new Promise(resolve => setImmediate(resolve));
  // The marker is the one tracker report; it is an independent owner and adds no host log.
  assert.equal(reports.length - before.tracker, 1);
  assert.equal(hostRecords.length - before.host, 0);
  assert.equal(logged.mock.callCount() - before.console, 0);
  assert.equal(reports[0]!.context.operation, "http.request");
  assert.equal((reports[0]!.error as Error).name, "ServerErrorResponse");
  assert.equal((reports[0]!.error as Error).message, "HTTP 503 from GET /api/public/down");
  assert.deepEqual([logged.mock.callCount(), hostRecords.length, reports.length], [0, 1, 1]);
});

test("two site compositions do not share incident ownership", async t => {
  t.mock.method(console, "error", () => {});
  // Each site binds its OWN reporter at registration, exactly as `createApp` does for its one site.
  const boom = defineJsonRoute<void, never, object>({ method: "get", path: "/api/public/boom", parse: () => ({ ok: true, value: undefined }), handle: async () => { throw new Error("PRIVATE_BACKEND"); } });
  const mountBoom = (app: express.Express, reporter: ReturnType<typeof createTovuErrorReporter>) =>
    mountPublicJsonRoute({ app, errors: { reporter, observability: { trackOperation: () => NOOP_OPERATION_TRACKER } }, spec: boom, deps: {}, failure: { operation: "public:boom", visitorError: "Down." } });
  const siteA = await bootWithReporter(t, (app, _tracker, reporter) => { mountBoom(app, reporter); });
  const siteB = await bootWithReporter(t, (app, _tracker, reporter) => { mountBoom(app, reporter); });
  const answerA = await fetch(`${siteA.baseUrl}/api/public/boom`);
  assert.equal(answerA.status, 500);
  const idA = (await answerA.json() as { errorId?: string }).errorId;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(siteA.hostRecords.length, 1);
  assert.ok(idA && JSON.stringify(siteA.hostRecords[0]).includes(idA));
  assert.deepEqual(siteB.hostRecords, []);
  assert.deepEqual(siteB.reports, []);
  const answerB = await fetch(`${siteB.baseUrl}/api/public/boom`);
  const idB = (await answerB.json() as { errorId?: string }).errorId;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(siteB.hostRecords.length, 1);
  assert.ok(idB && JSON.stringify(siteB.hostRecords[0]).includes(idB));
  assert.equal(siteA.hostRecords.length, 1);
});

test("a non-Error value passed to next() on an admin route still gets the redacted 500 envelope", async t => {
  const { port, reports } = recording();
  const tracker = createTracker({ observability: port });
  const reporter = createTovuErrorReporter({ logger: { warn: () => {}, error: () => {} }, tracker, clock: { nowMs: () => 0 }, versions: { app: "1", jini: "1" } });
  const app = express();
  app.locals.failureReporter = reporter;
  applyRequestTracking({ app, deps: { tracker, env: { TOVU_LOG_REQUESTS: undefined, TOVU_LOG_SLOW_REQUESTS: undefined } } });
  // A thrown string carries no status, so it can never pass as an expected 4xx.
  app.get("/api/admin/v1/pages", (_req, _res, next) => { next("PRIVATE_STRING_FAILURE"); });
  app.use(captureRouteError);
  const baseUrl = await startTestServer(app, t);

  const response = await fetch(`${baseUrl}/api/admin/v1/pages`);

  assert.equal(response.status, 500);
  const body = await response.json() as { code: string; errorId: string; error: string };
  assert.equal(body.code, "INTERNAL_ERROR");
  assert.match(body.error, new RegExp(body.errorId));
  assert.equal(JSON.stringify(body).includes("PRIVATE_STRING_FAILURE"), false);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(reports.map(report => report.context.attributes?.incidentId), [body.errorId]);
});

test("invalid status metadata falls back to a valid client statusCode instead of becoming a server incident", () => {
  for (const status of [undefined, "503", 399, 600, NaN]) {
    const error = Object.assign(new Error("payload refused"), { status, statusCode: 413 });
    const forwarded: unknown[] = [];
    const req = portFake<express.Request>({ path: "/api/admin/v1/pages" });
    const res = portFake<express.Response>({
      headersSent: false, locals: {},
      status: () => assert.fail("a valid 413 belongs to the client-error responder"),
    });
    captureRouteError(error, req, res, value => { forwarded.push(value); });
    assert.deepEqual(forwarded, [error]);
    assert.equal(res.locals.routeError, error);
  }
});

test("a 5xx marker excludes non-string principal ids from its bounded report context", async t => {
  const { port, reports } = recording();
  const app = express();
  applyRequestTracking({ app, deps: { tracker: createTracker({ observability: port }), env: {} } });
  app.get("/failed/:id", (_req, res) => {
    res.locals.principal = { id: 42, email: "private@example.test" };
    res.status(503).end();
  });
  const origin = await startTestServer(app, t);
  const response = await fetch(`${origin}/failed/private-id?token=private-token`, { headers: { "x-request-id": "principal-context-request" } });
  assert.equal(response.status, 503);
  await response.arrayBuffer();
  assert.equal(reports.length, 1);
  assert.deepEqual(reports[0]!.context, { operation: "http.request", attributes: {
    route: "/failed/:id", method: "GET", status: 503, requestId: "principal-context-request",
  } });
  assert.equal((reports[0]!.error as Error).message, "HTTP 503 from GET /failed/:id");
});
