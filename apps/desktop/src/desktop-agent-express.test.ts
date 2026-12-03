import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createRecordingReporter } from "@jini-ai/core/errors/testing";
import { isNonArrayRecord } from "@jini-ai/core/records";
import type { ServerRoute } from "@jini-ai/core/contracts/server";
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

test("the bridge closes errors from every mounted descriptor with the recorded reference", async (t) => {
  const { reporter, reports, entries } = createRecordingReporter({
    iso: "2026-11-28T00:00:00Z", ids: ["ERR-0000-0000-0000-0001", "ERR-0000-0000-0000-0002"],
  });
  const bridgeApp = createDesktopExpressBridge({ hostEnv: {}, express, daemonRouteHost, mountJiniRoutes });
  const prepared = await bridgeApp.prepare({ reporter, authenticate: () => ({ allowed: true, caller: { runId: "r", principalId: "owner" } }) });
  for (const path of ["/first", "/second"]) {
    const route: ServerRoute = { method: "GET", path, handler: async () => { throw new Error("PRIVATE_BRIDGE_ROUTE"); } };
    prepared.mount({ routes: [route] });
  }
  const lease = await prepared.listen({ host: "127.0.0.1", port: 0 });
  t.after(() => lease.close({}));
  for (const [index, path] of ["/first", "/second"].entries()) {
    const response = await fetch(lease.url + path);
    const body = { value: await response.json() };
    assert.equal(response.status, 500);
    const errorId = reports[index]?.context.incidentId;
    assert.match(errorId ?? "", /^ERR-/);
    assert.ok(isNonArrayRecord(body));
    assert.equal(body.value.errorId, errorId);
    assert.ok(JSON.stringify(entries[index]).includes(errorId!));
    assert.doesNotMatch(JSON.stringify(body.value), /PRIVATE_BRIDGE_ROUTE/);
  }
  assert.equal(reports.length, 2);
});

test("auth infrastructure failure has a reference while malformed JSON is a refusal", async (t) => {
  const { reporter, reports } = createRecordingReporter({ iso: "2026-11-28T00:00:00Z", ids: ["ERR-0000-0000-0000-0001"] });
  const bridgeApp = createDesktopExpressBridge({ hostEnv: {}, express, daemonRouteHost, mountJiniRoutes });
  const prepared = await bridgeApp.prepare({ reporter, authenticate: ({ authorization }) => {
    if (authorization === "Bearer broken") throw Object.assign(new Error("PRIVATE_AUTH"), { status: 400 });
    return { allowed: true, caller: { runId: "r", principalId: "owner" } };
  } });
  const lease = await prepared.listen({ host: "127.0.0.1", port: 0 });
  t.after(() => lease.close({}));
  const malformed = await fetch(lease.url, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{" });
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), { error: "invalid request body" });
  assert.equal(reports.length, 0);
  const broken = await fetch(lease.url, { headers: { Authorization: "Bearer broken" } });
  assert.equal(broken.status, 500);
  assert.deepEqual(await broken.json(), { error: "Tovu could not complete the assistant request. Try again.", errorId: "ERR-0000-0000-0000-0001" });
  assert.equal(reports.length, 1);
  assert.equal(reports[0]?.context.incidentId, "ERR-0000-0000-0000-0001");
});
