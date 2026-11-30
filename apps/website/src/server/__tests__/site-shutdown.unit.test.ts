import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";

import { createSiteShutdown } from "./helpers/unrun-site-lifecycle.js";

test("site shutdown waits for boot siblings and reports every failure before closing the store", async () => {
  const events: string[] = [];
  const httpError = new Error("HTTP close failed");
  const readinessError = new Error("settings readiness failed");
  const workError = new Error("background boot failed");
  const storeError = new Error("database close failed");
  let release!: () => void;
  const sibling = new Promise<void>(resolve => { release = resolve; }).then(() => { events.push("sibling settled"); });
  const stop = createSiteShutdown({
    appBootWork: [Promise.reject(workError), sibling],
    closeStore: async () => { events.push("store"); throw storeError; },
  }, {
    closeHttp: async () => { events.push("http"); throw httpError; },
    drainReadiness: async () => { events.push("readiness"); throw readinessError; },
  });
  let settled = false;
  const stopping = stop().catch((error: unknown) => { settled = true; return error; });
  try {
    await nextTurn();
    assert.equal(settled, false, "a rejected boot pass cannot close beneath its siblings");
    assert.deepEqual(events, ["http", "readiness"]);
  } finally { release(); }
  const error = await stopping;
  assert.ok(error instanceof AggregateError);
  assert.deepEqual(error.errors, [httpError, readinessError, workError, storeError]);
  assert.deepEqual(events, ["http", "readiness", "sibling settled", "store"]);
});

test("site shutdown shares an in-flight stop and never closes the same resources twice", async () => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const events: string[] = [];
  const stop = createSiteShutdown({
    appBootWork: [pending], closeStore: async () => { events.push("store"); },
  }, { closeHttp: async () => { events.push("http"); } });
  const first = stop();
  const second = stop();
  assert.equal(first, second, "both callers must wait for the full cleanup");
  release();
  await first;
  await stop();
  assert.deepEqual(events, ["http", "store"]);
});

test("site shutdown preserves a background rejection after releasing the store", async () => {
  const failure = new Error("widget adoption failed");
  let closed = false;
  const stop = createSiteShutdown({
    appBootWork: [Promise.reject(failure)], closeStore: async () => { closed = true; },
  });
  await assert.rejects(stop(), error => error === failure);
  assert.equal(closed, true);
  await assert.rejects(stop(), error => error === failure);
});

test("site shutdown retains every detached boot failure in registration order", async () => {
  const first = new Error("widget adoption failed");
  const second = new Error("plugin attach failed");
  let closed = false;
  const stop = createSiteShutdown({
    appBootWork: [Promise.reject(first), Promise.reject(second)],
    closeStore: async () => { closed = true; },
  });
  await assert.rejects(stop(), (error: unknown) => {
    assert.ok(error instanceof AggregateError);
    assert.deepEqual(error.errors, [first, second]);
    return true;
  });
  assert.equal(closed, true);
});
