import assert from "node:assert/strict";
import test from "node:test";

import { trashAwareEntryRepo } from "#src/features/entries/__tests__/support/trash-aware-entry-repo";
import { memoryWidgetTrash, type MemoryWidgetTrash } from "../support/memory-widget-trash.js";

const WORKSPACE_ID = "ws-memory-widget-trash";
const CREATED_AT = "2026-10-01T10:00:00.000Z";
const REMOVED_AT = "2026-10-02T11:00:00.000Z";
const KEY = { workspaceId: WORKSPACE_ID, id: "widget-1" };

async function seedWidget(
  { entryRepo }: Pick<MemoryWidgetTrash, "entryRepo">,
  { id = KEY.id }: { id?: string } = {},
) {
  await entryRepo.save({
    id, workspaceId: WORKSPACE_ID, type: "widget", slug: id, title: "Announcement",
    status: "published", bodyJson: null,
    fieldsJson: { ext: { widget: { payload: '{"status":"active","widgetType":"text","config":{"body":"Keep this content"}}' } } },
    publishedAt: CREATED_AT, createdAt: CREATED_AT, updatedAt: CREATED_AT, version: 7,
  });
  const record = await entryRepo.findAnyById({ workspaceId: WORKSPACE_ID, id });
  assert.ok(record);
  assert.equal(record.deletedAt, null);
  assert.equal(record.version, 7);
  return structuredClone(record);
}

function removal(
  { expectedVersion }: { expectedVersion: number | null },
  { workspaceId = WORKSPACE_ID }: { workspaceId?: string } = {},
): Parameters<MemoryWidgetTrash["remove"]>[0] {
  return {
    workspaceId, id: KEY.id, expectedVersion, at: REMOVED_AT,
    actor: { principalId: "owner-1" }, display: { title: "Announcement" }, priorMarker: "published",
  };
}

test("memory widget Trash restores the same widget to id, slug and list reads without changing its content", async () => {
  const entryRepo = trashAwareEntryRepo();
  const trash = memoryWidgetTrash(entryRepo);
  const original = await seedWidget({ entryRepo });
  const kept = await seedWidget({ entryRepo }, { id: "kept-widget" });
  const bySlug = { workspaceId: WORKSPACE_ID, type: "widget", slug: KEY.id };
  assert.equal((await entryRepo.findById(KEY))?.title, "Announcement");
  assert.equal((await entryRepo.findBySlug(bySlug))?.id, KEY.id);

  const input = removal({ expectedVersion: 7 });
  assert.deepEqual(await trash.remove(input), { ok: true, version: 8 });
  assert.deepEqual(trash.calls, [input]);
  assert.deepEqual(await entryRepo.findAnyById(KEY), { ...original, deletedAt: REMOVED_AT, version: 8 });
  assert.equal(await entryRepo.findById(KEY), null);
  assert.equal(await entryRepo.findBySlug(bySlug), null);
  assert.deepEqual((await entryRepo.listByWorkspace({ workspaceId: WORKSPACE_ID }, { type: "widget" })).map(row => row.id), [kept.id]);

  await trash.restore(KEY);

  assert.deepEqual(await entryRepo.findAnyById(KEY), { ...original, version: 9 });
  const restored = await entryRepo.findById(KEY);
  assert.ok(restored);
  assert.equal(restored.version, 9);
  assert.equal(restored.title, "Announcement");
  assert.deepEqual(restored.fieldsJson, original.fieldsJson);
  assert.equal((await entryRepo.findBySlug(bySlug))?.id, KEY.id);
  assert.deepEqual((await entryRepo.listByWorkspace({ workspaceId: WORKSPACE_ID }, { type: "widget" })).map(row => row.id).sort(), [kept.id, KEY.id].sort());
  assert.deepEqual(await entryRepo.findAnyById({ workspaceId: WORKSPACE_ID, id: kept.id }), kept);
});

