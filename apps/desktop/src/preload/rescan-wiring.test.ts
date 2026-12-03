import test from "node:test";
import assert from "node:assert/strict";
import { SITE_IPC_CHANNELS } from "../contracts/project.ts";
import { loadEmittedPreload } from "./emitted-preload.test-support.ts";

test("the preload rescan method invokes the exact contract channel with no renderer payload", async (t) => {
  const records = [{ id: "/found" }];
  const { runner, calls } = await loadEmittedPreload({ t, invoke: async () => records });

  assert.ok(runner.rescanSites, "the preload must expose rescanSites");
  assert.equal(await runner.rescanSites(), records);
  assert.deepEqual(calls, [[SITE_IPC_CHANNELS.rescan]]);
});
