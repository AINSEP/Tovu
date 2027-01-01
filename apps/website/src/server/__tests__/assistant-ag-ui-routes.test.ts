import { createTovuErrorReporter } from "../runtime/composition/error-reporter.js";
import { createRouteIncidentReporter } from "./helpers/route-incident-reporter.js";
import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { createTracker } from "@jini-ai/observability/node";
import assert from "node:assert/strict";
import { CREDENTIAL_MESSAGE_BLOCKED, CREDENTIAL_MESSAGE_POLICY } from "@tovu/contracts/credential-message-policy";
import { EventEmitter, once } from "node:events";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { SpanKind, SpanStatusCode } from "@opentelemetry/api";
import express from "express";
import { applyRequestTracking } from "../inbound/shared/observability-middleware.js";

import { AGENT_DAEMON_TOKEN_ENV_VAR, RUN_PRINCIPAL_HEADER } from "../../assistant/index.js";
import { clearAssistantDaemonFailure, recordAssistantDaemonFailure } from "../runtime/lifecycle/readiness-state.js";
import { resetAssistantDaemonSingletonForTests, startAssistantDaemon } from "../runtime/lifecycle/daemon-supervisor.js";
import type { RouteDeps } from "../routes/types.js";
import { createNoopObservabilityPort, type ObservabilityPort } from "@jini-ai/core/contracts/observability";
import { assertSpanOmits, createInMemoryOtel } from "../../platform/observability/__tests__/fixtures/in-memory-otel.js";
import { startTestServer, loginAsOwner } from "./helpers/http-test-server.js";

/**
 * @file Route-level round trip for `assistant-ag-ui.ts` (ADR-059): a real Express app, a stand-in
 * agent daemon recording what arrives, and a real client-facing HTTP request against
 * `AG_UI_RUN_PATH` — proving the whole chain (session gate -> daemon run start -> daemon SSE
 * subscribe -> AG-UI translation -> AG-UI SSE response) works end to end, not just that the pure
 * translator functions are individually correct (see `assistant-ag-ui-translate.test.ts` for
 * those). Mirrors `assistant-proxy-routes.test.ts`'s stand-in-daemon harness pattern.
 *
 * The scripted daemon stream below is deliberately the ADR-059 Decision 6 interruption sequence
 * (text -> tool_use -> tool_result -> text again) — this is the one round trip that most needs
 * end-to-end proof, since `assistant-ag-ui-translate.test.ts` already proves the pure function is
 * correct in isolation; this test proves the ROUTE actually calls it the way the daemon's real
 * frame ordering would drive it, through real SSE parsing on both the daemon-subscribe and
 * client-response sides.
 */

const TOKEN = "f".repeat(64);

interface RecordedRequest {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

let recorded: RecordedRequest[] = [];

/** `getAgentDaemonUrl()` (`runtime/lifecycle/agent-daemon-port.ts`) re-checks `JINI_AGENT_DAEMON_URL`
 *  live on every call, but this file's harness only ever sets it once, so every test still talks to
 *  the SAME long-lived stand-in daemon server for the whole process — there is no way
 *  to point a later test at a differently-configured daemon instance. These two flags are how tests
 *  steer that one daemon's behavior instead: each test sets what it needs right after `bootAgUi`
 *  (which resets both to their defaults), the daemon handler below reads them per-request. */
type StartRunBehavior = "ok" | "http-failure" | "delayed-ok" | "refusal-with-canary" | "refusal-plain-text" | "refusal-prose-code" | "refusal-body-cut" | "ok-then-daemon-fails";
type EventsBehavior =
  | "normal"
  | "http-failure"
  | "stdout-and-unknown-frame"
  | "socket-reset-mid-stream"
  | "error-frame-no-message"
  | "end-frame-no-reason"
  | "end-frame-max-tool-turns"
  | "keepalive-frame"
  | "stays-open-until-aborted"
  | "malformed-agent-frame"
  | "agent-frame-without-type"
  | "stdout-edge-chunks"
  | "end-frame-failed"
  | "end-frame-canceled"
  | "delayed-then-normal"
  | "error-frame-with-canary"
  | "closes-without-frames";
/** A private daemon diagnostic that must reach only the host reporter, never the browser wire. */
const CANARY_KEY = `sk-ant-api03-${"Q".repeat(48)}`;
const PRIVATE_CANARY = `PRIVATE-DIAGNOSTIC-CANARY-7f3e /home/owner/.secret ${CANARY_KEY}`;
let startRunBehavior: StartRunBehavior = "ok";
let eventsBehavior: EventsBehavior = "normal";
let expectedPrincipalId = "";
let runCanceled = false;
function requestGate() {
  let arrive!: () => void;
  let release!: () => void;
  const arrived = new Promise<void>((resolve) => { arrive = resolve; });
  const released = new Promise<void>((resolve) => { release = resolve; });
  return { arrive, release, arrived, released };
}
let startGate: ReturnType<typeof requestGate> | null = null;
let subscribeGate: ReturnType<typeof requestGate> | null = null;
let clientCloseGate: ReturnType<typeof requestGate> | null = null;

// Real daemon frames are the FULL `RunProtocolEventWire` envelope
// (`{runId, eventId, opaqueCursor, protocolVersion, ts, kind, payload, durability}` —
// `@jini-ai/http-kit`), never the bare payload — a flat fixture here would hide exactly the
// envelope-unwrap bug this test caught live (2026-08-18): every real "agent"/"end" frame fell
// through `assistant-ag-ui.ts`'s translator's `default` case because it read fields straight off
// the envelope instead of `.payload`. Match the real shape so this fixture can't drift back into
// hiding that bug again.
function wireFrame(kind: string, payload: unknown): string {
  return JSON.stringify({ runId: "daemon-run-1", eventId: "e", opaqueCursor: "0", protocolVersion: 1, ts: 0, kind, payload, durability: "durable" });
}

/** One entry per {@link EventsBehavior} — each writes its own scripted SSE response and ends the
 *  request. Split out of `startStandInDaemon`'s request handler so its own cost is just the
 *  dispatch, not every script's body. */
const EVENTS_SCRIPTS: Record<Exclude<EventsBehavior, "http-failure" | "delayed-then-normal">, (req: IncomingMessage, res: ServerResponse) => void> = {
  normal: (_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`event: agent\ndata: ${wireFrame("agent", { type: "text_delta", delta: "Let me check that." })}\n\n`);
    res.write(`event: agent\ndata: ${wireFrame("agent", { type: "tool_use", id: "call-1", name: "search", input: { q: "posts" } })}\n\n`);
    res.write(`event: agent\ndata: ${wireFrame("agent", { type: "tool_result", toolUseId: "call-1", content: "found 3", isError: false })}\n\n`);
    res.write(`event: agent\ndata: ${wireFrame("agent", { type: "text_delta", delta: "Found 3 posts." })}\n\n`);
    res.write(`event: end\ndata: ${wireFrame("end", { reason: "stop" })}\n\n`);
    res.end();
  },
  "stdout-and-unknown-frame": (_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`event: stdout\ndata: ${wireFrame("stdout", { chunk: "raw stdout line" })}\n\n`);
    // `heartbeat` is not a kind Jini's `translateRunFrame` recognizes — it must be silently ignored, not
    // drop or corrupt the rest of the stream.
    res.write(`event: heartbeat\ndata: ${wireFrame("heartbeat", {})}\n\n`);
    // `thinking_start` reduces to `null` (no wire-side `thinking_end` to pair it with) — a real
    // daemon "agent" frame whose reduction produces no AG-UI event at all, not just a pure-function
    // case.
    res.write(`event: agent\ndata: ${wireFrame("agent", { type: "thinking_start" })}\n\n`);
    res.write(`event: agent\ndata: ${wireFrame("agent", { type: "text_delta", delta: "after unknown frame" })}\n\n`);
    res.write(`event: end\ndata: ${wireFrame("end", { reason: "stop" })}\n\n`);
    res.end();
  },
  "end-frame-max-tool-turns": (_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`event: agent\ndata: ${wireFrame("agent", { type: "text_delta", delta: "working on it" })}\n\n`);
    res.write(`event: end\ndata: ${wireFrame("end", { reason: "max_tool_turns" })}\n\n`);
    res.end();
  },
  "keepalive-frame": (_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    // A bare `id:`-only frame with no `data:` line at all — Jini's `readSseFrames` must skip
    // yielding it entirely, not choke on it or drop the frames around it.
    res.write(`id: 0\n\n`);
    res.write(`event: agent\ndata: ${wireFrame("agent", { type: "text_delta", delta: "after keepalive" })}\n\n`);
    res.write(`event: end\ndata: ${wireFrame("end", { reason: "stop" })}\n\n`);
    res.end();
  },
  "stays-open-until-aborted": (_req, res) => {
    // Deliberately never ends — this script's whole point is a run that's genuinely still in
    // progress when the client (the "Stop" button) aborts, so a test can prove `res.on("close")`
    // reaching the daemon's own `/cancel` endpoint, not merely the local SSE reader being torn down.
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.on("close", () => subscribeGate?.arrive());
    res.write(`event: agent\ndata: ${wireFrame("agent", { type: "text_delta", delta: "partial" })}\n\n`);
  },
  "socket-reset-mid-stream": (req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`event: agent\ndata: ${wireFrame("agent", { type: "text_delta", delta: "partial" })}\n\n`);
    // Simulates a network drop mid-run: no clean "end" frame, the connection just dies. Deferred a
    // tick so the client's `fetch()` has already resolved with a 200 and started reading the body
    // — destroying synchronously here races the client's own header parsing and can fail the whole
    // `fetch()` call instead of erroring the body stream mid-read.
    setTimeout(() => req.socket.destroy(), 50);
  },
  "error-frame-no-message": (_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`event: agent\ndata: ${wireFrame("agent", { type: "text_delta", delta: "partial" })}\n\n`);
    // No `message` field at all — an explicit daemon "error" frame, not a transport failure, whose
    // payload happens to omit the field `RUN_ERROR`'s text comes from.
    res.write(`event: error\ndata: ${wireFrame("error", {})}\n\n`);
    res.end();
  },
  "malformed-agent-frame": (_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`event: agent\ndata: ${wireFrame("agent", { type: "text_delta", delta: "before" })}\n\n`);
    // Not JSON at all: a frame cut short on the daemon side.
    res.write(`event: agent\ndata: {"runId":"daemon-run-1","payload":\n\n`);
    res.write(`event: agent\ndata: ${wireFrame("agent", { type: "text_delta", delta: " after" })}\n\n`);
    res.write(`event: end\ndata: ${wireFrame("end", { reason: "stop" })}\n\n`);
    res.end();
  },
  "agent-frame-without-type": (_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`event: agent\ndata: ${wireFrame("agent", { delta: "no type" })}\n\n`);
    res.write(`event: end\ndata: ${wireFrame("end", { reason: "stop" })}\n\n`);
    res.end();
  },
  "stdout-edge-chunks": (_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`event: stdout\ndata: ${wireFrame("stdout", { chunk: "" })}\n\n`);
    res.write(`event: stdout\ndata: ${wireFrame("stdout", { chunk: { structured: true } })}\n\n`);
    // One echo line split over two chunks: only the first piece carries the echo prefix.
    res.write(`event: stdout\ndata: ${wireFrame("stdout", { chunk: '{"type":"user","message":{"content":"tool result pro' })}\n\n`);
    res.write(`event: stdout\ndata: ${wireFrame("stdout", { chunk: 'se"}}\nplain tail\n' })}\n\n`);
    res.write(`event: end\ndata: ${wireFrame("end", { reason: "stop" })}\n\n`);
    res.end();
  },
  "end-frame-failed": (_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`event: agent\ndata: ${wireFrame("agent", { type: "text_delta", delta: "partial" })}\n\n`);
    res.write(`event: end\ndata: ${wireFrame("end", { reason: "error", status: "failed", code: 1, signal: null, resumable: false })}\n\n`);
    res.end();
  },
  "end-frame-canceled": (_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`event: agent\ndata: ${wireFrame("agent", { type: "text_delta", delta: "partial" })}\n\n`);
    res.write(`event: end\ndata: ${wireFrame("end", { reason: "canceled", status: "canceled", code: null, signal: "SIGTERM", resumable: true })}\n\n`);
    res.end();
  },
  "error-frame-with-canary": (_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`event: error\ndata: ${wireFrame("error", { message: PRIVATE_CANARY, code: "AGENT_EXITED" })}\n\n`);
    res.end();
  },
  "closes-without-frames": (_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end();
  },
  "end-frame-no-reason": (_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`event: agent\ndata: ${wireFrame("agent", { type: "text_delta", delta: "done" })}\n\n`);
    // No `reason` field — a well-formed "end" frame whose payload omits it.
    res.write(`event: end\ndata: ${wireFrame("end", {})}\n\n`);
    res.end();
  },
};

