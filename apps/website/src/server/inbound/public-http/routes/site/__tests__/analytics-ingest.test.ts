import "../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";

import express from "express";

import { createRouteDeps } from "#src/server/runtime/composition/app";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { createLocalAnalyticsSink } from "@jini-ai/analytics/site/jini-adapters";
import { registerAnalyticsIngestRoute } from "../analytics-ingest.js";
import type { AnalyticsIngestRouteDeps } from "@jini-ai/analytics/site/jini-adapters";
import { analyticsSaltContext } from "#src/features/analytics/salt-context";
import { reportAnalyticsForwardFailure } from "#src/features/analytics/warn";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";

/**
 * @file Unit-tier coverage for `POST /_analytics/e` (`registerAnalyticsIngestRoute`) — a PUBLIC,
 * unauthenticated route (ADR-035 §5) that ALWAYS responds `204`, regardless of outcome (see the
 * route's own file header: never an oracle for probing exclusion rules). So the meaningful
 * assertions here are on what actually landed in the sink (`LocalBufferSink.all()`), not on the
 * HTTP response — every test still asserts `204` too, to prove the no-oracle contract holds even
 * for malformed/rejected input.
 */

function buildApp(sink: ReturnType<typeof createLocalAnalyticsSink> = createLocalAnalyticsSink({}), overrides: Partial<AnalyticsIngestRouteDeps> = {}): { app: express.Express; sink: ReturnType<typeof createLocalAnalyticsSink> } {
  const base = createRouteDeps();
  const deps: AnalyticsIngestRouteDeps = {
    clock: base.clock,
    ids: base.idGen,
    sink,
    config: base.analyticsConfig,
    resolveWorkspaceForHost: async () => base.workspaceId,
    analyticsSeed: "test-seed",
    saltContext: analyticsSaltContext,
    reportForwardFailure: reportAnalyticsForwardFailure,
    ...overrides,
  };
  const app = express();
  app.use(express.json());
  registerAnalyticsIngestRoute({ errors: createRouteIncidentReporter().errors, app, deps });
  return { app, sink };
}

async function postBeacon(t: import("node:test").TestContext, app: express.Express, body?: unknown, noBody = false) {
  const baseUrl = await startTestServer(app, t);
  const res = await fetch(`${baseUrl}/_analytics/e`, {
    method: "POST",
    headers: noBody ? {} : { "content-type": "application/json" },
    body: noBody ? undefined : JSON.stringify(body ?? {}),
  });
  return res;
}

/**
 * Posts a beacon via a raw `node:http` request rather than `fetch()`. Necessary specifically to
 * exercise `buildContext`'s `req.get("user-agent") ?? ""` / `req.get("accept-language") ?? null`
 * fallbacks: undici's `fetch()` (used by `postBeacon` above) always injects its own default
 * `User-Agent: node` and `Accept-Language: *` headers and provides no way to suppress them, so
 * every `postBeacon`-based test always takes the "header present" side of both `??`s, regardless
 * of what the test intends. A real caller is NOT bound by that — curl without `-A`, `sendBeacon`,
 * and plenty of programmatic HTTP clients omit User-Agent/Accept-Language entirely — so the
 * fallback side is genuinely reachable, just not through `fetch()`. `http.request` has no such
 * built-in defaults, so omitting a header here means Express really never sees it.
 */
function postBeaconRaw(t: import("node:test").TestContext, app: express.Express, body: unknown): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, "127.0.0.1", () => {
      t.after(() => new Promise<void>((r) => server.close(() => r())));
      const { port } = server.address() as import("node:net").AddressInfo;
      const payload = JSON.stringify(body ?? {});
      const req = http.request(
        { host: "127.0.0.1", port, method: "POST", path: "/_analytics/e", headers: { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } },
        (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode ?? 0));
        }
      );
      req.on("error", reject);
      req.end(payload);
    });
  });
}

test("analytics-ingest: no body at all still 204s and never throws", async (t) => {
  const { app } = buildApp();
  const res = await postBeacon(t, app, undefined, true);
  assert.equal(res.status, 204);
});

