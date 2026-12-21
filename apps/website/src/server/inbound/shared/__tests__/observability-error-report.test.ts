import { createTracker } from "@jini-ai/diagnostics/observability/node";
import assert from "node:assert/strict";
import test from "node:test";

import express from "express";
import {
  createNoopObservabilityPort,
  type ErrorReport,
  type ObservabilityPort,
} from "@jini-ai/core/contracts/observability";

import { reportServerFailure } from "../admin-failure.js";
import { applyRequestTracking, captureRouteError } from "../observability-middleware.js";
import { createTovuErrorReporter } from "#src/server/runtime/composition/error-reporter";
import { defineJsonRoute } from "@jini-ai/core/contracts/server";
import { NOOP_OPERATION_TRACKER } from "@jini-ai/core/errors/reporter";
import { mountPublicJsonRoute } from "../../admin-http/admin-json-route-ports.js";
import { startTestServer } from "../../../__tests__/helpers/http-test-server.js";
import { parkColdFrontendStream } from "#src/server/runtime/composition/modules/assistant-daemon-client";

/** Terminal response ownership on Express, with real reporter and tracker ports. */
function recording(): { port: ObservabilityPort; reports: ErrorReport[] } {
  const reports: ErrorReport[] = [];
  // The operation tracker must be a real (non-noop) one so `trackAsyncOperation` reports.
  return { reports, port: { ...createNoopObservabilityPort({}), trackOperation: () => ({ run: fn => fn(), end: () => {} }), reportError: (report) => { reports.push(report); } } };
}

// Built at runtime so no secret-shaped literal sits in the repo.
const secret = ["sk", "live", "R".repeat(12) + "y".repeat(12)].join("_");

async function boot(t: test.TestContext, port: ObservabilityPort): Promise<string> {
  const app = express();
  app.locals.failureReporter = createTovuErrorReporter({ logger: { warn() {}, error() {} }, tracker: createTracker({ observability: port }), clock: { nowMs: () => 0 }, versions: { app: "1", jini: "1" } });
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
  assert.match(response.headers.get("content-type") ?? "", /^application\/json/);
  const wire = await response.text();
  const body = JSON.parse(wire);
  assert.equal(body.error, "The site could not complete this request.");
  assert.equal(body.action, "Try again. If the problem continues, report this error ID.");
  assert.equal(wire.includes("handler exploded"), false);
  assert.equal(body.errorId, reports[0]?.context.attributes?.incidentId);
  assert.equal(reports.length, 1);
  const [report] = reports;
  assert.equal((report!.error as Error).message, "handler exploded");
  assert.equal(report!.context.operation, "public.http");
  assert.equal(report!.context.attributes?.route, "/api/things/:id");
  assert.equal(report!.context.attributes?.method, "POST");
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

test("an unclaimed 5xx is reported after a tracked operation fails", async (t) => {
  const { port, reports } = recording();
  const baseUrl = await boot(t, port);
  assert.equal((await fetch(`${baseUrl}/api/publish`, { method: "POST" })).status, 500);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(reports.map(({ context }) => context.operation), ["site.publish", "http.request"]);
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
  const baseUrl = await startTestServer(app, t);
  const response = await fetch(`${baseUrl}/api/admin/v1/pages`, {
    method: "POST", headers: { "content-type": "application/json" }, body: '{"title":',
  });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { code: "INVALID_JSON", message: "The request body must contain valid JSON." });
  assert.equal(handled, false);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(reports, []);
  assert.equal(logged.mock.callCount(), 0);
});