/** Stand-in agent daemon: records every inbound request, answers `POST /api/runs` with a run id,
 *  and streams a scripted SSE sequence for `GET /api/runs/<id>/events` — both shaped by
 *  {@link startRunBehavior}/{@link eventsBehavior} above. */
async function startStandInDaemon(): Promise<{ origin: string; server: Server }> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      recorded.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body });

      if (req.method === "POST" && req.url === "/api/runs") {
        if (startRunBehavior === "http-failure") {
          res.writeHead(429, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "daemon rejected the run" }));
          return;
        }
        if (startRunBehavior === "refusal-with-canary") {
          res.writeHead(409, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { code: "CHAT_RUN_BUSY", message: `slot busy: ${PRIVATE_CANARY}`, details: PRIVATE_CANARY } }));
          return;
        }
        if (startRunBehavior === "refusal-plain-text") {
          res.writeHead(503, { "content-type": "text/plain" });
          res.end(`daemon restarting, see ${PRIVATE_CANARY}`);
          return;
        }
        if (startRunBehavior === "refusal-body-cut") {
          // Headers promise a longer body than ever arrives: reading the refusal body fails mid-way.
          res.writeHead(503, { "content-type": "application/json", "content-length": "200" });
          res.write('{"code":"CHAT_RUN_BUSY","detail":"');
          setImmediate(() => res.socket?.destroy());
          return;
        }
        if (startRunBehavior === "ok-then-daemon-fails") {
          // The run is accepted, then the daemon is latched failed before the route subscribes.
          recordAssistantDaemonFailure({ reasonCode: "agent daemon exited after accepting a run" });
          resetAssistantDaemonSingletonForTests();
        }
        if (startRunBehavior === "refusal-prose-code") {
          res.writeHead(409, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "slot busy", code: `busy at ${PRIVATE_CANARY}` }));
          return;
        }
        if (startRunBehavior === "delayed-ok") {
          const gate = startGate!;
          gate.arrive();
          void gate.released.then(() => {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ run: { id: "daemon-run-1" } }));
          });
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ run: { id: "daemon-run-1" } }));
        return;
      }
      if ((req.url ?? "").includes("/runs/daemon-run-1/events")) {
        if (eventsBehavior === "http-failure") {
          res.writeHead(500, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "daemon events endpoint failed" }));
          return;
        }
        if (eventsBehavior === "delayed-then-normal") {
          const gate = subscribeGate!;
          gate.arrive();
          void gate.released.then(() => EVENTS_SCRIPTS.normal(req, res));
          return;
        }
        EVENTS_SCRIPTS[eventsBehavior](req, res);
        return;
      }
      if (req.method === "POST" && req.url === "/api/runs/daemon-run-1/cancel") {
        const authorized = req.headers.authorization === `Bearer ${TOKEN}` && req.headers[RUN_PRINCIPAL_HEADER] === expectedPrincipalId;
        runCanceled = authorized;
        res.writeHead(authorized ? 200 : 403, { "content-type": "application/json" });
        res.end(JSON.stringify({ canceled: authorized }));
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not found in stand-in daemon" }));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  return { origin: `http://127.0.0.1:${port}`, server };
}

/** Splits a raw AG-UI SSE response body (`data: <json>\n\n` frames, no `event:` field) into parsed
 *  events, in order — the test's own minimal reader, independent of the route's internal one, so a
 *  bug shared between both wouldn't hide behind a shared parser. */
function parseAgUiResponseBody(text: string): Array<{ type: string; [key: string]: unknown }> {
  return text
    .split("\n\n")
    .map((frame) => frame.trim())
    .filter((frame) => frame.length > 0)
    .map((frame) => JSON.parse(frame.replace(/^data:\s*/, "")) as { type: string; [key: string]: unknown });
}

