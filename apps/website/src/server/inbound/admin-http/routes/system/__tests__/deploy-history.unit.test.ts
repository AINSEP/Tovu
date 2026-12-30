import assert from "node:assert/strict";
import test from "node:test";

import { InMemoryPublishHistoryStore } from "@jini-ai/devops/deploy/site/static-publish/publish-history";
import { resolvePublishHistoryListLimit } from "@tovu/contracts/publish-history-list-limit";
import express from "express";

import { buildDeploymentsRegistrations } from "#src/features/deployments/tool-registrations";
import { createCapturingResponse, extractRouteHandler } from "#src/server/__tests__/helpers/http-test-server";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { deployHistoryRoute, registerAdminDeployHistoryRoute } from "#src/server/inbound/admin-http/routes/system/deploy-history";

/** Deploy rows reach the admin route and the assistant, and "started" is never shown as live. */
const WS = "ws-history";
const PATH = "/api/admin/v1/workspaces/:workspaceId/system/deploy-history";

async function seeded(): Promise<InMemoryPublishHistoryStore> {
  const store = new InMemoryPublishHistoryStore({ peerKind: "tovu-peer", resolvePublishHistoryListLimit });
  const row = { reachable: false, status: "started", url: "", triggeredBy: "agent_tool" as const };
  await store.recordSuccess({ workspaceId: WS, entry: { ...row, kind: "deploy", target: "host-a", projectName: "first", publishedAt: "2026-12-01T00:00:00.000Z" } });
  await store.recordSuccess({ workspaceId: WS, entry: { target: "host-b", projectName: "site", url: "https://example.test", reachable: true, status: "ready", publishedAt: "2026-12-02T00:00:00.000Z", triggeredBy: "admin_ui" } });
  await store.recordSuccess({ workspaceId: WS, entry: { ...row, kind: "deploy", target: "host-a", projectName: "second", publishedAt: "2026-12-03T00:00:00.000Z" } });
  return store;
}

async function get(store: InMemoryPublishHistoryStore, granted: string[], { commitSha }: { commitSha?: string } = {}) {
  const app = express();
  registerAdminDeployHistoryRoute({ errors: createRouteIncidentReporter().errors, app, deps: {
    workspaceId: WS, publishHistoryStore: store, authorize: async ({ permission }) => ({ allowed: granted.includes(permission), reason: "no_grant" }),
  } }, { commitSha });
  const { res, capture } = createCapturingResponse();
  res.locals.principal = { id: "owner" };
  await extractRouteHandler(app, "get", PATH)({ query: {}, params: { workspaceId: WS } }, res);
  return capture;
}

test("deploy history lists only deploys, newest first, as accepted rather than live", async () => {
  const reply = await get(await seeded(), ["system.read"]);
  assert.equal(reply.statusCode, 200);
  const { deploys } = reply.jsonBody as { deploys: Array<Record<string, unknown>> };
  assert.deepEqual(deploys.map(row => [row.projectName, row.status, "reachable" in row]), [["second", "accepted", false], ["first", "accepted", false]]);
});

test("deploy history returns the booted build ledger and the current process commit", async () => {
  const commitSha = "b".repeat(40);
  const bootedBuilds = [{ commitSha: "a".repeat(40), publishedAt: "2026-12-02T00:00:00.000Z" }];
  const store = Object.assign(await seeded(), { listBootedBuilds: async () => bootedBuilds });
  const reply = await get(store, ["system.read"], { commitSha });
  assert.equal(reply.statusCode, 200);
  const body = reply.jsonBody as { bootedBuilds: unknown; runningBuild: unknown };
  assert.deepEqual(body.bootedBuilds, bootedBuilds);
  assert.deepEqual(body.runningBuild, { commitSha });
});

test("deploy history needs system.read", async () => {
  assert.equal((await get(await seeded(), [])).statusCode, 403);
});

