import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { Server } from "node:http";
import express from "express";
import { createRecordingReporter } from "@jini-ai/core/errors/testing";
import { toolCatalogRoutes } from "@jini-ai/daemon/http";
import { daemonRouteHost, mountJiniRoutes } from "../../website/src/platform/express/jini-routes.ts";
import { createDesktopExpressBridge } from "./desktop-agent-express.ts";

/** Each lease is closed exactly once: the Jini host's own close is memoized, so the adapter is not. */
async function openBridge() {
  const app = createDesktopExpressBridge({ hostEnv: {}, express, daemonRouteHost, mountJiniRoutes });
  const { reporter } = createRecordingReporter({ iso: "2026-11-28T00:00:00Z", ids: [] });
  const prepared = await app.prepare({ reporter, authenticate: ({ authorization }) => authorization === "Bearer test-token"
    ? { allowed: true, caller: { runId: "r", principalId: "owner" } }
    : { allowed: false, status: 401, error: "missing bearer credential" } });
  prepared.mount({ routes: toolCatalogRoutes({
    host: prepared.routeHost,
    deps: { unscoped: true, catalog: { search: () => [], describe: () => null } },
  }) });
  return prepared.listen({ host: "127.0.0.1", port: 0 });
}

async function bridge(t: TestContext) {
  const lease = await openBridge();
  t.after(() => lease.close({}));
  return lease;
}

test("the Express bridge refuses an unauthenticated body before parsing and caps authenticated JSON at 4 MiB", async (t) => {
  const { url } = await bridge(t);
  const target = `${url}/api/delegated-tool-calls`;
  const headers = { "Content-Type": "application/json" };
  const anonymous = await fetch(target, { method: "POST", headers, body: "{" });
  assert.equal(anonymous.status, 401);
  assert.deepEqual(await anonymous.json(), { error: "missing bearer credential" });
  const auth = { ...headers, Authorization: "Bearer test-token" };
  const malformed = await fetch(target, { method: "POST", headers: auth, body: "{" });
  assert.equal(malformed.status, 400);
  await malformed.text();
  const oversized = await fetch(target, {
    method: "POST", headers: auth, body: JSON.stringify({ input: "x".repeat(4 * 1024 * 1024) }),
  });
  assert.equal(oversized.status, 413);
  await oversized.text();
});

test("the Express bridge applies the bound origin to the routes and leaves other routes unmounted", async (t) => {
  const { url } = await bridge(t);
  assert.equal(new URL(url).hostname, "127.0.0.1");
  assert.notEqual(new URL(url).port, "");
  const headers = { Authorization: "Bearer test-token" };
  for (const [path, origin, status] of [
    ["/api/tools/search?q=tool", url, 200],
    ["/api/tools/search?q=tool", "https://foreign.example", 403],
    ["/api/runs", url, 404],
  ] as const) {
    const response = await fetch(url + path, { headers: { ...headers, Origin: origin } });
    assert.equal(response.status, status, path);
    await response.text();
  }
});

test("an expired shutdown deadline still releases the Express listener", async () => {
  const lease = await openBridge();
  const controller = new AbortController();
  controller.abort();
  await lease.close({}, { signal: controller.signal });
  await assert.rejects(fetch(lease.url));
});

/** Keep Node's listener semantics real while controlling the OS bind/close boundary. */
async function controlledListener({ t }: { t: TestContext }, _optional = {}) {
  const server = new Server();
  const app = express();
  t.mock.method(app, "listen", () => server);
  t.mock.method(server, "address", () => ({ address: "127.0.0.1", family: "IPv4", port: 32109 }));
  const factory: typeof express = Object.assign(() => app, express);
  const { reporter } = createRecordingReporter({ iso: "2026-11-28T00:00:00Z", ids: [] });
  const prepared = await createDesktopExpressBridge({ hostEnv: {}, express: factory, daemonRouteHost, mountJiniRoutes }).prepare({
    reporter, authenticate: () => ({ allowed: true, caller: { runId: "r", principalId: "owner" } }),
  });
  return { server, prepared };
}

