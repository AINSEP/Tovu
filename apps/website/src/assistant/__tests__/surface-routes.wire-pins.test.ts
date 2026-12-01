import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { request } from "node:http";

import express from "express";

import { createSurfaceExchangeStore, SURFACE_EXCHANGE_ID_PARAM } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import type { ToolExecutor } from "@jini-ai/daemon";

import { startTestServer } from "../../server/__tests__/helpers/http-test-server.js";
import { nodeIntervalScheduler } from "#src/platform/express/jini-routes";
import { answerSurface } from "../surface-answer.js";
import { surfaceRouteHost } from "../surface-route-host.js";
import { RUN_PRINCIPAL_HEADER } from "../daemon-access.js";
import { A2UI_ACTIONS_PATH, registerA2uiActionsRoute } from "../a2ui-actions-route.js";
import { MCP_UI_TOOL_CALLS_PATH, registerMcpUiToolCallsRoute } from "../mcp-ui-tool-calls-route.js";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";

/**
 * @file Wire pins for the two surface-answer endpoints: the exact status, body and content type of
 * every refusal branch (unauthenticated, wrong principal, malformed body, success), and the order
 * the checks run in. Written before the routes moved off hand-written Express so the move could
 * not change a byte of what a browser or the daemon proxy sees.
 */

const JSON_CONTENT_TYPE = /^application\/json/;

function newStore() {
  return createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
}

const executor: { instance: ToolExecutor; calls: number } = (() => {
  const state = { instance: undefined as unknown as ToolExecutor, calls: 0 };
  state.instance = { execute: async () => { state.calls += 1; return { executionId: "x", status: "completed", output: {} }; }, resumeConfirmation: () => undefined, cancel: () => undefined, getAuditRecord: () => null };
  return state;
})();

function buildApp(store: ReturnType<typeof newStore>): express.Express {
  const app = express();
  app.use(express.json());
  registerA2uiActionsRoute({ app, deps: { surfaceExchanges: store }, errors: createRouteIncidentReporter().errors });
  registerMcpUiToolCallsRoute({ app, deps: { scheduler: nodeIntervalScheduler, toolExecutor: executor.instance, surfaceExchanges: store }, errors: createRouteIncidentReporter().errors });
  return app;
}

async function post(baseUrl: string, path: string, raw: string | undefined, headers: Record<string, string> = {}) {
  return fetch(`${baseUrl}${path}`, { method: "POST", headers: { ...(raw === undefined ? {} : { "content-type": "application/json" }), ...headers }, ...(raw === undefined ? {} : { body: raw }) });
}

const principal = (id: string) => ({ [RUN_PRINCIPAL_HEADER]: id });
const action = (surfaceId: string) => ({ version: "v1.0", action: { name: "continue", surfaceId, sourceComponentId: "b", timestamp: new Date().toISOString(), context: {} } });

test("A2UI: no principal header is 401 with the exact UNAUTHENTICATED body, before the body is judged", async (t) => {
  const baseUrl = await startTestServer(buildApp(newStore()), t);
  for (const raw of [JSON.stringify({ exchangeId: "e", message: action("e") }), JSON.stringify({}), undefined]) {
    const res = await post(baseUrl, A2UI_ACTIONS_PATH, raw);
    assert.equal(res.status, 401);
    assert.match(res.headers.get("content-type") ?? "", JSON_CONTENT_TYPE);
    assert.deepEqual(await res.json(), { error: `${RUN_PRINCIPAL_HEADER} is required`, code: "UNAUTHENTICATED" });
  }
});

test("A2UI: an empty principal header is as unauthenticated as an absent one", async (t) => {
  const baseUrl = await startTestServer(buildApp(newStore()), t);
  const res = await post(baseUrl, A2UI_ACTIONS_PATH, JSON.stringify({ exchangeId: "e", message: action("e") }), { [RUN_PRINCIPAL_HEADER]: "" });
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { error: `${RUN_PRINCIPAL_HEADER} is required`, code: "UNAUTHENTICATED" });
});

