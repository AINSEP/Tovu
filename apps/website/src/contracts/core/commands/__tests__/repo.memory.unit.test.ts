import assert from "node:assert/strict";
import test from "node:test";

import { InMemoryChangeSetRepo } from "@jini-ai/cms/core/commands";
import type {
  ChangeSetItemRecord,
  NewChangeSetRecord,
  AttributedDomainEvent,
  DomainEvent,
  OutboxPort,
} from "@jini-ai/core/contracts/events";

function makeRecord(overrides: Partial<NewChangeSetRecord> = {}): NewChangeSetRecord {
  return {
    id: overrides.id ?? "cs-1",
    workspaceId: "workspace-1",
    actorId: "user-1",
    actor: { id: "user-1", kind: "user" },
    status: "applied",
    summary: "Summary",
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
    position: 0,
    ...overrides,
  };
}

test("InMemoryChangeSetRepo: constructor initializes with default and custom initial rows/items", async () => {
  const initialRecord = makeRecord({ id: "init-cs" });
  const initialItem = makeItem("init-cs", { id: "init-item" });
  const repo = new InMemoryChangeSetRepo([initialRecord], [initialItem]);

  const found = await repo.findById({ workspaceId: "workspace-1", id: "init-cs" });
  assert.ok(found);
  assert.equal(found?.changeSet.id, "init-cs");
  assert.equal(found?.items.length, 1);
  assert.equal(found?.items[0].id, "init-item");
});

test("InMemoryChangeSetRepo: insert forwards event to outbox when outbox is provided", async () => {
  const enqueued: DomainEvent[] = [];
  const outbox: OutboxPort = {
    enqueue: async (evt) => {
      enqueued.push(evt);
    },
    claimPending: async () => [],
    markDelivered: async () => {},
    markFailed: async () => {},
  };

  const repo = new InMemoryChangeSetRepo([], [], outbox);
  const event: AttributedDomainEvent = {
    id: "evt-1",
    name: "changeset.applied",
    occurredAt: "2026-07-16T00:00:00.000Z",
    workspaceId: "workspace-1",
    actorId: "user-1",
    actor: { id: "user-1", kind: "user" },
    payload: {},
  };

  await repo.insert({ record: makeRecord({ id: "cs-evt" }), items: [] }, { event: event });
  assert.equal(enqueued.length, 1);
  assert.equal(enqueued[0].id, "evt-1");
});

test("InMemoryChangeSetRepo: insert handles event when outbox is omitted without error", async () => {
  const repo = new InMemoryChangeSetRepo();
  const event: AttributedDomainEvent = {
    id: "evt-2",
    name: "changeset.applied",
    occurredAt: "2026-07-16T00:00:00.000Z",
    workspaceId: "workspace-1",
    actorId: "user-1",
    actor: { id: "user-1", kind: "user" },
    payload: {},
  };

  await repo.insert({ record: makeRecord({ id: "cs-no-outbox" }), items: [] }, { event: event });
  const found = await repo.findById({ workspaceId: "workspace-1", id: "cs-no-outbox" });
  assert.ok(found);
});

test("InMemoryChangeSetRepo: save appends record if not found by id", async () => {
  const repo = new InMemoryChangeSetRepo();
  const newRecord = makeRecord({ id: "cs-new" });

  await repo.save(newRecord);
  const found = await repo.findById({ workspaceId: "workspace-1", id: "cs-new" });
  assert.ok(found);
  assert.equal(found?.changeSet.id, "cs-new");
});

test("InMemoryChangeSetRepo: findByIdempotencyKey finds by key and returns null when not found", async () => {
  const repo = new InMemoryChangeSetRepo();
  await repo.insert({ record: makeRecord({ id: "cs-key", idempotencyKey: "test-key" }), items: [] });

  const found = await repo.findByIdempotencyKey({ workspaceId: "workspace-1", idempotencyKey: "test-key" });
  assert.equal(found?.id, "cs-key");

  const notFound = await repo.findByIdempotencyKey({ workspaceId: "workspace-1", idempotencyKey: "no-key" });
  assert.equal(notFound, null);
});

