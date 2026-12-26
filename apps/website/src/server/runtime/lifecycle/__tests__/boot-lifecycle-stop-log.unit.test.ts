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
  assert.ok(error.mock.calls.some((call) => String(call.arguments[0]).startsWith('[boot] module "sticky" did not stop cleanly: ')), "shutdown logs the module that could not stop cleanly");
});