test("mixed-case admin routes close arbitrary client-status exceptions as incidents", async t => {
  const { baseUrl, reports, hostRecords } = await bootWithReporter(t, app => {
    app.get("/api/admin/v1/pages", () => { throw Object.assign(new Error("PRIVATE_STATUS"), { status: 400 }); });
  });
  for (const path of ["/api/admin/v1/pages", "/API/AdMiN/v1/pages"]) {
    const response = await fetch(baseUrl + path);
    assert.equal(response.status, 500);
    const wire = await response.text();
    const body = JSON.parse(wire);
    assert.equal(body.code, "INTERNAL_ERROR");
    assert.equal(body.errorId, reports.at(-1)?.context.attributes?.incidentId);
    assert.ok(JSON.stringify(hostRecords.at(-1)).includes(body.errorId));
    assert.equal(wire.includes("PRIVATE_STATUS"), false);
  }
  assert.equal(reports.length, 2);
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

test("recording an incident during a request leaves an unclaimed 5xx to the finish observer", async t => {
  const { baseUrl, reports, hostRecords } = await bootWithReporter(t, (app, _tracker, reporter) => {
    app.get("/api/status-only", (_req, res) => {
      reportServerFailure({ error: new Error("recovered lookup fault"), operation: "public.share.lookup" }, { reporter, res });
      res.status(503).end();
    });
  });
  const response = await fetch(baseUrl + "/api/status-only");
  assert.equal(response.status, 503);
  await response.text();
  assert.deepEqual(reports.map(report => report.context.operation), ["public.share.lookup", "http.request"]);
  assert.equal(hostRecords.length, 2);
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
    app.get("/api/public/things", () => { throw new Error("PRIVATE_BACKEND password=SECRET_CANARY"); });
  });
  const response = await fetch(`${baseUrl}/api/public/things`);
  assert.equal(response.status, 500);
  const body = await response.json() as any;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(logged.mock.callCount(), 0);
  assert.equal(hostRecords.length, 1);
  assert.ok(JSON.stringify(hostRecords[0]).includes(body.errorId));
  // One incident, and request completion added no `http.request` marker.
  assert.deepEqual(reports.map(report => report.context.operation), ["public.http"]);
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
  // The marker belongs to the same incident owner as a thrown failure.
  assert.equal(reports.length - before.tracker, 1);
  assert.equal(hostRecords.length - before.host, 1);
  assert.equal(logged.mock.callCount() - before.console, 0);
  assert.equal(reports[0]!.context.operation, "http.request");
  assert.equal((reports[0]!.error as Error).name, "ServerErrorResponse");
  assert.equal((reports[0]!.error as Error).message, "HTTP 503 from GET /api/public/down");
  assert.deepEqual([logged.mock.callCount(), hostRecords.length, reports.length], [0, 2, 1]);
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

test("an escaped failure after headers records once and closes the request span", async t => {
  t.mock.method(console, "error", () => {});
  const { port, reports } = recording();
  const outcomes: unknown[] = [];
  const tracker = createTracker({ observability: { ...port, trackRequest: () => ({
    run: work => work(), end: outcome => { outcomes.push(outcome); },
  }) } });
  const app = express();
  app.locals.failureReporter = createTovuErrorReporter({
    logger: { warn() {}, error() {} }, tracker, clock: { nowMs: () => 0 }, versions: { app: "1", jini: "1" },
  });
  applyRequestTracking({ app, deps: { tracker } });
  app.get("/api/stream", (_req, res, next) => {
    res.write("prefix");
    setImmediate(() => next(new Error("post-header canary")));
  });
  app.use(captureRouteError);
  const base = await startTestServer(app, t);
  await assert.rejects(async () => { await (await fetch(base + "/api/stream")).text(); });
  assert.equal(reports.length, 1);
  assert.match((reports[0]?.error as Error).message, /post-header canary/);
  assert.deepEqual(outcomes, [{ statusCode: 500, routePattern: "/api/stream" }]);
});

test("the parked cold branch keeps its 503 body, closes the span, and suppresses the incident; a plain 503 still reports", async t => {
  t.mock.method(console, "error", () => {});
  const { port, reports } = recording();
  const outcomes: unknown[] = [];
  const tracker = createTracker({ observability: { ...port, trackRequest: () => ({
    run: work => work(), end: outcome => { outcomes.push(outcome); },
  }) } });
  const app = express();
  app.locals.failureReporter = createTovuErrorReporter({
    logger: { warn() {}, error() {} }, tracker, clock: { nowMs: () => 0 }, versions: { app: "1", jini: "1" },
  });
  applyRequestTracking({ app, deps: { tracker } });
  app.get("/api/cold", (_req, res) => {
    parkColdFrontendStream({ res, isReady: () => false });
  });
  app.get("/api/plain", (_req, res) => {
    res.status(503).json({ error: "plain parked" });
  });
  app.use(captureRouteError);
  const base = await startTestServer(app, t);

  const cold = await fetch(base + "/api/cold");
  assert.equal(cold.status, 503);
  assert.deepEqual(await cold.json(), { error: "the agent daemon is parked", code: "AGENT_DAEMON_PARKED" });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(outcomes, [{ statusCode: 503, routePattern: "/api/cold" }]);
  assert.equal(reports.length, 0);

  const plain = await fetch(base + "/api/plain");
  assert.equal(plain.status, 503);
  await plain.text();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reports.length, 1);
  assert.equal(reports[0]?.context.operation, "http.request");
  assert.equal(reports[0]?.context.attributes?.route, "/api/plain");
});

test("a parked request does not silence a later failure on the established frontend stream", async t => {
  const path = "/api/frontend-sessions/stream";
  let ready = false;
  let failStream!: () => void;
  const { baseUrl, reports } = await bootWithReporter(t, app => {
    app.get(path, (_req, res, next) => {
      if (parkColdFrontendStream({ res, isReady: () => ready })) return;
      res.type("text/event-stream").write('data: {"type":"attached"}\n\n');
      failStream = () => next(new Error("frontend stream failed after attach"));
    });
  });

  const parked = await fetch(baseUrl + path);
  assert.equal(parked.status, 503);
  await parked.text();
  assert.equal(reports.length, 0);

  ready = true;
  const stream = await fetch(baseUrl + path);
  assert.equal(stream.status, 200);
  assert.match(stream.headers.get("content-type") ?? "", /^text\/event-stream/);
  failStream();
  await assert.rejects(stream.text());
  assert.equal(reports.length, 1);
  assert.equal(reports[0]?.context.operation, "http.stream");
  assert.equal(reports[0]?.context.attributes?.route, path);
  assert.match((reports[0]?.error as Error).message, /frontend stream failed after attach/);
});

test("ordinary peer disconnect closes its request span with no incident", async t => {
  const { request } = await import("node:http");
  const { port, reports } = recording();
  let settle!: (outcome: unknown) => void;
  const outcome = new Promise(resolve => { settle = resolve; });
  const tracker = createTracker({ observability: { ...port, trackRequest: () => ({ run: work => work(), end: settle }) } });
  const app = express();
  applyRequestTracking({ app, deps: { tracker } });
  app.get("/api/stream", (_req, res) => { res.write("prefix"); });
  app.use(captureRouteError);
  const base = await startTestServer(app, t);
  await new Promise<void>((resolve, reject) => {
    const client = request(base + "/api/stream", response => {
      response.once("data", () => { client.destroy(); resolve(); });
    });
    client.once("error", reject);
    client.end();
  });
  assert.deepEqual(await outcome, { statusCode: 499, routePattern: "/api/stream" });
  assert.deepEqual(reports, []);
});

test("a canonical incident keeps its reference when the same error crosses the closing responder", async t => {
  let admitted: string | undefined;
  const { baseUrl, reports, hostRecords } = await bootWithReporter(t, (app, _tracker, reporter) => {
    app.get("/api/things", () => {
      const error = new Error("private terminal cause");
      admitted = reporter.record({ error, step: "Read public things", operation: "public.http" }).errorId;
      throw error;
    });
  });
  const response = await fetch(baseUrl + "/api/things");
  assert.equal(response.status, 500);
  const body = await response.json();
  assert.ok(admitted);
  assert.equal(body.errorId, admitted);
  assert.equal(reports.length, 1);
  assert.equal(reports[0]?.context.attributes?.incidentId, admitted);
  assert.equal(hostRecords.length, 1);
  assert.ok(JSON.stringify(hostRecords[0]).includes(admitted));
});
