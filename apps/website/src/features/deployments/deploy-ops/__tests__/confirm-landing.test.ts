/** @file An accepted deploy becomes confirmed only when the provider reports that very deploy healthy. */
import { resolvePublishHistoryListLimit } from '@tovu/contracts/publish-history-list-limit';
import { InMemoryPublishHistoryStore, listPublishDestinations } from "@jini-ai/devops/deploy/site/static-publish/publish-history";
import { loadBundledDeployTargets } from "../../deploy-targets/__tests__/bundled-deploy-targets.fixture.js";
import assert from "node:assert/strict";
import test from "node:test";
import { runDeploy, runDeployOps } from '#src/features/deployments/deploy-ops/__tests__/ops-bindings.support';
import type { DeployOpsStatus } from "@jini-ai/devops/deploy";
import { readPublishHistory } from "../../publish-history-read.js";
import { fixture } from "./example-ops-fixture.js";

const observed = (extra: Partial<DeployOpsStatus>): DeployOpsStatus => ({ platform: "example-host", target: "shop", state: "healthy",
  summary: "read", items: [], checkedAt: "2026-10-18T00:00:00Z", ...extra });

async function acceptedDeploy() {
  const f = await fixture();
  const platform = f.registry.get("example-host");
  assert.ok(platform, "the deployment fixture supplies a platform");
  platform.module.deploy = async () => ({ platform: "example-host", target: "shop", started: true, summary: "accepted", runId: "42" });
  const historyStore = new InMemoryPublishHistoryStore({ peerKind: "tovu-peer", resolvePublishHistoryListLimit });
  const deps = { ...f.deps, publishHistoryStore: historyStore };
  await runDeploy({ deps, input: { platform: "example-host", target: "shop" } });
  const report = async (answer: DeployOpsStatus, runId?: string) => {
    platform.module.status = async () => answer;
    await runDeployOps({ deps, input: { platform: "example-host", target: "shop", ...(runId ? { runId } : {}) }, operation: "status" });
  };
  const destinations = async () => listPublishDestinations({ workspaceId: "ws", historyStore, registry: await loadBundledDeployTargets(), peers: [], peerKind: "tovu-peer" });
  return { historyStore, report, destinations };
}

test("a healthy report of this deploy confirms it, once", async () => {
  const f = await acceptedDeploy();
  await f.report(observed({ url: "https://live.example.test/" }), "42");
  await f.report(observed({ url: "https://live.example.test/" }), "42");

  const [destination] = await f.destinations();
  assert.equal(destination && "status" in destination ? destination.status : undefined, "confirmed");
  assert.equal(destination?.url, "https://live.example.test/");
  assert.equal((await f.historyStore.list({ workspaceId: "ws" })).length, 2);
  assert.deepEqual((await readPublishHistory({ store: f.historyStore, workspaceId: "ws" })).map(row => row.status), ["confirmed"]);
});

test("without a run id, a report naming this deploy as its first item confirms it", async () => {
  const f = await acceptedDeploy();
  await f.report(observed({ items: [{ id: "42", state: "live" }] }));
  assert.equal((await f.historyStore.list({ workspaceId: "ws" }))[0]?.status, "confirmed");
});

test("anything short of a healthy report of this deploy leaves it unconfirmed", async () => {
  const f = await acceptedDeploy();
  for (const state of ["deploying", "failing", "stopped", "unknown"] as const) await f.report(observed({ state }), "42");
  await f.report(observed({}), "41");
  await f.report(observed({ items: [{ id: "41", state: "live" }] }));
  await f.report(observed({}));
  const history = await f.historyStore.list({ workspaceId: "ws" });
  assert.deepEqual(history.map(row => [row.status, row.reachable]), [["started", false]]);
});
