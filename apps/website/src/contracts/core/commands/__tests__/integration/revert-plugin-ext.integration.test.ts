import assert from "node:assert/strict";
import test from "node:test";

import { revertChangeSet } from "@jini-ai/cms/core/commands";
import { InMemoryChangeSetRepo } from "@jini-ai/cms/core/commands";
import { createPostRevertRegistry } from "@jini-ai/cms/posts/reverters";
import { InMemoryPostRepo } from "#src/features/post/index";
import type { ChangeSetItemRecord, ChangeSetRecord } from "@jini-ai/core/contracts/events";
import type { PostReverterDeps } from "@jini-ai/cms/posts/reverters";
import type { PostRepoPort } from "@jini-ai/cms/posts/post";
import { buildPostRecord } from "#src/features/post/__tests__/post-record.fixture";
import { InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";

/**
 * @file Jini `cms/core/commands/revert.ts` × the post `update` reverter — SPEC-005 BR-08, AC-17.
 * **CIC U-005 (Binding — the SM2 transition specifically ESCALATE_SECURITY): revert must never
 * re-fire the hook.** This is the dedicated, direct coverage the TDD dispatch requires for U-005.
 *
 * Revert is a pure pre-image restore through PostRepoPort.save, not updatePost: the write service
 * would re-fire content.entry.beforeSave, violating CIC U-005. Its findBySlug uniqueness lookup is
 * an observable distinction raw save does not have, so asserting no lookup detects the wrong path
 * independently of hook wiring. See tasks.md T023 and test-certification.md for the owner constraint.
 */

const WORKSPACE = "ws-1";

/** Reverting an update never forgets a trashed post; reaching this would be a contract change. */
const forgetNothing: PostReverterDeps["forgetRemoved"] = async () => {
  throw new Error("an update revert is not expected to forget a removed post");
};

function findBySlugSpy(inner: PostRepoPort): { repo: PostRepoPort; findBySlugCalls: number[]; otherReadCalls: string[] } {
  const calls: number[] = [];
  const otherReadCalls: string[] = [];
  const repo = new Proxy(inner, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        if (property === "findBySlug") calls.push(1);
        else if (property !== "findById" && /^(find|list|read)/.test(String(property))) otherReadCalls.push(String(property));
        return Reflect.apply(value, target, args);
      };
    },
  });
  return { repo, findBySlugCalls: calls, otherReadCalls };
}

function buildAppliedChangeSet(): { changeSet: ChangeSetRecord; item: ChangeSetItemRecord } {
  const changeSet: ChangeSetRecord = {
    id: "cs-1",
    workspaceId: WORKSPACE,
    status: "applied",
    summary: "Update post post-1",
    createdAt: "2026-07-28T00:00:00.000Z",
    appliedAt: "2026-07-28T00:00:00.000Z",
  };
  const item: ChangeSetItemRecord = {
    id: "csi-1",
    changeSetId: "cs-1",
    entityType: "post",
    entityId: "post-1",
    operation: "update",
    inversePayload: {
      title: "Original Title",
      slug: "original-slug",
      bodyJson: { type: "doc", content: [] },
      status: "draft",
    },
    entityVersionAtApply: 2, // the version AFTER the save being reverted — must match current version
    position: 0,
  };
  return { changeSet, item };
}

test("CIC U-005-B1 (Binding): reverting a post-update change set must NOT call postRepo.findBySlug — a save-path-only side effect that reveals an illegal pass-through via updatePost() instead of a raw PostRepoPort.save()", async () => {
  const inner = new InMemoryPostRepo({}, { initialRows: [
    buildPostRecord({
      id: "post-1",
      workspaceId: WORKSPACE,
      title: "Edited Title",
      slug: "edited-slug",
      bodyJson: { type: "doc", content: [{ type: "paragraph" }] },
      status: "draft",
      kind: "post",
      updatedAt: "2026-07-28T00:00:00.000Z",
      version: 2,
    }),
  ] });
  const { repo: postRepo, findBySlugCalls, otherReadCalls } = findBySlugSpy(inner);

  const { changeSet, item } = buildAppliedChangeSet();
  const changeSets = new InMemoryChangeSetRepo([changeSet], [item]);
  const outbox = new InMemoryOutbox();

  const reverterDeps: PostReverterDeps = {
    postRepo,
    clock: { nowMs: () => Date.parse("2026-07-28T03:00:00.000Z") },
    outbox,
    forgetRemoved: forgetNothing,
  };

  await revertChangeSet({
    deps: {
      changeSets,
      outbox,
      transaction: ({ work }, _optional = {}) => postRepo.transaction({ fn: work }),
      registry: createPostRevertRegistry(reverterDeps),
      clock: { nowMs: () => Date.parse("2026-07-28T03:00:00.000Z") },
      idGen: { newId: () => "id-1" },
    },
    input: { workspaceId: WORKSPACE, changeSetId: "cs-1", actor: { id: "reverting-user", kind: "user" } },
  });

  assert.deepEqual(otherReadCalls, [], "restoring an update must not perform any other save-path read");
  const events = await outbox.claimPending({ batchSize: 10, nowIso: "2099-01-01T00:00:00.000Z" });
  assert.deepEqual(events.map(row => row.event), [{
    id: "id-1", name: "change-set.reverted", occurredAt: "2026-07-28T03:00:00.000Z",
    aggregateId: "cs-1", workspaceId: WORKSPACE, actorId: "reverting-user",
    actor: { id: "reverting-user", kind: "user" }, changeSetId: "cs-1", payload: { changeSetId: "cs-1" },
  }]);
  assert.equal(
    findBySlugCalls.length,
    0,
    "revert must restore via a raw PostRepoPort.save() call, never via updatePost() (which always checks slug uniqueness first) — " +
      "calling updatePost during revert is exactly the illegal transition CIC U-005 forbids, since it would re-fire content.entry.beforeSave " +
      "once post.ts's optional beforeSaveHook exists"
  );
});