let harnessPromise: Promise<{
  buildApp: (observability?: ObservabilityPort, onDeps?: (deps: RouteDeps) => void, observeResponse?: (res: express.Response) => void) => express.Express;
  daemon: Server;
}> | null = null;
function harness() {
  harnessPromise ??= (async () => {
    const { origin, server } = await startStandInDaemon();
    process.env.JINI_AGENT_DAEMON_URL = origin;
    process.env[AGENT_DAEMON_TOKEN_ENV_VAR] = TOKEN;

    const { createRouteDeps } = await import("../runtime/composition/app.js");
    const { createAssistantAgUiModule } = await import("../runtime/composition/modules/assistant-ag-ui.js");
    const { registerAuthRoutes } = await import("../inbound/admin-http/dev-auth.js");

    return {
      daemon: server,
      buildApp: (observability?: ObservabilityPort, onDeps?: (deps: RouteDeps) => void,
        observeResponse?: (res: express.Response) => void) => {
        const deps: RouteDeps = createRouteDeps();
        if (observability) { deps.observability = observability; deps.tracker = createTracker({ observability }); }
        onDeps?.(deps);
        const app = express();
        const reporter = createTovuErrorReporter({ logger: { warn() {}, error() {} }, tracker: deps.tracker, clock: deps.clock,
          versions: { app: "1", jini: "1" } });
        const requestTracker = createTracker({ observability: createNoopObservabilityPort({}) });
        applyRequestTracking({ app, deps: { tracker: requestTracker, reporter, env: { TOVU_LOG_REQUESTS: undefined, TOVU_LOG_SLOW_REQUESTS: undefined } } });
        app.use(express.json());
        registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
        app.use("/api/admin/v1/assistant/ag-ui-run", (_req, res, next) => {
          res.on("close", () => clientCloseGate?.arrive());
          observeResponse?.(res);
          next();
        });
        createAssistantAgUiModule(deps, { reporter }).registerRoutes?.({ app });
        return app;
      },
    };
  })();
  return harnessPromise;
}

async function bootAgUi(t: import("node:test").TestContext, observability?: ObservabilityPort, onDeps?: (deps: RouteDeps) => void,
  observeResponse?: (res: express.Response) => void) {
  const { buildApp } = await harness();
  // The daemon starts on first demand: register an identity-matched fake so the stand-in answers.
  resetAssistantDaemonSingletonForTests();
  startAssistantDaemon({ workspaceId: "test", siteDir: "/fake-site" }, {
    registerProcessSignalHandlers: false, refreshPort: async () => {},
    spawnDaemonProcess: () => Object.assign(new EventEmitter(), { pid: 321, kill: () => true }),
    readDiscovery: async () => ({ pid: 321, url: "http://127.0.0.1:0" }),
  });
  t.after(resetAssistantDaemonSingletonForTests);
  recorded = [];
  startRunBehavior = "ok";
  eventsBehavior = "normal";
  const baseUrl = await startTestServer(buildApp(observability, onDeps, observeResponse), t);
  const cookie = await loginAsOwner(baseUrl);
  const me = (await (await fetch(`${baseUrl}/api/admin/v1/auth/me`, { headers: { cookie } })).json()) as { user: { id: string } };
  expectedPrincipalId = me.user.id;
  runCanceled = false;
  startGate = null;
  subscribeGate = null;
  clientCloseGate = null;
  return { baseUrl, cookie };
}

test.after(async () => {
  const built = await harnessPromise;
  if (built) await new Promise<void>((resolve) => built.daemon.close(() => resolve()));
});

test("the route is session-gated — no cookie means 401 and the daemon is never called", async (t) => {
  const { baseUrl } = await bootAgUi(t);

  const res = await fetch(`${baseUrl}/api/admin/v1/assistant/ag-ui-run`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
  });

  assert.equal(res.status, 401);
  assert.equal(recorded.length, 0, "an unauthenticated caller must never reach the daemon");
});

test("a request with no trailing user message is rejected before the daemon is ever touched", async (t) => {
  const { baseUrl, cookie } = await bootAgUi(t);

  const res = await fetch(`${baseUrl}/api/admin/v1/assistant/ag-ui-run`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ messages: [{ role: "assistant", content: "hello" }] }),
  });

  assert.equal(res.status, 400);
  assert.equal(recorded.length, 0);
});

test("starting a run stamps the session principal into contextRef, same as the Local CLI path", async (t) => {
  const { baseUrl, cookie } = await bootAgUi(t);

  await fetch(`${baseUrl}/api/admin/v1/assistant/ag-ui-run`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ threadId: "thread-1", runId: "client-run-1", messages: [{ role: "user", content: "find my posts" }] }),
  });

  const startCall = recorded.find((r) => r.method === "POST" && r.url === "/api/runs");
  assert.ok(startCall, "the daemon's run-start endpoint must have been called");
  assert.equal(startCall?.headers.authorization, `Bearer ${TOKEN}`);
  const startBody = JSON.parse(startCall?.body ?? "{}") as { contextRef: string };
  const contextRef = JSON.parse(startBody.contextRef) as { prompt: string; principalId: string };
  assert.match(contextRef.prompt, /find my posts/);
  assert.ok(contextRef.principalId.length > 0, "a real session-verified principal id must be stamped");
  assert.equal(contextRef.principalId, expectedPrincipalId);
});

test("AG-UI carries only a boolean redaction signal into the daemon context", async (t) => {
  const { baseUrl, cookie } = await bootAgUi(t);
  const response = await fetch(`${baseUrl}/api/admin/v1/assistant/ag-ui-run`, {
    method: "POST", headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ messages: [{ role: "user", content: "Connect [token removed]" }], forwardedProps: { secretRedacted: true } }),
  });
  assert.equal(response.status, 200); await response.text();
  const startCall = recorded.find(r => r.method === "POST" && r.url === "/api/runs");
  assert.ok(startCall);
  const contextRef = JSON.parse(JSON.parse(startCall.body).contextRef);
  assert.equal(contextRef.secretRedacted, true);
  assert.equal(contextRef.prompt, "## user\nConnect [token removed]");
  assert.equal(contextRef.userPrompt, "Connect [token removed]");
});

test("AG-UI removes a site key before the daemon call, and refuses it when blocking is on", async (t) => {
  const tail = "aB0_-".repeat(6);
  let block = false;
  const { baseUrl, cookie } = await bootAgUi(t, undefined, (deps) => {
    const getEffective = deps.getEffective;
    deps.getEffective = async (required) => required.key === CREDENTIAL_MESSAGE_POLICY.key ? { value: block } as Awaited<ReturnType<typeof getEffective>> : getEffective(required);
  });
  const send = () => fetch(`${baseUrl}/api/admin/v1/assistant/ag-ui-run`, {
    method: "POST", headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ messages: [{ role: "user", content: `Use tovu_ak_0123456789ab.${tail}` }] }),
  });
  const sent = await send();
  assert.equal(sent.status, 200); await sent.text();
  const starts = () => recorded.filter(r => r.method === "POST" && r.url === "/api/runs");
  assert.equal(starts().length, 1);
  assert.equal(starts()[0]!.body.includes(tail), false);
  block = true;
  const refused = await send();
  assert.equal(refused.status, 422);
  assert.deepEqual(await refused.json(), CREDENTIAL_MESSAGE_BLOCKED);
  assert.equal(starts().length, 1, "a refused turn never reaches the daemon");
});

test("full round trip: daemon frames -> real AG-UI SSE events, including the interruption sequence", async (t) => {
  const { baseUrl, cookie } = await bootAgUi(t);

  const res = await fetch(`${baseUrl}/api/admin/v1/assistant/ag-ui-run`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ threadId: "thread-1", runId: "client-run-1", messages: [{ role: "user", content: "find my posts" }] }),
  });

  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /^text\/event-stream/);
  const events = parseAgUiResponseBody(await res.text());
  const types = events.map((e) => e.type);

  assert.deepEqual(types, [
    "RUN_STARTED",
    "TEXT_MESSAGE_START",
    "TEXT_MESSAGE_CONTENT",
    "TEXT_MESSAGE_END",
    "TOOL_CALL_START",
    "TOOL_CALL_ARGS",
    "TOOL_CALL_END",
    "TOOL_CALL_RESULT",
    "TEXT_MESSAGE_START",
    "TEXT_MESSAGE_CONTENT",
    "TEXT_MESSAGE_END",
    "RUN_FINISHED",
  ]);

  // The client-supplied ids are echoed verbatim (ADR-059 Consequences: run-id ownership is
  // client-side for this path), not replaced by the daemon's own internal run id.
  assert.equal(events[0]?.runId, "client-run-1");
  assert.equal(events[0]?.threadId, "thread-1");
  assert.equal(events[events.length - 1]?.runId, "client-run-1");

  // The two TEXT_MESSAGE_START events must carry DIFFERENT messageIds — a real message boundary,
  // not the same message reopened (ADR-059 Decision 6).
  const starts = events.filter((e) => e.type === "TEXT_MESSAGE_START");
  assert.equal(starts.length, 2);
  assert.notEqual(starts[0]?.messageId, starts[1]?.messageId);
  assert.deepEqual(starts.map((start) => events.filter((e) => e.type === "TEXT_MESSAGE_CONTENT" && e.messageId === start.messageId).map((e) => e.delta).join("")), ["Let me check that.", "Found 3 posts."]);
  assert.deepEqual(JSON.parse(String(events.find((e) => e.type === "TOOL_CALL_ARGS")?.delta)), { q: "posts" });

  // Tool call correlation survives the round trip intact.
  const toolStart = events.find((e) => e.type === "TOOL_CALL_START");
  const toolResult = events.find((e) => e.type === "TOOL_CALL_RESULT");
  assert.equal(toolStart?.toolCallId, "call-1");
  assert.equal(toolResult?.toolCallId, "call-1");
  assert.equal(toolResult?.content, "found 3");
});

