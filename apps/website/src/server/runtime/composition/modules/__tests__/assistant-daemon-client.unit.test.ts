import { assertRecordedIncidentId, createComposedIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { clearAssistantDaemonFailure, recordAssistantDaemonFailure } from "../../../lifecycle/readiness-state.js";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { createFixedClock } from "@jini-ai/core/errors/testing";
import test from "node:test";
import { parkColdFrontendStream } from "../assistant-daemon-client.js";

import { SpanKind, SpanStatusCode } from "@opentelemetry/api";
import type { Request, Response } from "express";

import {
  cancelDaemonRunBestEffort,
  closeAssistantChat,
  closeAssistantLiveChats,
  outboundHeaders,
  awaitDaemonForResponse,
  respondIfDaemonKnownFailed,
  fetchAgentDaemon as demandFetch,
  fetchAgentDaemonEventStream as demandStream,
} from "../assistant-daemon-client.js";
import { assertSpanOmits, createInMemoryOtel } from "#src/platform/observability/__tests__/fixtures/in-memory-otel";

/**
 * @file Direct coverage for `assistant-daemon-client.ts` paths the proxy-route suites never reach.
 *
 * `assistant-proxy-routes.test.ts` and `assistant-ag-ui-routes.test.ts` already pin the header set,
 * the known-failed 503 short-circuit and the SSE relay. What no test asserted:
 * - the boot-window retry: a daemon that starts listening a moment AFTER the request arrives must
 *   still answer that request, not a 502;
 * - the non-retryable failure: a daemon that answers with garbage is an immediate 502
 *   `BAD_GATEWAY`, not 8 seconds of retrying;
 * - `options.path`/`options.method` overriding the inbound request's own path and verb;
 * - `cancelDaemonRunBestEffort()`'s URL encoding of the run id.
 *
 * Every daemon here is a real local socket; the daemon origin comes from `JINI_AGENT_DAEMON_URL`,
 * which `getAgentDaemonUrl()` re-reads on every call.
 */

// This suite tests HTTP/retry spans after readiness. Lifecycle behavior has its own DI suite.
const fetchAgentDaemon: typeof demandFetch = (required, options = {}) => demandFetch(required, { ...options, ensureReady: async () => {} });
const fetchAgentDaemonEventStream: typeof demandStream = (required, options = {}) => demandStream(required, { ...options, ensureReady: async () => {} });

const TOKEN_ENV = "TOVU_AGENT_DAEMON_TOKEN";

interface Seen {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function startDaemon(
  t: import("node:test").TestContext,
  respond: (seen: Seen, res: http.ServerResponse) => void,
  port = 0
): Promise<{ origin: string; seen: Seen[] }> {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const entry = { method: req.method ?? "", url: req.url ?? "", headers: req.headers, body };
      seen.push(entry);
      respond(entry, res);
    });
  });
  t.after(() => {
    server.closeAllConnections();
    return new Promise<void>((r) => server.close(() => r()));
  });
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      const address = server.address() as net.AddressInfo;
      resolve({ origin: `http://127.0.0.1:${address.port}`, seen });
    });
  });
}

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.listen(0, "127.0.0.1", () => {
      const port = (probe.address() as net.AddressInfo).port;
      probe.close(() => resolve(port));
    });
  });
}

