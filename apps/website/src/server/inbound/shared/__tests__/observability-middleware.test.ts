import { deferred } from "../../../../contracts/core/deferred.js";
import { createTracker } from "@jini-ai/observability/node";
import assert from "node:assert/strict";
import test from "node:test";

import express from "express";
import type { Logger } from "@jini-ai/core/primitives";
import { defineJsonRoute, mountJsonRoute } from "@jini-ai/http-kit";

import { applyRequestTracking, bindHttpMount } from "../observability-middleware.js";
import { startTestServer } from "../../../__tests__/helpers/http-test-server.js";
import {
  createNoopObservabilityPort,
  type ObservabilityPort,
  type RequestTrackingInput,
  type RequestTrackingOutcome,
} from "@jini-ai/core/contracts/observability";

const loggingDisabled: NonNullable<Parameters<typeof applyRequestTracking>[0]["deps"]["env"]> = {
  TOVU_LOG_REQUESTS: undefined,
  TOVU_LOG_SLOW_REQUESTS: undefined,
};

/**
 * @file Unit coverage for `applyRequestTracking` in isolation from the full `createApp()`
 * composition root — a minimal real Express app (not `createApp()`'s ~308 routes) is enough to
 * exercise the real Express routing behavior (`req.route`, `req.baseUrl`, `res.on("finish")`) this
 * middleware depends on; faking those would only re-implement Express's own routing internals
 * incorrectly. `server/runtime/composition/__tests__/observability-wiring.test.ts` separately
 * proves this middleware is actually WIRED into both real composition roots.
 */

function createSpyObservabilityPort(): {
  port: ObservabilityPort;
  calls: Array<{ input: RequestTrackingInput; outcome: RequestTrackingOutcome }>;
} {
  const calls: Array<{ input: RequestTrackingInput; outcome: RequestTrackingOutcome }> = [];
  const port: ObservabilityPort = {
    // The non-request signals are not under test here; the shared no-op keeps the spy a full port.
    ...createNoopObservabilityPort({}),
    trackRequest(input) {
      return {
        end(outcome) {
          calls.push({ input, outcome });
        },
      };
    },
  };
  return { port, calls };
}

function buildTestApp(observability: ObservabilityPort, logger?: Pick<Logger, "info">): express.Express {
  const app = express();
  applyRequestTracking({ app, deps: { tracker: createTracker({ observability }), logger, env: logger ? { ...loggingDisabled, TOVU_LOG_REQUESTS: "1" } : loggingDisabled } });
  app.get("/welcome", (_req, res) => res.status(200).send("ok"));
  app.post("/error", (_req, res) => res.status(500).json({ ok: false }));
  const adminRouter = express.Router();
  const posts = express.Router();
  posts.get("/posts/:id", (_req, res) => res.status(200).json({ ok: true }));
  adminRouter.use("/workspaces/:workspaceId", bindHttpMount({}, { template: "/workspaces/:workspaceId" }), posts);
  app.use("/api/admin", bindHttpMount({ surface: "admin" }, { template: "/api/admin" }), adminRouter);
  return app;
}

test("records method, bounded start target, and status for a top-level matched route", async (t) => {
  const { port, calls } = createSpyObservabilityPort();
  const baseUrl = await startTestServer(buildTestApp(port), t);

  const res = await fetch(`${baseUrl}/welcome`);
  assert.equal(res.status, 200);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].input.method, "GET");
  assert.equal(calls[0].input.path, "http");
  assert.equal(calls[0].outcome.statusCode, 200);
  assert.equal(calls[0].outcome.routePattern, "/welcome");
});

test("records registered templates through nested parameterized mounts without resolving path values", async (t) => {
  const { port, calls } = createSpyObservabilityPort();
  const logs: unknown[] = [];
  const baseUrl = await startTestServer(buildTestApp(port, { info: (...args: unknown[]) => { logs.push(args); } }), t);

  const res = await fetch(`${baseUrl}/api/admin/workspaces/private-workspace/posts/private-post?token=private-query`);
  assert.equal(res.status, 200);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].outcome.routePattern, "/api/admin/workspaces/:workspaceId/posts/:id");
  assert.equal(logs.length, 1);
  assert.match(JSON.stringify(logs), /workspaceId\/posts\/:id/);
  assert.doesNotMatch(JSON.stringify([calls, logs]), /private-/);
});

