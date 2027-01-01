import { createRouteIncidentReporter } from "./helpers/route-incident-reporter.js";
import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, request, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { SpanKind } from "@opentelemetry/api";
import express from "express";

import { A2UI_ACTIONS_PATH, AGENT_DAEMON_TOKEN_ENV_VAR, MCP_UI_TOOL_CALLS_PATH, RUN_PRINCIPAL_HEADER } from "../../assistant/index.js";
import { clearAssistantDaemonFailure, recordAssistantDaemonFailure, isAssistantDaemonKnownFailed } from "../runtime/lifecycle/readiness-state.js";
import type { RouteDeps } from "../routes/types.js";
import type { ObservabilityPort } from "@jini-ai/core/contracts/observability";
import { assertSpanOmits, createInMemoryOtel } from "../../platform/observability/__tests__/fixtures/in-memory-otel.js";
import { startTestServer, loginAsOwner } from "./helpers/http-test-server.js";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";


/**
 * @file Route-level tests for `server/runtime/composition/modules/assistant.ts`, the session-gated reverse proxy in
 * front of the standalone agent daemon. A stand-in daemon records exactly what arrives on the
 * wire, so these are end-to-end assertions about the proxy hop, not assertions about its internals.
 *
 * Covers three fixes:
 * 1. every forwarded request carries `Authorization: Bearer <TOVU_AGENT_DAEMON_TOKEN>` — the
 *    credential the real daemon's `requireAgentDaemonToken` gate demands. The token is read per
 *    request, never at module scope, because module evaluation happens before `src/index.ts`'s
 *    `main()` mints it.
 * 2. `Last-Event-ID` is forwarded. The daemon's SSE route (`@jini-ai/http-kit`'s
 *    `requestedAfterCursor`) resumes from that header; dropping it made a browser tab's automatic
 *    `EventSource` reconnect replay the whole run and duplicate every chat message.
 * 3. `GET /api/runs` (list runs) is proxied at all — `runRoutes` lists it on the daemon,
 *    but Tovu's proxy never forwarded it, so it 404'd at Tovu's own router.
 * 4. every forwarded request names the session-verified principal in `RUN_PRINCIPAL_HEADER`, and
 *    names it from `res.locals` rather than from anything inbound. That header is the only thing
 *    telling the daemon which admin a request speaks for; the daemon's own ownership enforcement
 *    (`assistant/run-ownership.ts`) is worth nothing if the proxy forgets it or forwards a
 *    browser-supplied one.
 * 5. the degraded-boot defect fix: once `readiness-state.ts`'s `recordAssistantDaemonFailure` has
 *    latched (which `index.ts`'s `spawnAgentDaemon()` does when its own child crashes), every
 *    proxied route must short-circuit to an immediate 503 WITHOUT ever calling `fetch` — proven by
 *    asserting the stand-in daemon recorded zero requests, not merely by the response code, because
 *    a wrong-but-plausible fix could still 503 while leaking the request to the (stand-in, healthy)
 *    daemon first.
 *
 * `assistant.ts` resolves the daemon origin via `getAgentDaemonUrl()` (`runtime/lifecycle/
 * agent-daemon-port.ts`), which re-checks `JINI_AGENT_DAEMON_URL` live on every call rather than
 * caching it at module scope — but this harness still only ever sets the env var once, so the
 * stand-in daemon is started and the module imported exactly once per test process — see
 * {@link harness}.
 */

const TOKEN = "f".repeat(64);

interface RecordedRequest {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

let recorded: RecordedRequest[] = [];
let demandOverride: (() => Promise<void>) | undefined;
/** When set, the stand-in refuses `GET /api/active` with this status and a plain-text (non-JSON) body. */
let activeRefusal: number | undefined;
/** Resolves when the stand-in's abandoned SSE response is torn down by the proxy (see its branch below). */
let abandonedStreamClosed: Promise<void> = Promise.resolve();
/** Same, for a stream whose headers the stand-in sends only after the browser has already left. */
let lateStreamClosed: Promise<void> = Promise.resolve();

/** The stand-in agent daemon: records every inbound request, then answers in the shape the real route would. */
async function startStandInDaemon(): Promise<{ origin: string; server: Server }> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      recorded.push({
        method: req.method ?? "",
        url: req.url ?? "",
        headers: req.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      });

