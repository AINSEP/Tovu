import assert from "node:assert/strict";
import test from "node:test";
import "../seed-stress-ashgrove.mjs";

const permissionPath = "/api/admin/v1/workspaces/workspace-local/system/assistant-full-cli";
const disabled = { canEdit: true, enabled: false, capabilities: { shell: false } };

async function seed(snapshot, calls) {
  return globalThis.seedStressAshgrove({
    stage: "c4",
    log: () => {},
    fetchImpl: async (url, { method }) => {
      calls.push([method, url]);
      if (url === permissionPath) return Response.json(snapshot);
      // The image already exists, so this fixture only needs to list media.
      return Response.json({ media: [{ originalFilename: "logo-2019.png" }] });
    },
  });
}

test("checks effective CLI permissions before running any seed stage", async () => {
  const calls = [];
  assert.deepEqual(await seed(disabled, calls), { ok: true, stages: ["c4"] });
  assert.deepEqual(calls, [
    ["GET", permissionPath],
    ["GET", "/api/admin/v1/workspaces/workspace-local/media"],
  ]);
});

test("blocks seeding when access is enabled or cannot be verified", async () => {
  for (const [snapshot, error] of [
    [{ ...disabled, enabled: true }, /Turn off Full CLI access/],
    [{ ...disabled, byAgent: { local: { enabled: true } } }, /Turn off Full CLI access/],
    [{ ...disabled, canEdit: false }, /Could not verify/],
    [{ canEdit: true }, /Could not verify/],
  ]) {
    const calls = [];
    await assert.rejects(seed(snapshot, calls), error);
    assert.deepEqual(calls, [["GET", permissionPath]]);
  }
});

// Personal MCP servers were removed on 2026-12-30 and are always off, so an old saved value is not a blocker.
test("a personal MCP value saved before the removal does not block seeding", async () => {
  const calls = [];
  const snapshot = { ...disabled, capabilities: { userMcp: true }, byAgent: { local: { capabilities: { userMcp: true } } } };
  assert.deepEqual(await seed(snapshot, calls), { ok: true, stages: ["c4"] });
});