test("the deploy history handler refuses to read the store when it is handed no authorizer", async () => {
  const store = await seeded();
  let reads = 0;
  const countingStore = { list: async (...args: Parameters<typeof store.list>) => { reads++; return store.list(...args); } };
  await assert.rejects(
    async () => deployHistoryRoute.handle({ input: {}, deps: { workspaceId: WS, publishHistoryStore: countingStore } } as never, { signal: new AbortController().signal }),
    /deploy-history route has no authorizer/,
  );
  assert.equal(reads, 0, "no deploy row is read without an authorization decision");
});

test("the assistant reads deploys and static publishes from the same history", async () => {
  const tool = buildDeploymentsRegistrations({
    workspaceId: WS, publishHistoryStore: await seeded(), clock: { nowMs: () => 0 }, exportOutputRootDir: "unused",
    authorize: async () => ({ allowed: true, reason: "test-grant" }), exportSiteBound: async () => assert.fail("must not export"),
  }, { disableServerForms: async () => assert.fail("must not export") }).find(registration => registration.descriptor.id === "deployment_get_publish_history");
  assert.ok(tool, "the deploy history tool is registered");
  const result = await tool.handler({ principal: { id: "owner", kind: "user" }, signal: new AbortController().signal, input: {} } as never) as { entries: Array<Record<string, unknown>> };
  assert.deepEqual(result.entries.map(row => [row.kind, row.status]), [["deploy", "accepted"], ["static", "ready"], ["deploy", "accepted"]]);
});

function historyTool(store: InMemoryPublishHistoryStore) {
  const tool = buildDeploymentsRegistrations({
    workspaceId: WS, publishHistoryStore: store, clock: { nowMs: () => 0 }, exportOutputRootDir: "unused",
    authorize: async () => ({ allowed: true, reason: "test-grant" }), exportSiteBound: async () => assert.fail("must not export"),
  }, { disableServerForms: async () => assert.fail("must not export") }).find(registration => registration.descriptor.id === "deployment_get_publish_history");
  assert.ok(tool, "the deploy history tool is registered");
  return (input: object) => tool.handler({ principal: { id: "owner", kind: "user" }, signal: new AbortController().signal, input } as never) as Promise<{ entries: unknown[]; more?: string }>;
}

test("the assistant is told when older publishes were left out", async () => {
  const call = historyTool(await seeded());
  const shortened = await call({ limit: 2 });
  assert.equal(shortened.entries.length, 2);
  assert.match(shortened.more ?? "", /newest 2 .*larger limit/);
  assert.equal((await call({ limit: 3 })).more, undefined);
});

/** `count` app deploys; with `confirmed`, each also has the confirmation row that hides its acceptance row. */
async function deploysStore({ count, confirmed }: { count: number; confirmed: boolean }): Promise<InMemoryPublishHistoryStore> {
  const store = new InMemoryPublishHistoryStore({ peerKind: "tovu-peer", resolvePublishHistoryListLimit });
  for (let i = 0; i < count; i++) {
    const entry = { kind: "deploy" as const, target: "host-a", projectName: "app", deploymentId: `d${i}`, url: "", reachable: false,
      triggeredBy: "agent_tool" as const, publishedAt: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString() };
    await store.recordSuccess({ workspaceId: WS, entry: { ...entry, status: "started" } });
    if (confirmed) await store.recordSuccess({ workspaceId: WS, entry: { ...entry, status: "confirmed" } });
  }
  return store;
}

test("a history longer than the store's page says so even at the largest limit", async () => {
  const atMaximum = await historyTool(await deploysStore({ count: 201, confirmed: false }))({ limit: 200 });
  assert.equal(atMaximum.entries.length, 200);
  assert.match(atMaximum.more ?? "", /newest 200 history records.*larger limit will not/);
  assert.equal((await historyTool(await deploysStore({ count: 199, confirmed: false }))({ limit: 200 })).more, undefined);
});

test("a full page whose repeated acceptance rows are hidden still says older publishes may exist", async () => {
  const result = await historyTool(await deploysStore({ count: 101, confirmed: true }))({ limit: 150 });
  assert.equal(result.entries.length, 100);
  assert.match(result.more ?? "", /older publishes may exist/);
});
