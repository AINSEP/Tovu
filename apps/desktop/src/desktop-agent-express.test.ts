import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { getEventListeners, once } from "node:events";
import { createServer } from "node:http";
import express from "express";
import { createRecordingReporter } from "@jini-ai/core/errors/testing";
import { toolCatalogRoutes } from "@jini-ai/daemon/http";
import { daemonRouteHost, mountJiniRoutes } from "../../website/src/platform/express/jini-routes.ts";
import { createDesktopExpressBridge } from "./desktop-agent-express.ts";

/** Each lease is closed exactly once: the Jini host's own close is memoized, so the adapter is not. */
async function openBridge({ expressPort = express }: { expressPort?: typeof express } = {}, _optional = {}) {
  const app = createDesktopExpressBridge({ hostEnv: {}, express: expressPort, daemonRouteHost, mountJiniRoutes });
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

test("a bind failure rejects with the server error and removes the listening callback", { timeout: 5_000 }, async (t) => {
  const occupied = createServer();
  occupied.listen(0, "127.0.0.1");
  await once(occupied, "listening");
  t.after(() => new Promise<void>((resolve, reject) => {
    occupied.close(error => error ? reject(error) : resolve());
  }));
  const address = occupied.address();
  assert.notEqual(address, null);
  assert.notEqual(typeof address, "string");
  if (!address || typeof address === "string") throw new Error("expected a TCP address");
  const failedServer = createServer();
  const expressPort = Object.assign(() => {
    const app = express();
    // Use a real occupied socket so Node supplies the asynchronous bind failure.
    t.mock.method(app, "listen", () => failedServer.listen(address.port, "127.0.0.1"));
    return app;
  }, express);
  await assert.rejects(openBridge({ expressPort }), {
    code: "EADDRINUSE", syscall: "listen", address: "127.0.0.1", port: address.port,
    message: `listen EADDRINUSE: address already in use 127.0.0.1:${address.port}`,
  });
  assert.equal(failedServer.listenerCount("listening"), 0);
  assert.equal(failedServer.listenerCount("error"), 0);
});

test("closing an already closed lease propagates the server error and removes the abort listener", async () => {
  const lease = await openBridge();
  await lease.close({});
  const controller = new AbortController();
  await assert.rejects(lease.close({}, { signal: controller.signal }), {
    code: "ERR_SERVER_NOT_RUNNING", message: "Server is not running.",
  });
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});

test("aborting a pending shutdown disconnects an active request and removes the abort listener", { timeout: 5_000 }, async (t) => {
  let requestArrived = () => {};
  const arrived = new Promise<void>(resolve => { requestArrived = resolve; });
  const expressPort = Object.assign(() => {
    const app = express();
    app.get("/pending", (_req, _res) => { requestArrived(); });
    return app;
  }, express);
  const lease = await openBridge({ expressPort });
  const client = new AbortController();
  const controller = new AbortController();
  let closing: ReturnType<typeof lease.close> | undefined;
  t.after(async () => {
    client.abort();
    controller.abort();
    await (closing ?? lease.close({}, { signal: controller.signal }));
  });
  const response = fetch(`${lease.url}/pending`, { signal: client.signal });
  // Attach the rejection assertion before forcing the connection to close.
  const disconnected = assert.rejects(response, { name: "TypeError", message: "fetch failed" });
  await arrived;
  closing = lease.close({}, { signal: controller.signal });
  assert.equal(getEventListeners(controller.signal, "abort").length, 1);
  controller.abort();
  await Promise.all([closing, disconnected]);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});

for (const [name, error, status, body, reported] of [
  ["missing status", new Error("private parser failure"), 500, "could not read request body", true],
  ["non-Error failure", "private parser failure", 500, "could not read request body", true],
  ["string status", { status: "400" }, 500, "could not read request body", true],
  ["fractional status", { status: 400.5 }, 500, "could not read request body", true],
  ["status below 400", { status: 399 }, 500, "could not read request body", true],
  ["status at 500", { status: 500 }, 500, "could not read request body", true],
  ["first client status", { status: 400 }, 400, "invalid request body", false],
  ["last client status", { status: 499 }, 499, "invalid request body", false],
  ["oversized body status", { status: 413 }, 413, "request body too large", false],
] as const) {
  test(`parser errors with ${name} return the bounded response and report only unexpected failures`, async (t) => {
    // Only the injected parser fails; real Express dispatches to the bridge's error middleware.
    const expressPort = Object.assign(() => express(), express, {
      json: (): express.RequestHandler => (_req, _res, next) => next(error),
    });
    const { reporter } = createRecordingReporter({ iso: "2026-11-28T00:00:00Z", ids: ["parser-failure"] });
    const records = t.mock.method(reporter, "record");
    const app = createDesktopExpressBridge({ hostEnv: {}, express: expressPort, daemonRouteHost, mountJiniRoutes });
    const prepared = await app.prepare({ reporter,
      authenticate: () => ({ allowed: true, caller: { runId: "r", principalId: "owner" } }),
    });
    const lease = await prepared.listen({ host: "127.0.0.1", port: 0 });
    t.after(() => lease.close({}));
    const response = await fetch(`${lease.url}/parser-error`, { method: "POST" });
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { error: body });
    assert.deepEqual(records.mock.calls.map(call => call.arguments), reported ? [[{
      error, step: "Read desktop bridge request", operation: "desktop-chat.bridge",
    }]] : []);
  });
}
