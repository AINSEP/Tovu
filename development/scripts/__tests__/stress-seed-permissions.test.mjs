import assert from "node:assert/strict";
import test from "node:test";
import "../seed-stress-ashgrove.mjs";

const permissionPath = "/api/admin/v1/workspaces/workspace-local/system/assistant-full-cli";
const disabled = { canEdit: true, enabled: false, capabilities: { userMcp: false } };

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
    [{ ...disabled, capabilities: { userMcp: true } }, /Turn off personal MCP/],
    [{ ...disabled, byAgent: { local: { enabled: true } } }, /Turn off Full CLI access/],
    [{ ...disabled, byAgent: { local: { capabilities: { userMcp: true } } } }, /Turn off personal MCP/],
    [{ ...disabled, canEdit: false }, /Could not verify/],
    [{ canEdit: true, enabled: false }, /Could not verify/],
  ]) {
    const calls = [];
    await assert.rejects(seed(snapshot, calls), error);
    assert.deepEqual(calls, [["GET", permissionPath]]);
  }
});