test("analytics-ingest: a minimal pageview beacon is accepted and normalized", async (t) => {
  const { app, sink } = buildApp();
  const res = await postBeacon(t, app, { host: "example.com", path: "/hello" });
  assert.equal(res.status, 204);
  const hits = sink.all();
  assert.equal(hits.length, 1);
  assert.equal(hits[0].kind, "pageview");
});

test("analytics-ingest: disabled analytics and configured path/IP exclusions still 204 without recording", async (t) => {
  const base = createRouteDeps();
  const cases = [
    { enabled: false },
    { enabled: true, excludedPaths: ["/excluded"] },
    { enabled: true, excludedIpRanges: ["127.0.0.1", "::ffff:127.0.0.1", "::1"] },
  ];
  for (const policy of cases) {
    const { app, sink } = buildApp(undefined, {
      config: { get: async (input) => ({ ...await base.analyticsConfig.get(input), ...policy }) },
    });
    const res = await postBeacon(t, app, { host: "example.com", path: "/excluded" });
    assert.equal(res.status, 204);
    assert.deepEqual(sink.all(), [], JSON.stringify(policy));
    if (policy.excludedPaths) {
      assert.equal((await postBeacon(t, app, { host: "example.com", path: "/allowed" })).status, 204);
      assert.deepEqual(sink.all().map((hit) => hit.path), ["/allowed"]);
    }
  }
});

test("analytics-ingest: beforeIngest can transform or drop the normalized hit while the route keeps 204", async (t) => {
  let transformed: ReturnType<ReturnType<typeof createLocalAnalyticsSink>["all"]>[number] | undefined;
  const { app, sink } = buildApp(undefined, {
    hooks: { beforeIngest: async ({ hit }) => {
      assert.equal(hit.path, "/original");
      transformed = { ...hit, path: "/annotated", eventProps: { source: "hook" } };
      return transformed;
    } },
  });
  assert.equal((await postBeacon(t, app, { host: "example.com", path: "/original" })).status, 204);
  assert.ok(transformed, "the configured hook must run");
  assert.deepEqual(sink.all(), [transformed]);

  let dropped = 0;
  const dropApp = buildApp(undefined, {
    hooks: { beforeIngest: async () => { dropped++; return null; } },
  });
  assert.equal((await postBeacon(t, dropApp.app, { host: "example.com", path: "/original" })).status, 204);
  assert.equal(dropped, 1);
  assert.deepEqual(dropApp.sink.all(), []);
});

for (const allowed of [false, true]) {
  test(`analytics-ingest: vendor hook gate ${allowed} preserves first-party ingest`, async t => {
    let hookCalls = 0;
    const { app, sink } = buildApp(undefined, {
      vendorHooksAllowed: async () => allowed,
      hooks: { beforeIngest: async ({ hit }) => { hookCalls++; return hit; } },
    });
    assert.equal((await postBeacon(t, app, { host: "example.com", path: "/hook-gate" })).status, 204);
    assert.equal(sink.all().length, 1);
    assert.equal(hookCalls, allowed ? 1 : 0);
  });
}

test("analytics-ingest: host absent falls back to the request's own hostname, and the hit still lands", async (t) => {
  let resolvedHost: string | undefined;
  const base = createRouteDeps();
  const { app, sink } = buildApp(undefined, {
    resolveWorkspaceForHost: async (host) => {
      resolvedHost = host;
      return host === "127.0.0.1" ? base.workspaceId : null;
    },
  });
  const res = await postBeacon(t, app, { path: "/no-host" });
  assert.equal(res.status, 204);
  assert.equal(resolvedHost, new URL(res.url).hostname);
  assert.equal(sink.all().length, 1);
});

test("analytics-ingest: kind:'event' with a string eventName is captured as an event hit", async (t) => {
  const { app, sink } = buildApp();
  const res = await postBeacon(t, app, { host: "example.com", path: "/x", kind: "event", eventName: "signup_clicked" });
  assert.equal(res.status, 204);
  const hits = sink.all();
  assert.equal(hits[0].kind, "event");
});

test("analytics-ingest: kind:'event' with a NON-string eventName degrades to undefined eventName, still kind:event", async (t) => {
  const { app, sink } = buildApp();
  const res = await postBeacon(t, app, { host: "example.com", path: "/x", kind: "event", eventName: 12345 });
  assert.equal(res.status, 204);
  assert.equal(sink.all()[0].kind, "event");
});