      // A distinct run id, checked BEFORE the generic `/events` branch below (whose URL it would
      // also match): two SSE chunks written with a real delay between them, for the "is this
      // actually streamed, not buffered" test — see that test's own doc for why the generic
      // `/events` stand-in above can't answer this question (it flushes its whole body in one
      // `res.end()` call, so it can't distinguish incremental relay from full buffering).
      if ((req.url ?? "").includes("/runs/run-stream/events")) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(`id: chunk-1\ndata: {"kind":"first"}\n\n`);
        setTimeout(() => {
          res.write(`id: chunk-2\ndata: {"kind":"second"}\n\n`);
          res.end();
        }, 200);
        return;
      }
      // An SSE stream that writes one event and then never ends on its own: only the proxy cancelling
      // its upstream read can close it, so its `close` proves a browser disconnect reached the daemon.
      if ((req.url ?? "").includes("/runs/run-abandoned/events")) {
        abandonedStreamClosed = new Promise<void>((resolve) => res.on("close", () => resolve()));
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(`id: chunk-1\ndata: {"kind":"first"}\n\n`);
        return;
      }
      if ((req.url ?? "").includes("/runs/run-late/events")) {
        lateStreamClosed = new Promise<void>((resolve) => res.on("close", () => resolve()));
        setTimeout(() => {
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.write(`id: chunk-1\ndata: {"kind":"first"}\n\n`);
        }, 200);
        return;
      }
      if ((req.url ?? "") === "/api/runs/run-empty") {
        res.writeHead(204);
        res.end();
        return;
      }
      if ((req.url ?? "") === "/api/active" && activeRefusal !== undefined) {
        res.writeHead(activeRefusal, { "content-type": "text/plain" });
        res.end("intake parked");
        return;
      }
      if ((req.url ?? "").startsWith("/api/frontend-sessions/stream")) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end('data: {"type":"attached","sessionId":"session-1","bindToken":"bind-1"}\n\n');
        return;
      }
      if ((req.url ?? "") === "/api/frontend-sessions/session-1/responses") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end('{"settled":true}');
        return;
      }
      if ((req.url ?? "") === "/api/runs/live-input/messages") {
        res.writeHead(202, { "content-type": "application/json" });
        res.end(JSON.stringify({ delivery: "delivered", id: "accepted-publish" }));
        return;
      }
      // Stand-in for the daemon's `POST /api/runs/:runId/messages` refusing a mid-run message: the
      // 409 and its `details.delivery` must reach the browser intact, since the chat pane decides
      // from them whether to deliver live or queue the text after the current run.
      if ((req.url ?? "") === "/api/runs/run-1/messages") {
        res.writeHead(409, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { code: "CONFLICT", message: "not delivered", details: { delivery: "unsupported" } } }));
        return;
      }
      if ((req.url ?? "").includes("/events")) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(`id: cursor-7\ndata: {"kind":"end"}\n\n`);
        return;
      }
      // Stand-in for `@jini-ai/http-kit`'s real tool-catalog routes (`toolCatalogRoutes`,
      // mounted daemon-side by `agent-daemon-server.ts`) — answers the same two shapes the real
      // route does, so the proxy tests below assert against realistic response bodies rather than
      // the generic `{runs: [...]}` fallback every other route in this stand-in happens to share.
      if ((req.url ?? "").startsWith("/api/tools/search")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            hits: [{ id: "content_post_search", description: "Finds posts and pages by relevance.", source: "content", score: 4.2 }],
          }),
        );
        return;
      }
      if ((req.url ?? "").startsWith("/api/tools/")) {
        const id = decodeURIComponent((req.url ?? "").slice("/api/tools/".length));
        if (id === "content_post_search") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              id: "content_post_search",
              description: "Finds posts and pages by relevance.",
              source: "content",
              inputSchema: { type: "object", required: ["query"], properties: { query: { type: "string" } } },
            }),
          );
        } else {
          res.writeHead(404, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { code: "NOT_FOUND", message: `unknown tool id '${id}'` } }));
        }
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ runs: [{ id: "run-1" }] }));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  return { origin: `http://127.0.0.1:${port}`, server };
}

/**
 * One-time process-wide setup: the stand-in daemon must be listening and `JINI_AGENT_DAEMON_URL`
 * must be set BEFORE `server/runtime/composition/modules/assistant.ts` is first evaluated, hence the dynamic imports
 * (`server/runtime/composition/app.ts` imports the assistant module statically, so it has to be deferred too).
 */
let harnessPromise: Promise<{ buildApp: (observability?: ObservabilityPort) => express.Express; daemon: Server }> | null = null;
function harness() {
  harnessPromise ??= (async () => {
    const { origin, server } = await startStandInDaemon();
    process.env.JINI_AGENT_DAEMON_URL = origin;
    process.env[AGENT_DAEMON_TOKEN_ENV_VAR] = TOKEN;

    const { createRouteDeps } = await import("../runtime/composition/app.js");
    const { createAssistantModule } = await import("../runtime/composition/modules/assistant.js");
    const { registerAuthRoutes } = await import("../inbound/admin-http/dev-auth.js");
    const { createSurfaceExchangeStore } = await import("@jini-ai/daemon/surface-exchanges");

    return {
      daemon: server,
      buildApp: (observability?: ObservabilityPort) => {
        const deps: RouteDeps = createRouteDeps();
        if (observability) deps.observability = observability;
        Object.assign(deps, { assistantDaemonDemand: {
          ensureReady: async () => {
            if (demandOverride) { await demandOverride(); return; }
            if (isAssistantDaemonKnownFailed()) throw new Error("controlled readiness failure");
          },
          isReady: () => true,
        } });
        const app = express();
        app.use(express.json());
        registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
        // A fresh, empty store: none of this file's requests carry an exchangeId, so the local-first
        // delivery branch never triggers and every request still reaches the stand-in daemon exactly
        // as before — see `modules/assistant.ts`'s own doc for why the real store must be shared with
        // `assistant-byok.ts` in production, which this proxy-only harness has no need to compose.
        createAssistantModule({ routeDeps: deps, byokSurfaceExchanges: createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }) }).registerRoutes?.({ app });
        return app;
      },
    };
  })();
  return harnessPromise;
}

async function bootProxy(t: import("node:test").TestContext, observability?: ObservabilityPort) {
  const { buildApp } = await harness();
  recorded = [];
  demandOverride = undefined;
  activeRefusal = undefined;
  const baseUrl = await startTestServer(buildApp(observability), t);
  const cookie = await loginAsOwner(baseUrl);
  return { baseUrl, cookie };
}

test.after(async () => {
  const built = await harnessPromise;
  if (built) await new Promise<void>((resolve) => built.daemon.close(() => resolve()));
});

const portConflictDetails = (errorId: string) => ({ failure: { errorId,
  message: "The assistant could not start because another program is using its connection.",
  action: "Close any other copy of Tovu. If the problem continues, report the error ID.",
  step: "Start the assistant", cause: "The error ID identifies the server report.",
} });

test("GET /api/runs is proxied to the daemon instead of 404ing at Tovu's own router", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);

  const res = await fetch(`${baseUrl}/api/runs`, { headers: { cookie } });

  assert.equal(res.status, 200, "the run-list route must reach the daemon, not fall through to a 404");
  assert.deepEqual(await res.json(), { runs: [{ id: "run-1" }] }, "the daemon's body must be relayed verbatim");
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].method, "GET");
  assert.equal(recorded[0].url, "/api/runs");
});

test("GET /api/runs preserves the ?contextRef= query the daemon's list route filters on", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);

  const res = await fetch(`${baseUrl}/api/runs?contextRef=chat-42`, { headers: { cookie } });

  assert.equal(res.status, 200);
  assert.equal(recorded[0].url, "/api/runs?contextRef=chat-42");
});

test("GET /api/runs is still session-gated — no cookie means 401 and the daemon is never called", async (t) => {
  const { baseUrl } = await bootProxy(t);

  const res = await fetch(`${baseUrl}/api/runs`);

  assert.equal(res.status, 401);
  assert.equal(((await res.json()) as { code: string }).code, "UNAUTHENTICATED");
  assert.equal(recorded.length, 0, "an unauthenticated caller must never reach the daemon");
});