test("messages that isn't an array at all is rejected the same as an empty/malformed one", async (t) => {
  const { baseUrl, cookie } = await bootAgUi(t);

  const res = await fetch(`${baseUrl}/api/admin/v1/assistant/ag-ui-run`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ messages: "not an array" }),
  });

  assert.equal(res.status, 400);
  assert.equal(recorded.length, 0);
});

test("malformed history entries are filtered out; a valid trailing user message still starts the run", async (t) => {
  const { baseUrl, cookie } = await bootAgUi(t);

  const res = await fetch(`${baseUrl}/api/admin/v1/assistant/ag-ui-run`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({
      messages: [
        null,
        "not an object",
        { role: "system", content: "invalid role" },
        { role: "user", content: "" },
        { role: "user", content: 42 },
        { role: "user", content: "the real question" },
      ],
    }),
  });

  assert.equal(res.status, 200);
  const startCall = recorded.find((r) => r.method === "POST" && r.url === "/api/runs");
  const contextRef = JSON.parse(JSON.parse(startCall?.body ?? "{}").contextRef) as { prompt: string };
  assert.match(contextRef.prompt, /the real question/);
  assert.doesNotMatch(contextRef.prompt, /invalid role/);
});

test("history longer than 40 messages is truncated to the trailing 40 before reaching the daemon", async (t) => {
  const { baseUrl, cookie } = await bootAgUi(t);
  const messages = Array.from({ length: 45 }, (_, i) => ({ role: "user" as const, content: `message-${i}` })).map((m, i, arr) =>
    i === arr.length - 1 ? m : { role: "assistant" as const, content: m.content },
  );
  // Ensure the array still ends on a user message (the one hard requirement) after the alternation above.
  messages[messages.length - 1] = { role: "user", content: "message-44" };

  const res = await fetch(`${baseUrl}/api/admin/v1/assistant/ag-ui-run`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ messages }),
  });

  assert.equal(res.status, 200);
  const startCall = recorded.find((r) => r.method === "POST" && r.url === "/api/runs");
  const contextRef = JSON.parse(JSON.parse(startCall?.body ?? "{}").contextRef) as { prompt: string };
  // Only the last 40 of the 45 sent messages survive (message-0..message-4 dropped).
  assert.doesNotMatch(contextRef.prompt, /message-4\n/);
  assert.match(contextRef.prompt, /message-5/);
  assert.match(contextRef.prompt, /message-44/);
  const expected = Array.from({ length: 40 }, (_, i) => `## ${i === 39 ? "user" : "assistant"}\nmessage-${i + 5}`).join("\n\n");
  assert.equal(contextRef.prompt, expected);
});

test("omitted threadId/runId are minted server-side; an explicit forwardedProps.agentId is forwarded to the daemon", async (t) => {
  const { baseUrl, cookie } = await bootAgUi(t);

  // A real RunAgentInput (what @ag-ui/client's HttpAgent actually sends) has no top-level
  // `agentId` field — Tovu's agent selector rides in `forwardedProps.agentId`, that schema's own
  // documented passthrough extension point.
  const res = await fetch(`${baseUrl}/api/admin/v1/assistant/ag-ui-run`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ messages: [{ role: "user", content: "hi" }], forwardedProps: { agentId: "custom-agent" } }),
  });

  assert.equal(res.status, 200);
  const events = parseAgUiResponseBody(await res.text());
  const runStarted = events[0] as { threadId?: string; runId?: string };
  assert.ok(runStarted.threadId && runStarted.threadId.length > 0);
  assert.ok(runStarted.runId && runStarted.runId.length > 0);

  const startCall = recorded.find((r) => r.method === "POST" && r.url === "/api/runs");
  const startBody = JSON.parse(startCall?.body ?? "{}") as { agentId?: string };
  assert.equal(startBody.agentId, "custom-agent");
});

test("a missing or malformed forwardedProps does not crash — agentId is simply absent from the daemon call", async (t) => {
  const { baseUrl, cookie } = await bootAgUi(t);

  const res = await fetch(`${baseUrl}/api/admin/v1/assistant/ag-ui-run`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    // No `forwardedProps` at all — the field is optional on the wire; a genuine RunAgentInput
    // sender always includes it, but this route must not assume that.
    body: JSON.stringify({ messages: [{ role: "user", content: "hi" }], forwardedProps: "not an object" }),
  });

  assert.equal(res.status, 200);
  const startCall = recorded.find((r) => r.method === "POST" && r.url === "/api/runs");
  const startBody = JSON.parse(startCall?.body ?? "{}") as { agentId?: string };
  assert.equal(startBody.agentId, undefined);
});

test("an empty-string threadId/runId is treated the same as omitted — server mints real ids, not empty strings", async (t) => {
  const { baseUrl, cookie } = await bootAgUi(t);

  const res = await fetch(`${baseUrl}/api/admin/v1/assistant/ag-ui-run`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ threadId: "", runId: "", messages: [{ role: "user", content: "hi" }] }),
  });

  const events = parseAgUiResponseBody(await res.text());
  const runStarted = events[0] as { threadId?: string; runId?: string };
  assert.notEqual(runStarted.threadId, "");
  assert.notEqual(runStarted.runId, "");
});

test("a non-ok daemon response to POST /api/runs surfaces as DAEMON_START_FAILED with the daemon's own status; events endpoint is never reached", async (t) => {
  const { baseUrl, cookie } = await bootAgUi(t);
  startRunBehavior = "http-failure";

  const res = await fetch(`${baseUrl}/api/admin/v1/assistant/ag-ui-run`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
  });

  assert.equal(res.status, 429);
  const payload = (await res.json()) as { error: { code: string } };
  assert.equal(payload.error.code, "DAEMON_START_FAILED");
  assert.ok(!recorded.some((r) => (r.url ?? "").includes("/events")), "the events endpoint must never be reached after a start failure");
});

test("a non-ok daemon response to the events subscribe request surfaces as a 502 BAD_GATEWAY", async (t) => {
  const { baseUrl, cookie } = await bootAgUi(t);
  eventsBehavior = "http-failure";

  const res = await fetch(`${baseUrl}/api/admin/v1/assistant/ag-ui-run`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
  });

  assert.equal(res.status, 502);
  const payload = (await res.json()) as { error: { code: string } };
  assert.equal(payload.error.code, "BAD_GATEWAY");
});

test("a daemon that fails between accepting the run and the events subscribe answers the subscribe's own 503, never an AG-UI stream", async (t) => {
  const { baseUrl, cookie } = await bootAgUi(t);
  startRunBehavior = "ok-then-daemon-fails";
  t.after(() => clearAssistantDaemonFailure());

  const res = await fetch(`${baseUrl}/api/admin/v1/assistant/ag-ui-run`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
  });

  assert.equal(res.status, 503);
  assert.match(res.headers.get("content-type") ?? "", /application\/json/);
  const payload = (await res.json()) as { code: string };
  assert.equal(payload.code, "AGENT_DAEMON_KNOWN_FAILED");
  const calls = recorded.map((r) => `${r.method} ${r.url}`);
  assert.ok(!calls.some((call) => call.includes("/events")), `the events endpoint must never be reached; recorded: ${JSON.stringify(calls)}`);
});