test("a failed loopback bind rejects with the original error and removes its listening callback", async t => {
  const { server, prepared } = await controlledListener({ t });
  const failure = new Error("loopback bind refused");
  const listening = prepared.listen({ host: "127.0.0.1", port: 0 });
  const rejected = assert.rejects(listening, error => error === failure);
  assert.equal(server.listenerCount("listening"), 1);
  server.emit("error", failure);
  await rejected;
  assert.equal(server.listenerCount("listening"), 0);
  assert.equal(server.listenerCount("error"), 0);
});

test("shutdown abort disconnects clients and removes its abort listener when close completes", async t => {
  const { server, prepared } = await controlledListener({ t });
  let complete!: (error?: Error) => void;
  t.mock.method(server, "close", (callback?: (error?: Error) => void) => { complete = callback!; return server; });
  const disconnect = t.mock.method(server, "closeAllConnections", () => {});
  const listening = prepared.listen({ host: "127.0.0.1", port: 0 });
  server.emit("listening");
  const lease = await listening;
  assert.equal(lease.url, "http://127.0.0.1:32109");
  assert.equal(server.listenerCount("error"), 0);
  const controller = new AbortController();
  const closing = lease.close({}, { signal: controller.signal });
  assert.equal(getEventListeners(controller.signal, "abort").length, 1);
  assert.equal(disconnect.mock.calls.length, 0);
  controller.abort();
  assert.equal(disconnect.mock.calls.length, 1);
  assert.deepEqual(disconnect.mock.calls[0]!.arguments, []);
  complete();
  await closing;
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});

test("a close failure rejects unchanged and still removes the shutdown listener", async t => {
  const { server, prepared } = await controlledListener({ t });
  let complete!: (error?: Error) => void;
  t.mock.method(server, "close", (callback?: (error?: Error) => void) => { complete = callback!; return server; });
  const listening = prepared.listen({ host: "127.0.0.1", port: 0 });
  server.emit("listening");
  const lease = await listening;
  const controller = new AbortController();
  const failure = new Error("listener could not close");
  const rejected = assert.rejects(lease.close({}, { signal: controller.signal }), error => error === failure);
  assert.equal(getEventListeners(controller.signal, "abort").length, 1);
  complete(failure);
  await rejected;
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});

for (const failure of [new Error("decoder fault"), "decoder unavailable", { status: "413" }, { status: 399 }, { status: 400.5 }, { status: 500 }]) {
  test(`unexpected parser failure ${JSON.stringify(failure)} is recorded and answered as 500`, async t => {
    const factory: typeof express = Object.assign(() => express(), express, {
      json: (): express.RequestHandler => (_req, _res, next) => next(failure),
    });
    const { reporter } = createRecordingReporter({ iso: "2026-11-28T00:00:00Z", ids: ["parser-fault"] });
    const record = t.mock.method(reporter, "record");
    const prepared = await createDesktopExpressBridge({ hostEnv: {}, express: factory, daemonRouteHost, mountJiniRoutes }).prepare({
      reporter, authenticate: () => ({ allowed: true, caller: { runId: "r", principalId: "owner" } }),
    });
    const lease = await prepared.listen({ host: "127.0.0.1", port: 0 });
    t.after(() => lease.close({}));
    const response = await fetch(`${lease.url}/api/tools/search`);
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: "could not read request body" });
    assert.equal(record.mock.calls.length, 1);
    assert.deepEqual(record.mock.calls[0]!.arguments, [{
      error: failure, step: "Read desktop bridge request", operation: "desktop-chat.bridge",
    }]);
  });
}

for (const status of [400, 413, 499]) {
  test(`parser status ${status} preserves the client refusal without recording a server failure`, async t => {
    const factory: typeof express = Object.assign(() => express(), express, {
      json: (): express.RequestHandler => (_req, _res, next) => next({ status }),
    });
    const { reporter } = createRecordingReporter({ iso: "2026-11-28T00:00:00Z", ids: [] });
    const record = t.mock.method(reporter, "record");
    const prepared = await createDesktopExpressBridge({ hostEnv: {}, express: factory, daemonRouteHost, mountJiniRoutes }).prepare({
      reporter, authenticate: () => ({ allowed: true, caller: { runId: "r", principalId: "owner" } }),
    });
    const lease = await prepared.listen({ host: "127.0.0.1", port: 0 });
    t.after(() => lease.close({}));
    const response = await fetch(`${lease.url}/api/tools/search`);
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { error: status === 413 ? "request body too large" : "invalid request body" });
    assert.deepEqual(record.mock.calls, []);
  });
}