test("analytics-ingest: an unrecognized 'kind' value falls back to pageview", async (t) => {
  const { app, sink } = buildApp();
  const res = await postBeacon(t, app, { host: "example.com", path: "/x", kind: "not-a-real-kind" });
  assert.equal(res.status, 204);
  assert.equal(sink.all()[0].kind, "pageview");
});

test("analytics-ingest: a string referrer is captured; an absent referrer stays null", async (t) => {
  const { app, sink } = buildApp();
  assert.equal((await postBeacon(t, app, { host: "example.com", path: "/with-ref", referrer: "https://google.com/" })).status, 204);
  assert.equal((await postBeacon(t, app, { host: "example.com", path: "/no-ref" })).status, 204);
  const hits = sink.all();
  assert.equal(hits.length, 2);
  assert.deepEqual(hits.map(({ path, referrerHost }) => ({ path, referrerHost })), [
    { path: "/with-ref", referrerHost: "google.com" },
    { path: "/no-ref", referrerHost: null },
  ]);
});

test("analytics-ingest: a plain-object eventProps is accepted; an array/string eventProps is dropped", async (t) => {
  const { app, sink } = buildApp();
  const res1 = await postBeacon(t, app, { host: "example.com", path: "/x", kind: "event", eventProps: { plan: "pro" } });
  assert.equal(res1.status, 204);
  const res2 = await postBeacon(t, app, { host: "example.com", path: "/x", kind: "event", eventProps: ["not", "an", "object"] });
  assert.equal(res2.status, 204);
  const res3 = await postBeacon(t, app, { host: "example.com", path: "/x", kind: "event", eventProps: "not-an-object" });
  assert.equal(res3.status, 204);
  assert.equal(sink.all().length, 3);
  assert.deepEqual(sink.all().map((hit) => hit.eventProps), [{ plan: "pro" }, null, null]);
});

test("analytics-ingest: a literal null eventProps is dropped, not treated as a valid object (`isJsonObject`'s `value !== null` check -- `typeof null === \"object\"` in JS, so the array/string test above does not exercise this sub-case)", async (t) => {
  const { app, sink } = buildApp();
  const res = await postBeacon(t, app, { host: "example.com", path: "/x", kind: "event", eventProps: null });
  assert.equal(res.status, 204);
  const hits = sink.all();
  assert.equal(hits.length, 1);
  assert.equal(hits[0].kind, "event");
  assert.equal(hits[0].eventProps, null);
});

test("analytics-ingest: dnt:true (real boolean) is honored end-to-end -- the hit is excluded, never reaches the sink", async (t) => {
  const { app, sink } = buildApp();
  const res = await postBeacon(t, app, { host: "example.com", path: "/x", dnt: true, gpc: true });
  // Still 204 -- see file header, no oracle for an excluded hit either.
  assert.equal(res.status, 204);
  assert.equal(sink.all().length, 0, "a real DNT:true beacon must never be recorded");
});

test("analytics-ingest: standalone GPC excludes a hit when the policy is enabled", async (t) => {
  const base = createRouteDeps();
  const { app, sink } = buildApp(undefined, {
    config: { get: async (input) => ({ ...await base.analyticsConfig.get(input), enabled: true, honorGlobalPrivacyControl: true }) },
  });
  const res = await postBeacon(t, app, { host: "example.com", path: "/gpc", dnt: false, gpc: true });
  assert.equal(res.status, 204);
  assert.deepEqual(sink.all(), []);
  // A control proves that GPC, rather than an unrelated exclusion, dropped the first hit.
  assert.equal((await postBeacon(t, app, { host: "example.com", path: "/gpc", dnt: false, gpc: false })).status, 204);
  assert.deepEqual(sink.all().map((hit) => hit.path), ["/gpc"]);
});

test("analytics-ingest: a malformed (non-boolean) dnt/gpc coerces to false via `=== true`, so the hit is NOT excluded", async (t) => {
  const { app, sink } = buildApp();
  const res = await postBeacon(t, app, { host: "example.com", path: "/y", dnt: "yes", gpc: 1 });
  assert.equal(res.status, 204);
  assert.equal(sink.all().length, 1, "raw.dnt === true is strict -- a truthy non-boolean must not be treated as DNT");
});

