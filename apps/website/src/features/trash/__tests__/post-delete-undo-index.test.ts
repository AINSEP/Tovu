import type { ContentKernel } from "#src/platform/db/content-kernel";
import { RESERVED_SEGMENTS } from "@jini-ai/cms/routing/site/reserved-paths";
import { tableExists } from "@jini-ai/db/kernel";
import { createMediaAccessEvidence } from "@jini-ai/cms/media/site/access-evidence";
import { contentKernel } from "#src/platform/db/content-kernel";
import assert from "node:assert/strict";
import test from "node:test";
import type Database from "better-sqlite3";

import type { DomainEvent, OutboxPort } from "@jini-ai/core/contracts/events";
import { openContentDb } from "#src/platform/db/sqlite/content-db";
import { deletePost, restorePostForward } from "@jini-ai/cms/posts/post-trash";
import { createPostReverters } from "@jini-ai/cms/posts/reverters";
import { createPost } from "@jini-ai/cms/posts/post-create";
import { SqlitePostRepo } from "#src/features/post/index";
import type { RemovePostFn } from "#src/platform/publish-contracts";
import { type PostRecord } from "@jini-ai/cms/posts/post";

import { createPostTrashAdapter, POST_ENTITY_TYPE } from "@jini-ai/cms/trash/site/adapters/post";
import { createContentDbTransactionRunner, SqliteTrashRepo } from "../repo.sqlite.js";
import { bindForgetRemovedEntity, bindRemoveEntity, createTrashService } from "@jini-ai/cms/trash";
import { removeEntityWithoutBlocker } from "@jini-ai/cms/trash/site/remove-without-blocker";
import type { TrashAdapter, TrashItem } from "@jini-ai/cms/trash";
import { TRASH_RETENTION_DAYS } from "#src/server/runtime/composition/trash-retention";

/** Production wiring (site-deps/trash-adapters.ts): the post adapter's table probe runs on the same kernel it stores through. */
function postTrashAdapterOn(store: ContentKernel) {
  return createPostTrashAdapter({ store, tableExists: ({ table }) => tableExists({ kernel: store, table }) });
}

/**
 * @file The Trash index row's fate when a post delete is UNDONE.
 *
 * `deletePost` writes the `posts.deleted_at` marker and the `trashed_items` index row as one
 * transaction. Two paths then undo that delete after it has committed, and neither is inside that
 * transaction:
 *
 *  1. `CommandMutation.rollback` — the change-set record failed to persist after `execute()`
 *     applied, so the gateway compensates through `restorePostForward`.
 *  2. `post/delete`'s `EntityReverter.applyInverse` — an operator reverting the recorded change set
 *     from the admin UI, long after the fact.
 *
 * Either one that clears the marker without dropping the index row leaves a **live, published post
 * listed in the Trash screen and selectable for permanent deletion** — the exact stranded-index-row
 * failure `ForgetRemovedEntity` exists to prevent (`Jini/packages/cms/src/comments/write-service.ts` already
 * uses it for moderation-out-of-trash).
 *
 * Run against real SQLite and the real trash service, per `post/__tests__/remove-post-double.ts`'s
 * rule: tests that care about the index half do not use the double.
 */

const WS = "workspace-1";
const AT = "2026-09-20T12:00:00.000Z";
const clock = { nowMs: () => Date.parse(AT), nowIso: () => AT };

function recordingOutbox(): OutboxPort & { events: DomainEvent[] } {
  const events: DomainEvent[] = [];
  return {
    events,
    enqueue: async (event: DomainEvent) => void events.push(event),
    claimPending: async () => [],
    markDelivered: async () => {},
    markFailed: async () => {},
  };
}

interface Harness {
  client: Database.Database;
  postRepo: SqlitePostRepo;
  trashRepo: SqliteTrashRepo;
  outbox: OutboxPort & { events: DomainEvent[] };
  removePost: RemovePostFn;
  forgetRemovedPost: ReturnType<typeof bindForgetRemovedEntity>;
}

