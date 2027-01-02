/** @file An accepted deploy becomes confirmed only when the provider reports that very deploy healthy. */
import { resolvePublishHistoryListLimit } from '@tovu/contracts/publish-history-list-limit';
import { InMemoryPublishHistoryStore, listPublishDestinations } from "@jini-ai/devops/deploy/site/static-publish/publish-history";
import { loadBundledDeployTargets } from "../../deploy-targets/__tests__/bundled-deploy-targets.fixture.js";
import assert from "node:assert/strict";
import test from "node:test";
import { runDeploy, runDeployOps } from '#src/features/deployments/deploy-ops/__tests__/ops-bindings.support';
import type { DeployOpsStatus } from "@jini-ai/devops/deploy";
import { openContentDb } from "#src/platform/db/sqlite/content-db";
import { workspaces } from "#src/platform/db/schema.sqlite";
import { SqlitePublishHistoryStore } from "#src/platform/db/sqlite/publish-history-repo.sqlite";
import type { PublishHistoryStore } from "@jini-ai/devops/deploy/site/static-publish/publish-history";
import { readPublishHistory } from "../../publish-history-read.js";
import { fixture } from "./example-ops-fixture.js";

const observed = (extra: Partial<DeployOpsStatus>): DeployOpsStatus => ({ platform: "example-host", target: "shop", state: "healthy",
  summary: "read", items: [], checkedAt: "2026-10-18T00:00:00Z", ...extra });

async function acceptedDeploy({ historyStore = new InMemoryPublishHistoryStore({ peerKind: "tovu-peer", resolvePublishHistoryListLimit }) }: {
  historyStore?: PublishHistoryStore;
} = {}) {
  const f = await fixture();
  const platform = f.registry.get("example-host");
  assert.ok(platform, "the deployment fixture supplies a platform");
  platform.module.deploy = async () => ({ platform: "example-host", target: "shop", started: true, summary: "accepted", runId: "42" });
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

test("concurrent healthy reports append one confirmation to the SQLite ledger", async t => {
  const db = openContentDb({ filePath: ":memory:" });
  t.after(() => db.$client.close());
  db.insert(workspaces).values({ id: "ws", name: "Site", slug: "site", createdAt: "2026-10-18T00:00:00Z" }).run();
  const historyStore = new SqlitePublishHistoryStore({ store: db });
  const f = await acceptedDeploy({ historyStore });
  const healthy = observed({ url: "https://live.example.test/" });

  await Promise.all([f.report(healthy, "42"), f.report(healthy, "42")]);

  const rows = await historyStore.list({ workspaceId: "ws" });
  assert.deepEqual(rows.map(({ status }) => status), ["confirmed", "started"], "the same deploy must be confirmed only once");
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

for (const [state, outcome] of [["healthy", "confirmed"], ["failing", "failed"], ["stopped", "stopped"], ["deploying", "accepted"]] as const) {
  test(`accepted deployment automatically follows a queued run to ${state} with bounded reads`, async t => {
    const f = await fixture();
    const platform = f.registry.get("example-host");
    assert.ok(platform, "The fixture platform must be installed");
    const store = new InMemoryPublishHistoryStore({ peerKind: "tovu-peer", resolvePublishHistoryListLimit });
    const deps = { ...f.deps, publishHistoryStore: store };
    let calls = 0;
    platform.module.deploy = async () => ({ platform: "example-host", target: "shop", started: true, summary: "queued", runId: "42" });
    platform.module.status = async (_ctx, input) => {
      assert.equal(input.runId, "42");
      calls++;
      return observed({ state: calls === 1 ? "deploying" : state });
    };
    t.mock.timers.enable({ apis: ["setTimeout"] });
    await runDeploy({ deps, input: { platform: "example-host", target: "shop" } });
    assert.equal(calls, 0);
    for (let i = 0; i < 10; i++) {
      t.mock.timers.tick(15_000);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(calls, Math.min(i + 1, state === "deploying" ? 6 : 2));
    }
    assert.deepEqual((await readPublishHistory({ store, workspaceId: "ws" })).map(row => row.status), [outcome]);
  });
}