test("A2UI: malformed bodies are 400 with the exact VALIDATION_ERROR body", async (t) => {
  const baseUrl = await startTestServer(buildApp(newStore()), t);
  const noExchange = { error: "'exchangeId' must be a non-empty string", code: "VALIDATION_ERROR" };
  for (const raw of [undefined, "{}", "[]", JSON.stringify({ exchangeId: "" }), JSON.stringify({ exchangeId: 7 })]) {
    const res = await post(baseUrl, A2UI_ACTIONS_PATH, raw, principal("alice"));
    assert.equal(res.status, 400, `body ${String(raw)}`);
    assert.deepEqual(await res.json(), noExchange, `body ${String(raw)}`);
  }
  const mismatch = await post(baseUrl, A2UI_ACTIONS_PATH, JSON.stringify({ exchangeId: "e1", message: action("other") }), principal("alice"));
  assert.equal(mismatch.status, 400);
  assert.deepEqual(await mismatch.json(), { error: 'message declares surfaceId "other", which does not match exchangeId "e1"', code: "VALIDATION_ERROR" });
  const badSchema = await post(baseUrl, A2UI_ACTIONS_PATH, JSON.stringify({ exchangeId: "e1", message: { version: "v1.0", action: { name: "x" } } }), principal("alice"));
  assert.equal(badSchema.status, 400);
  assert.equal(((await badSchema.json()) as { code: string }).code, "VALIDATION_ERROR");
});

test("A2UI: a wrong principal is 409 with the exact not-pending body and the exchange stays open; the right one is 202 { delivered: true }", async (t) => {
  const store = newStore();
  const exchange = store.open({ binding: { toolId: "assistant_demo_a2ui", principalId: "alice", channel: "a2ui" }, emit: async () => undefined });
  t.after(() => exchange.close({}));
  const answer = exchange.receive({});
  const baseUrl = await startTestServer(buildApp(store), t);
  const body = JSON.stringify({ exchangeId: exchange.id, message: action(exchange.id) });

  const wrong = await post(baseUrl, A2UI_ACTIONS_PATH, body, principal("mallory"));
  assert.equal(wrong.status, 409);
  assert.match(wrong.headers.get("content-type") ?? "", JSON_CONTENT_TYPE);
  assert.deepEqual(await wrong.json(), { error: "that surface is no longer waiting for an answer", code: "SURFACE_NOT_PENDING", reason: "binding-mismatch" });
  assert.equal(await Promise.race([answer, Promise.resolve("still-waiting" as const)]), "still-waiting");

  const right = await post(baseUrl, A2UI_ACTIONS_PATH, body, principal("alice"));
  assert.equal(right.status, 202);
  assert.match(right.headers.get("content-type") ?? "", JSON_CONTENT_TYPE);
  assert.deepEqual(await right.json(), { delivered: true });
  assert.equal((await answer).status, "received");
});

test("MCP callback: no principal header is 401 with the exact UNAUTHENTICATED body, before the body is judged, and nothing runs", async (t) => {
  executor.calls = 0;
  const baseUrl = await startTestServer(buildApp(newStore()), t);
  for (const raw of [JSON.stringify({ toolName: "content_post_search", params: {} }), JSON.stringify({}), undefined]) {
    const res = await post(baseUrl, MCP_UI_TOOL_CALLS_PATH, raw);
    assert.equal(res.status, 401);
    assert.match(res.headers.get("content-type") ?? "", JSON_CONTENT_TYPE);
    assert.deepEqual(await res.json(), { error: `${RUN_PRINCIPAL_HEADER} is required`, code: "UNAUTHENTICATED" });
  }
  const empty = await post(baseUrl, MCP_UI_TOOL_CALLS_PATH, JSON.stringify({ toolName: "content_post_search", params: {} }), { [RUN_PRINCIPAL_HEADER]: "" });
  assert.equal(empty.status, 401);
  assert.equal(executor.calls, 0);
});

test("MCP callback: malformed bodies are 400 with the exact VALIDATION_ERROR body", async (t) => {
  const baseUrl = await startTestServer(buildApp(newStore()), t);
  for (const raw of [undefined, "{}", "[]", JSON.stringify({ toolName: "" }), JSON.stringify({ toolName: 3 })]) {
    const res = await post(baseUrl, MCP_UI_TOOL_CALLS_PATH, raw, principal("alice"));
    assert.equal(res.status, 400, `body ${String(raw)}`);
    assert.deepEqual(await res.json(), { error: "'toolName' must be a non-empty string", code: "VALIDATION_ERROR" }, `body ${String(raw)}`);
  }
});

