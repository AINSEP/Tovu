import assert from "node:assert/strict";
import test from "node:test";

import { openContentDb } from "#src/platform/db/sqlite/content-db";
import { eachDialect } from "#src/platform/db/kernel/__tests__/dialect-matrix";
import { changeSetsOn } from "#src/platform/db/__tests__/events-adapters";
import { SqliteChangeSetRepo } from "#src/platform/db/sqlite/change-set-repo.sqlite";
import { InMemoryChangeSetRepo } from "@jini-ai/cms/core/commands";
import type {
  ChangeSetItemRecord,
  NewChangeSetRecord,
  ChangeSetRepoPort,
} from "@jini-ai/core/contracts/events";

/**
 * @file SPEC-023 / ADR-046 Phase 1 — shared `ChangeSetRepoPort` contract-test suite, run against
 * BOTH `repo.memory.ts` and `db/sqlite/change-set-repo.sqlite.ts` (rule-of-two, ADR-006).
 * Same pattern as `redirects/__tests__/repo.contract.test.ts`/every other rule-of-two contract
 * suite in this codebase.
 */

function makeRecord(overrides: Partial<NewChangeSetRecord> = {}): NewChangeSetRecord {
  return {
    id: overrides.id ?? "cs-1",
    workspaceId: "workspace-1",
    actorId: "user-1",
    actor: { id: "user-1", kind: "user" },
    status: "applied",
    summary: "Updated post title",
    createdAt: "2026-07-16T00:00:00.000Z",
    appliedAt: "2026-07-16T00:00:00.000Z",
    ...overrides,
  };
}

function makeItem(changeSetId: string, overrides: Partial<ChangeSetItemRecord> = {}): ChangeSetItemRecord {
  return {
    id: overrides.id ?? `${changeSetId}-item-1`,
    changeSetId,
    entityType: "post",
    entityId: "post-1",
    operation: "update",
    inversePayload: { title: "Old title" },
    entityVersionAtApply: 2,
    position: 0,
    ...overrides,
  };
}

