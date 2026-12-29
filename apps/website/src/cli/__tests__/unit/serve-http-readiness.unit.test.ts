import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { serveListening } from "../../commands/serve-listen.js";
import { SITE_BOOT_READINESS_KEYS } from "../../../server/runtime/boot/site-boot-readiness.js";

test("serve cannot compose a listener or announce startup while HTTP preparation is pending", async () => {
  let release!: () => void;
  const readiness = new Promise<void>(resolve => { release = resolve; });
  let composed = false;
  const reachedComposition = new Error("reached composition after readiness");
  type Context = Parameters<typeof serveListening>[0];
  const pending = serveListening({ input: { dir: "/tmp/serve-readiness" }, target: "/tmp/serve-readiness",
    owned: {} as Context["owned"], deps: {} as Context["deps"], listen: { host: "127.0.0.1", port: 3000 },
    optional: {
      prepareSiteHttpServing: () => readiness,
      createServingApp: () => { composed = true; throw reachedComposition; },
    } });
  const rejected = assert.rejects(pending, error => error === reachedComposition);
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(composed, false, "no app/listener can exist while readiness is pending");
  } finally {
    release();
    await rejected;
  }
  assert.equal(composed, true);
});

test("serve's own HTTP preparation logs a failed boot seeder", async t => {
  const logged = t.mock.method(console, "error", () => {});
  const reachedComposition = new Error("reached composition after readiness");
  type Context = Parameters<typeof serveListening>[0];
  const seeders = Object.fromEntries(SITE_BOOT_READINESS_KEYS.map(key => [key, Promise.resolve<unknown>(undefined)]));
  seeders.identityReady = Promise.reject(new Error("identity seed conflict"));

  // No prepareSiteHttpServing override: the CLI's default path must not silence the failure.
  await assert.rejects(serveListening({ input: { dir: "/tmp/serve-readiness" }, target: "/tmp/serve-readiness",
    owned: {} as Context["owned"], deps: seeders as unknown as Context["deps"], listen: { host: "127.0.0.1", port: 3000 },
    optional: { createServingApp: () => { throw reachedComposition; } } }), error => error === reachedComposition);

  const boot = logged.mock.calls.map(call => call.arguments.join(" ")).filter(line => line.startsWith("[boot] "));
  assert.equal(boot.length, 1);
  assert.match(boot[0]!, /\[boot\] identityReady failed[\s\S]*identity seed conflict/);
});
