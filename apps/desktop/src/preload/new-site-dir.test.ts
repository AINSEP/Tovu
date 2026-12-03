import test from "node:test";
import assert from "node:assert/strict";
import { loadEmittedPreload } from "./emitted-preload.test-support.ts";

test("destination preview forwards the exact name over the read-only channel", async (t) => {
  const answer = { path: "/sites/corner-bakery-2", homeDir: "/Users/la" };
  const { runner, calls } = await loadEmittedPreload({ t, invoke: async () => answer });
  const input = { name: "Corner Bakery" };
  assert.ok(runner.planNewDir);
  assert.equal(await runner.planNewDir(input), answer);
  assert.deepEqual(calls, [["runner:sites:plan-new-dir", input]]);
});