function withEnv(t: import("node:test").TestContext, values: Record<string, string | undefined>): void {
  const saved = Object.fromEntries(Object.keys(values).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(values)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

function fakeReq(init: { originalUrl: string; method: string; headers?: Record<string, string> }): Request {
  const headers = init.headers ?? {};
  return {
    originalUrl: init.originalUrl,
    method: init.method,
    get: (name: string) => headers[name.toLowerCase()],
  } as unknown as Request;
}

function fakeRes(): { res: Response; sent: { status?: number; body?: unknown } } {
  const sent: { status?: number; body?: unknown } = {};
  const res = {
    locals: { principal: { id: "principal-7" } },
    status(code: number) {
      sent.status = code;
      return res;
    },
    json(body: unknown) {
      sent.body = body;
      return res;
    },
  };
  return { res: res as unknown as Response, sent };
}

test("parked frontend stream returns 503 without demand", () => {
  const { res, sent } = fakeRes();
  assert.equal(parkColdFrontendStream({ res, isReady: () => false }, {}), true);
  assert.equal(sent.status, 503);
  assert.equal((sent.body as { code: string }).code, "AGENT_DAEMON_PARKED");
  assert.ok(res.locals.terminalResponse, "a parked assistant is normal, so the request tracker records no incident");
});

test("a refused parked mutation waits for replacement and is dispatched once", async t => {
  // why: the daemon origin is explicit config or a port ensure() allocated; `fetch` is mocked, so an explicit dummy origin suffices.
  withEnv(t, { JINI_AGENT_DAEMON_URL: "http://127.0.0.1:9", [TOKEN_ENV]: "tok-123" });
  let ready = 0; let parking = 0; let dispatches = 0; let sends = 0;
  t.mock.method(globalThis, "fetch", async () => {
    if (++sends === 1) return Response.json({ code: "AGENT_DAEMON_PARKED" }, { status: 503, headers: { "x-tovu-daemon-parked": "1", "x-tovu-daemon-pid": "800" } });
    dispatches++; return Response.json({ ok: true });
  });
  const { res } = fakeRes();
  const response = await demandFetch({ req: fakeReq({ method: "POST", originalUrl: "/api/runs" }), res: res }, {
    ensureReady: async () => { ready++; }, onParked: () => { parking++; }, body: {},
  });
  assert.equal(response?.status, 200);
  assert.equal(ready, 2); assert.equal(parking, 1); assert.equal(sends, 2); assert.equal(dispatches, 1);
  assert.equal(res.locals.terminalResponse, undefined, "only a relayed park answer is exempt from incidents");
});

test("a passive frontend stream cannot wake a daemon racing park", async t => {
  // why: the daemon origin is explicit config or a port ensure() allocated; `fetch` is mocked, so an explicit dummy origin suffices.
  withEnv(t, { JINI_AGENT_DAEMON_URL: "http://127.0.0.1:9", [TOKEN_ENV]: "tok-123" });
  let wakes = 0;
  t.mock.method(globalThis, "fetch", async () => Response.json({ code: "AGENT_DAEMON_PARKED" }, { status: 503, headers: { "x-tovu-daemon-parked": "1", "x-tovu-daemon-pid": "800" } }));
  const { res } = fakeRes();
  const response = await demandFetch({ req: fakeReq({ method: "GET", originalUrl: "/api/frontend-sessions/stream" }), res: res }, {
    passive: true, ensureReady: async () => { wakes++; }, onParked: () => {},
  });
  assert.equal(response?.status, 503); assert.equal(wakes, 0);
  assert.ok(res.locals.terminalResponse, "a relayed park answer records no incident");
});

test("fetchAgentDaemon: a daemon that starts listening AFTER the request arrived still answers it (boot-window retry), not a 502", async (t) => {
  const port = await freePort();
  withEnv(t, { JINI_AGENT_DAEMON_URL: `http://127.0.0.1:${port}`, [TOKEN_ENV]: "tok-123" });
  const { res, sent } = fakeRes();

  const pending = fetchAgentDaemon({ req: fakeReq({ originalUrl: "/api/runs", method: "GET" }), res: res });
  await new Promise((r) => setTimeout(r, 600));
  const daemon = await startDaemon(t, (_s, r) => r.end(JSON.stringify({ runs: ["late"] })), port);

  const upstream = await pending;
  assert.ok(upstream, "the retry loop must return the daemon's response");
  assert.deepEqual(await upstream.json(), { runs: ["late"] });
  assert.equal(sent.status, undefined, "nothing was written to res — the caller relays the response");
  assert.equal(daemon.seen.length, 1);
});

test("fetchAgentDaemon: a daemon that answers with a malformed response is an immediate 502 BAD_GATEWAY, not a retry loop", async (t) => {
  const sockets = new Set<net.Socket>();
  const garbage = net.createServer((socket) => {
    sockets.add(socket);
    socket.end("not http at all\r\n\r\n");
  });
  await new Promise<void>((r) => garbage.listen(0, "127.0.0.1", () => r()));
  t.after(() => {
    for (const s of sockets) s.destroy();
    return new Promise<void>((r) => garbage.close(() => r()));
  });
  withEnv(t, { JINI_AGENT_DAEMON_URL: `http://127.0.0.1:${(garbage.address() as net.AddressInfo).port}` });
  const { res, sent } = fakeRes();

  const started = Date.now();
  const upstream = await fetchAgentDaemon({ req: fakeReq({ originalUrl: "/api/runs", method: "GET" }), res: res });

  assert.equal(upstream, null);
  assert.equal(sent.status, 502);
  assert.deepEqual(sent.body, { error: "The assistant is not responding. Send your message again; if it keeps failing, restart the site.", code: "BAD_GATEWAY" });
  assert.ok(Date.now() - started < 3000, `a non-refused failure must not wait out the retry window (took ${Date.now() - started}ms)`);
});

test("fetchAgentDaemon: options.path/method/body override the inbound request's own path and verb", async (t) => {
  const daemon = await startDaemon(t, (_s, res) => res.end("{}"));
  withEnv(t, { JINI_AGENT_DAEMON_URL: daemon.origin, [TOKEN_ENV]: "tok-123" });
  const { res } = fakeRes();

  await fetchAgentDaemon({ req: fakeReq({ originalUrl: "/api/ag-ui/run", method: "GET" }), res: res }, {
    path: "/api/runs/r-1/events",
    method: "POST",
    body: { a: 1 },
  });

  assert.equal(daemon.seen.length, 1);
  assert.equal(daemon.seen[0].method, "POST");
  assert.equal(daemon.seen[0].url, "/api/runs/r-1/events");
  assert.equal(daemon.seen[0].body, '{"a":1}');
  assert.equal(daemon.seen[0].headers.authorization, "Bearer tok-123");
  assert.equal(daemon.seen[0].headers["x-tovu-principal-id"], "principal-7");
});

test("fetchAgentDaemon: a GET with no body sends no body at all", async (t) => {
  const daemon = await startDaemon(t, (_s, res) => res.end("{}"));
  withEnv(t, { JINI_AGENT_DAEMON_URL: daemon.origin });
  const { res } = fakeRes();

  await fetchAgentDaemon({ req: fakeReq({ originalUrl: "/api/runs?contextRef=x", method: "GET" }), res: res });

  assert.equal(daemon.seen[0].method, "GET");
  assert.equal(daemon.seen[0].url, "/api/runs?contextRef=x");
  assert.equal(daemon.seen[0].body, "");
});

test("cancelDaemonRunBestEffort: POSTs /api/runs/<encoded id>/cancel with the daemon headers", async (t) => {
  let received: () => void = () => {};
  const arrived = new Promise<void>((r) => (received = r));
  const daemon = await startDaemon(t, (_s, res) => {
    res.end("{}");
    received();
  });
  withEnv(t, { JINI_AGENT_DAEMON_URL: daemon.origin, [TOKEN_ENV]: "tok-123" });
  const { res } = fakeRes();

  cancelDaemonRunBestEffort({ req: fakeReq({ originalUrl: "/x", method: "GET" }), res: res, daemonRunId: "run/../a b" });
  await arrived;

  assert.equal(daemon.seen[0].method, "POST");
  assert.equal(daemon.seen[0].url, "/api/runs/run%2F..%2Fa%20b/cancel");
  assert.equal(daemon.seen[0].headers.authorization, "Bearer tok-123");
  assert.equal(daemon.seen[0].headers["x-tovu-principal-id"], "principal-7");
});

test("cancelDaemonRunBestEffort: an unreachable daemon is swallowed — no throw, no unhandled rejection", async (t) => {
  withEnv(t, { JINI_AGENT_DAEMON_URL: `http://127.0.0.1:${await freePort()}` });
  const unhandled: unknown[] = [];
  const onUnhandled = (e: unknown) => unhandled.push(e);
  process.on("unhandledRejection", onUnhandled);
  t.after(() => process.off("unhandledRejection", onUnhandled));
  const { res } = fakeRes();

  assert.doesNotThrow(() => cancelDaemonRunBestEffort({ req: fakeReq({ originalUrl: "/x", method: "GET" }), res: res, daemonRunId: "r-1" }));
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(unhandled, []);
});

// --- Loopback spans: every daemon call is one outbound CLIENT span when an observability port is
// passed — method, host/port and status only; never the path (run ids), query, token or body.

/** Polls until `exporter` holds `count` finished spans — fire-and-forget calls end theirs later. */
async function finishedSpans(exporter: ReturnType<typeof createInMemoryOtel>["exporter"], count: number) {
  for (let waited = 0; exporter.getFinishedSpans().length < count && waited < 2_000; waited += 10) await new Promise((r) => setTimeout(r, 10));
  return exporter.getFinishedSpans();
}

test("fetchAgentDaemon traces the loopback call as one CLIENT span: host, port and status, never the path, token or body", async (t) => {
  const daemon = await startDaemon(t, (_s, res) => { res.statusCode = 201; res.end("{}"); });
  withEnv(t, { JINI_AGENT_DAEMON_URL: daemon.origin, [TOKEN_ENV]: "tok-otel-123" });
  const { exporter, port } = createInMemoryOtel();

  await fetchAgentDaemon({ req: fakeReq({ originalUrl: "/x", method: "GET" }), res: fakeRes().res }, { path: "/api/runs/secret-run-9/cancel?k=v", method: "POST", body: { prompt: "private words" }, observability: port });

  const [span] = await finishedSpans(exporter, 1);
  assert.equal(span.name, "POST 127.0.0.1");
  assert.equal(span.kind, SpanKind.CLIENT);
  assert.equal(span.attributes["server.port"], Number(new URL(daemon.origin).port));
  assert.equal(span.attributes["http.response.status_code"], 201);
  assert.equal(span.status.code, SpanStatusCode.UNSET);
  assertSpanOmits(span, ["tok-otel-123", "secret-run-9", "/api", "k=v", "private words", "principal-7"]);
});

test("fetchAgentDaemon: each boot-window retry is its own span, so a refused attempt shows as the failure it was", async (t) => {
  const portNumber = await freePort();
  withEnv(t, { JINI_AGENT_DAEMON_URL: `http://127.0.0.1:${portNumber}` });
  const { exporter, port } = createInMemoryOtel();

  const pending = fetchAgentDaemon({ req: fakeReq({ originalUrl: "/api/runs", method: "GET" }), res: fakeRes().res }, { observability: port });
  await new Promise((r) => setTimeout(r, 400));
  await startDaemon(t, (_s, r) => r.end("{}"), portNumber);
  assert.ok(await pending);

  const spans = exporter.getFinishedSpans();
  assert.ok(spans.length >= 2, `expected a refused attempt plus the answered one, got ${spans.length}`);
  assert.equal(spans[0].status.code, SpanStatusCode.ERROR);
  assert.equal(spans.at(-1)!.attributes["http.response.status_code"], 200);
});

test("cancelDaemonRunBestEffort ignores an unknown run but reports an unexpected HTTP failure", async (t) => {
  withEnv(t, { JINI_AGENT_DAEMON_URL: "http://127.0.0.1:4319" });
  let status = 404;
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status }));
  const errors = t.mock.method(console, "error", () => {});
  const request = fakeReq({ originalUrl: "/x", method: "GET" });
  const { res } = fakeRes();
  cancelDaemonRunBestEffort({ req: request, res: res, daemonRunId: "run-1" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(errors.mock.callCount(), 0);
  status = 500;
  cancelDaemonRunBestEffort({ req: request, res: res, daemonRunId: "run-1" });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(errors.mock.calls.map(call => call.arguments), [["[assistant] Could not cancel the daemon run: HTTP 500"]]);
});

test("cancelDaemonRunBestEffort logs the daemon's redacted refusal alongside the status", { timeout: 5_000 }, async (t) => {
  const token = "cancellation-fixture-secret";
  const daemon = await startDaemon(t, (_seen, response) => {
    response.statusCode = 503;
    response.end(JSON.stringify({ error: { code: "STOP_UNAVAILABLE", message: `The worker is offline (${token})` } }));
  });
  withEnv(t, { JINI_AGENT_DAEMON_URL: daemon.origin, [TOKEN_ENV]: token });
  const logged = Promise.withResolvers<string>();
  t.mock.method(console, "error", (message: string) => logged.resolve(message));

  cancelDaemonRunBestEffort({ req: fakeReq({ originalUrl: "/x", method: "GET" }), res: fakeRes().res, daemonRunId: "run-1" });
  const message = await logged.promise;

  assert.match(message, /HTTP 503.*STOP_UNAVAILABLE.*The worker is offline/);
  assert.doesNotMatch(message, new RegExp(token));
});

test("cancelDaemonRunBestEffort traces its fire-and-forget POST without the run id", async (t) => {
  const daemon = await startDaemon(t, (_s, res) => res.end("{}"));
  withEnv(t, { JINI_AGENT_DAEMON_URL: daemon.origin, [TOKEN_ENV]: "tok-otel-123" });
  const { exporter, port } = createInMemoryOtel();

  cancelDaemonRunBestEffort({ req: fakeReq({ originalUrl: "/x", method: "GET" }), res: fakeRes().res, daemonRunId: "run-secret-42" }, { observability: port });

  const [span] = await finishedSpans(exporter, 1);
  assert.equal(span.name, "POST 127.0.0.1");
  assertSpanOmits(span, ["run-secret-42", "cancel", "tok-otel-123"]);
});

test("fetchAgentDaemonEventStream: the span closes on body cancellation and HTTP terminal status", async (t) => {
  const daemon = await startDaemon(t, (seen, res) => {
    res.writeHead(seen.url.includes("missing") ? 404 : 200, { "content-type": "text/event-stream" });
    if (seen.url.includes("missing")) res.end();
    else res.write("data: {}\n\n");
  });
  withEnv(t, { JINI_AGENT_DAEMON_URL: daemon.origin, [TOKEN_ENV]: "tok-otel-123" });
  const { exporter, port } = createInMemoryOtel();
  const req = fakeReq({ originalUrl: "/x", method: "GET" });

  const open = await fetchAgentDaemonEventStream({ req: req, res: fakeRes().res, path: "/api/runs/run-secret-42/events" }, { observability: port });
  assert.equal(open?.statusCode, 200);
  assert.deepEqual(exporter.getFinishedSpans(), []);
  await open?.body.cancel();
  const [okSpan] = await finishedSpans(exporter, 1);
  assert.equal(okSpan.name, "GET 127.0.0.1");
  assert.equal(okSpan.attributes["http.response.status_code"], 200);
  assertSpanOmits(okSpan, ["run-secret-42", "/events", "tok-otel-123"]);
  const missing = await fetchAgentDaemonEventStream({ req, res: fakeRes().res, path: "/api/runs/missing/events" }, { observability: port });
  assert.equal(missing?.statusCode, 404);
  await missing?.body.getReader().read();
  const notFound = (await finishedSpans(exporter, 2))[1];
  assert.equal(notFound.status.code, SpanStatusCode.ERROR);
  assert.equal(notFound.attributes["http.response.status_code"], 404);
});

test("a daemon stream cut after its first frame ends one failed outbound observation", async t => {
  let cut: () => void = () => assert.fail("stream did not open");
  const daemon = await startDaemon(t, (_seen, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write("data: first\n\n");
    cut = () => { res.destroy(); };
  });
  withEnv(t, { JINI_AGENT_DAEMON_URL: daemon.origin, [TOKEN_ENV]: "stream-secret" });
  const { exporter, port } = createInMemoryOtel();
  const response = await fetchAgentDaemonEventStream({
    req: fakeReq({ originalUrl: "/x", method: "GET" }), res: fakeRes().res, path: "/api/runs/private-run/events",
  }, { observability: port });
  assert.ok(response);
  const reader = response.body.getReader();
  assert.equal((await reader.read()).done, false);
  cut();
  await assert.rejects(reader.read());
  const spans = await finishedSpans(exporter, 1);
  assert.equal(spans[0].status.code, SpanStatusCode.ERROR);
  assertSpanOmits(spans[0], ["private-run", "stream-secret"]);
  assert.equal(daemon.seen.length, 1);
});

test("fetchAgentDaemonEventStream: a transport failure ends its span as ERROR with the error type", async (t) => {
  const sockets = new Set<net.Socket>();
  const garbage = net.createServer((socket) => { sockets.add(socket); socket.end("not http at all\r\n\r\n"); });
  await new Promise<void>((r) => garbage.listen(0, "127.0.0.1", () => r()));
  t.after(() => {
    for (const s of sockets) s.destroy();
    return new Promise<void>((r) => garbage.close(() => r()));
  });
  withEnv(t, { JINI_AGENT_DAEMON_URL: `http://127.0.0.1:${(garbage.address() as net.AddressInfo).port}` });
  const { exporter, port } = createInMemoryOtel();
  const { res, sent } = fakeRes();

  assert.equal(await fetchAgentDaemonEventStream({ req: fakeReq({ originalUrl: "/x", method: "GET" }), res: res, path: "/api/runs/r/events" }, { observability: port }), null);
  assert.equal(sent.status, 502);
  const [span] = await finishedSpans(exporter, 1);
  assert.equal(span.status.code, SpanStatusCode.ERROR);
  assert.equal(typeof span.attributes["error.type"], "string");
});

test("fetchAgentDaemonEventStream: a daemon that starts listening AFTER the stream request records refusal and terminal success as separate attempts", async (t) => {
  const port = await freePort();
  withEnv(t, { JINI_AGENT_DAEMON_URL: `http://127.0.0.1:${port}`, [TOKEN_ENV]: "tok-stream" });
  const { res, sent } = fakeRes();

  const { exporter, port: observability } = createInMemoryOtel();
  const pending = fetchAgentDaemonEventStream({ req: fakeReq({ originalUrl: "/x", method: "GET" }), res: res, path: "/api/runs/late/events" }, { observability });
  await new Promise((r) => setTimeout(r, 600));
  const daemon = await startDaemon(t, (_s, r) => { r.writeHead(200, { "content-type": "text/event-stream" }); r.end("data: {}\n\n"); }, port);

  const open = await pending;
  assert.equal(open?.statusCode, 200);
  assert.equal(await new Response(open?.body).text(), "data: {}\n\n");
  const spans = exporter.getFinishedSpans();
  assert.ok(spans.length >= 2);
  assert.equal(spans[0]?.status.code, SpanStatusCode.ERROR);
  assert.equal(spans.at(-1)?.attributes["http.response.status_code"], 200);
  for (const span of spans) assertSpanOmits(span, ["late/events", "tok-stream"]);
  assert.equal(sent.status, undefined, "nothing was written to res — the caller relays the stream");
  assert.deepEqual(daemon.seen.map((seen) => [seen.method, seen.url, seen.headers.authorization]), [["GET", "/api/runs/late/events", "Bearer tok-stream"]]);
});

// --- At-most-once (plan §2.5): a refused connection dispatched nothing, so any verb is retried; a
// reset one may already have reached the daemon, so only a read is resent and a write answers
// 502 OUTCOME_UNKNOWN instead of running twice.

/** A raw-socket daemon that drops the first `resets` connections the moment their request bytes
 *  arrive (so the daemon "received" the call), then answers `200 {}` on every later one. It drops
 *  them with an RST by default; `graceful: true` closes them normally instead (FIN, no response),
 *  which undici reports as `UND_ERR_SOCKET` rather than `ECONNRESET`. */
async function startResettingDaemon(
  t: import("node:test").TestContext,
  resets: number,
  { graceful = false }: { graceful?: boolean } = {},
): Promise<{ origin: string; hits: () => number }> {
  let hits = 0;
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.once("data", () => {
      hits += 1;
      if (hits <= resets) return void (graceful ? socket.end() : socket.resetAndDestroy());
      socket.end("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  t.after(() => {
    for (const s of sockets) s.destroy();
    return new Promise<void>((r) => server.close(() => r()));
  });
  return { origin: `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`, hits: () => hits };
}

test("fetchAgentDaemon: a POST whose connection is reset is sent ONCE and answers 502 OUTCOME_UNKNOWN, never retried", async (t) => {
  const daemon = await startResettingDaemon(t, Infinity);
  withEnv(t, { JINI_AGENT_DAEMON_URL: daemon.origin });
  const { res, sent } = fakeRes();

  const started = Date.now();
  const upstream = await fetchAgentDaemon({ req: fakeReq({ originalUrl: "/api/runs", method: "POST" }), res: res }, { body: { prompt: "delete page" } });

  assert.equal(upstream, null);
  assert.equal(daemon.hits(), 1, "a reset write must not be resent — the daemon may already have acted on it");
  assert.equal(sent.status, 502);
  assert.equal((sent.body as { code?: string }).code, "OUTCOME_UNKNOWN");
  assert.ok(Date.now() - started < 3000, `a reset write must answer at once (took ${Date.now() - started}ms)`);
});

test("fetchAgentDaemon: a POST whose connection the daemon closes normally (UND_ERR_SOCKET) is sent ONCE and answers 502 OUTCOME_UNKNOWN", async (t) => {
  const daemon = await startResettingDaemon(t, Infinity, { graceful: true });
  withEnv(t, { JINI_AGENT_DAEMON_URL: daemon.origin });
  const { res, sent } = fakeRes();

  const upstream = await fetchAgentDaemon({ req: fakeReq({ originalUrl: "/api/runs", method: "POST" }), res: res }, { body: { prompt: "delete page" } });

  assert.equal(upstream, null);
  assert.equal(daemon.hits(), 1, "a closed write must not be resent — the daemon may already have acted on it");
  assert.equal(sent.status, 502);
  assert.equal((sent.body as { code?: string }).code, "OUTCOME_UNKNOWN");
});

test("fetchAgentDaemon: a GET whose connection the daemon closes normally still answers 502 BAD_GATEWAY, not retried (unchanged)", async (t) => {
  const daemon = await startResettingDaemon(t, Infinity, { graceful: true });
  withEnv(t, { JINI_AGENT_DAEMON_URL: daemon.origin });
  const { res, sent } = fakeRes();

  const upstream = await fetchAgentDaemon({ req: fakeReq({ originalUrl: "/api/runs", method: "GET" }), res: res });

  assert.equal(upstream, null);
  assert.equal(daemon.hits(), 1);
  assert.equal(sent.status, 502);
  assert.equal((sent.body as { code?: string }).code, "BAD_GATEWAY");
});

test("fetchAgentDaemon: a GET whose connection is reset is retried and answers from the next attempt", async (t) => {
  const daemon = await startResettingDaemon(t, 1);
  withEnv(t, { JINI_AGENT_DAEMON_URL: daemon.origin });
  const { res, sent } = fakeRes();

  const upstream = await fetchAgentDaemon({ req: fakeReq({ originalUrl: "/api/runs", method: "GET" }), res: res });

  assert.ok(upstream);
  assert.deepEqual(await upstream.json(), {});
  assert.equal(daemon.hits(), 2);
  assert.equal(sent.status, undefined);
});

test("fetchAgentDaemon: a POST to a daemon not yet listening is retried (refused = nothing dispatched) and sent once", async (t) => {
  const port = await freePort();
  withEnv(t, { JINI_AGENT_DAEMON_URL: `http://127.0.0.1:${port}` });
  const { res, sent } = fakeRes();

  const pending = fetchAgentDaemon({ req: fakeReq({ originalUrl: "/api/runs", method: "POST" }), res: res }, { body: { a: 1 } });
  await new Promise((r) => setTimeout(r, 600));
  const daemon = await startDaemon(t, (_s, r) => r.end("{}"), port);

  assert.ok(await pending);
  assert.equal(sent.status, undefined);
  assert.deepEqual(daemon.seen.map((seen) => [seen.method, seen.body]), [["POST", '{"a":1}']]);
});

test("fetchAgentDaemonEventStream: a reset stream GET is still retried (GET only, behaviour unchanged)", async (t) => {
  const daemon = await startResettingDaemon(t, 1);
  withEnv(t, { JINI_AGENT_DAEMON_URL: daemon.origin });
  const { res, sent } = fakeRes();

  const open = await fetchAgentDaemonEventStream({ req: fakeReq({ originalUrl: "/x", method: "GET" }), res: res, path: "/api/runs/r/events" });

  assert.equal(open?.statusCode, 200);
  await open?.body.cancel();
  assert.equal(daemon.hits(), 2);
  assert.equal(sent.status, undefined);
});

test("a ready frontend stream keeps the response untouched for the normal proxy", () => {
  const { res, sent } = fakeRes();
  assert.equal(parkColdFrontendStream({ res, isReady: () => true }), false);
  assert.deepEqual(sent, {});
});

test("daemon headers distinguish the browser cursor, a saved checkpoint, and explicit cursor suppression", t => {
  withEnv(t, { [TOKEN_ENV]: 'cursor-test-token' });
  const request = fakeReq({ originalUrl: '/events', method: 'GET', headers: { 'last-event-id': 'browser:9', 'x-frontend-tab-id': 'tab-7' } });
  const { res } = fakeRes();
  const common = { 'Content-Type': 'application/json', Authorization: 'Bearer cursor-test-token',
    'x-frontend-tab-id': 'tab-7', 'x-tovu-principal-id': 'principal-7' };
  assert.deepEqual(outboundHeaders(request, res), { ...common, 'Last-Event-ID': 'browser:9' });
  assert.deepEqual(outboundHeaders(request, res, { cursorOverride: 'saved:42' }), { ...common, 'Last-Event-ID': 'saved:42' });
  assert.deepEqual(outboundHeaders(request, res, { cursorOverride: null }), common);
});

test("known startup failures give advice for the actual reason without disclosing the diagnostic", t => {
  const { reporter } = createComposedIncidentReporter({ clock: createFixedClock({ iso: "2026-01-01T00:00:00.000Z" }) });
  t.after(() => clearAssistantDaemonFailure());
  for (const [reasonCode, expectedCode, message, action] of [
    ["gave up after 3 attempts in 5s: PRIVATE", "daemon-crash-loop", /keeps stopping/, "Copy the error ID and report the problem."],
    ["daemon readiness timed out: PRIVATE", "daemon-readiness-timeout", /did not start in time/, "Restart the site. If it fails again, copy the error ID and report the problem."],
    ["failed to start daemon: PRIVATE", "daemon-start-failed", /could not start/, "Copy the error ID and report the problem."],
    ["previous-daemon-crash", "previous-daemon-crash", /stopped unexpectedly/, "Restart the site. If it fails again, copy the error ID and report the problem."],
  ] as const) {
    recordAssistantDaemonFailure({ reasonCode });
    const { res, sent } = fakeRes();
    assert.equal(respondIfDaemonKnownFailed(res, { reporter }), true);
    const body = sent.body as { error: string; action: string; reasonCode: string };
    assert.equal(body.reasonCode, expectedCode);
    assert.match(body.error, message);
    assert.match(body.action, /error ID/);
    assert.equal(body.action, action);
    assert.doesNotMatch(JSON.stringify(body), /PRIVATE|restart the site|Retry your message/);
  }
});

test("a failed start keeps its specific advice when the desktop also reports a lost connection", async (t) => {
  const { reporter } = createComposedIncidentReporter({ clock: createFixedClock({ iso: "2026-01-01T00:00:00.000Z" }) });
  recordAssistantDaemonFailure({ reasonCode: "daemon readiness timed out" });
  t.after(() => clearAssistantDaemonFailure());
  const { res, sent } = fakeRes();

  const refusalReason = "The assistant service lost its connection. Restart the site or the app.";
  assert.equal(await awaitDaemonForResponse({ res }, { reporter, ensureReady: async () => {
    throw Object.assign(new Error(refusalReason), { refusalReason });
  } }), false);
  const { errorId, ...body } = sent.body as Record<string, string>;
  assert.match(errorId ?? "", /^ERR-/);
  assert.deepEqual(body, {
    code: "AGENT_DAEMON_KNOWN_FAILED",
    reasonCode: "daemon-readiness-timeout",
    error: "The assistant did not start in time.",
    action: "Restart the site. If it fails again, copy the error ID and report the problem.",
    details: { failure: {
      message: "The assistant did not start in time.",
      action: "Restart the site. If it fails again, copy the error ID and report the problem.",
      errorId, step: "Start the assistant", cause: "The error ID identifies the server report.",
    } },
  });
});

test("readiness faults keep their reference through passive polling and hide private detail", async t => {
  const { reporter, reports, forwarded } = createComposedIncidentReporter({ clock: createFixedClock({ iso: "2026-01-01T00:00:00.000Z" }) });
  const canary = "private daemon readiness detail";
  const ensureReady = async () => { throw new Error(canary); };
  const ordinary = fakeRes();
  assert.equal(await awaitDaemonForResponse({ res: ordinary.res }, { ensureReady, reporter }), false);
  recordAssistantDaemonFailure({ reasonCode: canary });
  t.after(() => clearAssistantDaemonFailure());
  const latched = fakeRes();
  assert.equal(await awaitDaemonForResponse({ res: latched.res }, { ensureReady, reporter }), false);
  const passive = fakeRes();
  assert.equal(respondIfDaemonKnownFailed(passive.res, { reporter }), true);
  const body = (sent: typeof ordinary.sent) => sent.body as { errorId: string; code: string; action: string };
  assert.equal(ordinary.sent.status, 503);
  assert.equal(latched.sent.status, 503);
  assert.equal(body(ordinary.sent).code, "AGENT_DAEMON_UNAVAILABLE");
  assert.equal(body(latched.sent).code, "AGENT_DAEMON_KNOWN_FAILED");
  assert.equal(body(ordinary.sent).action, "Retry your message. If it keeps failing, restart the site.");
  assert.equal(JSON.stringify([ordinary.sent, latched.sent]).includes(canary), false);
  assert.deepEqual(passive.sent, latched.sent);
  const ids = reports.map(report => assertRecordedIncidentId({ report }));
  assert.deepEqual(ids, [body(ordinary.sent).errorId, body(latched.sent).errorId]);
  assert.notEqual(ids[0], ids[1]);
  assert.deepEqual(forwarded.map(({ context }) => [context?.operation, context?.attributes?.incidentId]),
    ids.map(id => ["assistant.daemon-readiness", id]));
  for (const { res, sent } of [ordinary, latched, passive]) {
    assert.deepEqual(res.locals.terminalResponse, { errorId: body(sent).errorId });
  }
});

test("a refused chat close says closing failed and keeps the status and reason for the log", async (t) => {
  const { origin } = await startDaemon(t, (_seen, res) => {
    res.statusCode = 500;
    res.end(JSON.stringify({ error: { code: "INTERNAL_ERROR", message: "the live process did not exit" } }));
  });
  withEnv(t, { JINI_AGENT_DAEMON_URL: origin });
  const warn = t.mock.method(console, "warn", () => {});
  const reason = "chat close refused (500): INTERNAL_ERROR: the live process did not exit";

  await assert.rejects(closeAssistantChat({ conversationId: "c-1", principalId: "owner" }, { isReady: () => true }), (error: unknown) =>
    error instanceof Error && error.message === "Closing this chat's assistant failed. Try closing it again."
    && error.cause instanceof Error && error.cause.message === reason);
  await closeAssistantLiveChats({ principalId: "owner", body: { allMine: true } }, { isReady: () => true });

  assert.deepEqual(warn.mock.calls.map((call) => call.arguments), [
    ["[assistant] a chat was not closed:", reason],
    ["[assistant] live chats were not closed; the idle time will close them", reason],
  ]);
});

test("best-effort daemon cancellation keeps the redacted transport reason", async t => {
  const token = "sample-daemon-capability";
  const runId = "sample-run-coordinate";
  withEnv(t, { JINI_AGENT_DAEMON_URL: "http://127.0.0.1:4319", [TOKEN_ENV]: token });
  t.mock.method(globalThis, "fetch", async () => { throw new Error(`Socket closed for ${runId} with ${token}`); });
  const log = t.mock.method(console, "error", () => {});

  cancelDaemonRunBestEffort({ req: fakeReq({ originalUrl: "/x", method: "GET" }), res: fakeRes().res, daemonRunId: runId });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(log.mock.callCount(), 1);
  const diagnostic = log.mock.calls.at(0)?.arguments.join(" ") ?? "";
  assert.match(diagnostic, /Socket closed/);
  assert.doesNotMatch(diagnostic, /sample-daemon-capability|sample-run-coordinate/);
});
