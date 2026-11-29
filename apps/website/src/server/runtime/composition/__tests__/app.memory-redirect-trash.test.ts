import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";

import { createRedirect, tombstoneRedirect, updateRedirect } from "@jini-ai/cms/redirects";
import { createRouteDeps } from "../app.js";

/**
 * @file The in-memory composition root's (`createRouteDeps`, `TOVU_DB=memory`) redirect Trash
 * wiring: `redirectsWriteDeps.isInTrash` reads the memory Trash index and `restore` hands a
 * restore-only PATCH to the memory Trash service. Driven through the real redirect domain entry
 * points over the deps that root builds, so a broken closure shows up as a rule that never leaves
 * (or never enters) the Trash.
 */

test("memory root: a tombstoned redirect is in the Trash, and a status-only update restores it out of the Trash", async () => {
  const deps = createRouteDeps();
  const writeDeps = deps.redirectsWriteDeps;
  const workspaceId = deps.workspaceId;
  const actorId = await deps.ownerPrincipalId;
  const { record } = await createRedirect({ deps: writeDeps, input: {
    workspaceId, matchType: "exact", fromPattern: "/old-page", toTarget: "/new-page", statusCode: 301, actorId,
  } });
  assert.equal(await writeDeps.isInTrash({ workspaceId, id: record.id }), false, "a live rule has no Trash row");

  await tombstoneRedirect({ deps: writeDeps, input: { workspaceId, id: record.id, actorId } });
  assert.equal(await writeDeps.isInTrash({ workspaceId, id: record.id }), true, "the tombstone lands in the memory Trash index");
  assert.equal(await writeDeps.isInTrash({ workspaceId: "other-workspace", id: record.id }), false, "the Trash lookup is scoped to the asked workspace");

  const restored = await updateRedirect({ deps: writeDeps, input: { workspaceId, id: record.id, status: "active", actorId } });
  assert.equal(restored.record.id, record.id);
  assert.equal(restored.record.status, "active");
  assert.equal(restored.record.fromPattern, "/old-page");
  assert.equal(await writeDeps.isInTrash({ workspaceId, id: record.id }), false, "restore removes the Trash row");
});
