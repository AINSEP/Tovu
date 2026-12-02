import assert from "node:assert/strict";
import test from "node:test";
import { TRASH_ITEM_DELEGATES, type TrashItemToolDeps } from "../trash-item-tool.js";

function resolve(
  { entityType, deps }: { entityType: string; deps: Partial<TrashItemToolDeps> },
  _optional = {},
) {
  return TRASH_ITEM_DELEGATES.get(entityType)!.toDelegateInput({ deps: deps as TrashItemToolDeps, entityId: "item" });
}

for (const [kind, expectedKind] of [["post", "post"], ["page", "page"], ["email-template", "post"]] as const) {
  test(`the host post resolver maps ${kind} to the delegate's ${expectedKind} kind`, async () => {
    const reads: unknown[] = [];
    const deps = { workspaceId: "workspace", postRepo: { findById: async (input: unknown) => {
      reads.push(input);
      return { kind };
    } } };
    assert.deepEqual(await resolve({ entityType: "post", deps }), { id: "item", kind: expectedKind });
    assert.deepEqual(reads, [{ workspaceId: "workspace", id: "item" }]);
  });
}

test("the host post resolver returns null for a missing page", async () => {
  const reads: unknown[] = [];
  assert.equal(await resolve({ entityType: "post", deps: { workspaceId: "workspace", postRepo: {
    findById: async (input) => { reads.push(input); return null; },
  } } }), null);
  assert.deepEqual(reads, [{ workspaceId: "workspace", id: "item" }]);
});

test("the host comment resolver waits for readiness before reading its own version", async () => {
  let ready!: () => void;
  const commentsReady = new Promise<void>((done) => { ready = done; });
  const reads: unknown[] = [];
  const pending = resolve({ entityType: "comment", deps: {
    workspaceId: "workspace", commentsReady,
    commentRepo: { findById: async (input) => { reads.push(input); return { version: 4 }; } },
  } });
  await Promise.resolve();
  assert.deepEqual(reads, [], "no comment read may run until initialization finishes");
  ready();
  assert.deepEqual(await pending, { commentId: "item", expectedVersion: 4 });
  assert.deepEqual(reads, [{ workspaceId: "workspace", id: "item" }]);
});

test("the host comment resolver returns null for a missing comment", async () => {
  const reads: unknown[] = [];
  assert.equal(await resolve({ entityType: "comment", deps: {
    workspaceId: "workspace", commentsReady: Promise.resolve(),
    commentRepo: { findById: async (input) => { reads.push(input); return null; } },
  } }), null);
  assert.deepEqual(reads, [{ workspaceId: "workspace", id: "item" }]);
});

for (const [entityType, key] of [["media", "mediaId"], ["redirect", "id"], ["widget", "widgetInstanceId"], ["theme", "themeId"]] as const) {
  test(`the host ${entityType} resolver forwards its own id field without reading any dependency`, async () => {
    const deps = new Proxy({}, { get() { throw new Error("this delegate must resolve its own row"); } });
    assert.deepEqual(await resolve({ entityType, deps }), { [key]: "item" });
  });
}