test('an unmatched request (no route resolves, Express\'s default 404) reports the fixed literal "unmatched", not the raw (unbounded, attacker-controlled) path', async (t) => {
  const { port, calls } = createSpyObservabilityPort();
  const baseUrl = await startTestServer(buildTestApp(port), t);

  const res = await fetch(`${baseUrl}/this/does/not/exist`);
  assert.equal(res.status, 404);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].outcome.routePattern, "unmatched");
  assert.equal(calls[0].input.path, "http");
});

test("a 500 response from a matched route is recorded with its real status code", async (t) => {
  const { port, calls } = createSpyObservabilityPort();
  const baseUrl = await startTestServer(buildTestApp(port), t);

  const res = await fetch(`${baseUrl}/error`, { method: "POST" });
  assert.equal(res.status, 500);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].outcome.statusCode, 500);
  assert.equal(calls[0].outcome.routePattern, "/error");
});

test("two concurrent in-flight requests are tracked independently — one request's outcome never contaminates another's", async (t) => {
  const { port, calls } = createSpyObservabilityPort();
  t.mock.method(performance, "now", () => 0);
  const logs: Record<string, unknown>[] = [];
  const firstStarted = deferred<void>();
  const secondStarted = deferred<void>();
  let welcomeResponse: express.Response | undefined;
  let errorResponse: express.Response | undefined;
  const app = express();
  applyRequestTracking({ app, deps: { tracker: createTracker({ observability: port }), env: { ...loggingDisabled, TOVU_LOG_REQUESTS: "1" }, logger: { info: (_input, options) => { logs.push(options!.meta!); } } } });
  app.get("/welcome", (_req, res) => { welcomeResponse = res; firstStarted.resolve(); });
  app.post("/error", (_req, res) => { errorResponse = res; secondStarted.resolve(); });
  t.after(() => {
    if (welcomeResponse && !welcomeResponse.writableEnded) welcomeResponse.end();
    if (errorResponse && !errorResponse.writableEnded) errorResponse.end();
  });
  const baseUrl = await startTestServer(app, t);
  const signal = AbortSignal.timeout(3000);
  const first = fetch(`${baseUrl}/welcome`, { signal, headers: { "x-request-id": "first-request" } });
  await Promise.race([firstStarted.promise, first.then(() => assert.fail("first handler must hold its response"))]);
  const second = fetch(`${baseUrl}/error`, { method: "POST", signal, headers: { "x-request-id": "second-request" } });
  await Promise.race([secondStarted.promise, second.then(() => assert.fail("second handler must hold its response"))]);
  assert.equal(calls.length, 0, "both spans must remain open before either response finishes");
  errorResponse!.status(500).json({ ok: false });
  const errorRes = await second;
  await errorRes.text();
  assert.deepEqual(calls, [{ input: { method: "POST", path: "http" }, outcome: { statusCode: 500, routePattern: "/error" } }]);
  welcomeResponse!.status(200).send("ok");
  const welcomeRes = await first;
  await welcomeRes.text();
  assert.equal(welcomeRes.status, 200);
  assert.equal(errorRes.status, 500);

  assert.equal(calls.length, 2);
  const welcomeCall = calls.find((c) => c.outcome.routePattern === "/welcome");
  const errorCall = calls.find((c) => c.outcome.routePattern === "/error");
  assert.equal(welcomeCall?.outcome.statusCode, 200);
  assert.equal(errorCall?.outcome.statusCode, 500);
  assert.deepEqual(calls, [
    { input: { method: "POST", path: "http" }, outcome: { statusCode: 500, routePattern: "/error" } },
    { input: { method: "GET", path: "http" }, outcome: { statusCode: 200, routePattern: "/welcome" } },
  ]);
  assert.deepEqual(logs, [
    { requestId: "second-request", method: "POST", routePattern: "/error", statusCode: 500, durationMs: 0 },
    { requestId: "first-request", method: "GET", routePattern: "/welcome", statusCode: 200, durationMs: 0 },
  ]);
});