function runContractSuite(label: string, makeRepo: () => ChangeSetRepoPort) {
  test(`[${label}] insert() then findById() round-trips the header and its items`, async () => {
    const repo = makeRepo();
    const record = makeRecord();
    const item = makeItem(record.id);
    await repo.insert({ record: record, items: [item] });

    const found = await repo.findById({ workspaceId: "workspace-1", id: record.id });
    assert.ok(found);
    assert.equal(found?.changeSet.summary, "Updated post title");
    assert.equal(found?.changeSet.status, "applied");
    assert.equal(found?.items.length, 1);
    assert.equal(found?.items[0].entityType, "post");
    assert.deepEqual(found?.items[0].inversePayload, { title: "Old title" });
  });

  test(`[${label}] findById returns null for a different workspace (workspace isolation)`, async () => {
    const repo = makeRepo();
    const record = makeRecord();
    await repo.insert({ record: record, items: [makeItem(record.id)] });

    const found = await repo.findById({ workspaceId: "workspace-other", id: record.id });
    assert.equal(found, null);
  });

  test(`[${label}] findByIdempotencyKey finds the change set that used the key`, async () => {
    const repo = makeRepo();
    const record = makeRecord({ id: "cs-idem", idempotencyKey: "client-key-1" });
    await repo.insert({ record: record, items: [makeItem(record.id)] });

    const found = await repo.findByIdempotencyKey({ workspaceId: "workspace-1", idempotencyKey: "client-key-1" });
    assert.ok(found);
    assert.equal(found?.id, "cs-idem");
    assert.equal(await repo.findByIdempotencyKey({ workspaceId: "workspace-other", idempotencyKey: "client-key-1" }), null);
  });

  test(`[${label}] findByIdempotencyKey returns null for an unused key`, async () => {
    const repo = makeRepo();
    const found = await repo.findByIdempotencyKey({ workspaceId: "workspace-1", idempotencyKey: "never-used" });
    assert.equal(found, null);
  });

  // The memory double has no database constraints; pin the durable adapters' unique index.
  if (label !== "memory") test(`[${label}] duplicate idempotency keys reject only within the same workspace`, async () => {
    const repo = makeRepo();
    await repo.insert({ record: makeRecord({ id: "first", idempotencyKey: "shared-key" }), items: [makeItem("first")] });
    await assert.rejects(() => repo.insert({
      record: makeRecord({ id: "duplicate", idempotencyKey: "shared-key" }), items: [makeItem("duplicate")],
    }), /unique|duplicate/i);
    assert.equal(await repo.findById({ workspaceId: "workspace-1", id: "duplicate" }), null);
    await repo.insert({ record: makeRecord({ id: "foreign", workspaceId: "workspace-2", idempotencyKey: "shared-key" }), items: [makeItem("foreign")] });
    assert.equal((await repo.findByIdempotencyKey({ workspaceId: "workspace-1", idempotencyKey: "shared-key" }))?.id, "first");
    assert.equal((await repo.findByIdempotencyKey({ workspaceId: "workspace-2", idempotencyKey: "shared-key" }))?.id, "foreign");
  });

  test(`[${label}] multiple change sets with no idempotency key never collide with each other`, async () => {
    const repo = makeRepo();
    await repo.insert({ record: makeRecord({ id: "cs-a" }), items: [makeItem("cs-a")] });
    await repo.insert({ record: makeRecord({ id: "cs-b" }), items: [makeItem("cs-b")] });

    const list = await repo.listByWorkspace({ workspaceId: "workspace-1" });
    assert.equal(list.length, 2);
    assert.deepEqual(list.map(({ id }) => id).sort(), ["cs-a", "cs-b"]);
  });

  test(`[${label}] listByWorkspace lists every change set for that workspace, none from another`, async () => {
    const repo = makeRepo();
    await repo.insert({ record: makeRecord({ id: "cs-1", workspaceId: "workspace-1" }), items: [makeItem("cs-1")] });
    await repo.insert({ record: makeRecord({ id: "cs-2", workspaceId: "workspace-2" }), items: [makeItem("cs-2")] });

    const list = await repo.listByWorkspace({ workspaceId: "workspace-1" });
    assert.equal(list.length, 1);
    assert.equal(list[0].id, "cs-1");
  });

  test(`[${label}] save() persists a status transition (applied -> reverted)`, async () => {
    const repo = makeRepo();
    const record = makeRecord();
    await repo.insert({ record: record, items: [makeItem(record.id)] });

    await repo.save({ ...record, status: "reverted", revertedAt: "2026-07-16T01:00:00.000Z" });

    const found = await repo.findById({ workspaceId: "workspace-1", id: record.id });
    assert.equal(found?.changeSet.status, "reverted");
    assert.equal(found?.changeSet.revertedAt, "2026-07-16T01:00:00.000Z");
  });

  test(`[${label}] items are returned in position order, not insertion order`, async () => {
    const repo = makeRepo();
    const record = makeRecord({ id: "cs-multi" });
    await repo.insert({ record: record, items: [
      makeItem(record.id, { id: "item-b", position: 1, entityId: "post-2" }),
      makeItem(record.id, { id: "item-a", position: 0, entityId: "post-1" }),
    ] });

    const found = await repo.findById({ workspaceId: "workspace-1", id: record.id });
    assert.deepEqual(
      found?.items.map((i) => i.entityId),
      ["post-1", "post-2"]
    );
  });

  test(`[${label}] an item with no inverse payload round-trips as undefined, not null or a stringified "null"`, async () => {
    const repo = makeRepo();
    const record = makeRecord({ id: "cs-no-inverse" });
    await repo.insert({ record: record, items: [makeItem(record.id, { inversePayload: undefined })] });

    const found = await repo.findById({ workspaceId: "workspace-1", id: record.id });
    assert.ok(found, "the change set must survive the write");
    assert.equal(found.changeSet.id, "cs-no-inverse");
    assert.equal(found.items.length, 1);
    assert.equal(found.items[0].id, "cs-no-inverse-item-1");
    assert.equal(found?.items[0].inversePayload, undefined);
  });
}

runContractSuite("memory", () => new InMemoryChangeSetRepo());

runContractSuite("sqlite", () => new SqliteChangeSetRepo({ store: openContentDb({ filePath: ":memory:" }) }));

// The one Kysely body on every dialect (storage plan §4): SQLite again through the neutral adapter, and PGlite.
for (const each of eachDialect({ tables: ["change_set_items", "change_sets", "outbox_events"], make: kernel => changeSetsOn({ kernel }) })) {
  runContractSuite(`kysely/${each.name}`, each.make);
}
