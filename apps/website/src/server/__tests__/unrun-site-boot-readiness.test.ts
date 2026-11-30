import assert from "node:assert/strict";
import test from "node:test";

import { drainBootReadiness, type BootReadiness } from "./helpers/unrun-site-boot.js";
import { createSiteShutdown } from "./helpers/unrun-site-lifecycle.js";

/**
 * @file `drainBootReadiness` must hold teardown until every boot promise has settled. It used to skip
 * `pluginRuntimeReady`, so a site closed before its plugins attached could race the attach's writes,
 * and `legacyPublishCredentialsReady`, so every teardown closed the store under the boot copy of
 * legacy publish credentials ("copyPublishCredentialsToVendorTable failed at boot: The database
 * connection is not open").
 */

const READINESS_KEYS = [
  "identityReady",
  "settingsReady",
  "seoReady",
  "commentsReady",
  "commentsSettingsReady",
  "executionSettingsReady",
  "settingsUiTabsReady",
  "analyticsSettingsReady",
  "siteTitleReady",
  "pluginRuntimeReady",
  "legacyPublishCredentialsReady",
] as const satisfies readonly (keyof BootReadiness)[];

for (const held of READINESS_KEYS) {
  test(`drainBootReadiness waits for ${held}`, async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => (release = resolve));
    const readiness = Object.fromEntries(READINESS_KEYS.map((key) => [key, key === held ? pending : Promise.resolve()])) as BootReadiness;

    let drained = false;
    const draining = drainBootReadiness(readiness).then(() => (drained = true));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(drained, false, `drained before ${held} settled`);

    release();
    await draining;
    assert.equal(drained, true);
  });
}

function readinessWith(
  { promises }: { promises: Partial<Record<keyof BootReadiness, Promise<void>>> }, _optional = {},
): BootReadiness {
  return Object.fromEntries(READINESS_KEYS.map(key => [key, promises[key] ?? Promise.resolve()])) as BootReadiness;
}

test("drainBootReadiness retains rejection values without flattening or dropping undefined", async () => {
  const nested = new AggregateError([new Error("plugin attach failed")], "plugin readiness failed");
  const readiness = readinessWith({ promises: {
    identityReady: Promise.reject(undefined),
    settingsReady: Promise.reject("settings seed failed"),
    pluginRuntimeReady: Promise.reject(nested),
  } });
  await assert.rejects(drainBootReadiness(readiness), (error: unknown) => {
    assert.ok(error instanceof AggregateError);
    assert.equal(error.message, "Site boot readiness passes failed");
    assert.deepEqual(error.errors, [undefined, "settings seed failed", nested]);
    assert.equal(error.errors[2], nested, "preserve the original nested diagnostic");
    assert.equal(Object.hasOwn(error, "cause"), true);
    assert.equal(error.cause, undefined);
    return true;
  });
});

test("drainBootReadiness rethrows a single rejection unchanged after its sibling settles", async () => {
  const failure = new Error("settings seed failed");
  let release!: () => void;
  let siblingSettled = false;
  const pending = new Promise<void>(resolve => { release = resolve; }).then(() => { siblingSettled = true; });
  let drainSettled = false;
  const draining = drainBootReadiness(readinessWith({ promises: {
    settingsReady: Promise.reject(failure), pluginRuntimeReady: pending,
  } }));
  const rejection = assert.rejects(draining, (error: unknown) => {
    drainSettled = true;
    assert.equal(siblingSettled, true);
    assert.equal(error, failure);
    return true;
  });
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(drainSettled, false, "a single failure must still wait for sibling writes");
  } finally { release(); }
  await rejection;
});

test("site shutdown releases the store before reporting every readiness failure to both callers", async () => {
  const first = new Error("settings seed failed");
  const second = new Error("plugin attach failed");
  let storeClosed = false;
  const readiness = readinessWith({ promises: {
    settingsReady: Promise.reject(first), pluginRuntimeReady: Promise.reject(second),
  } });
  const stop = createSiteShutdown({
    appBootWork: [], closeStore: async () => { storeClosed = true; },
  }, { drainReadiness: () => drainBootReadiness(readiness) });
  let reported: AggregateError | undefined;
  await assert.rejects(stop(), (error: unknown) => {
    assert.equal(storeClosed, true, "readiness failure cannot bypass store release");
    assert.ok(error instanceof AggregateError);
    assert.deepEqual(error.errors, [first, second]);
    assert.equal(error.cause, first);
    reported = error;
    return true;
  });
  await assert.rejects(stop(), (error: unknown) => error === reported);
});

test("site shutdown retains every readiness rejection when store close also fails", async () => {
  const first = new Error("settings seed failed");
  const second = new Error("plugin attach failed");
  const closeError = new Error("database close failed");
  const readiness = readinessWith({ promises: {
    settingsReady: Promise.reject(first), pluginRuntimeReady: Promise.reject(second),
  } });
  const stop = createSiteShutdown({
    appBootWork: [], closeStore: async () => { throw closeError; },
  }, { drainReadiness: () => drainBootReadiness(readiness) });
  await assert.rejects(stop(), (error: unknown) => {
    assert.ok(error instanceof AggregateError);
    assert.equal(error.errors.length, 2);
    const readinessError = error.errors[0];
    assert.ok(readinessError instanceof AggregateError);
    assert.deepEqual(readinessError.errors, [first, second]);
    assert.equal(readinessError.cause, first);
    assert.equal(error.cause, readinessError);
    assert.equal(error.errors[1], closeError);
    return true;
  });
});