test("todo-1495: completion logging joins the response and async request context without logging request data", async (t) => {
  t.mock.method(performance, "now", () => 0);
  const entries: Array<{ message: string; options: Parameters<Logger["info"]>[1] }> = [];
  const app = express();
  applyRequestTracking({ app, deps: {
    tracker: createTracker({}),
    env: { ...loggingDisabled, TOVU_LOG_REQUESTS: "1" },
    logger: { info: ({ message }, options) => { entries.push({ message, options }); } },
  } });
  app.get("/posts/:id", async (_req, res) => {
    await Promise.resolve();
    res.json({ requestId: res.locals.requestId });
  });
  const baseUrl = await startTestServer(app, t);
  const res = await fetch(`${baseUrl}/posts/private-id?token=secret`, {
    headers: { "x-request-id": "proxy-request-1495", authorization: "Bearer secret" },
  });
  assert.equal(res.headers.get("x-request-id"), "proxy-request-1495");
  assert.deepEqual(await res.json(), { requestId: "proxy-request-1495" });
  assert.deepEqual(entries, [{
    message: "http 200 GET /posts/:id 0ms req=proxy-request-1495",
    options: { meta: { requestId: "proxy-request-1495", method: "GET", routePattern: "/posts/:id", statusCode: 200, durationMs: 0 } },
  }]);
});

test("todo-1495: unmatched requests log the minted response id and a fixed route label", async (t) => {
  t.mock.method(performance, "now", () => 0);
  const entries: Array<{ message: string; options: Parameters<Logger["info"]>[1] }> = [];
  const app = express();
  applyRequestTracking({ app, deps: {
    tracker: createTracker({}),
    env: { ...loggingDisabled, TOVU_LOG_REQUESTS: "1" },
    logger: { info: ({ message }, options) => { entries.push({ message, options }); } },
  } });
  const baseUrl = await startTestServer(app, t);
  const res = await fetch(`${baseUrl}/private-path?token=secret`, { headers: { "x-request-id": "unsafe id" } });
  await res.text();
  const requestId = res.headers.get("x-request-id");
  assert.match(requestId!, /^[0-9a-f-]{36}$/);
  assert.deepEqual(entries, [{
    message: `http 404 GET unmatched 0ms req=${requestId}`,
    options: { meta: { requestId, method: "GET", routePattern: "unmatched", statusCode: 404, durationMs: 0 } },
  }]);
});

test("the default binding logs one structured completion for a failed request", async (t) => {
  t.mock.method(performance, "now", () => 0);
  const info = t.mock.method(console, "info", () => {});
  const baseUrl = await startTestServer(buildTestApp(createNoopObservabilityPort({})), t);
  const res = await fetch(`${baseUrl}/error`, { method: "POST", headers: { "x-request-id": "default-logger" } });
  await res.text();
  assert.equal(info.mock.callCount(), 1);
  assert.deepEqual(JSON.parse(String(info.mock.calls[0]?.arguments[0])), {
    event: "http.request", level: "info", errorCode: null, message: "http 500 POST /error 0ms req=default-logger",
    meta: { requestId: "default-logger", method: "POST", routePattern: "/error", statusCode: 500, durationMs: 0 },
  });
});