function harness(): Harness {
  const db = openContentDb({ filePath: ":memory:" });
  const client = (db as unknown as { $client: Database.Database }).$client;
  client
    .prepare(`INSERT OR IGNORE INTO workspaces (id, name, slug, created_at) VALUES (?, ?, ?, ?)`)
    .run(WS, WS, WS, "2026-01-01T00:00:00.000Z");

  const trashRepo = new SqliteTrashRepo({ store: client });
  let seq = 0;
  const adapters = new Map<string, TrashAdapter>([[POST_ENTITY_TYPE, postTrashAdapterOn(contentKernel({ store: client }))]]);
  const trash = createTrashService({
    repo: trashRepo,
    adapters,
    idGen: { newId: () => `trash-${(seq += 1)}` },
    transaction: ({ work }) => (createContentDbTransactionRunner({ store: client }))(work),
    entityPolicy: ({ entityType }) => (adapters).has(entityType)
  }, { retentionDays: TRASH_RETENTION_DAYS, onError: ({ error }) => console.error("[trash] onChanged hook failed; the trash/restore/purge it followed already committed", error) });

  return {
    client,
    postRepo: new SqlitePostRepo({ store: db, mediaAccessEvidence: createMediaAccessEvidence() }),
    trashRepo,
    outbox: recordingOutbox(),
    removePost: removeEntityWithoutBlocker({ remove: bindRemoveEntity({
      trash: trash,
      entityType: POST_ENTITY_TYPE
    }) }),
    forgetRemovedPost: bindForgetRemovedEntity({
      repo: trashRepo,
      entityType: POST_ENTITY_TYPE
    }),
  };
}

/** Creates a published post, then trashes it through the real `remove` port. */
async function seedTrashedPost(h: Harness): Promise<PostRecord> {
  await createPost({
    deps: { reservedSegments: RESERVED_SEGMENTS, repo: h.postRepo, clock, outbox: h.outbox },
    input: { workspaceId: WS, id: "post-1", title: "Original Title", status: "published" },
  });
  const prior = await h.postRepo.findById({ workspaceId: WS, id: "post-1" });
  assert.ok(prior, "the fixture post must have been created");

  await deletePost({
    deps: { repo: h.postRepo, clock, outbox: h.outbox, remove: h.removePost },
    input: { workspaceId: WS, id: prior.id },
  });
  return prior;
}

async function indexRow(h: Harness): Promise<TrashItem | null> {
  return h.trashRepo.findByEntity({ workspaceId: WS, entityType: POST_ENTITY_TYPE, entityId: "post-1" });
}