test("Last-Event-ID is forwarded on the SSE run-events route, so a reconnect resumes instead of replaying", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);

  const res = await fetch(`${baseUrl}/api/runs/run-1/events`, {
    headers: { cookie, "last-event-id": "cursor-7" },
  });

  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/event-stream");
  assert.equal(recorded[0].headers["last-event-id"], "cursor-7", "the daemon reads exactly this header to resume a stream");
  assert.match(await res.text(), /cursor-7/, "the daemon's stream body must be relayed back to the browser");
});

test("Last-Event-ID is omitted (not sent empty) when the browser did not supply one — a first connect must not look like a resume", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);

  await fetch(`${baseUrl}/api/runs/run-1/events`, { headers: { cookie } });

  assert.equal(recorded[0].headers["last-event-id"], undefined);
});

/**
 * `forwardToAgentDaemon` was refactored to return the upstream `Response` instead of relaying it
 * internally — `proxyPassthrough` now calls `relayResponse` itself. That refactor is shared by
 * EVERY proxied route, including this one, which carries live chat over SSE — a regression here
 * would freeze or drop a user's chat mid-stream, not just show a stale model list. None of the
 * assertions above actually distinguish "streamed incrementally" from "buffered whole, then
 * flushed" — the stand-in daemon's normal `/events` branch answers its entire body in one
 * `res.end()` call, so every existing assertion (status, headers, final body content) would pass
 * identically either way. This test is the one that would fail if the refactor had accidentally
 * introduced buffering: the stand-in daemon writes two SSE chunks 200ms apart, and a genuinely
 * relayed response must deliver data to the client with a real gap in between, not all at once
 * when the connection finally closes.
 */
test("a streamed multi-chunk SSE response is relayed incrementally as it arrives, not buffered until the connection closes", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);

  const res = await fetch(`${baseUrl}/api/runs/run-stream/events`, { headers: { cookie } });
  assert.equal(res.status, 200);
  assert.ok(res.body, "expected a readable stream body");

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const start = Date.now();
  let combined = "";
  let firstChunkAt: number | null = null;
  let lastChunkAt = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const elapsed = Date.now() - start;
    if (firstChunkAt === null) firstChunkAt = elapsed;
    lastChunkAt = elapsed;
    combined += decoder.decode(value, { stream: true });
  }

  assert.match(combined, /chunk-1/);
  assert.match(combined, /chunk-2/);
  assert.ok(combined.indexOf("chunk-1") < combined.indexOf("chunk-2"), "chunk-1 must arrive before chunk-2 in the combined body");
  assert.ok(
    firstChunkAt !== null && firstChunkAt < 100,
    `expected the first chunk to reach the client quickly, not held back until the daemon closed the connection; got ${firstChunkAt}ms`,
  );
  assert.ok(
    lastChunkAt - (firstChunkAt ?? 0) >= 150,
    `expected a real gap between the first and last chunk arriving — a buffer-then-flush-once relay would deliver both together; got ${lastChunkAt - (firstChunkAt ?? 0)}ms`,
  );
});

/**
 * Regression test for `proxyMcpUiToolCall`'s fall-through branch (`server/runtime/composition/modules/assistant.ts`,
 * the route ending around line 403-409). `forwardToAgentDaemon` was refactored to return
 * `Response | null` instead of relaying internally, and this one call site was not migrated: it
 * fetched the daemon's answer and never wrote to `res`, hanging the browser until timeout so the
 * MCP-UI confirmation dialog never resolved. Fixed in `7b5ae83`. The bug shipped past a green
 * 33/33 suite because nothing drove this path — found by a manual call-site audit, not a test.
 *
 * The path: an `exchangeId` NOT present in `byokSurfaceExchanges` (this harness's store is always
 * fresh and empty — see {@link harness}), so local `deliver()` returns `unknown-or-closed` and
 * control falls through to the daemon. That is a legitimate case, not an error one: the exchange
 * may belong to a Local CLI run's daemon-side store, which this process cannot see (see
 * `assistant.ts:398-400`'s own comment). The daemon must still get to answer, and that answer must
 * still reach the client.
 *
 * The pre-fix failure mode is a HANG, not a mismatched assertion — an unbounded `fetch` here would
 * make a broken re-test of this file hang forever instead of failing. `AbortSignal.timeout` bounds
 * the client-side wait so a regression fails loudly instead of freezing the run.
 */
test("an MCP-UI tool call for an exchangeId the daemon owns falls through, and the daemon's answer reaches the client", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);

  const res = await fetch(`${baseUrl}${MCP_UI_TOOL_CALLS_PATH}`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({
      toolName: "webhooks_delete_subscription",
      exchangeId: "exchange-owned-by-a-local-cli-daemon-run",
      params: {},
    }),
    signal: AbortSignal.timeout(2000),
  });

  assert.equal(res.status, 200, "the daemon's status must reach the client, not hang until the browser times out");
  assert.deepEqual(
    await res.json(),
    { runs: [{ id: "run-1" }] },
    "the daemon's body must be relayed verbatim, not silently dropped"
  );
  assert.equal(
    recorded.length,
    1,
    "the local store found nothing for this exchangeId, so exactly one request should have fallen through to the stand-in daemon"
  );
  assert.equal(recorded[0].method, "POST");
  assert.equal(recorded[0].url, MCP_UI_TOOL_CALLS_PATH);
});

test("chat activation is session-gated and wakes the daemon from any host the admin is served on", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);
  let wakes = 0;
  demandOverride = async () => { wakes++; };
  const denied = await fetch(`${baseUrl}/api/frontend-sessions/activate`, { method: "POST" });
  assert.equal(denied.status, 401); await denied.text();
  assert.equal(wakes, 0);
  // A deployed site's admin is not on loopback; its same-origin Origin must still wake chat.
  const { port } = new URL(baseUrl);
  const status = await new Promise<number>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path: "/api/frontend-sessions/activate", method: "POST",
      headers: { cookie, host: "admin.example.com", origin: "https://admin.example.com", "sec-fetch-site": "same-origin" } },
    (res) => { res.resume(); resolve(res.statusCode ?? 0); });
    req.on("error", reject); req.end();
  });
  assert.equal(status, 204);
  assert.equal(wakes, 1);
  assert.deepEqual(recorded.map(call => `${call.method} ${call.url}`), ["GET /api/active"],
    "activation proves intake is still accepting before the browser rebinds");
  assert.equal(recorded[0]!.headers.authorization, `Bearer ${TOKEN}`);
});

