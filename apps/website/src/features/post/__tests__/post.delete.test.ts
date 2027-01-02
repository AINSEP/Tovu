import { isDeepStrictEqual } from "node:util";
import { postPublicPath } from "#src/platform/routing/index";
import { RESERVED_SEGMENTS } from "@jini-ai/cms/routing/site/reserved-paths";
import { createMediaAccessEvidence } from "@jini-ai/cms/media/site/access-evidence";
import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";

import type { OutboxPort } from "@jini-ai/core/contracts/events";
import { openContentDb } from "#src/platform/db/sqlite/content-db";
import { createPost } from "@jini-ai/cms/posts/post-create";
import { deletePost } from "@jini-ai/cms/posts/post-trash";
import { getAdminPostById, getPublishedPostBySlug, listAdminPages, listAdminPosts, listPublishedPosts } from "@jini-ai/cms/posts/post-read";
import { isTrashed } from "@jini-ai/core/contracts/site/soft-delete";
import { updatePost } from "@jini-ai/cms/posts/post-update";
import { PostNotFoundError, type PostRecord, type PostRepoPort } from "@jini-ai/cms/posts/post";
import { InMemoryPostRepo } from "../repo.memory.js";
import { SqlitePostRepo } from "../repo.sqlite.js";
import { makePglitePostRepo } from "./pglite-repo.fixture.js";
import { removeVia } from "./remove-post-double.js";
import { buildPostRecord } from "#src/features/post/__tests__/post-record.fixture";

/**
 * @file Certification of the soft delete: the `deletePost` domain function, the trash-awareness it
 * adds to every read, and `PostRepoPort.softDelete` on BOTH adapters (the rule-of-two contract
 * discipline `repo.memory.ts`/`repo.sqlite.ts` already follow elsewhere).
 *
 * ADDITIVE ONLY. `post.test.ts` and `post.transition-events.test.ts` are untouched by this feature
 * and must keep passing byte-for-byte: every row they build carries no `deletedAt`, and `isTrashed`
 * reads an absent marker as "live", so every pre-existing assertion holds unchanged.
 */

const noopOutbox: OutboxPort = {
  enqueue: async () => {},
  claimPending: async () => [],
  markDelivered: async () => {},
  markFailed: async () => {},
};

interface CapturedEvent {
  id: string;
  name: string;
  aggregateId: string;
  payload: unknown;
}

function recordingOutbox(): { outbox: OutboxPort; events: CapturedEvent[] } {
  const events: CapturedEvent[] = [];
  return {
    events,
    outbox: {
      enqueue: async (event: { id: string; name: string; aggregateId: string; payload: unknown }) => {
        events.push({ id: event.id, name: event.name, aggregateId: event.aggregateId, payload: event.payload });
      },
      claimPending: async () => [],
      markDelivered: async () => {},
      markFailed: async () => {},
    } as unknown as OutboxPort,
  };
}

const clock = { nowMs: () => Date.parse("2026-07-30T12:00:00.000Z") };
const WS = "workspace-1";

test("isTrashed treats even an empty string as a present deletion marker", () => {
  assert.equal(isTrashed({ deletedAt: "" }), true);
});

function seed(overrides: Partial<PostRecord> = {}): PostRecord {
  return buildPostRecord({
    id: "post-1",
    workspaceId: WS,
    title: "Hello World",
    slug: "hello-world",
    bodyJson: { type: "doc", content: [] },
    status: "published",
    kind: "post",
    updatedAt: "2026-04-06T00:00:00.000Z",
    version: 3,
    ...overrides,
  });
}

// ---------------------------------------------------------------------------
// 1. deletePost — the marker, the version bump, the not-found rules
// ---------------------------------------------------------------------------