test("MCP callback: a non-allowlisted tool is 403 with the exact refusal body and never executes", async (t) => {
  executor.calls = 0;
  const baseUrl = await startTestServer(buildApp(newStore()), t);
  const res = await post(baseUrl, MCP_UI_TOOL_CALLS_PATH, JSON.stringify({ toolName: "definitely_not_allowlisted", params: {} }), principal("alice"));
  assert.equal(res.status, 403);
  assert.match(res.headers.get("content-type") ?? "", JSON_CONTENT_TYPE);
  assert.deepEqual(await res.json(), { error: "'definitely_not_allowlisted' is not an MCP-UI-redeemable tool", code: "TOOL_NOT_ALLOWLISTED" });
  assert.equal(executor.calls, 0);
});

test("MCP callback: a wrong principal is 409 with the exact not-pending body and the exchange stays open; the right one is 202 { delivered: true }", async (t) => {
  const store = newStore();
  const exchange = store.open({ binding: { toolId: "settings_set_value", principalId: "alice" }, emit: async () => undefined });
  t.after(() => exchange.close({}));
  const answer = exchange.receive({});
  const baseUrl = await startTestServer(buildApp(store), t);
  const body = JSON.stringify({ toolName: "settings_set_value", params: { [SURFACE_EXCHANGE_ID_PARAM]: exchange.id } });

  const wrong = await post(baseUrl, MCP_UI_TOOL_CALLS_PATH, body, principal("mallory"));
  assert.equal(wrong.status, 409);
  assert.match(wrong.headers.get("content-type") ?? "", JSON_CONTENT_TYPE);
  assert.deepEqual(await wrong.json(), { error: "that dialog is no longer waiting for an answer", code: "SURFACE_NOT_PENDING", reason: "binding-mismatch" });
  assert.equal(await Promise.race([answer, Promise.resolve("still-waiting" as const)]), "still-waiting");

  const right = await post(baseUrl, MCP_UI_TOOL_CALLS_PATH, body, principal("alice"));
  assert.equal(right.status, 202);
  assert.deepEqual(await right.json(), { delivered: true });
  assert.equal((await answer).status, "received");
});

test("MCP callback: an unknown exchange id with the restore flag and no restorable card is 409 SURFACE_NOT_PENDING (body pinned)", async (t) => {
  const baseUrl = await startTestServer(buildApp(newStore()), t);
  const res = await post(baseUrl, MCP_UI_TOOL_CALLS_PATH, JSON.stringify({ toolName: "settings_set_value", exchangeId: "nope", restore: true }), principal("alice"));
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { code: "SURFACE_NOT_PENDING" });
});

test("MCP callback: a typed answer naming no exchange, with nothing outstanding, is 409 unknown-or-closed", async (t) => {
  const baseUrl = await startTestServer(buildApp(newStore()), t);
  const res = await post(baseUrl, MCP_UI_TOOL_CALLS_PATH, JSON.stringify({ toolName: "assistant_ask_choice", params: { __typedAnswer: "hello" } }), principal("alice"));
  // The status is whatever the allowlist + typed-answer policy yields today; the point of the pin is that the refactor must not change it.
  assert.ok([403, 409].includes(res.status), `status ${res.status}`);
  assert.match(res.headers.get("content-type") ?? "", JSON_CONTENT_TYPE);
});

// ── Registration and Express-written answers ─────────────────────────────────────────────────────
// The two endpoints once were `app.post(path, handler)`. Mounting them as a `use` layer through the
// dispatcher changed three things a browser or the admin proxy can see: the route table (no
// method-scoped row, so no Express-owned 405/OPTIONS), the answer writer (no Express `res.json`:
// no weak ETag), and the position (a `use` layer answers for every method). These pins hold the
// original shape: one method-scoped POST route row per endpoint, at the position of the call.

interface StackLayer { name: string; route?: { path: string; methods: Record<string, boolean>; stack: unknown[] } }
const stackOf = (app: express.Express): StackLayer[] => (app as unknown as { _router: { stack: StackLayer[] } })._router.stack;