test("frontend session streams, answers, and attachment deletion are session-gated and forwarded intact", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);
  const me = await (await fetch(`${baseUrl}/api/admin/v1/auth/me`, { headers: { cookie } })).json() as { user: { id: string } };
  const streamPath = "/api/frontend-sessions/stream?capability=page.navigate&capability=page.scroll_to";
  const responseBody = { invocationId: "invoke-1", ok: true, output: { navigated: true } };
  const deleteBody = { batchId: "batch-1", paths: ["a.txt"] };
  const cases = [
    { path: streamPath, method: "GET", body: undefined },
    { path: "/api/frontend-sessions/session-1/responses", method: "POST", body: responseBody, bindToken: "bind-1" },
    { path: "/api/attachments", method: "DELETE", body: deleteBody },
  ];
  for (const request of cases) {
    const denied = await fetch(`${baseUrl}${request.path}`, {
      method: request.method, headers: { "content-type": "application/json" },
      ...(request.body ? { body: JSON.stringify(request.body) } : {}),
    });
    assert.equal(denied.status, 401);
    await denied.text();
  }
  assert.equal(recorded.length, 0);
  for (const [index, request] of cases.entries()) {
    const res = await fetch(`${baseUrl}${request.path}`, {
      method: request.method,
      headers: {
        cookie, "content-type": "application/json", "last-event-id": "frontend-cursor",
        authorization: "Bearer forged", [RUN_PRINCIPAL_HEADER]: "forged-principal",
        ...(request.bindToken ? { "x-frontend-bind-token": request.bindToken } : {}),
      },
      ...(request.body ? { body: JSON.stringify(request.body) } : {}),
    });
    assert.equal(res.status, 200);
    if (request.method === "GET") {
      assert.equal(res.headers.get("content-type"), "text/event-stream");
      assert.equal(await res.text(), 'data: {"type":"attached","sessionId":"session-1","bindToken":"bind-1"}\n\n');
    } else {
      assert.deepEqual(await res.json(), index === 1 ? { settled: true } : { runs: [{ id: "run-1" }] });
    }
    assert.equal(recorded.length, index + 1);
    const upstream = recorded[index];
    assert.equal(upstream.method, request.method);
    assert.equal(upstream.url, request.path);
    assert.equal(upstream.headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(upstream.headers[RUN_PRINCIPAL_HEADER], me.user.id);
    assert.equal(upstream.headers["last-event-id"], "frontend-cursor");
    assert.equal(upstream.headers["x-frontend-bind-token"], request.bindToken);
    if (request.body) assert.deepEqual(JSON.parse(upstream.body), request.body);
  }
});