test("memory widget Trash rejects restoring a missing widget and can restore after the widget is subsequently saved and removed", async () => {
  const trash = memoryWidgetTrash();
  await assert.rejects(trash.restore(KEY), { name: "Error", message: "no entry 'widget-1' to restore" });
  assert.equal(await trash.entryRepo.findAnyById(KEY), null);
  assert.deepEqual(trash.calls, []);

  const original = await seedWidget(trash);
  assert.deepEqual(await trash.remove(removal({ expectedVersion: 7 })), { ok: true, version: 8 });
  assert.equal(await trash.entryRepo.findById(KEY), null);
  await trash.restore(KEY);
  assert.equal((await trash.entryRepo.findById(KEY))?.version, 9);
  assert.deepEqual(await trash.entryRepo.findAnyById(KEY), { ...original, version: 9 });
});

test("memory widget Trash preserves a live widget on version conflict and accepts a retry with its current version", async () => {
  const trash = memoryWidgetTrash();
  const original = await seedWidget(trash);
  const stale = removal({ expectedVersion: 6 });
  assert.deepEqual(await trash.remove(stale), { ok: false, reason: "version-changed" });
  assert.deepEqual(await trash.entryRepo.findAnyById(KEY), original);
  assert.equal((await trash.entryRepo.findById(KEY))?.version, 7);

  const current = removal({ expectedVersion: 7 });
  assert.deepEqual(await trash.remove(current), { ok: true, version: 8 });
  assert.deepEqual(trash.calls, [stale, current]);
  assert.deepEqual(await trash.entryRepo.findAnyById(KEY), { ...original, deletedAt: REMOVED_AT, version: 8 });
  assert.equal(await trash.entryRepo.findById(KEY), null);
});

test("memory widget Trash accepts an explicitly unversioned removal and still increments the stored version", async () => {
  const trash = memoryWidgetTrash();
  const original = await seedWidget(trash);
  const input = removal({ expectedVersion: null });
  assert.deepEqual(await trash.remove(input), { ok: true, version: 8 });
  assert.deepEqual(trash.calls, [input]);
  assert.deepEqual(await trash.entryRepo.findAnyById(KEY), { ...original, deletedAt: REMOVED_AT, version: 8 });
  assert.equal(await trash.entryRepo.findById(KEY), null);
});

test("memory widget Trash records a missing-widget removal without creating an entry", async () => {
  const trash = memoryWidgetTrash();
  const input = removal({ expectedVersion: null });
  assert.deepEqual(await trash.remove(input), { ok: false, reason: "not-found" });
  assert.deepEqual(trash.calls, [input]);
  assert.equal(await trash.entryRepo.findAnyById(KEY), null);
  assert.deepEqual(await trash.entryRepo.listByWorkspace({ workspaceId: WORKSPACE_ID }), []);
});

test("memory widget Trash refuses a second removal without replacing the deletion time or bumping the version", async () => {
  const trash = memoryWidgetTrash();
  const original = await seedWidget(trash);
  const first = removal({ expectedVersion: 7 });
  assert.deepEqual(await trash.remove(first), { ok: true, version: 8 });
  const second = { ...removal({ expectedVersion: 8 }), at: "2026-10-03T12:00:00.000Z" };

  assert.deepEqual(await trash.remove(second), { ok: false, reason: "not-found" });
  assert.deepEqual(trash.calls, [first, second]);
  assert.deepEqual(await trash.entryRepo.findAnyById(KEY), { ...original, deletedAt: REMOVED_AT, version: 8 });
  assert.equal(await trash.entryRepo.findById(KEY), null);
});

test("memory widget Trash cannot remove or restore a widget through another workspace", async () => {
  const trash = memoryWidgetTrash();
  const original = await seedWidget(trash);
  const foreignKey = { ...KEY, workspaceId: "other-workspace" };
  assert.deepEqual(await trash.remove(removal({ expectedVersion: 7 }, { workspaceId: foreignKey.workspaceId })), { ok: false, reason: "not-found" });
  assert.deepEqual(await trash.entryRepo.findAnyById(KEY), original);
  assert.equal((await trash.entryRepo.findById(KEY))?.version, 7);

  assert.deepEqual(await trash.remove(removal({ expectedVersion: 7 })), { ok: true, version: 8 });
  await assert.rejects(trash.restore(foreignKey), { name: "Error", message: "no entry 'widget-1' to restore" });
  assert.deepEqual(await trash.entryRepo.findAnyById(KEY), { ...original, deletedAt: REMOVED_AT, version: 8 });
  assert.equal(await trash.entryRepo.findAnyById(foreignKey), null);
  assert.equal(await trash.entryRepo.findById(KEY), null);
});
