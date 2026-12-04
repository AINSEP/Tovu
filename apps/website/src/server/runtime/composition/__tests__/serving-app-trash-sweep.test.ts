import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { TrashSweepReport } from "@jini-ai/cms/trash";

import { createRouteDeps } from "../app.js";
import { createServingApp } from "../serving-app.js";

test("trash purge records one failed operation and incident, then succeeds on its existing timer", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const deps = createRouteDeps();
  const spans: string[] = [];
  const incidents: unknown[] = [];
  const failure = new Error("disk failure");
  const report: TrashSweepReport = { claimed: 0, purged: 0, results: [] };
  let passes = 0;
  let trackedResult: unknown;
  deps.sweepTrash = async () => { if (++passes === 1) throw failure; return report; };
  deps.observability = { ...deps.observability, trackOperation({ name }) {
    return { run: work => {
      const result = work();
      if (result instanceof Promise) void result.then(value => { trackedResult = value; }, () => {});
      return result;
    }, end: ({ outcome }) => spans.push(`${name}:${outcome}`) };
  } };
  deps.tracker = { ...deps.tracker, error: (_, options) => incidents.push(options?.context) };
  const serving = createServingApp(deps, { trashSweepIntervalMs: 10 });
  try {
    t.mock.timers.tick(0);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(spans, ["trash.purge:failed"]);
    assert.equal(incidents.length, 1);
    assert.match(JSON.stringify(incidents[0]), /"operation":"trash.purge".*ERR-/);
    t.mock.timers.tick(10);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(passes, 2);
    assert.equal(trackedResult, report);
    assert.deepEqual(spans, ["trash.purge:failed", "trash.purge:completed"]);
    assert.equal(incidents.length, 1);
  } finally {
    await serving.webhookDeliveryWorker.stop();
    await serving.outboxDrainer.stop();
    await serving.trashSweeper.stop({});
    await serving.themeWatcher.stop();
    await serving.domainBindingSweeper.stop();
  }
});