test("runless page requests authenticate the session and preserve the originating tab", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);
  const me = await (await fetch(`${baseUrl}/api/admin/v1/auth/me`, { headers: { cookie } })).json() as { user: { id: string } };
  const body = { capabilityId: 'page.click', input: { handle: 'permanent-delete' }, bindToken: 'private-tab-token' };
  const path = '/api/frontend-sessions/request';
  const denied = await fetch(`${baseUrl}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal(denied.status, 401);
  await denied.text();
  assert.equal(recorded.length, 0);
  const response = await fetch(`${baseUrl}${path}`, { method: 'POST',
    headers: { cookie, 'content-type': 'application/json', 'x-frontend-tab-id': 'tab-a', [RUN_PRINCIPAL_HEADER]: 'forged-principal' },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, 200);
  await response.text();
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0]!.headers[RUN_PRINCIPAL_HEADER], me.user.id);
  assert.equal(recorded[0]!.headers['x-frontend-tab-id'], 'tab-a');
  assert.equal(recorded[0]!.headers.authorization, `Bearer ${TOKEN}`);
  assert.deepEqual(JSON.parse(recorded[0]!.body), body);
});

test("a message sent mid-run is session-gated and forwarded to the daemon with its token, principal and body", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);
  const me = await (await fetch(`${baseUrl}/api/admin/v1/auth/me`, { headers: { cookie } })).json() as { user: { id: string } };
  const body = JSON.stringify({ text: "also fix the footer" });

  const denied = await fetch(`${baseUrl}/api/runs/run-1/messages`, { method: "POST", headers: { "content-type": "application/json" }, body });
  assert.equal(denied.status, 401);
  await denied.text();
  assert.equal(recorded.length, 0, "an unauthenticated caller must never reach the daemon");

  const res = await fetch(`${baseUrl}/api/runs/run-1/messages`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body });
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: { code: "CONFLICT", message: "not delivered", details: { delivery: "unsupported" } } });
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].method, "POST");
  assert.equal(recorded[0].url, "/api/runs/run-1/messages");
  assert.equal(recorded[0].headers.authorization, `Bearer ${TOKEN}`);
  assert.equal(recorded[0].headers[RUN_PRINCIPAL_HEADER], me.user.id);
  assert.deepEqual(JSON.parse(recorded[0].body), { text: "also fix the footer" });
});

test("accepted mid-run input preserves its stable id and never issues a cancel or another run start", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);
  const body = { text: "can you publish this first?" };
  const response = await fetch(`${baseUrl}/api/runs/live-input/messages`, {
    method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body),
  });
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { delivery: "delivered", id: "accepted-publish" });
  assert.deepEqual(recorded.map(({ method, url }) => ({ method, url })), [
    { method: "POST", url: "/api/runs/live-input/messages" },
  ]);
  assert.deepEqual(JSON.parse(recorded[0].body), body);
});

test("every proxied request carries the daemon bearer token", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);

  await fetch(`${baseUrl}/api/runs`, { headers: { cookie } });
  await fetch(`${baseUrl}/api/runs/run-1`, { headers: { cookie } });
  await fetch(`${baseUrl}/api/runs/run-1/events`, { headers: { cookie } });
  await fetch(`${baseUrl}/api/runs/run-1/cancel`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: "{}" });
  await fetch(`${baseUrl}/api/runs`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ contextRef: JSON.stringify({ prompt: "hello" }) }),
  });

  assert.equal(recorded.length, 5);
  for (const request of recorded) {
    assert.equal(
      request.headers.authorization,
      `Bearer ${TOKEN}`,
      `${request.method} ${request.url} must present the daemon token`
    );
  }
});

test("every proxied request asserts the session-verified principal the daemon authorizes against", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);
  const me = (await (await fetch(`${baseUrl}/api/admin/v1/auth/me`, { headers: { cookie } })).json()) as {
    user: { id: string };
  };

  await fetch(`${baseUrl}/api/runs`, { headers: { cookie } });
  await fetch(`${baseUrl}/api/runs/run-1`, { headers: { cookie } });
  await fetch(`${baseUrl}/api/runs/run-1/events`, { headers: { cookie } });
  await fetch(`${baseUrl}/api/runs/run-1/cancel`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: "{}" });

  assert.equal(recorded.length, 4);
  for (const request of recorded) {
    assert.equal(
      request.headers[RUN_PRINCIPAL_HEADER],
      me.user.id,
      `${request.method} ${request.url} must name the caller, or the daemon cannot tell one admin's run from another's`
    );
  }
});

test("a browser-supplied principal header is overwritten, never trusted", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);
  const me = (await (await fetch(`${baseUrl}/api/admin/v1/auth/me`, { headers: { cookie } })).json()) as {
    user: { id: string };
  };

  await fetch(`${baseUrl}/api/runs/run-1`, { headers: { cookie, [RUN_PRINCIPAL_HEADER]: "principal-someone-else" } });

  assert.equal(
    recorded[0].headers[RUN_PRINCIPAL_HEADER],
    me.user.id,
    "the header is built from res.locals, so an inbound value can never survive the hop"
  );
});

/**
 * The dedicated attachment-upload proxy (`forwardAttachmentUpload`) builds its own header set from
 * scratch rather than going through `outboundHeaders` — see that function's own doc for why (a raw
 * byte stream, not JSON). It used to omit `RUN_PRINCIPAL_HEADER` entirely, on the reasoning that an
 * attachment upload has no `runId` yet for the daemon's per-run ownership check to compare against.
 * That reasoning no longer covers the whole picture: `AttachmentStore.listPendingForOwner`
 * (`@jini-ai/http-kit`) now scopes a chat-attachment discovery listing to whichever principal
 * uploaded a file, and it can only do that if this proxy hop names the uploader — the same way every
 * other proxied route already names the run's owner. Without this header the daemon has no owner to
 * record, so an attachment can never be found by `chat_list_pending_attachments` at all.
 */
test("the attachment-upload proxy also asserts the session-verified principal, so a later listing tool can scope pending uploads to their uploader", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);
  const me = (await (await fetch(`${baseUrl}/api/admin/v1/auth/me`, { headers: { cookie } })).json()) as {
    user: { id: string };
  };

  await fetch(`${baseUrl}/api/attachments?batch=batch-1&name=a.txt`, {
    method: "POST",
    headers: { cookie, "content-type": "application/octet-stream" },
    body: Buffer.from("file bytes"),
  });

  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].method, "POST");
  assert.equal(recorded[0].url, "/api/attachments?batch=batch-1&name=a.txt");
  assert.equal(recorded[0].body, "file bytes");
  assert.equal(recorded[0].headers["content-type"], "application/octet-stream");
  assert.equal(
    recorded[0].headers[RUN_PRINCIPAL_HEADER],
    me.user.id,
    "an attachment upload must name its uploader, or a later listing tool can never scope to it"
  );
});

test("the run-start body rewrite still stamps the session principal into contextRef alongside the new headers", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);

  const me = await (await fetch(`${baseUrl}/api/admin/v1/auth/me`, { headers: { cookie } })).json() as { user: { id: string } };
  await fetch(`${baseUrl}/api/runs`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json", "last-event-id": "cursor-3" },
    body: JSON.stringify({ contextRef: JSON.stringify({ prompt: "make me a content type" }), agentId: "claude" }),
  });

  const forwarded = JSON.parse(recorded[0].body) as { contextRef: string; agentId: string };
  const contextRef = JSON.parse(forwarded.contextRef) as { prompt: string; principalId: string };

  assert.equal(forwarded.agentId, "claude");
  assert.equal(contextRef.prompt, "make me a content type");
  assert.ok(contextRef.principalId.length > 0, "the daemon has no cookie of its own — the proxy must stamp the principal");
  assert.equal(contextRef.principalId, me.user.id);
  assert.equal(recorded[0].headers.authorization, `Bearer ${TOKEN}`);
  assert.equal(recorded[0].headers["last-event-id"], "cursor-3", "header forwarding applies to every route, not just the SSE one");
  await fetch(`${baseUrl}/api/runs`, {
    method: "POST", headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ contextRef: JSON.stringify({ prompt: "keep this prompt", principalId: "forged-owner" }), agentId: "claude" }),
  });
  const forgedForwarded = JSON.parse(recorded[1].body);
  assert.deepEqual(JSON.parse(forgedForwarded.contextRef), { prompt: "keep this prompt", principalId: me.user.id });
  assert.equal(recorded[1].headers[RUN_PRINCIPAL_HEADER], me.user.id);
});

test("a known-failed daemon short-circuits every proxied route to an immediate 503, never reaching the daemon's port", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);
  // Simulates what `index.ts`'s `spawnAgentDaemon()` does on a real EADDRINUSE crash. The stand-in
  // daemon in this harness is fully healthy and listening — that is the point: today's code (before
  // this fix) would happily reach it and get a 200, exactly like the ordinary passing tests above.
  // A leaked port in production is squatted by a DIFFERENT (orphaned) process, not by nothing, so
  // "the daemon answered" must stop being trusted once we know OUR OWN spawn is dead.
  recordAssistantDaemonFailure({ reasonCode: "agent daemon could not bind 127.0.0.1:4319 — address already in use" });
  t.after(() => clearAssistantDaemonFailure());

  const res = await fetch(`${baseUrl}/api/runs`, { headers: { cookie } });

  assert.equal(res.status, 503);
  const { errorId, ...body } = await res.json();
  assert.match(errorId, /^ERR-/);
  assert.deepEqual(body, {
    error: "The assistant could not start because another program is using its connection.",
    action: "Close any other copy of Tovu. If the problem continues, report the error ID.",
    code: "AGENT_DAEMON_KNOWN_FAILED",
    reasonCode: "daemon-port-conflict",
    details: portConflictDetails(errorId),
  });
  assert.equal(
    recorded.length,
    0,
    "the stand-in daemon is healthy and would have answered 200 — reaching it at all means the short-circuit didn't fire before the fetch"
  );
});

// The API owns the agent inventory, so the picker still lists agents after the run daemon gives up.
test("known-failed availability still serves the API-owned inventory without contacting the daemon", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);
  recordAssistantDaemonFailure({ reasonCode: "controlled crash cap" });
  t.after(() => clearAssistantDaemonFailure());
  const response = await fetch(`${baseUrl}/api/agents`, { headers: { cookie } });
  assert.equal(response.status, 200);
  assert.ok(Array.isArray(((await response.json()) as { agents?: unknown }).agents), "the inventory is served");
  assert.equal(recorded.length, 0);
});

test("a known-failed daemon also short-circuits the SSE run-events route", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);
  recordAssistantDaemonFailure({ reasonCode: "agent daemon could not bind 127.0.0.1:4319 — address already in use" });
  t.after(() => clearAssistantDaemonFailure());

  const res = await fetch(`${baseUrl}/api/runs/run-1/events`, { headers: { cookie } });

  assert.equal(res.status, 503);
  assert.equal(recorded.length, 0);
});

test("a known-failed daemon short-circuits run start and chat activation to the same 503, with nothing relayed after it", async (t) => {
  const { buildApp } = await harness();
  recorded = [];
  demandOverride = undefined;
  activeRefusal = undefined;
  // A trailing error handler: after the 503 the route must stop, not hand a missing upstream on.
  const routeErrors: unknown[] = [];
  const app = buildApp();
  app.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    routeErrors.push(error);
    if (res.headersSent) return;
    next(error);
  });
  const baseUrl = await startTestServer(app, t);
  const cookie = await loginAsOwner(baseUrl);
  recordAssistantDaemonFailure({ reasonCode: "agent daemon could not bind 127.0.0.1:4319 — address already in use" });
  t.after(() => clearAssistantDaemonFailure());
  const start = await fetch(`${baseUrl}/api/runs`, {
    method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ agentId: "claude", contextRef: "{}" }),
  });
  assert.equal(start.status, 503);
  const { errorId, ...body } = await start.json();
  assert.match(errorId, /^ERR-/);
  const expected = {
    error: "The assistant could not start because another program is using its connection.",
    action: "Close any other copy of Tovu. If the problem continues, report the error ID.",
    code: "AGENT_DAEMON_KNOWN_FAILED",
    reasonCode: "daemon-port-conflict",
    details: portConflictDetails(errorId),
  };

  assert.deepEqual(body, expected);

  const activate = await fetch(`${baseUrl}/api/frontend-sessions/activate`, { method: "POST", headers: { cookie } });
  assert.equal(activate.status, 503);
  assert.deepEqual(await activate.json(), { ...expected, errorId });
  assert.deepEqual(recorded, [], "neither route reaches the daemon's port");
  assert.deepEqual(routeErrors, [], "both routes end at the 503 without raising after it");
});

test("a known-failed daemon short-circuits the dedicated attachment-upload proxy too, which has its own fetch path", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);
  recordAssistantDaemonFailure({ reasonCode: "agent daemon could not bind 127.0.0.1:4319 — address already in use" });
  t.after(() => clearAssistantDaemonFailure());

  const res = await fetch(`${baseUrl}/api/attachments`, {
    method: "POST",
    headers: { cookie, "content-type": "application/octet-stream" },
    body: Buffer.from("file bytes"),
  });

  assert.equal(res.status, 503);
  const { errorId, ...body } = await res.json();
  assert.match(errorId, /^ERR-/);
  assert.deepEqual(body, {
    error: "The assistant could not start because another program is using its connection.",
    action: "Close any other copy of Tovu. If the problem continues, report the error ID.",
    code: "AGENT_DAEMON_KNOWN_FAILED",
    reasonCode: "daemon-port-conflict",
    details: portConflictDetails(errorId),
  });
  assert.equal(recorded.length, 0);
});

test("clearing the failure (the future-retry hook) restores normal proxying", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);
  recordAssistantDaemonFailure({ reasonCode: "agent daemon could not bind 127.0.0.1:4319 — address already in use" });

  const failed = await fetch(`${baseUrl}/api/runs`, { headers: { cookie } });
  assert.equal(failed.status, 503);

  clearAssistantDaemonFailure();
  const recovered = await fetch(`${baseUrl}/api/runs`, { headers: { cookie } });

  assert.equal(recovered.status, 200, "clearing the latch must let the very next request reach the daemon again");
  assert.equal(recorded.length, 1);
});

/**
 * ---- Tool catalog enumeration (`GET /api/tools/search`, `GET /api/tools/:id`) ----
 *
 * The browser-reachable proxy in front of the daemon's `requireSameOrigin`-gated
 * `toolCatalogRoutes` (see `modules/assistant.ts`'s own doc at the mount site for the full
 * same-origin trace). Written and first run against the pre-change router — where both routes
 * 404 at Tovu's own Express app before ever reaching the stand-in daemon — as this dispatch's
 * required RED evidence; see the Programmer handoff for the verbatim red output.
 */

test("GET /api/tools/search is proxied to the daemon and its real response shape is relayed verbatim", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);

  const res = await fetch(`${baseUrl}/api/tools/search?q=search+posts&limit=5`, { headers: { cookie } });

  assert.equal(res.status, 200, "the tool-catalog search route must reach the daemon, not 404 at Tovu's own router");
  assert.deepEqual(await res.json(), {
    hits: [{ id: "content_post_search", description: "Finds posts and pages by relevance.", source: "content", score: 4.2 }],
  });
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].method, "GET");
  assert.equal(recorded[0].url, "/api/tools/search?q=search+posts&limit=5", "the query string must reach the daemon unmodified");
});

test("GET /api/tools/:id is proxied to the daemon, including its 404 for an unknown id", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);

  const found = await fetch(`${baseUrl}/api/tools/content_post_search`, { headers: { cookie } });
  assert.equal(found.status, 200);
  assert.deepEqual(await found.json(), {
    id: "content_post_search",
    description: "Finds posts and pages by relevance.",
    source: "content",
    inputSchema: { type: "object", required: ["query"], properties: { query: { type: "string" } } },
  });

  const missing = await fetch(`${baseUrl}/api/tools/no_such_tool`, { headers: { cookie } });
  assert.equal(missing.status, 404, "the daemon's own not-found response must be relayed, not swallowed into a 200");

  assert.equal(recorded.length, 2);
});

// Tovu's router matches a path in any letter case and with one trailing slash, and the proxy builds
// its daemon request from the path as the client sent it. So the daemon is asked with the client's
// spelling, and whether such a request is answered depends on how the daemon matches paths.
for (const spelling of ["/API/Tools/Search?q=posts", "/api/tools/search/?q=posts", "/api/tools/SEARCH?q=posts"]) {
  test(`GET ${spelling} is routed like /api/tools/search and reaches the daemon spelled exactly as the client sent it`, async (t) => {
    const { baseUrl, cookie } = await bootProxy(t);

    await fetch(`${baseUrl}${spelling}`, { headers: { cookie } });

    assert.equal(recorded.length, 1, "the request must be forwarded, not answered 404 by Tovu's own router");
    assert.equal(recorded[0].method, "GET");
    assert.equal(recorded[0].url, spelling);
  });
}

test("the tool catalog routes are session-gated like every other route in this module — no cookie, no daemon call", async (t) => {
  const { baseUrl } = await bootProxy(t);

  const res = await fetch(`${baseUrl}/api/tools/search?q=search`);

  assert.equal(res.status, 401);
  assert.equal(((await res.json()) as { code: string }).code, "UNAUTHENTICATED");
  assert.equal(recorded.length, 0, "an unauthenticated caller must never reach the daemon's tool catalog either");
});

test("the tool catalog proxy carries the daemon bearer token, same as every other proxied route", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);

  await fetch(`${baseUrl}/api/tools/search?q=search`, { headers: { cookie } });

  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].headers.authorization, `Bearer ${TOKEN}`);
});

test("a known-failed daemon also short-circuits the tool catalog routes to 503, never reaching the daemon's port", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);
  recordAssistantDaemonFailure({ reasonCode: "agent daemon could not bind 127.0.0.1:4319 — address already in use" });
  t.after(() => clearAssistantDaemonFailure());

  const res = await fetch(`${baseUrl}/api/tools/search?q=search`, { headers: { cookie } });

  assert.equal(res.status, 503);
  const { errorId, ...body } = await res.json();
  assert.match(errorId, /^ERR-/);
  assert.deepEqual(body, {
    error: "The assistant could not start because another program is using its connection.",
    action: "Close any other copy of Tovu. If the problem continues, report the error ID.",
    code: "AGENT_DAEMON_KNOWN_FAILED",
    reasonCode: "daemon-port-conflict",
    details: portConflictDetails(errorId),
  });
  assert.equal(recorded.length, 0, "the stand-in daemon is healthy and would have answered — reaching it means the short-circuit didn't fire");
});

test("READ-ONLY BOUNDARY: no write verb is mounted on the tool catalog path — this proxy can enumerate, never execute", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);

  const post = await fetch(`${baseUrl}/api/tools/search`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: "{}" });
  const put = await fetch(`${baseUrl}/api/tools/content_post_search`, { method: "PUT", headers: { cookie, "content-type": "application/json" }, body: "{}" });
  const del = await fetch(`${baseUrl}/api/tools/content_post_search`, { method: "DELETE", headers: { cookie } });

  // Express answers a path with no matching verb 404 (no route) rather than proxying it anywhere —
  // the load-bearing fact here is that NONE of these reached the stand-in daemon.
  assert.notEqual(post.status, 200);
  assert.notEqual(put.status, 200);
  assert.notEqual(del.status, 200);
  assert.equal(recorded.length, 0, "a write verb against the tool-catalog path must never reach the daemon — enumeration only, per this route's own boundary");
});

test("a cold authenticated proxy request waits for readiness and succeeds on that same request", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);
  let ready!: () => void; let entered!: () => void;
  const waiting = new Promise<void>((resolve) => { entered = resolve; });
  const gate = new Promise<void>((resolve) => { ready = resolve; });
  demandOverride = () => { entered(); return gate; };
  const pending = fetch(`${baseUrl}/api/runs`, { headers: { cookie } });
  await waiting; assert.equal(recorded.length, 0);
  ready(); const response = await pending;
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { runs: [{ id: "run-1" }] });
  assert.equal(recorded.length, 1);
});

test("spans: every proxied daemon call is one CLIENT span, never its path, query, token, principal or body", async (t) => {
  const { exporter, port } = createInMemoryOtel();
  const { baseUrl, cookie } = await bootProxy(t, port);
  const json = { cookie, "content-type": "application/json" };

  await (await fetch(`${baseUrl}/api/runs`, { method: "POST", headers: json, body: JSON.stringify({ contextRef: "{}", agentId: "a" }) })).text();
  await (await fetch(`${baseUrl}/api/runs?contextRef=chat-secret-42`, { headers: { cookie } })).text();
  await (await fetch(`${baseUrl}/api/attachments?batch=batch-secret&name=a.txt`, { method: "POST", headers: { cookie, "content-type": "application/octet-stream" }, body: Buffer.from("file bytes") })).text();
  await (await fetch(`${baseUrl}${MCP_UI_TOOL_CALLS_PATH}`, { method: "POST", headers: json, body: JSON.stringify({ toolName: "webhooks_delete_subscription", exchangeId: "exchange-secret", params: {} }) })).text();

  const calls = exporter.getFinishedSpans();
  assert.deepEqual(calls.map((span) => span.name), ["POST 127.0.0.1", "GET 127.0.0.1", "POST 127.0.0.1", "POST 127.0.0.1"]);
  for (const call of calls) {
    assert.equal(call.kind, SpanKind.CLIENT);
    assert.equal(call.attributes["http.response.status_code"], 200);
    assertSpanOmits(call, [TOKEN, "/api", "chat-secret-42", "batch-secret", "exchange-secret", "file bytes", "webhooks"]);
  }
});

test("run start rejects malformed and non-object context envelopes before reaching the daemon", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);
  for (const contextRef of ['{"bad":', "null", '["prompt"]', "42"]) {
    const response = await fetch(`${baseUrl}/api/runs`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ agentId: "claude", contextRef }),
    });
    assert.equal(response.status, 400, contextRef);
    assert.deepEqual(await response.json(), {
      error: { code: "VALIDATION_ERROR", message: "'contextRef' must be a JSON-encoded object" },
    });
  }
  assert.deepEqual(recorded, []);
});

test("a body-less daemon answer (204, no content type) is relayed as an empty response without inventing a Content-Type", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);
  const response = await fetch(`${baseUrl}/api/runs/run-empty`, { headers: { cookie } });
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("content-type"), null);
  assert.equal(await response.text(), "");
  assert.deepEqual(recorded.map((call) => `${call.method} ${call.url}`), ["GET /api/runs/run-empty"]);
});

test("a browser that disconnects mid-stream cancels the proxy's upstream read, closing the daemon's SSE response", { timeout: 10_000 }, async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);
  const controller = new AbortController();
  const response = await fetch(`${baseUrl}/api/runs/run-abandoned/events`, { headers: { cookie }, signal: controller.signal });
  const reader = response.body!.getReader();
  const first = await reader.read();
  assert.match(new TextDecoder().decode(first.value), /"kind":"first"/);
  controller.abort();
  // The stand-in never ends this response itself, so only the proxy's upstream cancel can close it.
  const closed = await Promise.race([
    abandonedStreamClosed.then(() => true),
    new Promise<false>((resolve) => { const timer = setTimeout(() => resolve(false), 3_000); timer.unref(); }),
  ]);
  assert.equal(closed, true, "the daemon's stream stayed open after the browser left: the proxy never cancelled its read");
});

test("a browser that leaves before the daemon answers still has the daemon's stream cancelled", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);
  const controller = new AbortController();
  const pending = fetch(`${baseUrl}/api/runs/run-late/events`, { headers: { cookie }, signal: controller.signal });
  setTimeout(() => controller.abort(), 50);
  await assert.rejects(pending);
  await new Promise((resolve) => setTimeout(resolve, 250));
  const closed = await Promise.race([
    lateStreamClosed.then(() => true),
    new Promise<false>((resolve) => { const timer = setTimeout(() => resolve(false), 3_000); timer.unref(); }),
  ]);
  assert.equal(closed, true, "the daemon's stream stayed open for a browser that had already left");
});

test("a non-JSON activation refusal still reports the daemon's status and a structured detail", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);
  activeRefusal = 503;
  const response = await fetch(`${baseUrl}/api/frontend-sessions/activate`, { method: "POST", headers: { cookie } });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    error: "The assistant could not attach to this page. Retry your message; if it keeps failing, restart the site.",
    code: "FRONTEND_ACTIVATION_FAILED",
    detail: 'GET /api/active: HTTP 503; {"message":"The daemon returned invalid JSON."}',
  });
});

test("an attachment upload without a content type is forwarded as octet-stream; an unreachable daemon answers 502", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);
  const untyped = await fetch(`${baseUrl}/api/attachments?batch=batch-2&name=b.bin`, { method: "POST", headers: { cookie }, body: new Uint8Array([1, 2, 3]) });
  assert.equal(untyped.status, 200); await untyped.text();
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].headers["content-type"], "application/octet-stream");

  // A port that was just released: nothing listens there, so the upload's own fetch rejects.
  const vacant = createServer();
  vacant.listen(0, "127.0.0.1"); await once(vacant, "listening");
  const vacantOrigin = `http://127.0.0.1:${(vacant.address() as AddressInfo).port}`;
  await new Promise<void>((resolve) => vacant.close(() => resolve()));
  const liveOrigin = process.env.JINI_AGENT_DAEMON_URL;
  process.env.JINI_AGENT_DAEMON_URL = vacantOrigin;
  t.after(() => { process.env.JINI_AGENT_DAEMON_URL = liveOrigin; });
  const logged = t.mock.method(console, "error", () => undefined);

  const response = await fetch(`${baseUrl}/api/attachments?batch=batch-3&name=c.txt`, {
    method: "POST", headers: { cookie, "content-type": "text/plain" }, body: "lost bytes",
  });
  process.env.JINI_AGENT_DAEMON_URL = liveOrigin;
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: { code: "BAD_GATEWAY", message: "The assistant is not responding. Send your message again; if it keeps failing, restart the site." } });
  assert.equal(logged.mock.callCount(), 1);
  assert.equal(logged.mock.calls[0].arguments[0], `[assistant] agent daemon unreachable at ${vacantOrigin}`);
  assert.equal(recorded.length, 1, "nothing reached the live stand-in daemon");
});

