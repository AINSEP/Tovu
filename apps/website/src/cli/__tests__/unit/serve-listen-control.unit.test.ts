import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { serveListening } from "../../commands/serve-listen.js";
import type { ServeOwnership } from "../../commands/serve.js";

test("idle shutdown requested while the serving app is being constructed fails before listening", async () => {
  const owned: ServeOwnership = {
    // Boot data is never read: the early idle request must fail before a listener exists.
    bootResult: {} as ServeOwnership["bootResult"], composedStore: undefined,
    workers: [], bootWork: [],
    runningLease: { attached: null, ready: () => assert.fail("must not become ready"),
      release: () => assert.fail("must not release another owner's lease"), isHeld: () => true },
  };
  const deps = {} as Parameters<typeof serveListening>[0]["deps"];
  let constructions = 0;
  await assert.rejects(serveListening({ input: { dir: "/fixture/site" }, target: "/fixture/site",
    owned, deps, listen: { host: "127.0.0.1", port: 4321 }, optional: {
      createServingApp: (actualDeps, options) => {
        constructions++;
        assert.equal(actualDeps, deps);
        assert.equal(options?.runningLease, owned.runningLease);
        options!.stopForIdle!({ exitCode: 17 });
        return assert.fail("an idle stop before shutdown registration must fail synchronously");
      },
    },
  }), { name: "Error", message: "site shutdown is not ready" });
  assert.equal(constructions, 1);
  assert.deepEqual(owned.workers, []);
  assert.deepEqual(owned.bootWork, []);
});