test("InMemoryChangeSetRepo: save updates existing record", async () => {
  const repo = new InMemoryChangeSetRepo();
  const record = makeRecord({ id: "cs-update", summary: "Before" });
  await repo.insert({ record: record, items: [] });

  await repo.save({ ...record, summary: "After" });
  const found = await repo.findById({ workspaceId: "workspace-1", id: "cs-update" });
  assert.equal(found?.changeSet.summary, "After");
});

test("InMemoryChangeSetRepo: listByWorkspace sorts correctly by createdAt descending", async () => {
  const repo = new InMemoryChangeSetRepo();
  await repo.insert({ record: makeRecord({ id: "cs-older", createdAt: "2026-07-15T00:00:00.000Z" }), items: [] });
  await repo.insert({ record: makeRecord({ id: "cs-newer", createdAt: "2026-07-16T00:00:00.000Z" }), items: [] });
  await repo.insert({ record: makeRecord({ id: "cs-same", createdAt: "2026-07-16T00:00:00.000Z" }), items: [] });

  const list = await repo.listByWorkspace({ workspaceId: "workspace-1" });
  assert.equal(list.length, 3);
  assert.equal(list[2].id, "cs-older");
});

test("InMemoryChangeSetRepo: a missing id in a populated workspace returns null", async () => {
  const record = makeRecord();
  const repo = new InMemoryChangeSetRepo([record]);
  assert.equal(await repo.findById({ workspaceId: record.workspaceId, id: "missing" }), null);
  assert.deepEqual(await repo.findById({ workspaceId: record.workspaceId, id: record.id }), { changeSet: record, items: [] });
});

test("InMemoryChangeSetRepo: newest-first listing also sorts headers inserted newest first", async () => {
  const newest = makeRecord({ id: "newest", createdAt: "2026-07-18T00:00:00.000Z" });
  const oldest = makeRecord({ id: "oldest", createdAt: "2026-07-14T00:00:00.000Z" });
  const middle = makeRecord({ id: "middle", createdAt: "2026-07-16T00:00:00.000Z" });
  const repo = new InMemoryChangeSetRepo([newest, oldest, middle]);
  assert.deepEqual(await repo.listByWorkspace({ workspaceId: "workspace-1" }), [newest, middle, oldest]);
});

test("InMemoryChangeSetRepo: saving a header preserves only its own items in application order", async () => {
  const repo = new InMemoryChangeSetRepo();
  const record = makeRecord();
  const first = makeItem(record.id);
  const second = makeItem(record.id, { id: "second", entityId: "post-2", position: 1 });
  const third = makeItem(record.id, { id: "third", entityId: "post-3", position: 2 });
  await repo.insert({ record, items: [third, first, second] });
  await repo.insert({ record: makeRecord({ id: "unrelated" }), items: [makeItem("unrelated")] });

  const before = await repo.findById({ workspaceId: "workspace-1", id: "cs-1" });
  assert.equal(before?.changeSet.status, "applied");
  assert.deepEqual(before?.items.map(({ id }) => id), ["cs-1-item-1", "second", "third"]);

  await repo.save({ ...record, status: "reverted", revertedAt: "2026-07-17T00:00:00.000Z" });
  const after = await repo.findById({ workspaceId: "workspace-1", id: "cs-1" });
  assert.equal(after?.changeSet.status, "reverted");
  assert.equal(after?.changeSet.revertedAt, "2026-07-17T00:00:00.000Z");
  assert.deepEqual(after?.items, [first, second, third]);
  assert.deepEqual((await repo.findById({ workspaceId: "workspace-1", id: "unrelated" }))?.items.map(({ id }) => id), ["unrelated-item-1"]);
});