for (const failingStep of ["revision", "forget"] as const) {
  test(`failed restore ${failingStep} preserves the real Trash index and the trashed row`, async (t) => {
    const h = harness();
    t.after(() => h.client.close());
    const prior = await seedTrashedPost(h);
    const indexBefore = await indexRow(h);
    assert.ok(indexBefore, "the failure must start with a real indexed trash item");
    const rowBefore = await h.postRepo.findById({ workspaceId: WS, id: prior.id });
    const revisionsBefore = await h.postRepo.listRevisions({ workspaceId: WS, postId: prior.id });
    h.outbox.events.length = 0;
    const failure = new Error(`failed ${failingStep}`);
    const repo = new Proxy(h.postRepo, {
      get(target, property) {
        if (property === "appendRevision" && failingStep === "revision") {
          return async (input: Parameters<SqlitePostRepo["appendRevision"]>[0]) => { await target.appendRevision(input); throw failure; };
        }
        const value = Reflect.get(target, property);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await assert.rejects(restorePostForward({
      deps: { repo, clock, outbox: h.outbox, forgetRemoved: async (input) => { await h.forgetRemovedPost(input); if (failingStep === "forget") throw failure; } },
      input: { prior },
    }), (error) => error === failure);
    assert.deepEqual(await h.postRepo.findById({ workspaceId: WS, id: prior.id }), rowBefore);
    assert.deepEqual(await h.postRepo.listRevisions({ workspaceId: WS, postId: prior.id }), revisionsBefore);
    assert.deepEqual(await indexRow(h), indexBefore);
    assert.deepEqual(h.outbox.events, []);
  });
}

test("rollback of a delete drops the Trash index row, so the Trash cannot list a live post", async () => {
  const h = harness();
  const prior = await seedTrashedPost(h);
  assert.ok(await indexRow(h), "the delete must have indexed the post — otherwise this proves nothing");

  const restored = await restorePostForward({
    deps: { repo: h.postRepo, clock, outbox: h.outbox, forgetRemoved: h.forgetRemovedPost },
    input: { prior },
  });

  assert.ok(restored, "a landed trash must be compensable");
  assert.equal(restored.post.deletedAt, null, "the post row must be live again");
  assert.equal(
    await indexRow(h),
    null,
    "a live post must not still be listed in the Trash, selectable for permanent deletion"
  );
});

test("reverting the recorded delete change set drops the Trash index row too", async () => {
  const h = harness();
  const prior = await seedTrashedPost(h);
  assert.ok(await indexRow(h), "the delete must have indexed the post — otherwise this proves nothing");

  const { delete: deleteReverter } = createPostReverters({
    postRepo: h.postRepo,
    clock,
    outbox: h.outbox,
    forgetRemoved: h.forgetRemovedPost,
  });
  await deleteReverter.applyInverse({
    workspaceId: WS,
    item: { id: "item-1", changeSetId: "change-set-1", position: 0, entityId: prior.id, entityType: "post", operation: "delete", inversePayload: { deletedAt: null } },
  });

  const current = await h.postRepo.findById({ workspaceId: WS, id: prior.id });
  assert.equal(current?.deletedAt, null, "the revert must have cleared the marker");
  assert.equal(
    await indexRow(h),
    null,
    "a reverted delete must not leave the post listed in the Trash"
  );
});

test("an update rollback never touches the Trash index — the write it undoes was not a trash", async () => {
  const h = harness();
  const prior = await seedTrashedPost(h);
  const before = await indexRow(h);
  assert.ok(before, "fixture: the post is trashed and indexed");

  // `prior` here is the trashed state, so restoring it forward is a no-op restore of a trashed row.
  const noop = await restorePostForward({
    deps: { repo: h.postRepo, clock, outbox: h.outbox, forgetRemoved: h.forgetRemovedPost },
    input: { prior: (await h.postRepo.findById({ workspaceId: WS, id: prior.id }))! },
  });

  assert.equal(noop, null, "nothing has moved past the trashed state, so there is nothing to compensate");
  assert.deepEqual(await indexRow(h), before, "the index row must survive — the post is still trashed");
});

test("compensating a landed update of an independently trashed post preserves its existing index", async () => {
  const h = harness();
  await seedTrashedPost(h);
  const prior = (await h.postRepo.findById({ workspaceId: WS, id: "post-1" }))!;
  const before = await indexRow(h);
  assert.ok(prior.deletedAt);
  assert.ok(before);
  await h.postRepo.save({ ...prior, title: "Landed update", version: prior.version + 1 });
  assert.equal((await h.postRepo.findById({ workspaceId: WS, id: prior.id }))?.title, "Landed update");
  const restored = await restorePostForward({
    deps: { repo: h.postRepo, clock, outbox: h.outbox, forgetRemoved: h.forgetRemovedPost },
    input: { prior },
  });
  assert.ok(restored);
  const current = await h.postRepo.findById({ workspaceId: WS, id: prior.id });
  assert.equal(current?.title, prior.title);
  assert.equal(current?.version, prior.version + 2);
  assert.equal(current?.deletedAt, prior.deletedAt);
  assert.deepEqual(await indexRow(h), before);
});