test("analytics-ingest: an over-long host/path/referrer/eventName is truncated, never rejected", async (t) => {
  let resolvedHost: string | undefined;
  const base = createRouteDeps();
  const { app, sink } = buildApp(undefined, {
    resolveWorkspaceForHost: async (host) => { resolvedHost = host; return base.workspaceId; },
  });
  const res = await postBeacon(t, app, {
    host: "h".repeat(1000),
    path: "/" + "p".repeat(5000),
    referrer: "https://google.com/" + "r".repeat(5000),
    kind: "event",
    eventName: "e".repeat(1000),
  });
  assert.equal(res.status, 204);
  const hit = sink.all()[0];
  assert.ok(hit, "an over-long beacon must still be accepted (bounded, not rejected)");
  assert.ok(hit.path.length <= 2048, `path must be truncated to MAX_PATH_LENGTH, got ${hit.path.length}`);
  assert.ok((hit.eventName?.length ?? 0) <= 200, `eventName must be truncated to MAX_EVENT_NAME_LENGTH, got ${hit.eventName?.length}`);
  assert.equal(resolvedHost, "h".repeat(253));
  assert.equal(hit.path, "/" + "p".repeat(2047));
  assert.equal(hit.eventName, "e".repeat(200));
  assert.equal(hit.referrerHost, "google.com");
  // Put the boundary inside the hostname so normalized output observes the raw URL cap.
  assert.equal((await postBeacon(t, app, {
    host: "example.com", path: "/long-referrer", referrer: "https://" + "r".repeat(5000),
  })).status, 204);
  assert.equal(sink.all()[1].referrerHost, "r".repeat(2048 - "https://".length));
});

test("analytics-ingest: a caller that sends no User-Agent/Accept-Language (real clients do this) still 204s and classifies as unknown device", async (t) => {
  const { app, sink } = buildApp();
  const status = await postBeaconRaw(t, app, { host: "example.com", path: "/x" });
  assert.equal(status, 204);
  const hit = sink.all()[0];
  assert.ok(hit, "the beacon must still be accepted with no User-Agent/Accept-Language at all");
  assert.equal(hit.deviceClass, "unknown", "an empty User-Agent must classify as unknown, not throw or default to desktop");
  assert.equal(hit.browserFamily, null);
});

/** Express's own (internal, untyped) per-route layer shape, same technique
 *  `admin-integrations-routes.test.ts` uses -- reaching in to call the registered handler DIRECTLY
 *  with a hand-built `req`. This is the only way to exercise `buildContext`'s
 *  `req.ip ?? req.socket.remoteAddress ?? ""` double fallback: every REAL TCP connection (whether
 *  driven by `fetch()` or a raw `http.request`, as `postBeaconRaw` above already proves for the
 *  User-Agent/Accept-Language fallbacks) always has SOME socket, so Express always derives a
 *  non-empty `req.ip` from it -- neither `??` side is reachable through any real network request. */
interface ExpressHandlerLayer {
  route?: { path: string; stack: { handle: (req: unknown, res: unknown) => unknown }[] };
}
interface ExpressAppWithRouter {
  _router: { stack: ExpressHandlerLayer[] };
}

function extractHandler(app: express.Express, path: string): (req: unknown, res: unknown) => unknown {
  const stack = (app as unknown as ExpressAppWithRouter)._router.stack;
  const layer = stack.find((l) => l.route?.path === path);
  if (!layer?.route) throw new Error(`route '${path}' was not found in the router stack`);
  return layer.route.stack[0].handle;
}

test("analytics-ingest: `req.ip ?? req.socket.remoteAddress ?? \"\"` double fallback, forced via a direct handler call with both left undefined -- still 204s and the hit still lands (no crash from a bare `undefined`)", async (t) => {
  const { app, sink } = buildApp();
  const handler = extractHandler(app, "/_analytics/e");
  let statusCode: number | undefined;
  const res = {
    on() { return res; },
    off() { return res; },
    setHeader() { return res; },
    set statusCode(code: number) { statusCode = code; },
    end() {
      return res;
    },
  };
  const req = {
    body: { host: "example.com", path: "/forced-ip-fallback" },
    ip: undefined,
    socket: { remoteAddress: undefined },
    hostname: "example.com",
    get: () => undefined,
  };

  await handler(req, res);

  assert.equal(statusCode, 204);
  const hit = sink.all()[0];
  assert.ok(hit, "the beacon must still be accepted when both req.ip and req.socket.remoteAddress are undefined");
  assert.equal(hit.path, "/forced-ip-fallback");
});