for (const scenario of [
  { name: "disabled", env: {} },
  { name: "all requests enabled", env: { TOVU_LOG_REQUESTS: "1" } },
  { name: "below explicit slow threshold", env: { TOVU_LOG_SLOW_REQUESTS: "50" } },
  { name: "above explicit slow threshold", env: { TOVU_LOG_SLOW_REQUESTS: "5" } },
]) {
  test(`completion logging ${scenario.name} preserves the existing internal-error sink and response request id`, async (t) => {
    let now = 100;
    t.mock.method(performance, "now", () => now);
    const info = t.mock.method(console, "info", () => {});
    const error = t.mock.method(console, "error", () => {});
    const failure = new Error("handler failed");
    const app = express();
    applyRequestTracking({ app, deps: { tracker: createTracker({}), env: { ...loggingDisabled, ...scenario.env } } });
    mountJsonRoute({
      app,
      deps: {},
      spec: defineJsonRoute<void, never, unknown>({
        method: "get", path: "/boom", parse: () => ({ ok: true, value: undefined }),
        handle: () => { now += 10; throw failure; },
      }),
    });
    const baseUrl = await startTestServer(app, t);
    const res = await fetch(`${baseUrl}/boom`, { headers: { "x-request-id": "failed-request" } });
    assert.equal(res.status, 500);
    assert.equal(res.headers.get("x-request-id"), "failed-request");
    const body = await res.json() as { error: { code: string; requestId: string } };
    assert.deepEqual(body, { error: {
      code: "INTERNAL_ERROR",
      message: "The server could not finish this request. Nothing was changed. Try again; if it keeps failing, copy the request ID and report this problem.",
      requestId: body.error.requestId,
    } });
    assert.match(body.error.requestId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    // Jini http-kit logs `describeErrorForLog(err)` — the class label only, never the message or stack (they can
    // quote a secret; Jini core/src/model-facing-tool-errors.ts). The raw `failure` still reaches the host sink.
    assert.deepEqual(error.mock.calls.map(call => call.arguments), [[
      `[@jini-ai/http-kit] internal error (GET /boom, correlationId=${body.error.requestId})`, "Error",
    ]]);
    assert.ok(!JSON.stringify(error.mock.calls.map(call => call.arguments)).includes("handler failed"), "the message must not reach the log line");
    assert.deepEqual(info.mock.calls.map(call => JSON.parse(String(call.arguments[0]))), [{
      event: "http.request", level: "info", errorCode: null, message: "http 500 GET /boom 10ms req=failed-request",
      meta: { requestId: "failed-request", method: "GET", routePattern: "/boom", statusCode: 500, durationMs: 10 },
    }]);
  });
}

for (const scenario of [
  { name: "fast success", statusCode: 200, durationMs: 10, env: {}, logged: false },
  { name: "cached asset", statusCode: 304, durationMs: 10, env: {}, logged: false },
  { name: "fast failure", statusCode: 500, durationMs: 10, env: {}, logged: true },
  { name: "slow request by default", statusCode: 200, durationMs: 60_000, env: {}, logged: true },
  { name: "slow failure by default", statusCode: 503, durationMs: 60_000, env: {}, logged: true },
  { name: "exact default threshold", statusCode: 200, durationMs: 3000, env: {}, logged: false },
  { name: "custom slow request", statusCode: 200, durationMs: 51, env: { TOVU_LOG_SLOW_REQUESTS: "50" }, logged: true },
  { name: "exact custom threshold", statusCode: 200, durationMs: 50, env: { TOVU_LOG_SLOW_REQUESTS: "50" }, logged: false },
  { name: "zero threshold", statusCode: 200, durationMs: 1, env: { TOVU_LOG_SLOW_REQUESTS: "0" }, logged: true },
  { name: "blank threshold", statusCode: 200, durationMs: 10, env: { TOVU_LOG_SLOW_REQUESTS: " " }, logged: false },
  { name: "invalid threshold", statusCode: 200, durationMs: 60_000, env: { TOVU_LOG_SLOW_REQUESTS: "invalid" }, logged: false },
  { name: "negative threshold", statusCode: 200, durationMs: 60_000, env: { TOVU_LOG_SLOW_REQUESTS: "-1" }, logged: false },
  { name: "infinite threshold", statusCode: 200, durationMs: 60_000, env: { TOVU_LOG_SLOW_REQUESTS: "Infinity" }, logged: false },
  { name: "blank threshold on a slow request", statusCode: 200, durationMs: 60_000, env: { TOVU_LOG_SLOW_REQUESTS: " " }, logged: true },
  { name: "fast failure below explicit threshold", statusCode: 500, durationMs: 10, env: { TOVU_LOG_SLOW_REQUESTS: "50" }, logged: true },
  { name: "slow failure above explicit threshold", statusCode: 503, durationMs: 51, env: { TOVU_LOG_SLOW_REQUESTS: "50" }, logged: true },
  { name: "both flags emit only once", statusCode: 500, durationMs: 51, env: { TOVU_LOG_REQUESTS: "1", TOVU_LOG_SLOW_REQUESTS: "50" }, logged: true },
  { name: "full logging ignores invalid slow threshold", statusCode: 200, durationMs: 10, env: { TOVU_LOG_REQUESTS: "1", TOVU_LOG_SLOW_REQUESTS: "invalid" }, logged: true },
  { name: "full logging", statusCode: 304, durationMs: 10, env: { TOVU_LOG_REQUESTS: "1" }, logged: true },
  { name: "other flag values stay disabled", statusCode: 200, durationMs: 10, env: { TOVU_LOG_REQUESTS: "true" }, logged: false },
]) {
  test(`request logging policy: ${scenario.name} preserves tracking and correlation`, async (t) => {
    let now = 100;
    t.mock.method(performance, "now", () => now);
    const info = t.mock.method(console, "info", () => {});
    const { port, calls } = createSpyObservabilityPort();
    const app = express();
    applyRequestTracking({ app, deps: { tracker: createTracker({ observability: port }), env: { ...loggingDisabled, ...scenario.env } } });
    app.get("/admin/:asset", (_req, res) => {
      now += scenario.durationMs;
      res.status(scenario.statusCode).end();
    });
    const baseUrl = await startTestServer(app, t);
    const res = await fetch(`${baseUrl}/admin/private.js?token=secret`, { headers: { "x-request-id": "policy-request" } });
    await res.text();
    assert.equal(res.headers.get("x-request-id"), "policy-request");
    assert.deepEqual(calls, [{
      input: { method: "GET", path: "http" },
      outcome: { statusCode: scenario.statusCode, routePattern: "/admin/:asset" },
    }]);
    assert.deepEqual(info.mock.calls.map(call => JSON.parse(String(call.arguments[0]))), scenario.logged ? [{
      event: "http.request", level: "info", errorCode: null,
      message: `http ${scenario.statusCode} GET /admin/:asset ${scenario.durationMs}ms req=policy-request`,
      meta: { requestId: "policy-request", method: "GET", routePattern: "/admin/:asset", statusCode: scenario.statusCode, durationMs: scenario.durationMs },
    }] : []);
  });
}

test("the rest of the request runs inside the tracker's scope, so spans a handler starts are the request span's children", async (t) => {
  let inside = false;
  const handlerSawScope: boolean[] = [];
  const port: ObservabilityPort = {
    ...createNoopObservabilityPort({}),
    trackRequest() {
      return {
        end() {},
        run<T>(fn: () => T): T {
          inside = true;
          try {
            return fn();
          } finally {
            inside = false;
          }
        },
      };
    },
  };
  const app = express();
  applyRequestTracking({ app, deps: { tracker: createTracker({ observability: port }) } });
  app.get("/scoped", (_req, res) => {
    handlerSawScope.push(inside);
    res.status(204).end();
  });
  const baseUrl = await startTestServer(app, t);

  assert.equal((await fetch(`${baseUrl}/scoped`)).status, 204);
  assert.deepEqual(handlerSawScope, [true]);
});

test("a tracker without run() (an adapter written before scoping) still lets the request through", async (t) => {
  const port: ObservabilityPort = { ...createNoopObservabilityPort({}), trackRequest: () => ({ end() {} }) };
  const app = express();
  applyRequestTracking({ app, deps: { tracker: createTracker({ observability: port }) } });
  app.get("/plain", (_req, res) => res.status(200).send("ok"));
  const baseUrl = await startTestServer(app, t);
  assert.equal((await fetch(`${baseUrl}/plain`)).status, 200);
});

test("site-share artifact transfers bypass tracing entirely and carry no request id, while the route still serves", async (t) => {
  const { port, calls } = createSpyObservabilityPort();
  const app = buildTestApp(port);
  app.get("/api/admin/site-shares/artifacts/:token", (_req, res) => res.status(200).send("bytes"));
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}/api/admin/Site-Shares/Artifacts/secret-token`);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "bytes");
  assert.equal(res.headers.get("x-request-id"), null);
  assert.equal(calls.length, 0);
});


test("a synchronous 503 exports its exception before ending the SDK request span, once", async (t) => {
  const { createInMemoryOtel } = await import("#src/platform/observability/__tests__/fixtures/in-memory-otel");
  const { port, exporter } = createInMemoryOtel();
  const app = express();
  applyRequestTracking({ app, deps: { tracker: createTracker({ observability: port }), env: loggingDisabled } });
  app.get("/unavailable", (_req, res) => res.status(503).end());
  const baseUrl = await startTestServer(app, t);
  assert.equal((await fetch(`${baseUrl}/unavailable`)).status, 503);
  const spans = exporter.getFinishedSpans();
  assert.equal(spans.length, 1);
  assert.equal(spans[0]!.name, "GET /unavailable");
  const exceptions = spans[0]!.events.filter(event => event.name === "exception");
  assert.equal(exceptions.length, 1);
  // The marker has a fixed class name, which distinguishes a bare 5xx from a reported exception.
  assert.equal(exceptions[0]!.attributes?.["exception.type"], "ServerErrorResponse");
  assert.equal(exceptions[0]!.attributes?.["operation.name"], "http.request");
});

test('a client disconnect before finish settles the request as aborted rather than HTTP 200', async t => {
  const { get } = await import('node:http');
  const { port, calls } = createSpyObservabilityPort();
  const app = express();
  let reached!: () => void;
  const handling = new Promise<void>(resolve => { reached = resolve; });
  let closed!: () => void;
  const disconnected = new Promise<void>(resolve => { closed = resolve; });
  applyRequestTracking({ app, deps: { tracker: createTracker({ observability: port }), env: loggingDisabled } });
  app.get('/waiting/:id', (_req, res) => { res.on('close', closed); reached(); });
  const baseUrl = await startTestServer(app, t);
  const request = get(`${baseUrl}/waiting/private`);
  request.on('error', () => {});
  await handling;
  request.destroy();
  await disconnected;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [{ input: { method: 'GET', path: "http" }, outcome: { statusCode: 499, routePattern: '/waiting/:id' } }]);
});

test('a client disconnect inside middleware that no route matched settles as aborted with the fixed "unmatched" label', async t => {
  const { get } = await import('node:http');
  const { port, calls } = createSpyObservabilityPort();
  const app = express();
  let reached!: () => void;
  const handling = new Promise<void>(resolve => { reached = resolve; });
  let closed!: () => void;
  const disconnected = new Promise<void>(resolve => { closed = resolve; });
  applyRequestTracking({ app, deps: { tracker: createTracker({ observability: port }), env: loggingDisabled } });
  app.use((_req, res) => { res.on('close', closed); reached(); });
  const baseUrl = await startTestServer(app, t);
  const request = get(`${baseUrl}/private-slug/never-routed`);
  request.on('error', () => {});
  await handling;
  request.destroy();
  await disconnected;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [{ input: { method: 'GET', path: "http" }, outcome: { statusCode: 499, routePattern: 'unmatched' } }]);
});

// bug#7886: by default nothing was logged for a slow or a refused request.
async function defaultLines(t: test.TestContext, { stepMs }: { stepMs: number }): Promise<{ baseUrl: string; lines: string[] }> {
  const lines: string[] = [];
  let now = 0;
  const app = express();
  applyRequestTracking({ app, deps: {
    tracker: createTracker({}), env: loggingDisabled, now: () => (now += stepMs),
    logger: { info: ({ message }) => { lines.push(message.replace(/ req=.*$/, "")); } },
  } });
  app.get("/welcome", (_req, res) => res.status(200).send("ok"));
  app.get("/events", (_req, res) => res.status(200).type("text/event-stream").send("data: 1\n\n"));
  app.get("/api/admin/v1/session", (_req, res) => res.status(401).json({}));
  app.get("/api/admin/v1/posts/:id", bindHttpMount({ surface: "admin" }), (_req, res) => res.status(404).json({}));
  app.post("/api/v1/forms", (_req, res) => res.status(429).json({}));
  return { baseUrl: await startTestServer(app, t), lines };
}

test("a failed request gets one line by default, except public 404s and a signed-out admin's 401", async (t) => {
  const { baseUrl, lines } = await defaultLines(t, { stepMs: 1 });
  for (const path of ["/welcome", "/no-such-page", "/api/admin/v1/session", "/api/admin/v1/posts/7"]) await fetch(`${baseUrl}${path}`);
  await fetch(`${baseUrl}/api/v1/forms`, { method: "POST" });
  assert.deepEqual(lines, ["http 404 GET /api/admin/v1/posts/:id 1ms", "http 429 POST /api/v1/forms 1ms"]);
});

test("a request over three seconds gets one line by default, but an event stream does not", async (t) => {
  const { baseUrl, lines } = await defaultLines(t, { stepMs: 3_500 });
  await (await fetch(`${baseUrl}/events`)).text();
  await fetch(`${baseUrl}/welcome`);
  assert.deepEqual(lines, ["http 200 GET /welcome 3500ms"]);
});