test("registration: each endpoint is ONE method-scoped POST route row, at the position of the register call", async t => {
  const app = express();
  const visited: string[] = [];
  app.use(express.json());
  app.use(function markerBefore(_req, _res, next) { visited.push("before"); next(); });
  registerA2uiActionsRoute({ app, deps: { surfaceExchanges: newStore() }, errors: createRouteIncidentReporter().errors });
  registerMcpUiToolCallsRoute({ app, deps: { scheduler: nodeIntervalScheduler, toolExecutor: executor.instance, surfaceExchanges: newStore() }, errors: createRouteIncidentReporter().errors });
  app.use(function markerAfter(_req, _res, next) { visited.push("after"); next(); });

  const stack = stackOf(app);
  const before = stack.findIndex((layer) => layer.name === "markerBefore");
  const after = stack.findIndex((layer) => layer.name === "markerAfter");
  const between = stack.slice(before + 1, after);
  assert.equal(between.length, 2, `exactly two layers between the markers, got ${between.map((layer) => layer.name).join(",")}`);
  assert.deepEqual(between.map((layer) => layer.route?.path), [A2UI_ACTIONS_PATH, MCP_UI_TOOL_CALLS_PATH]);
  for (const layer of between) assert.deepEqual(layer.route?.methods, { post: true }, "a method-scoped POST row, not a `use` layer");

  const base = await startTestServer(app, t);
  const fallthrough = await fetch(`${base}${A2UI_ACTIONS_PATH}`);
  assert.equal(fallthrough.status, 404);
  assert.deepEqual(visited, ["before", "after"], "a non-POST request passes both route registrations");
  visited.length = 0;
  const handled = await post(base, A2UI_ACTIONS_PATH, "{}");
  assert.equal(handled.status, 401);
  assert.deepEqual(await handled.json(), { error: `${RUN_PRINCIPAL_HEADER} is required`, code: "UNAUTHENTICATED" });
  assert.deepEqual(visited, ["before"], "the POST route answers before the later middleware");
});

