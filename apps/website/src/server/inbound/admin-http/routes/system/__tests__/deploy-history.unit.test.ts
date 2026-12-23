import assert from "node:assert/strict";
import test from "node:test";

import { InMemoryPublishHistoryStore } from "@jini-ai/devops/deploy/site/static-publish/publish-history";
import { resolvePublishHistoryListLimit } from "@tovu/contracts/publish-history-list-limit";
import express from "express";

import { buildDeploymentsRegistrations } from "#src/features/deployments/tool-registrations";
import { createCapturingResponse, extractRouteHandler } from "#src/server/__tests__/helpers/http-test-server";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { registerAdminDeployHistoryRoute } from "#src/server/inbound/admin-http/routes/system/deploy-history";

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

async function get(store: InMemoryPublishHistoryStore, granted: string[]) {
  const app = express();
  registerAdminDeployHistoryRoute({ errors: createRouteIncidentReporter().errors, app, deps: {
    workspaceId: WS, publishHistoryStore: store, authorize: async ({ permission }) => ({ allowed: granted.includes(permission), reason: "no_grant" }),
  } });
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

test("deploy history needs system.read", async () => {
  assert.equal((await get(await seeded(), [])).statusCode, 403);
});

test("the assistant reads deploys and static publishes from the same history", async () => {
  const tool = buildDeploymentsRegistrations({
    workspaceId: WS, publishHistoryStore: await seeded(), clock: { nowMs: () => 0 }, exportOutputRootDir: "unused",
    authorize: async () => ({ allowed: true, reason: "test-grant" }), exportSiteBound: async () => assert.fail("must not export"),
  }).find(registration => registration.descriptor.id === "deployment_get_publish_history");
  assert.ok(tool);
  const result = await tool.handler({ principal: { id: "owner", kind: "user" }, signal: new AbortController().signal, input: {} } as never) as { entries: Array<Record<string, unknown>> };
  assert.deepEqual(result.entries.map(row => [row.kind, row.status]), [["deploy", "accepted"], ["static", "ready"], ["deploy", "accepted"]]);
});

test("the assistant is told when older publishes were left out", async () => {
  const tool = buildDeploymentsRegistrations({
    workspaceId: WS, publishHistoryStore: await seeded(), clock: { nowMs: () => 0 }, exportOutputRootDir: "unused",
    authorize: async () => ({ allowed: true, reason: "test-grant" }), exportSiteBound: async () => assert.fail("must not export"),
  }).find(registration => registration.descriptor.id === "deployment_get_publish_history");
  assert.ok(tool);
  const call = (input: object) => tool.handler({ principal: { id: "owner", kind: "user" }, signal: new AbortController().signal, input } as never) as Promise<{ entries: unknown[]; more?: string }>;
  const shortened = await call({ limit: 2 });
  assert.equal(shortened.entries.length, 2);
  assert.match(shortened.more ?? "", /newest 2 /);
  assert.equal((await call({ limit: 3 })).more, undefined);
});
