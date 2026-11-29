import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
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
