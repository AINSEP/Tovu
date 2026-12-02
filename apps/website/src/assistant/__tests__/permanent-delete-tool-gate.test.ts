import assert from "node:assert/strict";
import test from "node:test";
import { createChatDeleteScope, filterChatDeleteCatalog } from "../permanent-delete-tool-gate.js";
import { PERMANENT_DELETE_TOOLS } from "../../contracts/headless/index.js";
import type { AssistantPermanentDeletesPolicy } from "@jini-ai/core/contracts/site/headless-assistant-permanent-deletes-policy";
import { isChatToolAllowed } from "../assistant-permanent-deletes-policy.js";
const entries = [...PERMANENT_DELETE_TOOLS.map(tool => ({ id: tool.id, description: tool.label, source: "site", score: 1 })), { id: "trash_list_items", description: "List Trash", source: "site", score: 0 }];
const catalog = { search: (_required: { query: string }, optional: { limit?: number } = {}) => entries.slice(0, optional.limit), describe: ({ id }: { id: string }) => entries.find(entry => entry.id === id) ?? null };
test("OFF and unchecked deletes are hidden from search and describe; checked results retain their rank", () => {
  for (const policy of [{ enabled: false, allowedToolIds: ["trash_empty"] }, { enabled: true, allowedToolIds: [] }]) {
    const gated = filterChatDeleteCatalog({ catalog, policy: () => policy });
    assert.deepEqual(gated.search({ query: "delete" }, { limit: 1 }).map(row => row.id), ["trash_list_items"]);
    assert.equal(gated.describe({ id: "trash_empty" }), null);
  }
  const gated = filterChatDeleteCatalog({ catalog, policy: () => ({ enabled: true, allowedToolIds: ["trash_empty"] }) });
  assert.deepEqual(gated.search({ query: "delete" }, { limit: 2 }).map(row => row.id), ["trash_empty", "trash_list_items"]);
  assert.ok(gated.describe({ id: "trash_empty" }));
  for (const toolId of ["workspace_delete", "collections_execute_cleanup"]) assert.equal(isChatToolAllowed({ toolId, policy: { enabled: true, allowedToolIds: [toolId] } }), false);
});
test("ordinary descriptions and missing IDs pass through while permanent deletes stay hidden", () => {
  const gated = filterChatDeleteCatalog({ catalog, policy: () => ({ enabled: false, allowedToolIds: [] }) });
  const ordinary = { id: "trash_list_items", description: "List Trash", source: "site", score: 0 };
  assert.deepEqual(gated.search({ query: "delete" }), [ordinary]);
  assert.deepEqual(gated.describe({ id: "trash_list_items" }), ordinary);
  assert.equal(gated.describe({ id: "unknown_tool" }), null);
  assert.equal(gated.describe({ id: "trash_empty" }), null);
});
test("per-request fresh reads isolate concurrent runs and a revoked grant on the next call", async () => {
  let policy: AssistantPermanentDeletesPolicy = { enabled: true, allowedToolIds: ["trash_empty"] };
  let reads = 0;
  const scope = createChatDeleteScope({ readPolicy: async () => { reads++; return structuredClone(policy); } });
  const gated = scope.catalog({ catalog });
  assert.equal(gated.describe({ id: "trash_empty" }), null);
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const on = scope.fresh({ run: async () => { await wait; assert.ok(gated.describe({ id: "trash_empty" })); } });
  await Promise.resolve();
  policy = { enabled: false, allowedToolIds: ["trash_empty"] };
  await scope.fresh({ run: () => assert.equal(gated.describe({ id: "trash_empty" }), null) });
  release(); await on;
  assert.equal(reads, 2);
});
test("guidance is judged by the tools it points at, so an alias to an unchecked delete is hidden", () => {
  const alias = { id: "trash_purge_all", description: "trash_purge_all was renamed to trash_empty.", source: "site", targetToolIds: ["trash_empty"] };
  const aliasCatalog = { search: catalog.search, describe: ({ id }: { id: string }) => id === alias.id ? alias : catalog.describe({ id }) };
  const off = filterChatDeleteCatalog({ catalog: aliasCatalog, policy: () => ({ enabled: false, allowedToolIds: [] }) });
  assert.equal(off.describe({ id: alias.id }), null);
  assert.deepEqual(off.describe({ id: "trash_list_items" }), { id: "trash_list_items", description: "List Trash", source: "site", score: 0 });
  assert.equal(off.describe({ id: "unknown_tool" }), null);
  const on = filterChatDeleteCatalog({ catalog: aliasCatalog, policy: () => ({ enabled: true, allowedToolIds: ["trash_empty"] }) });
  assert.deepEqual(on.describe({ id: alias.id }), alias);
});