for (const inverseExt of [undefined, { "word-count": { words: 17, computedAt: "historical" } }]) {
  test(`AC-17: reverting a post-update restores bodyJson/title/slug/status, increments version by 1, and ${inverseExt ? "restores historical ext" : "removes newly introduced ext"}`, async () => {
    const postRepo = new InMemoryPostRepo({}, { initialRows: [
      buildPostRecord({
        id: "post-1",
        workspaceId: WORKSPACE,
        title: "Edited Title",
        slug: "edited-slug",
        bodyJson: { type: "doc", content: [{ type: "paragraph" }] },
        status: "published",
        ext: { "word-count": { words: 999 }, "new-plugin": { added: true } },
        kind: "post",
        updatedAt: "2026-07-28T00:00:00.000Z",
        version: 2,
      }),
    ] });
    const { changeSet, item } = buildAppliedChangeSet();
    if (inverseExt !== undefined) item.inversePayload = { ...item.inversePayload as Record<string, unknown>, ext: inverseExt };
    const changeSets = new InMemoryChangeSetRepo([changeSet], [item]);
    const outbox = new InMemoryOutbox();

    const reverterDeps: PostReverterDeps = {
      postRepo,
      clock: { nowMs: () => Date.parse("2026-07-28T03:00:00.000Z") },
      outbox,
      forgetRemoved: forgetNothing,
    };

    await revertChangeSet({
      deps: {
        changeSets,
        outbox,
        transaction: ({ work }, _optional = {}) => postRepo.transaction({ fn: work }),
        registry: createPostRevertRegistry(reverterDeps),
        clock: { nowMs: () => Date.parse("2026-07-28T03:00:00.000Z") },
        idGen: { newId: () => "id-1" },
      },
      input: { workspaceId: WORKSPACE, changeSetId: "cs-1", actor: { id: "reverting-user", kind: "user" } },
    });

    const restored = await postRepo.findById({ workspaceId: WORKSPACE, id: "post-1" });
    assert.equal(restored?.title, "Original Title");
    assert.equal(restored?.slug, "original-slug");
    assert.equal(restored?.status, "draft");
    assert.deepEqual(restored?.bodyJson, { type: "doc", content: [] });
    assert.deepEqual(restored?.ext, inverseExt);
    if (inverseExt === undefined) assert.equal(Object.hasOwn(restored!, "ext"), false, "newly introduced extension data must be removed");
    assert.equal(restored?.version, 3, "AC-17: version increments by exactly 1 on revert, even though the write is a restore");
    const events = await outbox.claimPending({ batchSize: 10, nowIso: "2099-01-01T00:00:00.000Z" });
    assert.deepEqual(events.filter(row => row.event.name === "change-set.reverted").map(row => row.event.payload), [{ changeSetId: "cs-1" }]);
  });
}

// F2.6/F5.2: prove the negative observer actually sees forbidden reads and
// forwards their arguments to the real adapter; a disconnected spy is no guard.
test("the save-path observer detects slug and list reads while preserving repository results", async () => {
  const post = buildPostRecord({ id: "observer-post", workspaceId: WORKSPACE, slug: "observer-slug", title: "Observer fixture" });
  const inner = new InMemoryPostRepo({}, { initialRows: [post] });
  const { repo, findBySlugCalls, otherReadCalls } = findBySlugSpy(inner);
  assert.deepEqual(findBySlugCalls, []);
  assert.deepEqual(otherReadCalls, []);
  assert.deepEqual(await repo.findBySlug({ workspaceId: WORKSPACE, slug: "observer-slug" }), post);
  assert.deepEqual(await repo.list({ workspaceId: WORKSPACE }), await inner.list({ workspaceId: WORKSPACE }));
  assert.deepEqual(await repo.findById({ workspaceId: WORKSPACE, id: "observer-post" }), post);
  assert.equal(await repo.findBySlug({ workspaceId: "other-workspace", slug: "observer-slug" }), null);
  assert.equal(Reflect.get(repo, "missing-observer-field"), undefined);
  assert.deepEqual(findBySlugCalls, [1, 1]);
  assert.deepEqual(otherReadCalls, ["list"]);
});