test("analytics-ingest: `req.hostname ?? \"\"` fallback, forced via a direct handler call with hostname left undefined -- still 204s and the fallback host reaches resolveWorkspaceForHost", async (t) => {
  // Same technique and same justification as the `req.ip` double-fallback test above: Express
  // requires a `Host` header to populate `req.hostname` in practice (every real fetch()/http.request
  // call sends one automatically), so no real network request can leave it undefined. This is
  // reachable only via a malformed/HTTP-1.0-shaped request with no Host header at all, or via a
  // direct handler call — the only way to actually exercise the `??` fallback in `parseBeacon(req.body,
  // req.hostname ?? "")`.
  let resolvedHost: string | undefined;
  const base = createRouteDeps();
  const sink = createLocalAnalyticsSink({});
  const deps: AnalyticsIngestRouteDeps = {
    clock: base.clock,
    ids: base.idGen,
    sink,
    config: base.analyticsConfig,
    resolveWorkspaceForHost: async (host: string) => {
      resolvedHost = host;
      return base.workspaceId;
    },
    analyticsSeed: "test-seed",
    saltContext: analyticsSaltContext,
    reportForwardFailure: reportAnalyticsForwardFailure,
  };
  const app = express();
  app.use(express.json());
  registerAnalyticsIngestRoute({ errors: createRouteIncidentReporter().errors, app, deps });
  const handler = extractHandler(app, "/_analytics/e");

  let statusCode: number | undefined;
  const res = {
    on() { return res; },
    off() { return res; },
    setHeader() { return res; },
    set statusCode(code: number) { statusCode = code; },
    end() {
      return res;
    },
  };
  const req = {
    body: { path: "/forced-hostname-fallback" },
    ip: "127.0.0.1",
    socket: { remoteAddress: "127.0.0.1" },
    hostname: undefined,
    get: () => undefined,
  };

  await handler(req, res);

  assert.equal(statusCode, 204);
  assert.equal(resolvedHost, "", "req.hostname undefined -> the ?? fallback passes an empty string through, never `undefined`");
  const hit = sink.all()[0];
  assert.ok(hit, "the beacon must still be accepted when req.hostname is undefined and raw.host is absent");
});

/**
 * `parseBeacon`'s `(body ?? {})` fallback (extractRouteHandler's own doc,
 * `../../../../__tests__/helpers/http-test-server.ts`): real `body-parser` always assigns `req.body`
 * (as `{}` at worst), so the right side of this `??` is unreachable through any real HTTP request.
 * Restored 2026-09-03 after being wrongly deleted as "unreachable dead code" -- the repo's
 * established answer is to KEEP the guard and exercise it with a hand-built `req` that deliberately
 * violates that contract, same technique as the `req.ip`/`req.hostname` direct-invoke tests above.
 */
test("analytics-ingest: `parseBeacon`'s `(body ?? {})` fallback, forced via a direct handler call with req.body omitted entirely -- still 204s and the hit still lands (no crash from Object.entries(undefined))", async (t) => {
  const { app, sink } = buildApp();
  const handler = extractHandler(app, "/_analytics/e");
  let statusCode: number | undefined;
  const res = {
    on() { return res; },
    off() { return res; },
    setHeader() { return res; },
    set statusCode(code: number) { statusCode = code; },
    end() {
      return res;
    },
  };
  const req = {
    body: undefined, // no req.body at all -> parseBeacon's `(body ?? {})` fallback
    ip: "127.0.0.1",
    socket: { remoteAddress: "127.0.0.1" },
    hostname: "example.com",
    get: () => undefined,
  };

  await handler(req, res);

  assert.equal(statusCode, 204);
  const hit = sink.all()[0];
  assert.ok(hit, "the beacon must still be accepted when req.body is undefined");
  assert.equal(hit.path, "", "an absent body bounds to an empty path rather than throwing");
});

