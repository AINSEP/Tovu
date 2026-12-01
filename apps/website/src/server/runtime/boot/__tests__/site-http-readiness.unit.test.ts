import assert from "node:assert/strict";
import test from "node:test";
import { prepareSiteHttpServing } from "../site-http-readiness.js";
import { SITE_BOOT_READINESS_KEYS } from "../site-boot-readiness.js";

function deferred() {
  let resolve!: () => void;
  return { promise: new Promise<void>(done => { resolve = done; }), resolve: () => resolve() };
}

// Written before the production helper. No tests are executed in this dispatch.
test("HTTP readiness waits for source workers and every request seeder, including after an optional identity failure", async () => {
  const title = deferred();
  const workers = deferred();
  const deps = Object.fromEntries(SITE_BOOT_READINESS_KEYS.map(key => [key, Promise.resolve()]));
  deps.siteTitleReady = title.promise;
  deps.identityReady = Promise.reject(new Error("owner role conflict"));
  let ready = false;
  const pending = prepareSiteHttpServing({ deps: deps as Parameters<typeof prepareSiteHttpServing>[0]["deps"] }, {
    prepareThemeRenderWorkers: () => workers.promise,
  }).then(() => { ready = true; });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(ready, false);
  workers.resolve();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(ready, false, "a failed optional seed must not short-circuit the other seeders");
  title.resolve();
  await pending;
  assert.equal(ready, true, "an already-reported identity failure still permits serving");
});

test("a worker preparation failure refuses readiness with the original error", async () => {
  const failure = new Error("worker compiler unavailable");
  const deps = Object.fromEntries(SITE_BOOT_READINESS_KEYS.map(key => [key, Promise.resolve()]));
  await assert.rejects(prepareSiteHttpServing({ deps: deps as Parameters<typeof prepareSiteHttpServing>[0]["deps"] }, {
    prepareThemeRenderWorkers: async () => { throw failure; },
  }), error => error === failure);
});
