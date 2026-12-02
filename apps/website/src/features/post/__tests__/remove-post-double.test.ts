import assert from "node:assert/strict";
import test from "node:test";

import { InMemoryPostRepo } from "../repo.memory.js";
import { buildPostRecord } from "./post-record.fixture.js";
import { removeVia } from "./remove-post-double.js";

const WS = "workspace-remove-double";
const AT = "2026-11-29T12:00:00.000Z";

// This double supplies deletion semantics to domain tests; its refusal paths must not silently
// accept writes that the real removal port rejects. Use the existing repo, then read it back.
test("removeVia returns not-found for an absent id without changing another post", async () => {
  const sibling = buildPostRecord({ id: "sibling", workspaceId: WS, version: 7, deletedAt: null });
  const repo = new InMemoryPostRepo({}, { initialRows: [sibling] });

  const result = await removeVia(repo)({
    workspaceId: WS, id: "missing", expectedVersion: null, at: AT,
    display: { title: "Missing post" }, actor: { principalId: "owner" },
  });

  assert.deepEqual(result, { ok: false, reason: "not-found" });
  assert.equal(await repo.findById({ workspaceId: WS, id: "missing" }), null);
  assert.deepEqual(await repo.findById({ workspaceId: WS, id: sibling.id }), sibling);
});

test("removeVia cannot remove a post belonging to another workspace", async () => {
  const row = buildPostRecord({ workspaceId: WS, version: 7, deletedAt: null });
  const repo = new InMemoryPostRepo({}, { initialRows: [row] });

  const result = await removeVia(repo)({
    workspaceId: "foreign-workspace", id: row.id, expectedVersion: 7, at: AT,
    display: { title: row.title }, actor: { principalId: "owner" },
  });

  assert.deepEqual(result, { ok: false, reason: "not-found" });
  assert.deepEqual(await repo.findById({ workspaceId: WS, id: row.id }), row);
  assert.equal(await repo.findById({ workspaceId: "foreign-workspace", id: row.id }), null);
});

for (const expectedVersion of [0, 6, 8]) {
  test(`removeVia rejects expected version ${expectedVersion} against version 7 and allows a corrected retry`, async () => {
    const row = buildPostRecord({ workspaceId: WS, version: 7, deletedAt: null });
    const repo = new InMemoryPostRepo({}, { initialRows: [row] });
    const calls: Parameters<ReturnType<typeof removeVia>>[0][] = [];
    const remove = removeVia(repo, { calls });
    const request = {
      workspaceId: WS, id: row.id, expectedVersion, at: AT,
      display: { title: row.title }, actor: { principalId: "owner" },
    };

    assert.deepEqual(await remove(request), { ok: false, reason: "version-changed" });
    assert.deepEqual(await repo.findById({ workspaceId: WS, id: row.id }), row);
    assert.deepEqual(calls, [request]);

    assert.deepEqual(await remove({ ...request, expectedVersion: 7 }), { ok: true, version: 8 });
    assert.deepEqual(await repo.findById({ workspaceId: WS, id: row.id }), {
      ...row, deletedAt: AT, updatedAt: AT, version: 8,
    });
    assert.deepEqual(calls, [request, { ...request, expectedVersion: 7 }]);
  });
}

test("removeVia stamps only the target's marker, time and version and records the full display request", async () => {
  const row = buildPostRecord({ workspaceId: WS, title: "Keep this title", version: 7, deletedAt: null });
  const sibling = buildPostRecord({ id: "sibling", workspaceId: WS, slug: "sibling", version: 3, deletedAt: null });
  const repo = new InMemoryPostRepo({}, { initialRows: [row, sibling] });
  const calls: Parameters<ReturnType<typeof removeVia>>[0][] = [];
  const request = {
    workspaceId: WS, id: row.id, expectedVersion: 7, at: AT,
    display: { title: "Trash display title", subtitle: "/hello-world" },
    actor: { principalId: "owner", pluginId: "editor-plugin" },
  };

  assert.deepEqual(await removeVia(repo, { calls })(request), { ok: true, version: 8 });

  assert.deepEqual(calls, [{
    workspaceId: WS, id: "post-1", expectedVersion: 7, at: AT,
    display: { title: "Trash display title", subtitle: "/hello-world" },
    actor: { principalId: "owner", pluginId: "editor-plugin" },
  }]);
  assert.deepEqual(await repo.findById({ workspaceId: WS, id: row.id }), {
    ...row, deletedAt: AT, updatedAt: AT, version: 8,
  });
  assert.deepEqual(await repo.findById({ workspaceId: WS, id: sibling.id }), sibling);
});

test("removeVia with a null expectedVersion reads the current version on every call", async () => {
  const row = buildPostRecord({ workspaceId: WS, version: 42, deletedAt: null });
  const repo = new InMemoryPostRepo({}, { initialRows: [row] });
  const calls: Parameters<ReturnType<typeof removeVia>>[0][] = [];
  const remove = removeVia(repo, { calls });
  const request = {
    workspaceId: WS, id: row.id, expectedVersion: null, at: AT,
    display: { title: row.title, subtitle: null }, actor: { principalId: "owner" },
  };

  assert.deepEqual(await remove(request), { ok: true, version: 43 });
  assert.deepEqual(await repo.findById({ workspaceId: WS, id: row.id }), {
    ...row, deletedAt: AT, updatedAt: AT, version: 43,
  });

  const later = "2026-11-29T13:00:00.000Z";
  assert.deepEqual(await remove({ ...request, at: later }), { ok: true, version: 44 });
  assert.deepEqual(await repo.findById({ workspaceId: WS, id: row.id }), {
    ...row, deletedAt: later, updatedAt: later, version: 44,
  });
  assert.deepEqual(calls, [request, { ...request, at: later }]);
});
