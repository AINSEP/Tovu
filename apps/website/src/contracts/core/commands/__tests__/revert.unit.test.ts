import assert from "node:assert/strict";
import test from "node:test";

import {
  revertChangeSet,
  ChangeSetNotFoundError,
  ChangeSetInvalidStatusError,
  RevertNotPossibleError,
  RevertConflictError,
  RevertForbiddenError,
  type RevertChangeSetDeps,
} from "@jini-ai/cms/core/commands";
import { createRevertRegistry } from "@jini-ai/cms/core/commands";
import type { EntityReverter } from "@jini-ai/core/contracts/site/core-commands";
import { InMemoryChangeSetRepo } from "@jini-ai/cms/core/commands";
import { InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";
import type {
  ChangeSetItemRecord,
  ChangeSetRecord,
  ChangeSetRepoPort,
} from "@jini-ai/core/contracts/events";

/**
 * @file Direct unit coverage of `revert.ts`'s `revertChangeSet` — its own precondition ladder
 * (BR-05: exists -> applied -> every item has a reverter -> every item has an inverse payload ->
 * every item passes the version guard), the descending-position apply order, the post-apply
 * compare-and-set re-check (RT-003/INV-006), and the optional outbox event.
 *
 * The two existing suites that touch this function (`post-delete-reverter.test.ts`,
 * `revert-plugin-ext.integration.test.ts`) only exercise the single-item happy path through a real
 * post reverter. Every error branch and the multi-item ordering were previously unexercised by any
 * test in this repo (see ADS-memory/reports/2026-08-21-core-db-routing-coverage-baseline.md).
 */

const WS = "ws-1";
const clock = { nowMs: () => Date.parse("2026-08-21T00:00:00.000Z") };
const idGen = { newId: () => "id-1" };
const transaction: RevertChangeSetDeps["transaction"] = async ({ work }, _optional = {}) => work();

test("conflicts constructed without version metadata expose explicit nulls", () => {
  const error = new RevertConflictError("version unavailable", "widget", "entity-1");
  assert.equal(error.message, "version unavailable");
  assert.equal(error.entityType, "widget");
  assert.equal(error.entityId, "entity-1");
  assert.equal(error.currentVersion, null);
  assert.equal(error.currentActorId, null);
});

function fakeReverter(opts: {
  currentVersion: number | null;
  currentActor?: string | null;
  onApplyInverse?: (item: ChangeSetItemRecord) => void;
}): EntityReverter {
  const reverter: EntityReverter = {
    currentVersion: async () => opts.currentVersion,
    applyInverse: async ({ item }) => {
      opts.onApplyInverse?.(item);
    },
  };
  // Only attach `currentActor` when the test opts in — omitting the property entirely (not just
  // returning `null` from it) is what proves `revert.ts` treats "no currentActor method at all"
  // (the two pre-existing tests' fakes, and every real fake in this file before Task 14b) exactly
  // like "resolves null", per `EntityReverter.currentActor`'s own optional/additive doc comment.
  const currentActor = opts.currentActor;
  if (currentActor !== undefined) {
    reverter.currentActor = async () => currentActor;
  }
  return reverter;
}

function baseChangeSet(overrides: Partial<ChangeSetRecord> = {}): ChangeSetRecord {
  return {
    id: "cs-1",
    workspaceId: WS,
    status: "applied",
    summary: "test change set",
    createdAt: "2026-08-20T00:00:00.000Z",
    appliedAt: "2026-08-20T00:00:00.000Z",
    ...overrides,
  };
}

function baseItem(overrides: Partial<ChangeSetItemRecord> = {}): ChangeSetItemRecord {
  return {
    id: "csi-1",
    changeSetId: "cs-1",
    entityType: "widget",
    entityId: "entity-1",
    operation: "update",
    inversePayload: { field: "old-value" },
    entityVersionAtApply: 1,
    position: 0,
    ...overrides,
  };
}

test("throws ChangeSetNotFoundError when no change set matches (workspace + id)", async () => {
  const changeSets = new InMemoryChangeSetRepo([], []);
  const deps: RevertChangeSetDeps = { transaction, changeSets, registry: createRevertRegistry({}, {}), clock, idGen };

  await assert.rejects(
    () => revertChangeSet({ deps, input: { workspaceId: WS, changeSetId: "missing-cs", actor: { id: "reverting-user", kind: "user" } } }),
    (err: unknown) => {
      assert.ok(err instanceof ChangeSetNotFoundError);
      assert.equal((err as Error).message, "change set 'missing-cs' was not found");
      return true;
    }
  );
});

test("throws ChangeSetInvalidStatusError when the change set is not 'applied'", async () => {
  const changeSet = baseChangeSet({ status: "proposed" });
  const changeSets = new InMemoryChangeSetRepo([changeSet], []);
  const deps: RevertChangeSetDeps = { transaction, changeSets, registry: createRevertRegistry({}, {}), clock, idGen };

  await assert.rejects(
    () => revertChangeSet({ deps, input: { workspaceId: WS, changeSetId: "cs-1", actor: { id: "reverting-user", kind: "user" } } }),
    (err: unknown) => {
      assert.ok(err instanceof ChangeSetInvalidStatusError);
      assert.equal(
        (err as Error).message,
        "change set 'cs-1' is 'proposed', only 'applied' can be reverted"
      );
      return true;
    }
  );
});

test("throws RevertNotPossibleError when no reverter is registered for the item's (entityType, operation)", async () => {
  const changeSet = baseChangeSet();
  const item = baseItem({ entityType: "widget", operation: "update" });
  const changeSets = new InMemoryChangeSetRepo([changeSet], [item]);
  const registry = createRevertRegistry({}, {}); // nothing registered
  const deps: RevertChangeSetDeps = { transaction, changeSets, registry, clock, idGen };

  await assert.rejects(
    () => revertChangeSet({ deps, input: { workspaceId: WS, changeSetId: "cs-1", actor: { id: "reverting-user", kind: "user" } } }),
    (err: unknown) => {
      assert.ok(err instanceof RevertNotPossibleError);
      assert.equal(
        (err as Error).message,
        "no inverse applier registered for 'widget/update'"
      );
      return true;
    }
  );
});

test("throws RevertNotPossibleError when the item has no inverse payload", async () => {
  const changeSet = baseChangeSet();
  const item = baseItem({ id: "csi-9", inversePayload: undefined });
  const changeSets = new InMemoryChangeSetRepo([changeSet], [item]);
  const registry = createRevertRegistry({}, {});
  registry.register("widget", "update", fakeReverter({ currentVersion: 1 }));
  const deps: RevertChangeSetDeps = { transaction, changeSets, registry, clock, idGen };

  await assert.rejects(
    () => revertChangeSet({ deps, input: { workspaceId: WS, changeSetId: "cs-1", actor: { id: "reverting-user", kind: "user" } } }),
    (err: unknown) => {
      assert.ok(err instanceof RevertNotPossibleError);
      assert.equal(
        (err as Error).message,
        "change-set item 'csi-9' has no inverse payload and cannot be reverted"
      );
      return true;
    }
  );
});

test("throws RevertConflictError with 'missing' when the entity no longer exists (currentVersion returns null)", async () => {
  const changeSet = baseChangeSet();
  const item = baseItem({ entityType: "widget", entityId: "entity-1", entityVersionAtApply: 3 });
  const changeSets = new InMemoryChangeSetRepo([changeSet], [item]);
  const registry = createRevertRegistry({}, {});
  registry.register("widget", "update", fakeReverter({ currentVersion: null }));
  const deps: RevertChangeSetDeps = { transaction, changeSets, registry, clock, idGen };

  await assert.rejects(
    () => revertChangeSet({ deps, input: { workspaceId: WS, changeSetId: "cs-1", actor: { id: "reverting-user", kind: "user" } } }),
    (err: unknown) => {
      assert.ok(err instanceof RevertConflictError);
      assert.equal(
        (err as Error).message,
        "entity 'widget:entity-1' changed since this change set (expected version 3, found missing)"
      );
      assert.equal((err as RevertConflictError).entityType, "widget");
      assert.equal((err as RevertConflictError).entityId, "entity-1");
      return true;
    }
  );
});

test("throws RevertConflictError with the found version when the entity has since moved on (version mismatch)", async () => {
  const changeSet = baseChangeSet();
  const item = baseItem({ entityType: "widget", entityId: "entity-1", entityVersionAtApply: 3 });
  const changeSets = new InMemoryChangeSetRepo([changeSet], [item]);
  const registry = createRevertRegistry({}, {});
  registry.register("widget", "update", fakeReverter({ currentVersion: 5 }));
  const deps: RevertChangeSetDeps = { transaction, changeSets, registry, clock, idGen };

  await assert.rejects(
    () => revertChangeSet({ deps, input: { workspaceId: WS, changeSetId: "cs-1", actor: { id: "reverting-user", kind: "user" } } }),
    (err: unknown) => {
      assert.ok(err instanceof RevertConflictError);
      assert.equal(
        (err as Error).message,
        "entity 'widget:entity-1' changed since this change set (expected version 3, found 5)"
      );
      return true;
    }
  );
});

test("applies inverses in descending position order (last-applied item is reverted first)", async () => {
  const changeSet = baseChangeSet();
  const items: ChangeSetItemRecord[] = [
    baseItem({ id: "csi-0", entityId: "entity-0", position: 0, entityVersionAtApply: 1 }),
    baseItem({ id: "csi-1", entityId: "entity-1", position: 1, entityVersionAtApply: 1 }),
    baseItem({ id: "csi-2", entityId: "entity-2", position: 2, entityVersionAtApply: 1 }),
  ];
  const changeSets = new InMemoryChangeSetRepo([changeSet], items);
  const applyOrder: string[] = [];
  const registry = createRevertRegistry({}, {});
  registry.register(
    "widget",
    "update",
    fakeReverter({
      currentVersion: 1,
      onApplyInverse: (item) => applyOrder.push(item.entityId),
    })
  );
  const deps: RevertChangeSetDeps = { transaction, changeSets, registry, clock, idGen };

  await revertChangeSet({ deps, input: { workspaceId: WS, changeSetId: "cs-1", actor: { id: "reverting-user", kind: "user" } } });

  assert.deepEqual(
    applyOrder,
    ["entity-2", "entity-1", "entity-0"],
    "highest position must be reverted first (undo in reverse apply order)"
  );
});

test("throws ChangeSetInvalidStatusError ('already reverted concurrently') when the status changed between the initial read and the CAS re-check", async () => {
  const changeSet = baseChangeSet();
  const item = baseItem();
  let findCalls = 0;
  const stored = new InMemoryChangeSetRepo([changeSet], [item]);
  const changeSets: ChangeSetRepoPort = {
    insert: stored.insert.bind(stored),
    async findById(required) {
      findCalls += 1;
      assert.deepEqual(required, { workspaceId: WS, id: "cs-1" });
      // First call (precondition read): still applied. Second call (CAS re-check):
      // simulate a concurrent revert that already flipped the status.
      const status = findCalls === 1 ? "applied" : "reverted";
      return { changeSet: { ...changeSet, status }, items: [item] };
    },
    findByIdempotencyKey: stored.findByIdempotencyKey.bind(stored),
    listByWorkspace: stored.listByWorkspace.bind(stored),
    save: stored.save.bind(stored),
  };
  const registry = createRevertRegistry({}, {});
  registry.register("widget", "update", fakeReverter({ currentVersion: 1 }));
  const deps: RevertChangeSetDeps = { transaction, changeSets, registry, clock, idGen };

  await assert.rejects(
    () => revertChangeSet({ deps, input: { workspaceId: WS, changeSetId: "cs-1", actor: { id: "reverting-user", kind: "user" } } }),
    (err: unknown) => {
      assert.ok(err instanceof ChangeSetInvalidStatusError);
      assert.equal(
        (err as Error).message,
        "change set 'cs-1' was already reverted concurrently"
      );
      return true;
    }
  );
  assert.equal(findCalls, 2, "must re-read the change set for the CAS check after applying inverses");
});

test("enqueues a change-set.reverted event on the outbox when one is provided", async () => {
  const changeSet = baseChangeSet();
  const item = baseItem();
  const changeSets = new InMemoryChangeSetRepo([changeSet], [item]);
  const registry = createRevertRegistry({}, {});
  registry.register("widget", "update", fakeReverter({ currentVersion: 1 }));
  const outbox = new InMemoryOutbox();
  const deps: RevertChangeSetDeps = { transaction, changeSets, registry, clock, idGen, outbox };

  const reverted = await revertChangeSet({ deps, input: { workspaceId: WS, changeSetId: "cs-1", actor: { id: "reverting-user", kind: "user" } } });

  const persisted = await changeSets.findById({ workspaceId: WS, id: "cs-1" });
  assert.equal(persisted?.changeSet.status, "reverted");
  assert.equal(persisted?.changeSet.revertedAt, new Date(clock.nowMs()).toISOString());
  await assert.rejects(
    () => revertChangeSet({ deps, input: { workspaceId: WS, changeSetId: "cs-1", actor: { id: "reverting-user", kind: "user" } } }),
    ChangeSetInvalidStatusError,
  );

  const enqueued = (await outbox.claimPending({ batchSize: 10, nowIso: "2099-01-01T00:00:00.000Z" })).map(row => row.event);
  assert.equal(enqueued.length, 1);
  assert.deepEqual(enqueued[0], {
    id: "id-1",
    name: "change-set.reverted",
    occurredAt: reverted.revertedAt,
    aggregateId: "cs-1",
    workspaceId: WS,
    actorId: "reverting-user",
    actor: { id: "reverting-user", kind: "user" },
    changeSetId: "cs-1",
    payload: { changeSetId: "cs-1" },
  });
});

test("completes without enqueuing anything when no outbox is provided", async () => {
  const changeSet = baseChangeSet();
  const item = baseItem();
  const changeSets = new InMemoryChangeSetRepo([changeSet], [item]);
  const registry = createRevertRegistry({}, {});
  registry.register("widget", "update", fakeReverter({ currentVersion: 1 }));
  const deps: RevertChangeSetDeps = { transaction, changeSets, registry, clock, idGen };

  const reverted = await revertChangeSet({ deps, input: { workspaceId: WS, changeSetId: "cs-1", actor: { id: "reverting-user", kind: "user" } } });

  const persisted = await changeSets.findById({ workspaceId: WS, id: "cs-1" });
  assert.equal(persisted?.changeSet.status, "reverted");
  assert.equal(persisted?.changeSet.revertedAt, new Date(clock.nowMs()).toISOString());
  await assert.rejects(
    () => revertChangeSet({ deps, input: { workspaceId: WS, changeSetId: "cs-1", actor: { id: "reverting-user", kind: "user" } } }),
    ChangeSetInvalidStatusError,
  );

  assert.equal(reverted.status, "reverted");
  assert.equal(reverted.revertedAt, "2026-08-21T00:00:00.000Z");
});

/**
 * Task 14b (2026-09-18) — multi-author hardening. Before this, `revertChangeSet`'s version guard
 * was unconditional: once ANYONE saved the entity again, the change set became permanently
 * unrevertable, even for a completely unrelated later edit by a second author. `force` lets an
 * operator explicitly override a stale-version conflict; it must never bypass a missing entity,
 * and an agent principal must never be able to set it.
 */

test("conflict message names the actor when the reverter resolves one via currentActor", async () => {
  const changeSet = baseChangeSet();
  const item = baseItem({ entityType: "widget", entityId: "entity-1", entityVersionAtApply: 3 });
  const changeSets = new InMemoryChangeSetRepo([changeSet], [item]);
  const registry = createRevertRegistry({}, {});
  registry.register("widget", "update", fakeReverter({ currentVersion: 5, currentActor: "principal-42" }));
  const deps: RevertChangeSetDeps = { transaction, changeSets, registry, clock, idGen };

  await assert.rejects(
    () => revertChangeSet({ deps, input: { workspaceId: WS, changeSetId: "cs-1", actor: { id: "reverting-user", kind: "user" } } }),
    (err: unknown) => {
      assert.ok(err instanceof RevertConflictError);
      assert.equal(
        (err as Error).message,
        "entity 'widget:entity-1' changed since this change set (expected version 3, found 5, last changed by principal 'principal-42')"
      );
      assert.equal((err as RevertConflictError).currentVersion, 5);
      assert.equal((err as RevertConflictError).currentActorId, "principal-42");
      return true;
    }
  );
});

test("conflict message omits the actor suffix when a currentActor method exists but resolves null", async () => {
  const changeSet = baseChangeSet();
  const item = baseItem({ entityType: "widget", entityId: "entity-1", entityVersionAtApply: 3 });
  const changeSets = new InMemoryChangeSetRepo([changeSet], [item]);
  const registry = createRevertRegistry({}, {});
  registry.register("widget", "update", fakeReverter({ currentVersion: 5, currentActor: null }));
  const deps: RevertChangeSetDeps = { transaction, changeSets, registry, clock, idGen };

  await assert.rejects(
    () => revertChangeSet({ deps, input: { workspaceId: WS, changeSetId: "cs-1", actor: { id: "reverting-user", kind: "user" } } }),
    (err: unknown) => {
      assert.ok(err instanceof RevertConflictError);
      assert.equal(
        (err as Error).message,
        "entity 'widget:entity-1' changed since this change set (expected version 3, found 5)"
      );
      assert.equal((err as RevertConflictError).currentActorId, null);
      return true;
    }
  );
});

test("force:true past a stale-version conflict resolves without throwing and applies the inverse anyway", async () => {
  const changeSet = baseChangeSet();
  const item = baseItem({ entityType: "widget", entityId: "entity-1", entityVersionAtApply: 3 });
  const changeSets = new InMemoryChangeSetRepo([changeSet], [item]);
  const registry = createRevertRegistry({}, {});
  let applyInverseCalled = false;
  registry.register(
    "widget",
    "update",
    fakeReverter({ currentVersion: 5, onApplyInverse: () => { applyInverseCalled = true; } })
  );
  const deps: RevertChangeSetDeps = { transaction, changeSets, registry, clock, idGen };

  const reverted = await revertChangeSet({
    deps,
    input: { workspaceId: WS, changeSetId: "cs-1", force: true, principalKind: "user", actor: { id: "reverting-user", kind: "user" } },
  });

  assert.equal(reverted.status, "reverted");
  assert.equal(applyInverseCalled, true, "force must actually apply the inverse, not just swallow the conflict");
});

test("force:true does NOT bypass a missing entity — still throws RevertConflictError", async (t) => {
  const changeSet = baseChangeSet();
  const item = baseItem({ entityType: "widget", entityId: "entity-1", entityVersionAtApply: 3 });
  const changeSets = new InMemoryChangeSetRepo([changeSet], [item]);
  const registry = createRevertRegistry({}, {});
  const reverter = fakeReverter({ currentVersion: null });
  const applyInverse = t.mock.method(reverter, "applyInverse");
  registry.register("widget", "update", reverter);
  const deps: RevertChangeSetDeps = { transaction, changeSets, registry, clock, idGen };

  await assert.rejects(
    () =>
      revertChangeSet({
        deps,
        input: { workspaceId: WS, changeSetId: "cs-1", force: true, principalKind: "user", actor: { id: "reverting-user", kind: "user" } },
      }),
    (err: unknown) => {
      assert.ok(err instanceof RevertConflictError);
      assert.equal((err as RevertConflictError).currentVersion, null);
      return true;
    }
  );
  assert.equal(applyInverse.mock.callCount(), 0, "a missing entity must never have an inverse applied onto it");
});

test("force omitted/false with a real mismatch is unchanged — the default path still refuses", async () => {
  const changeSet = baseChangeSet();
  const item = baseItem({ entityType: "widget", entityId: "entity-1", entityVersionAtApply: 3 });
  const changeSets = new InMemoryChangeSetRepo([changeSet], [item]);
  const registry = createRevertRegistry({}, {});
  registry.register("widget", "update", fakeReverter({ currentVersion: 5 }));
  const deps: RevertChangeSetDeps = { transaction, changeSets, registry, clock, idGen };

  await assert.rejects(
    () =>
      revertChangeSet({
        deps,
        input: { workspaceId: WS, changeSetId: "cs-1", force: false, principalKind: "user", actor: { id: "reverting-user", kind: "user" } },
      }),
    (err: unknown) => {
      assert.ok(err instanceof RevertConflictError);
      return true;
    }
  );
});

test("force:true with an agent principal throws RevertForbiddenError before any repo read", async (t) => {
  const changeSets = new InMemoryChangeSetRepo();
  const findById = t.mock.method(changeSets, "findById");
  const registry = createRevertRegistry({}, {});
  const deps: RevertChangeSetDeps = { transaction, changeSets, registry, clock, idGen };

  await assert.rejects(
    () =>
      revertChangeSet({
        deps,
        input: { workspaceId: WS, changeSetId: "cs-1", force: true, principalKind: "agent", actor: { id: "assistant-1", kind: "agent" } },
      }),
    (err: unknown) => {
      assert.ok(err instanceof RevertForbiddenError);
      assert.equal((err as Error).message, "agent principals may not force a revert past a version conflict");
      assert.equal((err as RevertForbiddenError).reasonCode, "AGENT_CANNOT_FORCE");
      return true;
    }
  );
  assert.equal(findById.mock.callCount(), 0, "the agent-cannot-force check must fire before any repo read");
});

test("an agent principal WITHOUT force reverts normally — the restriction is force-specific, not agent-specific", async () => {
  const changeSet = baseChangeSet();
  const item = baseItem();
  const changeSets = new InMemoryChangeSetRepo([changeSet], [item]);
  const registry = createRevertRegistry({}, {});
  registry.register("widget", "update", fakeReverter({ currentVersion: 1 }));
  const deps: RevertChangeSetDeps = { transaction, changeSets, registry, clock, idGen };

  const reverted = await revertChangeSet({
    deps,
    input: { workspaceId: WS, changeSetId: "cs-1", principalKind: "agent", actor: { id: "assistant-1", kind: "agent" } },
  });

  assert.equal(reverted.status, "reverted");
});

test("checks every item's version before applying any inverse or emitting/saving a reverted record", async (t) => {
  const changeSet = baseChangeSet();
  // Descending order visits the valid item first, then encounters the stale item.
  const items = [
    baseItem({ id: "valid", entityId: "valid", position: 1 }),
    baseItem({ id: "stale", entityId: "stale", position: 0 }),
  ];
  const changeSets = new InMemoryChangeSetRepo([changeSet], items);
  const saves = t.mock.method(changeSets, "save");
  const outbox = new InMemoryOutbox();
  const registry = createRevertRegistry({}, {});
  const reverter = fakeReverter({ currentVersion: 1 });
  reverter.currentVersion = async ({ entityId }) => entityId === "valid" ? 1 : 2;
  const applied = t.mock.method(reverter, "applyInverse");
  registry.register("widget", "update", reverter);
  await assert.rejects(() => revertChangeSet({
    deps: { transaction, changeSets, registry, clock, idGen, outbox },
    input: { workspaceId: WS, changeSetId: changeSet.id, actor: { id: "reverting-user", kind: "user" } },
  }), (error: unknown) => {
    assert.ok(error instanceof RevertConflictError);
    assert.equal(error.entityId, "stale");
    return true;
  });
  assert.deepEqual(applied.mock.calls, []);
  assert.deepEqual(saves.mock.calls, []);
  const enqueued = await outbox.claimPending({ batchSize: 10, nowIso: "2099-01-01T00:00:00.000Z" });
  assert.deepEqual(enqueued, []);
  const persisted = await changeSets.findById({ workspaceId: WS, id: changeSet.id });
  assert.deepEqual(persisted?.changeSet, changeSet);
});

test("a change set deleted during inverse application cannot be saved back as reverted", async (t) => {
  const stored = new InMemoryChangeSetRepo([baseChangeSet()], [baseItem()]);
  let deleted = false;
  const save = t.mock.method(stored, "save");
  const changeSets: ChangeSetRepoPort = {
    insert: stored.insert.bind(stored),
    findById: async (input) => deleted ? null : stored.findById(input),
    findByIdempotencyKey: stored.findByIdempotencyKey.bind(stored),
    listByWorkspace: stored.listByWorkspace.bind(stored),
    save: stored.save.bind(stored),
  };
  const registry = createRevertRegistry({}, {});
  registry.register("widget", "update", fakeReverter({ currentVersion: 1, onApplyInverse: () => { deleted = true; } }));
  await assert.rejects(revertChangeSet({ deps: { transaction, changeSets, registry, clock, idGen },
    input: { workspaceId: WS, changeSetId: "cs-1", actor: { id: "reverting-user", kind: "user" } } }, {}), {
    name: "Error", message: "change set 'cs-1' was already reverted concurrently",
  });
  assert.equal(deleted, true);
  assert.equal(save.mock.callCount(), 0);
});

test("L079: inverse availability is checked before any version read, including under force", async (t) => {
  const registry = createRevertRegistry({}, {});
  const reverter = fakeReverter({ currentVersion: null });
  const reads = t.mock.method(reverter, "currentVersion");
  const writes = t.mock.method(reverter, "applyInverse");
  registry.register("widget", "update", reverter);
  const changeSets = new InMemoryChangeSetRepo([baseChangeSet()], [
    baseItem({ id: "valid", position: 2 }), baseItem({ id: "missing-inverse", inversePayload: undefined }),
  ]);
  await assert.rejects(revertChangeSet({ deps: { transaction, changeSets, registry, clock, idGen },
    input: { workspaceId: WS, changeSetId: "cs-1", force: true, principalKind: "user", actor: { id: "reverting-user", kind: "user" } } }),
    { message: "change-set item 'missing-inverse' has no inverse payload and cannot be reverted" });
  assert.deepEqual(reads.mock.calls, []);
  assert.equal(writes.mock.callCount(), 0);
});

test("L079: force without principal kind is refused before any write", async (t) => {
  const changeSets = new InMemoryChangeSetRepo([baseChangeSet()], [baseItem()]);
  const registry = createRevertRegistry({}, {});
  const reverter = fakeReverter({ currentVersion: 2 });
  const applied = t.mock.method(reverter, "applyInverse");
  registry.register('widget', 'update', reverter);
  await assert.rejects(revertChangeSet({ deps: { transaction, changeSets, registry, clock, idGen },
    input: { workspaceId: WS, changeSetId: 'cs-1', force: true, actor: { id: "reverting-user", kind: "user" } } }), (err: unknown) => {
    assert.ok(err instanceof RevertForbiddenError);
    assert.equal((err as RevertForbiddenError).reasonCode, 'FORCE_NEEDS_PRINCIPAL_KIND');
    return true;
  });
  assert.deepEqual(applied.mock.calls, []);
});


test("L079: a later inverse failure rolls back earlier writes.", async (t) => {
  const changeSet = baseChangeSet();
  const changeSets = new InMemoryChangeSetRepo([changeSet], [
    baseItem({ id: "first", entityId: "first", position: 1 }),
    baseItem({ id: "later", entityId: "later", position: 0 }),
  ]);
  let values = new Map([["first", "new-first"], ["later", "new-later"]]);
  const attempted: string[] = [];
  const failure = new Error("inverse write failed");
  let active = false;
  const transaction: RevertChangeSetDeps["transaction"] = async ({ work }, _optional = {}) => {
    const snapshot = new Map(values);
    active = true;
    try { return await work(); }
    catch (error) { values = snapshot; throw error; }
    finally { active = false; }
  };
  const registry = createRevertRegistry({}, {});
  registry.register("widget", "update", {
    currentVersion: async () => 1,
    applyInverse: async ({ item }) => {
      attempted.push(item.entityId);
      if (item.entityId === "later") {
        assert.equal(active, true);
        assert.equal(values.get("first"), "old-first");
        throw failure;
      }
      values.set(item.entityId, "old-first");
    },
  });
  const saves = t.mock.method(changeSets, "save");
  const outbox = new InMemoryOutbox();
  await assert.rejects(revertChangeSet({ deps: { transaction, changeSets, registry, clock, idGen, outbox },
    input: { workspaceId: WS, changeSetId: changeSet.id, actor: { id: "reverting-user", kind: "user" } } }), error => error === failure);
  assert.deepEqual(attempted, ["first", "later"]);
  assert.deepEqual([...values], [["first", "new-first"], ["later", "new-later"]]);
  assert.deepEqual(saves.mock.calls, []);
  const enqueued = await outbox.claimPending({ batchSize: 10, nowIso: "2099-01-01T00:00:00.000Z" });
  assert.deepEqual(enqueued, []);
  const persisted = await changeSets.findById({ workspaceId: WS, id: changeSet.id });
  assert.deepEqual(persisted?.changeSet, changeSet);
});
