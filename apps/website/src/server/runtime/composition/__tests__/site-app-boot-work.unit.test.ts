import assert from "node:assert/strict";
import test from "node:test";

import { deferredBootWork, trackTestBootWork } from "./helpers/boot-work.js";
import { trackByokBootWork } from "../site-app-boot-work.js";

type RouteDeps = Parameters<typeof trackByokBootWork>[0]["routeDeps"];

function trackingFixture(_required: Record<string, never>, _optional = {}) {
  // The registry treats deps solely as an opaque object identity, without calling its ports.
  const routeDeps = {} as RouteDeps;
  const otherDeps = {} as RouteDeps;
  const bootWorkByDeps = new WeakMap<RouteDeps, Set<Promise<void>>>();
  const pending = new Set<Promise<void>>();
  const otherPending = new Set<Promise<void>>();
  bootWorkByDeps.set(routeDeps, pending);
  bootWorkByDeps.set(otherDeps, otherPending);
  return { routeDeps, bootWorkByDeps, pending, otherPending };
}

test("serving boot work is tracked without an observer and success removes only its own pass", async () => {
  const { routeDeps, bootWorkByDeps, pending, otherPending } = trackingFixture({});
  const first = deferredBootWork({});
  const second = deferredBootWork({});
  trackTestBootWork({ routeDeps, bootWorkByDeps, work: first.work });
  trackTestBootWork({ routeDeps, bootWorkByDeps, work: second.work });
  assert.equal(pending.size, 2);
  assert.equal(pending.has(first.work), true);
  assert.equal(pending.has(second.work), true);
  assert.equal(otherPending.size, 0, "another site's collector receives no work");
  first.resolve();
  await first.work;
  assert.equal(pending.size, 1);
  assert.equal(pending.has(second.work), true, "settling one app must not untrack another app");
  second.resolve();
  await second.work;
  assert.equal(pending.size, 0);
});

test("a rejected boot pass leaves the collector and preserves the original rejection", async () => {
  const { routeDeps, bootWorkByDeps, pending } = trackingFixture({});
  const pass = deferredBootWork({});
  const failure = new Error("installed extension catalog unavailable");
  trackTestBootWork({ routeDeps, bootWorkByDeps, work: pass.work });
  assert.equal(pending.size, 1);
  assert.equal(pending.has(pass.work), true);
  const rejected = assert.rejects(pass.work, error => error === failure);
  pass.reject(failure);
  await rejected;
  assert.equal(pending.size, 0, "failed work cannot strand the store's shutdown drain");
});

test("the observer sees the original promise after it has entered the collector", async () => {
  const { routeDeps, bootWorkByDeps, pending } = trackingFixture({});
  const pass = deferredBootWork({});
  const observed: Promise<void>[] = [];
  trackTestBootWork({ routeDeps, bootWorkByDeps, work: pass.work }, {
    onBootWork: ({ work }) => {
      assert.equal(pending.size, 1);
      assert.equal(pending.has(work), true, "registration precedes the shutdown observer");
      observed.push(work);
    },
  });
  assert.equal(observed.length, 1);
  assert.equal(observed[0], pass.work);
  pass.resolve();
  await pass.work;
  assert.equal(pending.size, 0);
});

test("a composition with no collector still reports readiness to its observer", async () => {
  const { routeDeps } = trackingFixture({});
  const bootWorkByDeps = new WeakMap<RouteDeps, Set<Promise<void>>>();
  const pass = deferredBootWork({});
  const observed: Promise<void>[] = [];
  trackTestBootWork({ routeDeps, bootWorkByDeps, work: pass.work }, {
    onBootWork: ({ work }) => { observed.push(work); },
  });
  assert.equal(observed.length, 1);
  assert.equal(observed[0], pass.work);
  pass.resolve();
  await pass.work;
  assert.equal(bootWorkByDeps.has(routeDeps), false, "tracking cannot invent a store lifetime");
});

test("a rejected boot pass with no collector remains observable without creating a collector", async () => {
  const { routeDeps } = trackingFixture({});
  const bootWorkByDeps = new WeakMap<RouteDeps, Set<Promise<void>>>();
  const pass = deferredBootWork({});
  const observed: Promise<void>[] = [];
  trackTestBootWork({ routeDeps, bootWorkByDeps, work: pass.work }, {
    onBootWork: ({ work }) => { observed.push(work); },
  });
  const failure = new Error("tool surface preparation failed");
  assert.equal(observed.length, 1);
  assert.equal(observed[0], pass.work);
  const rejected = assert.rejects(pass.work, error => error === failure);
  pass.reject(failure);
  await rejected;
  assert.equal(bootWorkByDeps.has(routeDeps), false);
});