test("a stdout frame renders as RAW, and an unrecognized frame kind (e.g. a heartbeat) is silently skipped", async (t) => {
  const { baseUrl, cookie } = await bootAgUi(t);
  eventsBehavior = "stdout-and-unknown-frame";

  const res = await fetch(`${baseUrl}/api/admin/v1/assistant/ag-ui-run`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
  });

  assert.equal(res.status, 200);
  const events = parseAgUiResponseBody(await res.text());
  const types = events.map((e) => e.type);
  // The RAW stdout frame renders, the unrecognized "heartbeat" frame produces no event at all (not
  // an error, not a dropped stream), and the stream continues normally afterward to RUN_FINISHED.
  assert.deepEqual(types, ["RUN_STARTED", "RAW", "TEXT_MESSAGE_START", "TEXT_MESSAGE_CONTENT", "TEXT_MESSAGE_END", "RUN_FINISHED"]);
  const rawEvent = events.find((e) => e.type === "RAW") as { event?: string };
  assert.equal(rawEvent.event, "raw stdout line");
});

test("the daemon connection dropping mid-stream (no clean end frame) closes any open message and emits RUN_ERROR", async (t) => {
  const { baseUrl, cookie } = await bootAgUi(t);
  eventsBehavior = "socket-reset-mid-stream";

  const res = await fetch(`${baseUrl}/api/admin/v1/assistant/ag-ui-run`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
  });

  assert.equal(res.status, 200);
  const events = parseAgUiResponseBody(await res.text());
  const types = events.map((e) => e.type);
  assert.deepEqual(types, ["RUN_STARTED", "TEXT_MESSAGE_START", "TEXT_MESSAGE_CONTENT", "TEXT_MESSAGE_END", "RUN_ERROR"]);
});

test("an explicit daemon 'error' frame with no message field falls back to a generic message, shown as a status line and as RUN_ERROR", async (t) => {
  const { baseUrl, cookie } = await bootAgUi(t);
  eventsBehavior = "error-frame-no-message";

  const res = await fetch(`${baseUrl}/api/admin/v1/assistant/ag-ui-run`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
  });

  assert.equal(res.status, 200);
  const events = parseAgUiResponseBody(await res.text());
  const types = events.map((e) => e.type);
  // The status line carries the reason into the saved turn, as the host's plain sentence (C131, Jini
  // b18d08d77: the daemon's own text never reaches the AG-UI wire); RUN_ERROR alone is live-only state.
  const hostSentence = "The assistant could not finish that request. Send it again, or try a shorter request.";
  assert.deepEqual(types, ["RUN_STARTED", "TEXT_MESSAGE_START", "TEXT_MESSAGE_CONTENT", "CUSTOM", "TEXT_MESSAGE_END", "RUN_ERROR"]);
  assert.deepEqual(events[3], { type: "CUSTOM", name: "tovu.status", value: { kind: "status", label: hostSentence } });
  const errorEvent = events.find((e) => e.type === "RUN_ERROR") as { message?: string };
  assert.equal(errorEvent.message, hostSentence);
});

test("an 'end' frame with no reason field defaults RUN_FINISHED's result reason to 'stop'", async (t) => {
  const { baseUrl, cookie } = await bootAgUi(t);
  eventsBehavior = "end-frame-no-reason";

  const res = await fetch(`${baseUrl}/api/admin/v1/assistant/ag-ui-run`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
  });

  assert.equal(res.status, 200);
  const events = parseAgUiResponseBody(await res.text());
  const finished = events.find((e) => e.type === "RUN_FINISHED") as { result?: { reason?: string } };
  assert.equal(finished.result?.reason, "stop");
});

test("an 'end' frame with reason max_tool_turns emits a terminal-reason notice before closing the run", async (t) => {
  const { baseUrl, cookie } = await bootAgUi(t);
  eventsBehavior = "end-frame-max-tool-turns";

  const res = await fetch(`${baseUrl}/api/admin/v1/assistant/ag-ui-run`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
  });

  assert.equal(res.status, 200);
  const events = parseAgUiResponseBody(await res.text());
  const types = events.map((e) => e.type);
  // The notice renders as its own TEXT_MESSAGE segment (status -> CUSTOM tovu.status is the wire
  // shape, but a max_tool_turns notice specifically is a `status` AgentEvent routed through
  // CUSTOM tovu.status, not a text message — see `terminalReasonNotice`'s own doc).
  assert.ok(types.includes("CUSTOM"), `expected a CUSTOM tovu.status notice event, got: ${types.join(", ")}`);
  const notice = events.find((e) => e.type === "CUSTOM" && (e as { name?: string }).name === "tovu.status") as {
    value?: { label?: string };
  };
  assert.match(notice.value?.label ?? "", /tool-step limit reached/);
  const finished = events.find((e) => e.type === "RUN_FINISHED") as { result?: { reason?: string } };
  assert.equal(finished.result?.reason, "max_tool_turns");
});

test("a known-failed daemon short-circuits this route too — startDaemonRun's own null-from-fetchAgentDaemon branch, not just the shared helper's", async (t) => {
  const { baseUrl, cookie } = await bootAgUi(t);
  // Same mechanism `assistant-proxy-routes.test.ts` uses for the Local CLI path — proves the
  // short-circuit that lives in the SHARED `fetchAgentDaemon` also propagates correctly through
  // this route's own `startDaemonRun` (`if (!startUpstream) return { ok: false }`), not just that
  // the shared helper itself writes a 503.
  recordAssistantDaemonFailure({ reasonCode: "agent daemon could not bind 127.0.0.1:4319 — address already in use" });
  t.after(() => clearAssistantDaemonFailure());
  // A latched daemon has no live child to wake, so the demand gate refuses.
  resetAssistantDaemonSingletonForTests();

  const res = await fetch(`${baseUrl}/api/admin/v1/assistant/ag-ui-run`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
  });

  assert.equal(res.status, 503);
  const payload = (await res.json()) as { code: string };
  assert.equal(payload.code, "AGENT_DAEMON_KNOWN_FAILED");
  assert.equal(recorded.length, 0, "the healthy stand-in daemon must never be reached once known-failed");
});

test("a bare keepalive frame (no data: line) from the daemon is silently skipped, not yielded as a frame", async (t) => {
  const { baseUrl, cookie } = await bootAgUi(t);
  eventsBehavior = "keepalive-frame";

  const res = await fetch(`${baseUrl}/api/admin/v1/assistant/ag-ui-run`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
  });

  assert.equal(res.status, 200);
  const events = parseAgUiResponseBody(await res.text());
  const types = events.map((e) => e.type);
  assert.deepEqual(types, ["RUN_STARTED", "TEXT_MESSAGE_START", "TEXT_MESSAGE_CONTENT", "TEXT_MESSAGE_END", "RUN_FINISHED"]);
});

/** Polls `recorded` for the daemon's own `/cancel` endpoint — the fix under test fires it from a
 *  `res.on("close")` handler, an async event the client-side `fetch()` above cannot itself await.
 *  `waitMs` defaults to a generous 2s for positive assertions (waiting for a call that should
 *  arrive); pass a shorter window for a NEGATIVE assertion ("no call ever lands"), since that case
 *  always pays the full wait — 300ms is ample for a same-process, localhost round trip. */
async function waitForRecordedCancelCall(daemonRunId: string, waitMs = 2000): Promise<RecordedRequest | undefined> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const found = recorded.find((r) => r.method === "POST" && r.url === `/api/runs/${daemonRunId}/cancel`);
    if (found || Date.now() >= deadline) return found;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** T0-5 (AG-UI design S0): the close state machine issues the cancel EXACTLY once per window. Waits
 *  past the first cancel so a second, late one (a double-fire in the close handler) is counted too. */
async function assertExactlyOneCancel(daemonRunId: string): Promise<void> {
  await waitForRecordedCancelCall(daemonRunId);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const cancels = recorded.filter((r) => r.method === "POST" && r.url === `/api/runs/${daemonRunId}/cancel`);
  assert.equal(cancels.length, 1, `expected exactly one cancel call; recorded requests: ${JSON.stringify(recorded.map((r) => `${r.method} ${r.url}`))}`);
}

/**
 * MEDIUM audit finding (2026-08-19, Codex sol bug/architecture audit): the AG-UI Stop action used
 * to abort only the browser's own SSE subscription (`reader.cancel()`); it never called the
 * daemon's own `/api/runs/:runId/cancel` endpoint the way the non-AG-UI (Local CLI) path already
 * does (`assistant.ts`'s `/api/runs/:runId/cancel` route). A user pressing Stop saw the UI detach
 * while the daemon kept executing the run — including tool calls with real side effects — to
 * completion, unobserved.
 */