test("analytics-ingest: a sink failure is swallowed — still 204s, never leaks the error to the caller", async (t) => {
  const sink = createLocalAnalyticsSink({});
  sink.accept = async () => {
    throw new Error("sink boom");
  };
  const { app } = buildApp(sink);
  const res = await postBeacon(t, app, { host: "example.com", path: "/x" });
  assert.equal(res.status, 204);
});


test("analytics-ingest: PII-shaped props reject the whole hit and a valid retry still lands", async () => {
  const { app, sink } = buildApp();
  const status = await invokeBeacon(app, {
    host: "example.com", path: "/rejected", kind: "event", eventProps: { value: "x".repeat(300) },
  });
  assert.equal(status, 204);
  assert.deepEqual(sink.all(), []);
  assert.equal(await invokeBeacon(app, {
    host: "example.com", path: "/retry", kind: "event", eventProps: { plan: "pro" },
  }), 204);
  assert.deepEqual(sink.all().map(({ path, eventProps }) => ({ path, eventProps })), [
    { path: "/retry", eventProps: { plan: "pro" } },
  ]);
});

test("analytics-ingest: an unresolved workspace never loads policy or records a hit", async () => {
  let policyReads = 0;
  const { app, sink } = buildApp(undefined, {
    resolveWorkspaceForHost: async () => null,
    config: { get: async () => { policyReads++; assert.fail("unresolved workspace must stop before config"); } },
  });
  assert.equal(await invokeBeacon(app, { host: "unknown.example", path: "/ignored" }), 204);
  assert.equal(policyReads, 0);
  assert.deepEqual(sink.all(), []);
});


async function invokeBeacon(
  app: express.Express,
  body: unknown,
  requestOverrides: { ip?: string; socket?: { remoteAddress?: string } } = {},
): Promise<number | undefined> {
  let status: number | undefined;
  const res = { on() { return res; }, off() { return res; }, setHeader() { return res; }, set statusCode(code: number) { status = code; }, end() { return res; } };
  await extractHandler(app, "/_analytics/e")({
    body, hostname: "example.com", ip: "127.0.0.1", socket: { remoteAddress: "127.0.0.1" }, get: () => undefined,
    ...requestOverrides,
  }, res);
  return status;
}

test("analytics-ingest: socket IP exclusions apply when req.ip is unavailable", async () => {
  const base = createRouteDeps();
  const { app, sink } = buildApp(undefined, {
    config: { get: async (input) => ({
      ...await base.analyticsConfig.get(input),
      enabled: true,
      excludedPaths: [],
      excludedIpRanges: ["203.0.113.10"],
    }) },
  });
  // Direct invocation reaches the socket fallback that Express's populated req.ip normally hides.
  assert.equal(await invokeBeacon(app, { host: "example.com", path: "/excluded" }, {
    ip: undefined, socket: { remoteAddress: "203.0.113.10" },
  }), 204);
  assert.deepEqual(sink.all(), []);

  assert.equal(await invokeBeacon(app, { host: "example.com", path: "/allowed" }, {
    ip: undefined, socket: { remoteAddress: "203.0.113.11" },
  }), 204);
  assert.deepEqual(sink.all().map((hit) => hit.path), ["/allowed"]);
});


test("analytics-ingest: boundary clipping retains exact host, path, event name and referrer prefixes", async () => {
  let resolvedHost: string | undefined;
  const base = createRouteDeps();
  const { app, sink } = buildApp(undefined, {
    resolveWorkspaceForHost: async (host) => { resolvedHost = host; return base.workspaceId; },
  });
  assert.equal(await invokeBeacon(app, {
    host: "h".repeat(1000), path: "/" + "p".repeat(5000), kind: "event", eventName: "e".repeat(1000),
    referrer: "https://" + "r".repeat(5000),
  }), 204);
  assert.equal(resolvedHost, "h".repeat(253));
  assert.equal(sink.all().length, 1);
  assert.equal(sink.all()[0].path, "/" + "p".repeat(2047));
  assert.equal(sink.all()[0].eventName, "e".repeat(200));
  assert.equal(sink.all()[0].referrerHost, "r".repeat(2048 - "https://".length));
});

