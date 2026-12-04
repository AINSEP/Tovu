import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { test } from "node:test";

import { createRouteDeps } from "../app.js";
import { createServingApp } from "../serving-app.js";

/**
 * @file `createServingApp` schedules the pre-bound due-bindings DNS sweep on its own interval and
 * hands back the handle both serving boot paths stop (`serving-app-boot-wiring.unit.test.ts` pins
 * that). The hermetic root pre-binds none, so tests run no DNS sweep unless one is injected.
 */

async function waitFor(condition: () => boolean, timeoutMs: number): Promise<void> {
  for (let waited = 0; !condition() && waited < timeoutMs; waited += 10) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test("createServingApp runs an injected due-bindings sweep on the injected interval and stops it", async () => {
  const deps = createRouteDeps();
  assert.equal(deps.verifyDueDomainBindings, undefined, "the hermetic root has no sweep");
  const limits: number[] = [];
  deps.verifyDueDomainBindings = async ({ limit }) => { limits.push(limit); return []; };
  const { domainBindingSweeper, webhookDeliveryWorker, outboxDrainer, trashSweeper } = createServingApp(deps, { domainBindingSweepIntervalMs: 10 });
  try {
    await waitFor(() => limits.length >= 1, 2_000);
    assert.equal(limits[0], 10);
  } finally {
    await domainBindingSweeper.stop();
    await webhookDeliveryWorker.stop();
    await outboxDrainer.stop();
    await trashSweeper.stop({});
  }
  const afterStop = limits.length;
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(limits.length, afterStop, "no sweep after stop");
});

test("a due-bindings pass traces domain.bindings.sweep once", async () => {
  const deps = createRouteDeps(), names: string[] = [], limits: number[] = [];
  deps.verifyDueDomainBindings = async ({ limit }) => { limits.push(limit); return []; };
  deps.tracker = {
    ...deps.tracker,
    async trace({ name, run }) { names.push(name); return run({ setOutcome() {} }); },
  };
  const { domainBindingSweeper, webhookDeliveryWorker, outboxDrainer, trashSweeper } = createServingApp(deps);
  try {
    await domainBindingSweeper.tick();
    assert.deepEqual(names, ["domain.bindings.sweep"]);
    assert.deepEqual(limits, [10]);
  } finally {
    await domainBindingSweeper.stop();
    await webhookDeliveryWorker.stop();
    await outboxDrainer.stop();
    await trashSweeper.stop({});
  }
});

test("an absent due-bindings sweep retains the idle handle without a trace", async () => {
  const deps = createRouteDeps(), names: string[] = [];
  assert.equal(deps.verifyDueDomainBindings, undefined);
  deps.tracker = {
    ...deps.tracker,
    async trace({ name, run }) { names.push(name); return run({ setOutcome() {} }); },
  };
  const { domainBindingSweeper, webhookDeliveryWorker, outboxDrainer, trashSweeper } = createServingApp(deps, { domainBindingSweepIntervalMs: 0 });
  try {
    await domainBindingSweeper.tick();
    assert.deepEqual(names, []);
  } finally {
    await domainBindingSweeper.stop();
    await webhookDeliveryWorker.stop();
    await outboxDrainer.stop();
    await trashSweeper.stop({});
  }
});

test("go-live records a failed enqueue and publishes it once on the next sweep", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const deps = createRouteDeps();
  const incidents: unknown[] = [];
  const enqueued = new Set<string>();
  const postId = "12345678-0000-4000-8000-123456789abc";
  let writes = 0;
  let listFails = false;
  deps.tracker = { ...deps.tracker, error: (_, options) => incidents.push(options?.context) };
  deps.postGoLiveCandidates = { async listGoLiveCandidates() {
    if (listFails) throw new Error("candidates could not be listed");
    return [{ id: postId, workspaceId: deps.workspaceId, kind: "post", status: "published",
      updatedAt: "2026-10-21T10:00:00.000Z", publishAt: "2026-10-21T11:00:00.000Z" }];
  } };
  deps.outbox = { ...deps.outbox, async enqueue({ id }) {
    if (++writes === 1) throw new Error("enqueue failed");
    enqueued.add(id);
  } };
  const serving = createServingApp(deps);
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(incidents.length, 1);
    assert.match(JSON.stringify(incidents[0]), /"operation":"post.go_live.sweep".*ERR-/);
    assert.ok(JSON.stringify(incidents[0]).includes(postId));
    assert.equal(enqueued.size, 0);
    t.mock.timers.tick(60_000);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(writes, 2);
    assert.equal(enqueued.size, 1);
    assert.equal(incidents.length, 1);
    listFails = true;
    t.mock.timers.tick(60_000);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(incidents.length, 2);
    assert.doesNotMatch(JSON.stringify(incidents[1]), /postId/);
  } finally {
    await serving.postGoLiveSweep.stop();
    await serving.themeWatcher.stop();
    await serving.domainBindingSweeper.stop();
    await serving.trashSweeper.stop({});
    await serving.webhookDeliveryWorker.stop();
    await serving.outboxDrainer.stop();
  }
});