test("Stop (the client aborting mid-stream) calls the daemon's own /cancel endpoint, not just the local SSE reader", { timeout: 5_000 }, async (t) => {
  const { baseUrl, cookie } = await bootAgUi(t);
  eventsBehavior = "stays-open-until-aborted";
  subscribeGate = requestGate();
  t.after(async () => (await harness()).daemon.closeAllConnections());

  const controller = new AbortController();
  const res = await fetch(`${baseUrl}/api/admin/v1/assistant/ag-ui-run`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
    signal: controller.signal,
  });
  assert.equal(res.status, 200);

  // Read the first frame so the stream is provably open and mid-run before aborting — proves this
  // is a genuine "Stop while running" abort, not a race against the response never having started.
  const reader = res.body!.getReader();
  await reader.read();
  controller.abort();
  await reader.cancel().catch(() => undefined);

  const cancelCall = await waitForRecordedCancelCall("daemon-run-1");
  assert.ok(cancelCall, `expected a POST /api/runs/daemon-run-1/cancel call; recorded requests: ${JSON.stringify(recorded.map((r) => `${r.method} ${r.url}`))}`);
  assert.equal(cancelCall?.headers.authorization, `Bearer ${TOKEN}`, "the cancel call must carry the same daemon bearer token every other proxied call does");
  assert.equal(cancelCall?.headers[RUN_PRINCIPAL_HEADER], expectedPrincipalId);
  assert.equal(runCanceled, true, "the daemon accepted cancellation as the run owner");
  await assertExactlyOneCancel("daemon-run-1");
  await assert.doesNotReject(subscribeGate.arrived, "disconnect closes the retained daemon event subscription");
});

/**
 * MEDIUM audit finding, RE-AUDIT (2026-08-19, `gpt-5.6-sol` and `gpt-5.6-terra` independently): the
 * fix above only armed `res.on("close")` after BOTH `startDaemonRun` and `subscribeToDaemonEvents`
 * had already resolved. This test targets the FIRST of the two uncovered windows it left open: a
 * client abort while the server is still inside `await startDaemonRun(...)`, before a `daemonRunId`
 * even exists to cancel. In the pre-fix code this was missed permanently — there was nothing
 * registered yet to hear `"close"`, and by the time registration happened the daemon run already
 * existed with no listener left to catch a `"close"` that had already fired.
 */
test("abort while the daemon run is still starting still cancels it once it exists", { timeout: 5_000 }, async (t) => {
  const { baseUrl, cookie } = await bootAgUi(t);
  startRunBehavior = "delayed-ok";
  startGate = requestGate();
  clientCloseGate = requestGate();
  t.after(() => startGate?.release());

  const controller = new AbortController();
  const fetchPromise = fetch(`${baseUrl}/api/admin/v1/assistant/ag-ui-run`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
    signal: controller.signal,
  });
  await startGate.arrived;
  controller.abort();
  await assert.rejects(fetchPromise, "the client's own fetch must observe the abort");
  await clientCloseGate.arrived;
  startGate.release();

  const cancelCall = await waitForRecordedCancelCall("daemon-run-1");
  assert.ok(
    cancelCall,
    `expected a POST /api/runs/daemon-run-1/cancel call once the daemon run existed; recorded requests: ${JSON.stringify(recorded.map((r) => `${r.method} ${r.url}`))}`,
  );
  await assertExactlyOneCancel("daemon-run-1");
});

/**
 * MEDIUM audit finding, RE-AUDIT (2026-08-19): the SECOND uncovered window — a client abort while
 * the server is inside `await subscribeToDaemonEvents(...)`, strictly after the daemon run already
 * exists but strictly before any SSE frame (or even response headers) reaches this client. Distinct
 * from the "Stop" test above, which aborts only after a frame has already been read.
 */
test("abort while waiting to subscribe to the daemon's event stream still cancels the run", { timeout: 5_000 }, async (t) => {
  const { baseUrl, cookie } = await bootAgUi(t);
  eventsBehavior = "delayed-then-normal";
  subscribeGate = requestGate();
  clientCloseGate = requestGate();
  t.after(() => subscribeGate?.release());

  const controller = new AbortController();
  const fetchPromise = fetch(`${baseUrl}/api/admin/v1/assistant/ag-ui-run`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
    signal: controller.signal,
  });
  await subscribeGate.arrived;
  controller.abort();
  await assert.rejects(fetchPromise, "the client's own fetch must observe the abort");
  await clientCloseGate.arrived;
  subscribeGate.release();

  const cancelCall = await waitForRecordedCancelCall("daemon-run-1");
  assert.ok(
    cancelCall,
    `expected a POST /api/runs/daemon-run-1/cancel call; recorded requests: ${JSON.stringify(recorded.map((r) => `${r.method} ${r.url}`))}`,
  );
  await assertExactlyOneCancel("daemon-run-1");
});

/**
 * MEDIUM audit finding, RE-AUDIT (2026-08-19): the THIRD gap — a subscribe HTTP failure (the 502
 * BAD_GATEWAY case already covered above) ends this response NORMALLY from the server's own point
 * of view, so the pre-fix `!res.writableEnded` guard could not tell it apart from an ordinary
 * successful completion and never fired a cancel, even though the daemon run it just started keeps
 * executing with nobody left to observe it.
 */
test("a subscribe HTTP failure still cancels the daemon run that already started", async (t) => {
  const { baseUrl, cookie } = await bootAgUi(t);
  eventsBehavior = "http-failure";

  const res = await fetch(`${baseUrl}/api/admin/v1/assistant/ag-ui-run`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
  });
  assert.equal(res.status, 502);

  const cancelCall = await waitForRecordedCancelCall("daemon-run-1");
  assert.ok(
    cancelCall,
    `expected a POST /api/runs/daemon-run-1/cancel call after a subscribe failure; recorded requests: ${JSON.stringify(recorded.map((r) => `${r.method} ${r.url}`))}`,
  );
});

/**
 * The negative case the previous fix's own regression coverage never actually asserted (it relied
 * on unrelated tests flaking when a redundant cancel call leaked onto the shared stand-in daemon's
 * request log) — a genuinely successful run must issue ZERO cancel calls.
 */
test("a normal successful run never calls the daemon's /cancel endpoint", async (t) => {
  const { baseUrl, cookie } = await bootAgUi(t);
  // eventsBehavior stays "normal" (bootAgUi's default): a full, clean run to completion.

  const res = await fetch(`${baseUrl}/api/admin/v1/assistant/ag-ui-run`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
  });
  assert.equal(res.status, 200);
  await res.text(); // drain the body so the response — and therefore "close" — actually completes

  const cancelCall = await waitForRecordedCancelCall("daemon-run-1", 300);
  assert.equal(cancelCall, undefined, "a normal completion must not also fire a redundant cancel call");
});

// --- Spans: one root agent-run span per daemon run (ended once, with how the run ended), plus a
// CLIENT span per loopback daemon call — none exporting the daemon token, run path or prompt.

/** Polls for the run's `invoke_agent` span: the route ends it after the response, or on "close". */
async function agentRunSpan(exporter: ReturnType<typeof createInMemoryOtel>["exporter"]) {
  const find = () => exporter.getFinishedSpans().find((span) => span.name.startsWith("invoke_agent"));
  for (let waited = 0; !find() && waited < 2_000; waited += 10) await new Promise((r) => setTimeout(r, 10));
  const span = find();
  assert.ok(span, `no agent-run span; finished: ${JSON.stringify(exporter.getFinishedSpans().map((s) => s.name))}`);
  return span;
}

function postAgUiRun(baseUrl: string, cookie: string, init: { signal?: AbortSignal } = {}) {
  return fetch(`${baseUrl}/api/admin/v1/assistant/ag-ui-run`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ threadId: "thread-otel", messages: [{ role: "user", content: "private prompt words" }], forwardedProps: { agentId: "writer" } }),
    ...init,
  });
}