test("deletePost stamps a trash marker and keeps the row (soft, not hard)", async () => {
  const article = seed({ bodyJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Keep this story" }] }] } });
  const expected = structuredClone(article);
  const repo = new InMemoryPostRepo({}, { initialRows: [article] });

  const { post } = await deletePost({ deps: { repo, clock, outbox: noopOutbox, remove: removeVia(repo) }, input: { workspaceId: WS, id: "post-1" } });

  assert.equal(post.deletedAt, "2026-07-30T12:00:00.000Z");
  assert.equal(post.version, 4, "a trash is a state change — the version must advance");
  assert.equal(post.updatedAt, "2026-07-30T12:00:00.000Z");

  // The row is STILL THERE at the port layer — this is the whole point of a soft delete, and what
  // postDeleteReverter depends on.
  const stillThere = await repo.findById({ workspaceId: WS, id: "post-1" });
  assert.ok(stillThere, "softDelete must never remove the row");
  assert.equal(stillThere.title, "Hello World", "every field survives, so a restore is lossless");
  assert.equal(stillThere.bodyJson && typeof stillThere.bodyJson, "object");
  assert.deepEqual(stillThere, {
    ...expected,
    deletedAt: "2026-07-30T12:00:00.000Z",
    updatedAt: "2026-07-30T12:00:00.000Z",
    version: 4,
  });
  assert.equal(isTrashed(stillThere), true);
});

test("deletePost rejects an unknown id", async () => {
  const repo = new InMemoryPostRepo({}, { initialRows: [seed()] });
  await assert.rejects(
    () => deletePost({ deps: { repo, clock, outbox: noopOutbox, remove: removeVia(repo) }, input: { workspaceId: WS, id: "nope" } }),
    PostNotFoundError,
  );
});

test("deletePost rejects an already-trashed row rather than bumping the version a second time", async () => {
  const repo = new InMemoryPostRepo({}, { initialRows: [seed()] });
  await deletePost({ deps: { repo, clock, outbox: noopOutbox, remove: removeVia(repo) }, input: { workspaceId: WS, id: "post-1" } });

  await assert.rejects(
    () => deletePost({ deps: { repo, clock, outbox: noopOutbox, remove: removeVia(repo) }, input: { workspaceId: WS, id: "post-1" } }),
    PostNotFoundError,
  );

  const row = await repo.findById({ workspaceId: WS, id: "post-1" });
  assert.equal(row?.version, 4, "the refused second delete must not have advanced the version again");
});

test("deletePost is workspace-scoped — another workspace's id is not found", async () => {
  const repo = new InMemoryPostRepo({}, { initialRows: [seed()] });
  await assert.rejects(
    () => deletePost({ deps: { repo, clock, outbox: noopOutbox, remove: removeVia(repo) }, input: { workspaceId: "other-ws", id: "post-1" } }),
    PostNotFoundError,
  );
});

test("deletePost is kind-blind, exactly like updatePost — the kind guard belongs to the route/tool", async () => {
  const repo = new InMemoryPostRepo({}, { initialRows: [seed({ id: "pg1", kind: "page", slug: "about" })] });
  const { post } = await deletePost({ deps: { repo, clock, outbox: noopOutbox, remove: removeVia(repo) }, input: { workspaceId: WS, id: "pg1" } });
  assert.equal(post.kind, "page");
  const stored = await repo.findById({ workspaceId: WS, id: "pg1" });
  assert.equal(stored?.deletedAt, "2026-07-30T12:00:00.000Z");
  assert.equal(stored?.slug, "about");
  assert.deepEqual((await listAdminPages({ deps: { repo }, input: { workspaceId: WS } })).posts, []);
});

// ---------------------------------------------------------------------------
// 2. Lifecycle event — reuses classifyStatusTransition rather than a new event name
// ---------------------------------------------------------------------------

test("deleting a PUBLISHED row emits entry.unpublished (SEO's sitemap-cache invalidation signal)", async () => {
  const repo = new InMemoryPostRepo({}, { initialRows: [seed({ status: "published" })] });
  const { outbox, events } = recordingOutbox();

  await deletePost({ deps: { repo, clock, outbox, remove: removeVia(repo) }, input: { workspaceId: WS, id: "post-1" } });

  assert.equal(events.length, 1);
  assert.equal(events[0].name, "entry.unpublished");
  assert.equal(events[0].aggregateId, "post-1");
  assert.equal(events[0].id, "post-1-entry.unpublished-4", "the event id must carry the POST-delete version");
  assert.deepEqual(events[0].payload, { entryId: "post-1", contentType: "post" });
});

test("deleting a DRAFT row emits nothing — it was never on the public site", async () => {
  const repo = new InMemoryPostRepo({}, { initialRows: [seed({ status: "draft" })] });
  const { outbox, events } = recordingOutbox();

  await deletePost({ deps: { repo, clock, outbox, remove: removeVia(repo) }, input: { workspaceId: WS, id: "post-1" } });

  assert.deepEqual(events, []);
});

// ---------------------------------------------------------------------------
// 3. Trash-aware reads — a trashed row is invisible everywhere
// ---------------------------------------------------------------------------

test("a trashed row disappears from listAdminPosts, listAdminPages, and listPublishedPosts", async () => {
  const repo = new InMemoryPostRepo({}, { initialRows: [
    seed({ id: "p1", slug: "p1", kind: "post", status: "published" }),
    seed({ id: "p2", slug: "p2", kind: "post", status: "published" }),
    seed({ id: "g1", slug: "g1", kind: "page", status: "published" }),
  ] });

  await deletePost({ deps: { repo, clock, outbox: noopOutbox, remove: removeVia(repo) }, input: { workspaceId: WS, id: "p1" } });
  await deletePost({ deps: { repo, clock, outbox: noopOutbox, remove: removeVia(repo) }, input: { workspaceId: WS, id: "g1" } });

  const posts = await listAdminPosts({ deps: { repo }, input: { workspaceId: WS } });
  assert.deepEqual(posts.posts.map((p) => p.id), ["p2"]);

  const pages = await listAdminPages({ deps: { repo }, input: { workspaceId: WS } });
  assert.deepEqual(pages.posts.map((p) => p.id), []);

  const published = await listPublishedPosts({ deps: { repo }, input: { workspaceId: WS } });
  assert.deepEqual(published.posts.map((p) => p.id), ["p2"]);
});

test("a trashed row 404s from getAdminPostById, indistinguishably from a missing id", async () => {
  const repo = new InMemoryPostRepo({}, { initialRows: [seed()] });
  await deletePost({ deps: { repo, clock, outbox: noopOutbox, remove: removeVia(repo) }, input: { workspaceId: WS, id: "post-1" } });

  const trashed = await getAdminPostById({ deps: { repo }, input: { workspaceId: WS, id: "post-1" } }).then(
    () => null,
    (e: Error) => e,
  );
  const missing = await getAdminPostById({ deps: { repo }, input: { workspaceId: WS, id: "never-existed" } }).then(
    () => null,
    (e: Error) => e,
  );

  assert.ok(trashed instanceof PostNotFoundError);
  assert.ok(missing instanceof PostNotFoundError);
  assert.equal(
    trashed.message.replace("post-1", "X"),
    missing.message.replace("never-existed", "X"),
    "identical shape — a trashed row must not be distinguishable from a missing one",
  );
});

test("a trashed PUBLISHED row vanishes from the public site (getPublishedPostBySlug)", async () => {
  const repo = new InMemoryPostRepo({}, { initialRows: [seed({ status: "published" })] });
  const before = await getPublishedPostBySlug({ deps: { repo }, input: { workspaceId: WS, slug: "hello-world" } });
  assert.equal(before.post.id, "post-1");

  await deletePost({ deps: { repo, clock, outbox: noopOutbox, remove: removeVia(repo) }, input: { workspaceId: WS, id: "post-1" } });

  await assert.rejects(
    () => getPublishedPostBySlug({ deps: { repo }, input: { workspaceId: WS, slug: "hello-world" } }),
    PostNotFoundError,
  );
});

test("updatePost refuses to edit a trashed row — there is no edit-through-the-trash path", async () => {
  const repo = new InMemoryPostRepo({}, { initialRows: [seed()] });
  await deletePost({ deps: { repo, clock, outbox: noopOutbox, remove: removeVia(repo) }, input: { workspaceId: WS, id: "post-1" } });

  await assert.rejects(
    () =>
      updatePost({
        deps: {reservedSegments: RESERVED_SEGMENTS, postPublicPath, isDeepStrictEqual,  repo, clock, outbox: noopOutbox },
        input: { workspaceId: WS, id: "post-1", title: "Resurrect", slug: "hello-world", bodyJson: { type: "doc", content: [] }, status: "draft" },
      }),
    PostNotFoundError,
  );
});

// ---------------------------------------------------------------------------
// 4. A trashed row's slug yields to a new write — moved aside first, so the unique index never trips
// ---------------------------------------------------------------------------

// Owner order 2026-10-08 reversed the old "a trashed row blocks its slug" rule: the trashed holder
// is moved aside (`<slug>-trashed`) so the new write takes the slug. Full certification lives in
// `post.trashed-slug-release.test.ts`; these two keep the delete-side view of the same rule.
test("a trashed row yields its slug: creating a new post with that explicit slug moves the trashed row aside", async () => {
  const repo = new InMemoryPostRepo({}, { initialRows: [seed({ slug: "hello-world" })] });
  await deletePost({ deps: { repo, clock, outbox: noopOutbox, remove: removeVia(repo) }, input: { workspaceId: WS, id: "post-1" } });

  const { post } = await createPost({ deps: { reservedSegments: RESERVED_SEGMENTS, repo, clock }, input: { workspaceId: WS, id: "new-1", title: "Hello World", slug: "hello-world" } });
  assert.equal(post.slug, "hello-world");
  assert.equal((await repo.findById({ workspaceId: WS, id: "post-1" }))?.slug, "hello-world-trashed");
});

test("a DERIVED slug takes a trashed row's slug instead of suffixing past it", async () => {
  const repo = new InMemoryPostRepo({}, { initialRows: [seed({ slug: "hello-world" })] });
  await deletePost({ deps: { repo, clock, outbox: noopOutbox, remove: removeVia(repo) }, input: { workspaceId: WS, id: "post-1" } });

  const { post } = await createPost({ deps: { reservedSegments: RESERVED_SEGMENTS, repo, clock }, input: { workspaceId: WS, id: "new-1", title: "Hello World" } });
  assert.equal(post.slug, "hello-world");
});

// ---------------------------------------------------------------------------
// 5. PostRepoPort.softDelete — the SAME contract on both adapters (rule of two)
// ---------------------------------------------------------------------------

const ADAPTERS: Array<{ name: string; make: () => PostRepoPort }> = [
  { name: "InMemoryPostRepo", make: () => new InMemoryPostRepo({}) },
  { name: "SqlitePostRepo", make: () => new SqlitePostRepo({ store: openContentDb({ filePath: ":memory:" }), mediaAccessEvidence: createMediaAccessEvidence() }) },
  { name: "PglitePostRepo", make: () => makePglitePostRepo().repo },
];

for (const adapter of ADAPTERS) {
  test(`${adapter.name}: softDelete marks the row without removing it, and save() can clear the marker again`, async () => {
    const repo = adapter.make();
    await repo.save(seed({ status: "published" }));

    await repo.softDelete({ workspaceId: WS, id: "post-1", deletedAt: "2026-07-30T12:00:00.000Z", updatedAt: "2026-07-30T12:00:00.000Z", version: 4 });

    const trashed = await repo.findById({ workspaceId: WS, id: "post-1" });
    assert.ok(trashed, "the row must survive a softDelete");
    assert.equal(trashed.deletedAt, "2026-07-30T12:00:00.000Z");
    assert.equal(trashed.version, 4);
    assert.equal(trashed.updatedAt, "2026-07-30T12:00:00.000Z");
    assert.equal(trashed.title, "Hello World", "no field is lost");

    // Trash-blind at the port layer, by design — the domain functions do the filtering.
    assert.equal((await repo.list({ workspaceId: WS })).length, 1);
    assert.ok(await repo.findBySlug({ workspaceId: WS, slug: "hello-world" }), "a trashed row keeps reserving its slug");

    // The restore path postDeleteReverter uses: a plain save() with the marker cleared.
    await repo.save({ ...trashed, deletedAt: null, version: 5 });
    const restored = await repo.findById({ workspaceId: WS, id: "post-1" });
    assert.equal(restored?.deletedAt, null);
    assert.equal(restored?.version, 5);
  });

  test(`${adapter.name}: softDelete on an unknown id is a no-op, not a throw`, async () => {
    const repo = adapter.make();
    await repo.save(seed());
    await repo.softDelete({ workspaceId: WS, id: "does-not-exist", deletedAt: "X", updatedAt: "X", version: 99 });

    const untouched = await repo.findById({ workspaceId: WS, id: "post-1" });
    assert.equal(untouched?.version, 3, "an unrelated row must be untouched");
    assert.equal(untouched?.deletedAt ?? null, null);
  });

  test(`${adapter.name}: softDelete is workspace-scoped`, async () => {
    const repo = adapter.make();
    await repo.save(seed({ id: "shared-id", workspaceId: WS }));
    await repo.softDelete({ workspaceId: "other-ws", id: "shared-id", deletedAt: "X", updatedAt: "X", version: 99 });

    const untouched = await repo.findById({ workspaceId: WS, id: "shared-id" });
    assert.equal(untouched?.deletedAt ?? null, null, "another workspace's softDelete must not reach this row");
  });

  test(`${adapter.name}: a freshly saved row reads back as live (deletedAt null/absent), no backfill needed`, async () => {
    const repo = adapter.make();
    await repo.save(seed());
    const row = await repo.findById({ workspaceId: WS, id: "post-1" });
    assert.ok(row);
    assert.equal(isTrashed(row), false);
  });

  // -------------------------------------------------------------------------
  // 6. PostRepoPort.hardDelete — row REMOVAL, the same contract on both adapters
  // -------------------------------------------------------------------------

  test(`${adapter.name}: hardDelete removes the row, its revision ledger and its parked autosave`, async () => {
    const repo = adapter.make();
    await repo.save(seed());
    await repo.appendRevision({
      postId: "post-1",
      workspaceId: WS,
      seq: 3,
      op: "create",
      stateJson: seed(),
      actorId: "actor-1",
      delegatedByWorkspaceId: null,
      delegatedById: null,
      recordedAt: "2026-04-06T00:00:00.000Z",
    });
    await repo.writeAutosave({
      workspaceId: WS,
      id: "post-1",
      snapshot: {
        bodyFormat: "doc",
        title: "Hello World",
        slug: "hello-world",
        baseVersion: 3,
        savedAt: "2026-04-06T00:00:00.000Z",
        bodyJson: { type: "doc", content: [] },
        savedByPrincipalId: "principal-1",
      },
    });

    await repo.hardDelete({ workspaceId: WS, id: "post-1" });

    assert.equal(await repo.findById({ workspaceId: WS, id: "post-1" }), null, "the row itself must be gone");
    assert.deepEqual(await repo.list({ workspaceId: WS }), [], "and gone from every listing");
    assert.equal(
      await repo.findBySlug({ workspaceId: WS, slug: "hello-world" }),
      null,
      "unlike softDelete, a hard delete releases the slug — nothing is reserving it any more"
    );
    assert.deepEqual(
      await repo.listRevisions({ workspaceId: WS, postId: "post-1" }),
      [],
      "the ledger holds a full copy of every version, so retaining it would keep the content alive"
    );
    assert.equal(
      await repo.readAutosave({ workspaceId: WS, id: "post-1" }),
      null,
      "a parked draft is content too, and it must not outlive the row it belongs to"
    );
  });

  test(`${adapter.name}: hardDelete on an unknown id is a no-op, not a throw`, async () => {
    const repo = adapter.make();
    await repo.save(seed());

    await repo.hardDelete({ workspaceId: WS, id: "does-not-exist" });

    const untouched = await repo.findById({ workspaceId: WS, id: "post-1" });
    assert.equal(untouched?.version, 3, "an unrelated row must be untouched");
  });

  test(`${adapter.name}: hardDelete is workspace-scoped`, async () => {
    const repo = adapter.make();
    await repo.save(seed({ id: "shared-id", workspaceId: WS }));

    await repo.hardDelete({ workspaceId: "other-ws", id: "shared-id" });

    assert.ok(
      await repo.findById({ workspaceId: WS, id: "shared-id" }),
      "another workspace's hardDelete must not reach this row"
    );
  });
}

for (const adapter of ADAPTERS) {
  for (const bodyFormat of ["doc", "html"] as const) {
    test(`${adapter.name}: soft delete preserves every content field of a ${bodyFormat} row`, async () => {
      const repo = adapter.make();
      await repo.save(seed({ kind: bodyFormat === "html" ? "page" : "post", bodyFormat, bodyHtml: bodyFormat === "html" ? "<section><h1>Keep this HTML</h1></section>" : null, bodyJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Keep this text" }] }] }, ext: { plugin: { value: "keep" } } }));
      const before = await repo.findById({ workspaceId: WS, id: "post-1" });
      assert.ok(before);
      await deletePost({ deps: { repo, clock, outbox: noopOutbox, remove: removeVia(repo) }, input: { workspaceId: WS, id: "post-1" } });
      const after = await repo.findById({ workspaceId: WS, id: "post-1" });
      assert.deepEqual(after, { ...before, deletedAt: "2026-07-30T12:00:00.000Z", updatedAt: "2026-07-30T12:00:00.000Z", version: 4 });
    });
  }
}