test("analytics-ingest: per-request forwarders get the minimised hit after the built-in sink; a forwarder failure never affects it", async (t) => {
  const forwarded: unknown[] = [];
  const requests: unknown[] = [];
  let resolveForwarded: () => void = () => undefined;
  const done = new Promise<void>((r) => { resolveForwarded = r; });
  const { app, sink } = buildApp(undefined, {
    forwarders: async ({ request }) => {
      requests.push(request);
      return [
        { id: "broken", context: { workspaceId: "ws", mode: "live" }, forwarder: { forward: async () => { throw new Error("vendor down: secret-token-123"); } } },
        { id: "vendor", context: { workspaceId: "ws", mode: "live" }, forwarder: { forward: async ({ hit }) => { forwarded.push(hit); resolveForwarded(); return { status: "ok", value: undefined }; } } },
      ];
    },
  });
  const warn = t.mock.method(console, "warn", () => undefined);
  const res = await postBeacon(t, app, { host: "example.com", path: "/pricing" });
  assert.equal(res.status, 204);
  await done;
  assert.equal(sink.all().length, 1);
  assert.equal(requests.length, 1);
  assert.equal((forwarded[0] as { path: string }).path, "/pricing");
  assert.equal("sessionId" in (forwarded[0] as object), false, "vendors never receive the session id");
  assert.equal("region" in (forwarded[0] as object), false);
  await new Promise((r) => setImmediate(r));
  assert.ok(warn.mock.calls.some((call) => String(call.arguments[0]) === "[analytics] forward to 'broken' threw: forwarder threw"));
  assert.equal(JSON.stringify(warn.mock.calls).includes("secret-token-123"), false, "vendor exceptions must not leak credentials into logs");
});

test("analytics-ingest: no forwarders (consent denied or sink \"local\") keeps the built-in-only path", async (t) => {
  const { app, sink } = buildApp(undefined, { forwarders: async () => [] });
  const res = await postBeacon(t, app, { host: "example.com", path: "/" });
  assert.equal(res.status, 204);
  assert.equal(sink.all().length, 1);
});

test('an active browser contribution owns PostHog pageviews; the local analytics sink still counts once', async t => {
  const events: unknown[] = [];
  const { createTracker } = await import('@jini-ai/diagnostics/observability/node');
  const visitorTracker = createTracker({ productAnalytics: { capture: event => { events.push(event); }, identify() {} } });
  let active = true;
  const { app, sink } = buildApp(undefined, { visitorTracker, idGen: { newId: () => 'request-id' },
    visitorAnalyticsProof: async () => ({ receiptId: 'private-receipt', policyVersion: '1' }), visitorAnalyticsDeliveryAllowed: async () => true,
    browserAnalytics: () => active ? [{ source: 'function(){return function(){}}', origins: [], supportsStatic: false }] : [],
  });
  const url = await startTestServer(app, t);
  const send = () => fetch(url + '/_analytics/e', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ host: 'example.com', path: '/welcome' }) });
  assert.equal((await send()).status, 204);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sink.all().length, 1); assert.deepEqual(events, []);
  active = false;
  assert.equal((await send()).status, 204);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sink.all().length, 2);
  assert.deepEqual(events, [{ name: 'site_pageview', userId: 'visitor:request-id', properties: { routeTemplate: '/:path' } }]);
});

for (const header of ['DNT', 'Sec-GPC']) test(`analytics-ingest: ${header}: 1 denies even when body and configurable policy allow analytics`, async t => {
  const base = createRouteDeps();
  let forwarderReads = 0;
  const { app, sink } = buildApp(undefined, {
    config: { get: async input => ({ ...await base.analyticsConfig.get(input), honorDoNotTrack: false, honorGlobalPrivacyControl: false }) },
    forwarders: async () => { forwarderReads++; return []; },
  });
  const url = await startTestServer(app, t);
  const send = (value: string) => fetch(url + '/_analytics/e', { method: 'POST',
    headers: { 'content-type': 'application/json', [header]: value },
    body: JSON.stringify({ host: 'example.com', path: '/privacy', dnt: false, gpc: false }),
  });
  assert.equal((await send('1')).status, 204);
  assert.deepEqual(sink.all(), [], 'a request header opt-out must prevent local ingestion');
  assert.equal(forwarderReads, 0, 'header opt-outs stop before vendor resolution');
  assert.equal((await send('0')).status, 204);
  assert.equal(sink.all().length, 1, 'control request proves header opt-out caused the denial');
});