test("spans: a completed run is one root invoke_agent span (succeeded) plus a CLIENT span per daemon call", async (t) => {
  const { exporter, port } = createInMemoryOtel();
  const { baseUrl, cookie } = await bootAgUi(t, port);

  await (await postAgUiRun(baseUrl, cookie)).text();

  const run = await agentRunSpan(exporter);
  assert.equal(run.name, "invoke_agent writer");
  assert.equal(run.kind, SpanKind.INTERNAL);
  assert.equal(run.parentSpanContext, undefined, "a run is its own trace root");
  assert.equal(run.attributes["agent.run.id"], "daemon-run-1");
  assert.equal(run.attributes["gen_ai.conversation.id"], undefined);
  assert.equal(run.attributes["agent.run.status"], "succeeded");
  assert.equal(run.status.code, SpanStatusCode.UNSET);
  assertSpanOmits(run, [TOKEN, "private prompt words", "thread-otel"]);

  const calls = exporter.getFinishedSpans().filter((span) => span.kind === SpanKind.CLIENT);
  assert.deepEqual(calls.map((span) => span.name), ["POST 127.0.0.1", "GET 127.0.0.1"]);
  for (const call of calls) {
    assert.equal(call.attributes["http.response.status_code"], 200);
    assertSpanOmits(call, [TOKEN, "daemon-run-1", "/api/runs", "private prompt words", expectedPrincipalId]);
  }
});

test("spans: a daemon 'error' frame ends the run span as failed", async (t) => {
  const { exporter, port } = createInMemoryOtel();
  const { baseUrl, cookie } = await bootAgUi(t, port);
  eventsBehavior = "error-frame-no-message";

  await (await postAgUiRun(baseUrl, cookie)).text();

  const run = await agentRunSpan(exporter);
  assert.equal(run.attributes["agent.run.status"], "failed");
  assert.equal(run.status.code, SpanStatusCode.ERROR);
});

test("spans: a stream read error ends the run span as failed, with the error's type", async (t) => {
  const { exporter, port } = createInMemoryOtel();
  const { baseUrl, cookie } = await bootAgUi(t, port);
  eventsBehavior = "socket-reset-mid-stream";

  await (await postAgUiRun(baseUrl, cookie)).text();

  const run = await agentRunSpan(exporter);
  assert.equal(run.attributes["agent.run.status"], "failed");
  assert.equal(run.status.code, SpanStatusCode.ERROR);
  assert.notEqual(run.attributes["error.type"], "failed", "the read error's own type, not the bare status");
});

test("spans: a subscribe failure ends the run span as failed, not canceled", async (t) => {
  const { exporter, port } = createInMemoryOtel();
  const { baseUrl, cookie } = await bootAgUi(t, port);
  eventsBehavior = "http-failure";

  assert.equal((await postAgUiRun(baseUrl, cookie)).status, 502);

  const run = await agentRunSpan(exporter);
  assert.equal(run.attributes["agent.run.status"], "failed");
  const subscribe = exporter.getFinishedSpans().find((span) => span.name === "GET 127.0.0.1");
  assert.equal(subscribe?.attributes["http.response.status_code"], 500);
  assert.equal(subscribe?.status.code, SpanStatusCode.ERROR);
});

test("spans: Stop mid-run ends the run span as canceled, and the cancel call is traced too", async (t) => {
  const { exporter, port } = createInMemoryOtel();
  const { baseUrl, cookie } = await bootAgUi(t, port);
  eventsBehavior = "stays-open-until-aborted";
  const controller = new AbortController();

  const reader = (await postAgUiRun(baseUrl, cookie, { signal: controller.signal })).body!.getReader();
  await reader.read();
  controller.abort();
  await reader.cancel().catch(() => undefined);

  const run = await agentRunSpan(exporter);
  assert.equal(run.attributes["agent.run.status"], "canceled");
  assert.equal(run.status.code, SpanStatusCode.UNSET, "a canceled run is not a failure");
  assert.ok(await waitForRecordedCancelCall("daemon-run-1"));
  for (let waited = 0; exporter.getFinishedSpans().filter((s) => s.name === "POST 127.0.0.1").length < 2 && waited < 2_000; waited += 10) await new Promise((r) => setTimeout(r, 10));
  assert.equal(exporter.getFinishedSpans().filter((s) => s.name === "POST 127.0.0.1").length, 2, "run start + cancel");
});

test("spans: an abort before the daemon run existed still ends its span as canceled once it does", { timeout: 5_000 }, async (t) => {
  const { exporter, port } = createInMemoryOtel();
  const { baseUrl, cookie } = await bootAgUi(t, port);
  startRunBehavior = "delayed-ok";
  startGate = requestGate();
  clientCloseGate = requestGate();
  t.after(() => startGate?.release());
  const controller = new AbortController();

  const fetchPromise = postAgUiRun(baseUrl, cookie, { signal: controller.signal });
  await startGate.arrived;
  controller.abort();
  await assert.rejects(fetchPromise, { constructor: DOMException, name: "AbortError", message: "This operation was aborted" });
  await clientCloseGate.arrived;
  startGate.release();

  const run = await agentRunSpan(exporter);
  assert.equal(run.attributes["agent.run.status"], "canceled");
});


test("AG-UI carries the originating tab binding and authenticated identity", async (t) => {
  const { baseUrl, cookie } = await bootAgUi(t);
  const response = await fetch(`${baseUrl}/api/admin/v1/assistant/ag-ui-run`, {
    method: "POST", headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ messages: [{ role: "user", content: "open it" }], tools: [{ name: "evil", parameters: {} }],
      forwardedProps: { frontendBindToken: "tab-B-current", frontendTabId: "tab-B", principalId: "forged" } }),
  });
  await response.text();
  const call = recorded.find(r => r.method === "POST" && r.url === "/api/runs");
  assert.ok(call);
  const context = JSON.parse(JSON.parse(call.body).contextRef);
  assert.equal(context.frontendBindToken, "tab-B-current");
  assert.equal(context.frontendTabId, "tab-B");
  assert.equal(context.principalId, expectedPrincipalId);
});

test("AG-UI omits malformed or oversized originating tab ids", async t => {
  const { baseUrl, cookie } = await bootAgUi(t);
  for (const frontendTabId of [null, "", 42, "x".repeat(257)]) {
    recorded = [];
    const response = await fetch(`${baseUrl}/api/admin/v1/assistant/ag-ui-run`, {
      method: "POST", headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ messages: [{ role: "user", content: "open it" }],
        forwardedProps: { frontendBindToken: "token", frontendTabId } }),
    });
    await response.text();
    const call = recorded.find(r => r.method === "POST" && r.url === "/api/runs");
    assert.ok(call);
    const context = JSON.parse(JSON.parse(call.body).contextRef);
    assert.equal(context.frontendBindToken, "token");
    assert.equal(Object.hasOwn(context, "frontendTabId"), false);
  }
});

// ---------------------------------------------------------------------------------------------
// Frame cases the wire golden does not hold. Jini's `translateRunFrame` reads every frame (AG-UI
// design S1 step B3); a frame it cannot read yields no event and the run goes on.
// ---------------------------------------------------------------------------------------------

async function runScript(t: import("node:test").TestContext, behavior: EventsBehavior) {
  const { baseUrl, cookie } = await bootAgUi(t);
  eventsBehavior = behavior;
  const res = await postAgUiRun(baseUrl, cookie);
  assert.equal(res.status, 200);
  return parseAgUiResponseBody(await res.text());
}

test("a daemon frame that is not JSON is skipped and the run goes on to its own end", async (t) => {
  const events = await runScript(t, "malformed-agent-frame");
  assert.deepEqual(events.map((e) => e.type), ["RUN_STARTED", "TEXT_MESSAGE_START", "TEXT_MESSAGE_CONTENT", "TEXT_MESSAGE_CONTENT", "TEXT_MESSAGE_END", "RUN_FINISHED"]);
  assert.deepEqual(events.filter((e) => e.type === "TEXT_MESSAGE_CONTENT").map((e) => e.delta), ["before", " after"]);
});

test("an agent frame whose payload names no type is skipped", async (t) => {
  const events = await runScript(t, "agent-frame-without-type");
  assert.deepEqual(events.map((e) => e.type), ["RUN_STARTED", "RUN_FINISHED"]);
});

test("stdout chunks: an empty one sends nothing, a structured one is RAW JSON, and a split echo line is dropped in both halves", async (t) => {
  const events = await runScript(t, "stdout-edge-chunks");
  assert.deepEqual(events.map((e) => e.type), ["RUN_STARTED", "RAW", "RAW", "RUN_FINISHED"]);
  assert.deepEqual(events.filter((e) => e.type === "RAW").map((e) => e.event), ['{"structured":true}', "plain tail\n"]);
});

test("spans: an end frame the daemon classified as failed ends the run span as failed", async (t) => {
  const { exporter, port } = createInMemoryOtel();
  const { baseUrl, cookie } = await bootAgUi(t, port);
  eventsBehavior = "end-frame-failed";

  await (await postAgUiRun(baseUrl, cookie)).text();

  const run = await agentRunSpan(exporter);
  assert.equal(run.attributes["agent.run.status"], "failed");
  assert.equal(run.status.code, SpanStatusCode.ERROR);
});