test("a malformed A2UI action is refused with the validator's 400 and never forwarded", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);
  const response = await fetch(`${baseUrl}${A2UI_ACTIONS_PATH}`, {
    method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ message: { action: {} } }),
  });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "'exchangeId' must be a non-empty string", code: "VALIDATION_ERROR" });
  assert.deepEqual(recorded, []);
});

test("requests that carry no fields: a run start without contextRef is stamped with only the session principal, a cancel without ids is forwarded, a tool call without a name is refused", async (t) => {
  const { baseUrl, cookie } = await bootProxy(t);
  const me = await (await fetch(`${baseUrl}/api/admin/v1/auth/me`, { headers: { cookie } })).json() as { user: { id: string } };

  await (await fetch(`${baseUrl}/api/runs`, { method: "POST", headers: { cookie } })).text();
  assert.deepEqual(recorded.map((call) => `${call.method} ${call.url}`), ["POST /api/runs"]);
  const forwarded = JSON.parse(recorded[0].body) as Record<string, unknown>;
  assert.deepEqual(Object.keys(forwarded), ["contextRef"]);
  assert.deepEqual(JSON.parse(String(forwarded.contextRef)), { principalId: me.user.id });

  recorded = [];
  await (await fetch(`${baseUrl}/api/runs/run-1/cancel`, { method: "POST", headers: { cookie } })).text();
  assert.deepEqual(recorded.map((call) => `${call.method} ${call.url}`), ["POST /api/runs/run-1/cancel"]);

  recorded = [];
  const toolCall = await fetch(`${baseUrl}${MCP_UI_TOOL_CALLS_PATH}`, { method: "POST", headers: { cookie } });
  assert.equal(toolCall.status, 400);
  assert.deepEqual(await toolCall.json(), { error: "'toolName' must be a non-empty string", code: "VALIDATION_ERROR" });
  assert.deepEqual(recorded, []);
});
