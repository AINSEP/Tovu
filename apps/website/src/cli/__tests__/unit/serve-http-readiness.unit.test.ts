import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { serveListening } from "../../commands/serve-listen.js";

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
