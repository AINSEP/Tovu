import assert from "node:assert/strict";
import test from "node:test";

import { runBootLifecycle, type BootModule } from "../boot-lifecycle.js";

test("a module that fails to stop during boot unwinding is named in the log", async (t) => {
  const error = t.mock.method(console, "error", () => {});
  const modules: BootModule[] = [
    { name: "sticky", owner: "test", criticality: "critical", prepare: async () => {}, start: async () => {}, stop: async () => { throw new Error("still busy"); } },
    { name: "broken", owner: "test", criticality: "critical", prepare: async () => {}, start: async () => { throw new Error("no start"); }, stop: async () => {} },
  ];
  await runBootLifecycle({ modules });
  assert.equal(error.mock.callCount(), 1);
  assert.deepEqual(JSON.parse(String(error.mock.calls[0]!.arguments[0])), {
    level: "error", event: "server.lifecycle", errorCode: null, message: "A module did not stop cleanly",
    meta: { module: "sticky" }, error: "Error",
  });
});