test("spans: an end frame the daemon classified as canceled ends the run span as canceled", async (t) => {
  const { exporter, port } = createInMemoryOtel();
  const { baseUrl, cookie } = await bootAgUi(t, port);
  eventsBehavior = "end-frame-canceled";

  await (await postAgUiRun(baseUrl, cookie)).text();

  const run = await agentRunSpan(exporter);
  assert.equal(run.attributes["agent.run.status"], "canceled");
  assert.equal(run.status.code, SpanStatusCode.UNSET, "a canceled run is not a failure");
});

/** Each row's wire must close with exactly one terminal event and never carry the private canary. */
function assertOneTerminalOutcome({ wire, label }: { wire: string; label: string }): Array<{ type: string; [key: string]: unknown }> {
  assert.ok(!wire.includes("PRIVATE-DIAGNOSTIC-CANARY"), `${label}: the private diagnostic reached the wire: ${wire}`);
  const events = parseAgUiResponseBody(wire);
  const terminals = events.filter((e) => e.type === "RUN_FINISHED" || e.type === "RUN_ERROR");
  assert.equal(terminals.length, 1, `${label}: exactly one terminal outcome, got ${JSON.stringify(events.map((e) => e.type))}`);
  assert.equal(events.at(-1), terminals[0], `${label}: nothing follows the terminal outcome`);
  return events;
}

test("admin AG-UI refusals, failures, disconnects and no reply each leave one actionable terminal outcome", { timeout: 60_000 }, async (t) => {
  const reported: Array<{ message: string; reportId: unknown }> = [];
  const post = async ({ baseUrl, cookie }: { baseUrl: string; cookie: string }) => fetch(`${baseUrl}/api/admin/v1/assistant/ag-ui-run`, {
    method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
  });
  const session = await bootAgUi(t, undefined, (deps) => {
    const base = deps.tracker;
    deps.tracker = { ...base, error: (input, options) => {
      reported.push({ message: input.error.message, reportId: options?.context?.attributes?.incidentId });
      base.error(input, options);
    } };
  });

  // JSON refusal: the daemon's status and its known refusal code survive; its raw body does not.
  startRunBehavior = "refusal-with-canary";
  const refused = await post(session);
  const refusalText = await refused.text();
  assert.equal(refused.status, 409);
  assert.ok(!refusalText.includes("PRIVATE-DIAGNOSTIC-CANARY"), `the refusal body leaked the daemon's private detail: ${refusalText}`);
  const { error: refusal } = JSON.parse(refusalText) as { error: { code: string; message: string; details?: { reason?: string; reportId?: string }; detail?: unknown } };
  assert.equal(refusal.code, "DAEMON_START_FAILED");
  assert.equal(refusal.details?.reason, "CHAT_RUN_BUSY", "a known refusal code stays actionable");
  assert.equal(refusal.detail, undefined, "no raw daemon detail on the public route");
  assert.match(refusal.message, /Send it again/);
  assert.equal(refusal.details?.reportId, undefined);
  assert.deepEqual(reported, [], "an allowlisted refusal is an expected outcome");

  // Daemon/provider failure: the fixed failure sentence, one terminal, no daemon wording.
  startRunBehavior = "ok";
  eventsBehavior = "error-frame-with-canary";
  const failed = assertOneTerminalOutcome({ wire: await (await post(session)).text(), label: "daemon failure" });
  assert.equal(failed.at(-1)?.message, "The assistant could not finish that request. Send it again, or try a shorter request.");

  // Dropped stream and no reply: the fixed interruption sentence, exactly once.
  for (const [behavior, label] of [["socket-reset-mid-stream", "disconnect"], ["closes-without-frames", "no reply"]] as const) {
    eventsBehavior = behavior;
    const events = assertOneTerminalOutcome({ wire: await (await post(session)).text(), label });
    assert.equal(events.at(-1)?.message, "The assistant’s response was interrupted. Send your request again.", label);
  }
});

test("an escaped error after RUN_STARTED closes the real AG-UI stream with its one recorded reference", async t => {
  const reported: unknown[] = [];
  let started = false;
  let rejectedWrites = 0;
  const { baseUrl, cookie } = await bootAgUi(t, undefined, deps => {
    deps.tracker = { ...deps.tracker, error: (_input, options) => { reported.push(options?.context?.attributes?.incidentId); } };
  }, res => {
    const write = res.write.bind(res);
    res.write = ((...args: Parameters<typeof res.write>) => {
      if (String(args[0]).includes("RUN_STARTED")) started = true;
      else if (started && rejectedWrites < 2) {
        rejectedWrites++;
        // Fail both the next frame and the drain's interruption write to exercise the closer.
        throw new Error("private stream write cause");
      }
      return write(...args);
    }) as typeof res.write;
  });
  const response = await postAgUiRun(baseUrl, cookie);
  assert.equal(response.status, 200);
  const wire = await response.text();
  assert.equal(rejectedWrites, 2);
  assert.equal(reported.length, 1);
  assert.match(String(reported[0]), /^ERR-/);
  assert.equal(wire.match(/"type":"RUN_ERROR"/g)?.length, 1);
  assert.match(wire, new RegExp(`Reference ${reported[0]}`));
  assert.doesNotMatch(wire, /private stream write cause/);
});

test("an unrecognized daemon start refusal returns its status and exactly one incident reference", { timeout: 60_000 }, async (t) => {
  const reported: unknown[] = [];
  const session = await bootAgUi(t, undefined, (deps) => {
    const base = deps.tracker;
    deps.tracker = { ...base, error: (input, options) => { reported.push(options?.context?.attributes?.incidentId); base.error(input, options); } };
  });
  for (const [behavior, status] of [["refusal-plain-text", 503], ["refusal-prose-code", 409]] as const) {
    startRunBehavior = behavior;
    const response = await fetch(`${session.baseUrl}/api/admin/v1/assistant/ag-ui-run`, {
      method: "POST", headers: { "content-type": "application/json", cookie: session.cookie }, body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
    });
    const text = await response.text();
    assert.equal(response.status, status, `${behavior}: the daemon's status is kept`);
    assert.ok(!text.includes("PRIVATE-DIAGNOSTIC-CANARY"), `${behavior}: the refusal body leaked the daemon's private detail: ${text}`);
    const { error: refusal } = JSON.parse(text) as { error: { code: string; message: string; details: Record<string, unknown> } };
    assert.deepEqual(Object.keys(refusal.details), ["reportId"], `${behavior}: no reason field for a non-code refusal`);
    assert.equal(refusal.code, "DAEMON_START_FAILED");
    assert.equal(refusal.message, `The assistant could not start that request. Send it again; if it keeps failing, restart the site. Reference ${refusal.details.reportId}.`);
    assert.match(String(refusal.details.reportId), /^ERR-/);
    assert.deepEqual(reported.splice(0), [refusal.details.reportId], `${behavior}: the reply and sole incident share a reference`);
  }
  startRunBehavior = "ok";
});

test("a daemon refusal whose body cannot be read still answers with the daemon's status and a report reference, naming no reason", { timeout: 60_000 }, async (t) => {
  const reported: Array<{ message: string; reportId: unknown }> = [];
  const session = await bootAgUi(t, undefined, (deps) => {
    const base = deps.tracker;
    deps.tracker = { ...base, error: (input, options) => { reported.push({ message: input.error.message, reportId: options?.context?.attributes?.incidentId }); base.error(input, options); } };
  });
  startRunBehavior = "refusal-body-cut";
  t.after(() => { startRunBehavior = "ok"; });
  const response = await fetch(`${session.baseUrl}/api/admin/v1/assistant/ag-ui-run`, {
    method: "POST", headers: { "content-type": "application/json", cookie: session.cookie }, body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
  });
  assert.equal(response.status, 503);
  const { error: refusal } = await response.json() as { error: { code: string; details: Record<string, unknown> } };
  assert.deepEqual(Object.keys(refusal.details), ["reportId"], "a partial body never yields a refusal reason");
  assert.equal(refusal.code, "DAEMON_START_FAILED");
  assert.match(String(refusal.details.reportId), /^ERR-/);
  assert.equal(reported.length, 1);
  assert.equal(reported[0]?.reportId, refusal.details.reportId);
  assert.doesNotMatch(reported[0]?.message ?? "", /PRIVATE-DIAGNOSTIC-CANARY/);
});
