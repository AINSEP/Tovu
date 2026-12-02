import assert from "node:assert/strict";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";

import type { JsonObject } from "@jini-ai/core/primitives";
import { InMemoryPostRepo } from "#src/features/post/index";
import { updatePost } from "@jini-ai/cms/posts/post-update";
import { RESERVED_SEGMENTS } from "@jini-ai/cms/routing/site/reserved-paths";
import { postPublicPath } from "#src/platform/routing/index";
import { InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";
import { PostNotFoundError, type PostRecord } from "@jini-ai/cms/posts/post";
import {
  executeCommand,
} from "@jini-ai/cms/core";
import {
  type ChangeSetItemRecord,
  type ChangeSetRecord,
  type NewChangeSetRecord,
  type ChangeSetRepoPort,
  type ChangeSetWithItems,
  type CommandMutation,
} from "@jini-ai/core/contracts/events";
import { InMemoryChangeSetRepo } from "@jini-ai/cms/core/commands";
import { buildPostRecord } from "#src/features/post/__tests__/post-record.fixture";

/**
 * @file SPEC-001 REQ-01 / BR-04 / EC-08 / AC-17 — gateway atomicity.
 *
 * Proves the feature mutation and its change-set record commit as one unit of
 * work: if the record fails to persist after the mutation applied, the gateway
 * rolls the mutation back (compensating restore) so no change set and no outbox
 * event survive and the entity is unchanged (INV-01 — no mutation without a
 * record). Certifies the F4 audit delta over the in-memory adapter.
 */

const WORKSPACE = "workspace-1";
const POST_ID = "post-1";

const fixedClock = { nowMs: () => Date.parse("2026-07-07T05:00:00.000Z") };

function counterIdGen() {
  let n = 0;
  return { newId: () => `id-${++n}` };
}

function seededPost(): PostRecord {
  return buildPostRecord({
    id: POST_ID,
    workspaceId: WORKSPACE,
    title: "Original title",
    slug: "original-slug",
    bodyJson: { type: "doc", text: "before" },
    status: "draft",
    updatedAt: "2026-07-01T00:00:00.000Z",
    version: 1,
  });
}

/** Mirrors the post-update route's mutation, including the rollback seam. */
function postUpdateMutation(
  repo: InMemoryPostRepo,
  next: { title: string; slug: string; bodyJson: JsonObject; status: "draft" | "published" }
): CommandMutation<Awaited<ReturnType<typeof updatePost>>> {
  // Keep the post transition outbox separate from the gateway's change-set.applied event.
  const postTransitionOutbox = new InMemoryOutbox();
  let priorPost: PostRecord | null = null;
  return {
    entityType: "post",
    entityId: POST_ID,
    operation: "update",
    captureInverse: async () => {
      priorPost = await repo.findById({ workspaceId: WORKSPACE, id: POST_ID });
      if (!priorPost) return null;
      return {
        title: priorPost.title,
        slug: priorPost.slug,
        bodyJson: priorPost.bodyJson,
        status: priorPost.status,
      };
    },
    execute: () =>
      updatePost({
        deps: { repo, clock: fixedClock, outbox: postTransitionOutbox, reservedSegments: RESERVED_SEGMENTS, postPublicPath, isDeepStrictEqual },
        input: { workspaceId: WORKSPACE, id: POST_ID, ...next },
      }),
    captureEntityVersion: ({ result }) => result.post.version,
    rollback: async () => {
      if (priorPost) await repo.save(priorPost);
    },
  };
}

/** A change-set repo whose record persistence always fails (injected EC-08 fault). */
class FailingChangeSetRepo implements ChangeSetRepoPort {
  async insert(_required: { record: NewChangeSetRecord; items: ChangeSetItemRecord[] }): Promise<void> {
    throw new Error("injected change-set persist failure");
  }
  async findById(): Promise<ChangeSetWithItems | null> {
    return null;
  }
  async findByIdempotencyKey(): Promise<ChangeSetRecord | null> {
    return null;
  }
  async listByWorkspace(): Promise<ChangeSetRecord[]> {
    return [];
  }
  async save(): Promise<void> {}
}

test("AC-17: injected change-set persist failure rolls back the post, no change set, no event", async () => {
  const repo = new InMemoryPostRepo({}, { initialRows: [seededPost()] });
  const before = await repo.findById({ workspaceId: WORKSPACE, id: POST_ID });

  const outbox = new InMemoryOutbox();

  await assert.rejects(
    executeCommand({
      deps: { clock: fixedClock, idGen: counterIdGen(), changeSets: new FailingChangeSetRepo(), outbox },
      command: { workspaceId: WORKSPACE, actor: { id: "user-local", kind: "user" }, summary: "Update post" },
      mutation: postUpdateMutation(repo, {
        title: "Changed title",
        slug: "changed-slug",
        bodyJson: { type: "doc", text: "after" },
        status: "published",
      }),
    }),
    /injected change-set persist failure/
  );

  // Post unchanged — verbatim, including version (the mutation was rolled back).
  const after = await repo.findById({ workspaceId: WORKSPACE, id: POST_ID });
  assert.deepEqual(after, before);
  assert.equal(after?.version, 1);
  assert.equal(after?.title, "Original title");

  // No outbox event (enqueue sits after the record commit, which never happened).
  assert.deepEqual(await outbox.claimPending({ batchSize: 10, nowIso: "2099-01-01T00:00:00.000Z" }), []);
});

test("happy path: record commits, post updated, exactly one change set + one event", async () => {
  const repo = new InMemoryPostRepo({}, { initialRows: [seededPost()] });

  const outbox = new InMemoryOutbox();
  // BR-04 (2026-07-16): the event now rides into changeSets.insert()'s third argument instead of
  // a separate deps.outbox.enqueue() call — the repo needs its own outbox reference to forward it.
  const changeSets = new InMemoryChangeSetRepo([], [], outbox);

  const { result, changeSetId } = await executeCommand({
    deps: { clock: fixedClock, idGen: counterIdGen(), changeSets, outbox },
    command: { workspaceId: WORKSPACE, actor: { id: "user-local", kind: "user" }, summary: "Update post" },
    mutation: postUpdateMutation(repo, {
      title: "Changed title",
      slug: "changed-slug",
      bodyJson: { type: "doc", text: "after" },
      status: "published",
    }),
  });

  assert.equal(result.post.version, 2);
  assert.equal(result.post.title, "Changed title");
  assert.deepEqual(await repo.findById({ workspaceId: WORKSPACE, id: POST_ID }), result.post);

  const recorded = await changeSets.findById({ workspaceId: WORKSPACE, id: changeSetId });
  assert.ok(recorded, "change set persisted");
  assert.equal(recorded.changeSet.status, "applied");
  assert.equal(recorded.items.length, 1);
  assert.equal(recorded.items[0].entityVersionAtApply, 2);

  const enqueued = await outbox.claimPending({ batchSize: 10, nowIso: "2099-01-01T00:00:00.000Z" });
  assert.equal(enqueued.length, 1);
  assert.equal(enqueued[0]?.event.name, "change-set.applied");
});

test("a missing post rejects before any change set or applied event is recorded", async () => {
  const repo = new InMemoryPostRepo({});
  const outbox = new InMemoryOutbox();
  const changeSets = new InMemoryChangeSetRepo([], [], outbox);

  await assert.rejects(executeCommand({
    deps: { clock: fixedClock, idGen: counterIdGen(), changeSets, outbox },
    command: { workspaceId: WORKSPACE, actor: { id: "user-local", kind: "user" }, summary: "Update missing post" },
    mutation: postUpdateMutation(repo, {
      title: "Changed title", slug: "changed-slug", bodyJson: { type: "doc", text: "after" }, status: "published",
    }),
  }), (error: unknown) => {
    assert.ok(error instanceof PostNotFoundError);
    assert.equal(error.message, "post 'post-1' was not found");
    return true;
  });

  assert.equal(await repo.findById({ workspaceId: WORKSPACE, id: POST_ID }), null);
  assert.deepEqual(await changeSets.listByWorkspace({ workspaceId: WORKSPACE }), []);
  assert.deepEqual(await outbox.claimPending({ batchSize: 10, nowIso: "2099-01-01T00:00:00.000Z" }), []);
});