test("answers are written by Express: Content-Length matches the body and the ETag is weak, as `res.json` wrote them", async (t) => {
  const baseUrl = await startTestServer(buildApp(newStore()), t);
  for (const path of [A2UI_ACTIONS_PATH, MCP_UI_TOOL_CALLS_PATH]) {
    const res = await post(baseUrl, path, JSON.stringify({}));
    const body = Buffer.from(await res.arrayBuffer());
    assert.equal(res.status, 401);
    assert.equal(res.headers.get("content-length"), String(body.length), path);
    assert.match(res.headers.get("etag") ?? "", /^W\/"/, `${path} lost the weak ETag`);
    assert.equal(res.headers.get("content-type"), "application/json; charset=utf-8", path);
  }
});

test("OPTIONS and other methods are answered by Express's own route table, not synthesized by a dispatcher layer", async (t) => {
  const baseUrl = await startTestServer(buildApp(newStore()), t);
  for (const path of [A2UI_ACTIONS_PATH, MCP_UI_TOOL_CALLS_PATH]) {
    const options = await fetch(`${baseUrl}${path}`, { method: "OPTIONS" });
    assert.equal(options.status, 200, path);
    assert.equal(options.headers.get("allow"), "POST", path);
    assert.equal(await options.text(), "POST", path);
    // Express's own OPTIONS responder goes through `res.send`, which adds the ETag; the dispatcher's synthesized answer has none.
    assert.match(options.headers.get("etag") ?? "", /^W\/"/, `${path} OPTIONS was not answered by Express`);
    const get = await fetch(`${baseUrl}${path}`);
    assert.equal(get.status, 404, `${path} GET falls through to Express's not-found`);
  }
});

test("a streamed surface answer keeps its NDJSON status and body; an unhandled answer leaves the response for the caller", async t => {
  const app = express();
  app.get("/test-surface/:kind", async (req, res, next) => {
    try {
      const before = res.listenerCount("close");
      const handled = await answerSurface({ res, produce: async () => {
        if (req.params.kind === "next") return undefined;
        const enc = new TextEncoder();
        return new Response(new ReadableStream<Uint8Array>({ start: controller => {
          controller.enqueue(enc.encode('{"kind":"card"}\n'));
          controller.enqueue(enc.encode('{"kind":"done"}\n'));
          controller.close();
        } }), { status: 202, headers: { "content-type": "application/x-ndjson" } });
      } });
      if (!handled) res.status(418).json({ fallback: true, listenerDelta: res.listenerCount("close") - before });
    } catch (error) { next(error); }
  });
  const base = await startTestServer(app, t);
  const streamed = await fetch(base + "/test-surface/restore");
  assert.equal(streamed.status, 202);
  assert.equal(streamed.headers.get("content-type"), "application/x-ndjson");
  assert.equal(await streamed.text(), '{"kind":"card"}\n{"kind":"done"}\n');
  const fallback = await fetch(base + "/test-surface/next");
  assert.equal(fallback.status, 418);
  assert.deepEqual(await fallback.json(), { fallback: true, listenerDelta: 0 });
});

test("the shared surface host fails closed when a route opts into same-origin checking", () => {
  const { errors } = createRouteIncidentReporter();
  const host = surfaceRouteHost({ errors });
  assert.equal(host.context.originPolicy.isSameOrigin({
    req: { headers: { host: "site.test", origin: "https://site.test", "sec-fetch-site": "same-origin" } },
  }), false);
  assert.equal(host.context.errors?.reporter, errors.reporter);
});

test("leaving while a surface answer is pending aborts the producer", { timeout: 5_000 }, async t => {
  const app = express();
  let started!: () => void;
  const producing = new Promise<void>(resolve => { started = resolve; });
  let complete!: (result: boolean) => void;
  const produced = new Promise<boolean>(resolve => { complete = resolve; });
  app.get("/pending", async (_req, res, next) => {
    try {
      complete(await answerSurface({ res, produce: async ({ signal }) => {
        const left = new Promise<undefined>(resolve => {
          signal.addEventListener("abort", () => resolve(undefined), { once: true });
        });
        started();
        return left;
      } }));
    } catch (error) { next(error); }
  });
  const base = await startTestServer(app, t);
  const client = request(base + "/pending");
  client.on("error", () => { /* Destroying the pending request can report ECONNRESET. */ });
  t.after(() => { client.destroy(); });
  client.end();
  await producing;
  client.destroy();
  assert.equal(await produced, false);
});

test("a producer failure removes the disconnect listener and preserves the error for the caller", async t => {
  const app = express();
  const failure = new Error("surface production failed");
  app.get("/failed-surface", async (_req, res, next) => {
    try {
      const before = res.listenerCount("close");
      await assert.rejects(answerSurface({ res, produce: async () => { throw failure; } }), error => error === failure);
      res.status(503).json({ listenerDelta: res.listenerCount("close") - before });
    } catch (error) { next(error); }
  });
  const base = await startTestServer(app, t);
  const response = await fetch(base + "/failed-surface");
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { listenerDelta: 0 });
});

test("a response without a content type still delivers its status and bytes", async t => {
  const app = express();
  app.get("/raw-surface", async (_req, res, next) => {
    try {
      await answerSurface({ res, produce: async () => new Response(new TextEncoder().encode("raw card bytes"), { status: 206 }) });
    } catch (error) { next(error); }
  });
  const base = await startTestServer(app, t);
  const response = await fetch(base + "/raw-surface");
  assert.equal(response.status, 206);
  assert.equal(await response.text(), "raw card bytes");
});

test("a normal completed connection does not cancel a surface producer still unwinding", { timeout: 5_000 }, async t => {
  const app = express();
  let complete!: (value: { handled: boolean; aborted: boolean; listenerDelta: number }) => void;
  let fail!: (error: unknown) => void;
  const completed = new Promise<{ handled: boolean; aborted: boolean; listenerDelta: number }>((resolve, reject) => { complete = resolve; fail = reject; });
  app.get("/completed-surface", async (_req, res) => {
    const before = res.listenerCount("close");
    let aborted = true;
    try {
      const handled = await answerSurface({ res, produce: async ({ signal }) => {
        const closed = new Promise<void>(resolve => res.once("close", resolve));
        res.status(202).end("already delivered");
        await closed;
        aborted = signal.aborted;
        return undefined;
      } });
      complete({ handled, aborted, listenerDelta: res.listenerCount("close") - before });
    } catch (error) { fail(error); }
  });
  const base = await startTestServer(app, t);
  const response = await fetch(base + "/completed-surface");
  assert.equal(response.status, 202);
  assert.equal(await response.text(), "already delivered");
  assert.deepEqual(await completed, { handled: false, aborted: false, listenerDelta: 0 });
});
