import assert from "node:assert/strict";
import test from "node:test";

import { createRevertRegistry } from "@jini-ai/cms/core/commands";
import type { EntityReverter } from "@jini-ai/core/contracts/site/core-commands";
import type { ChangeSetItemRecord } from "@jini-ai/core/contracts/events";

test("createRevertRegistry allows registering and resolving entity reverters", async () => {
  const registry = createRevertRegistry({}, {});

  assert.equal(registry.resolve("post", "update"), undefined);

  const applied: string[] = [];
  const item: ChangeSetItemRecord = {
    id: "item-1", changeSetId: "cs-1", entityType: "post", entityId: "post-7",
    operation: "update", position: 0, inversePayload: { title: "Before" },
  };
  const mockReverter: EntityReverter = {
    currentVersion: async () => 1,
    applyInverse: async ({ workspaceId, item }) => { applied.push(`first:${workspaceId}:${item.entityId}`); },
  };

  registry.register("post", "update", mockReverter);

  assert.equal(registry.resolve("post", "update"), mockReverter);
  assert.equal(registry.resolve("post", "delete"), undefined);
  assert.equal(registry.resolve("widget", "update"), undefined);
  const first = registry.resolve("post", "update");
  assert.ok(first);
  assert.equal(await first.currentVersion({ workspaceId: "ws-7", entityId: "post-7" }), 1);
  await first.applyInverse({ workspaceId: "ws-7", item });

  const updatedReverter: EntityReverter = {
    currentVersion: async () => 2,
    applyInverse: async ({ workspaceId, item }) => { applied.push(`replacement:${workspaceId}:${item.entityId}`); },
  };

  registry.register("post", "update", updatedReverter);
  assert.equal(registry.resolve("post", "update"), updatedReverter);
  const replacement = registry.resolve("post", "update");
  assert.ok(replacement);
  assert.equal(await replacement.currentVersion({ workspaceId: "ws-7", entityId: "post-7" }), 2);
  await replacement.applyInverse({ workspaceId: "ws-7", item });
  assert.deepEqual(applied, ["first:ws-7:post-7", "replacement:ws-7:post-7"]);
});
