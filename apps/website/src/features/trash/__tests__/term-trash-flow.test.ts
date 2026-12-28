import { isDeepStrictEqual } from "node:util";
import { postPublicPath } from "#src/platform/routing/index";
import { RESERVED_SEGMENTS } from "@jini-ai/cms/routing/site/reserved-paths";
import { readLiveSnapshot } from "@jini-ai/cms/trash/sql";
import { createMediaAccessEvidence } from "@jini-ai/cms/media/site/access-evidence";
import { SqlTaxonomyRepo, SqlTermRepo, SqlEntryTermRepo, SqlTaxonomyRevisionRepo } from "@jini-ai/cms/taxonomy/sql";
import { TAXONOMY_TABLES } from "#src/platform/db/content-tables";
import { contentKernel, schemaErasedKernel } from "#src/platform/db/content-kernel";
import assert from "node:assert/strict";
import test from "node:test";

import type { OutboxPort } from "@jini-ai/core/contracts/events";
import { openContentDb, type ContentDb } from "#src/platform/db/sqlite/content-db";
import * as schema from "#src/platform/db/schema.sqlite";
import {
  createTaxonomyPurgeFollowUp,
  createTermPurgeFollowUp,
  type TaxonomyEventOutboxPort,
} from "@jini-ai/cms/taxonomy";
import { SqlitePostRepo } from "#src/features/post/repo.sqlite";
import { updatePost } from "@jini-ai/cms/posts/post-update";
import { type PostRecord } from "@jini-ai/cms/posts/post";


import { withFollowUps, type TrashRegistry } from "@jini-ai/cms/trash";
import { moveToTrash } from "@jini-ai/cms/trash/site/move-to-trash";
import { type MoveToTrashOutcome } from "@jini-ai/core/contracts/site/cms-trash";
import { buildTrashRegistry } from "../registry.js";
import { createTableTrashAdapter } from "@jini-ai/cms/trash/sql";
import { TRASH_TABLES } from "#src/features/trash/repo.sqlite";
import { createContentDbTransactionRunner, SqliteTrashRepo } from "../repo.sqlite.js";
import { createTrashService } from "@jini-ai/cms/trash";
import type { TrashAdapter, TrashEntityType, TrashPort } from "@jini-ai/cms/trash";
import { createFakeClock } from "#src/__tests__/support/fake-clock";
import { TRASH_RETENTION_DAYS } from "#src/server/runtime/composition/trash-retention";

/**
 * @file A tag/category (`term`) and its owning taxonomy moved to the Trash through the generic path
 * (`moveToTrash`) — plan §2 T6, owner decision 5. Real SQLite, real taxonomy repos, the real
 * `updatePost` save path: nothing here is a double of the thing under test. Modeled directly on
 * `form-trash-flow.test.ts` — does not depend on the composition lock (`deps.ts`/`app.ts`) at all;
 * this harness wires the same purge follow-ups (`Jini packages/cms/src/taxonomy/taxonomy-trash-follow-ups.ts`) `deps.ts` wires,
 * built here so the test proves the WIRING end to end, not just the hooks' own already-certified
 * pure-fake unit tests (Jini's `taxonomy-trash-follow-ups.test.ts`).
 */

const WS = "workspace-1";
const AT = "2026-09-21T12:00:00.000Z";
const ACTOR = { principalId: "admin-1", pluginId: null };

interface Harness {
  db: ContentDb;
  registry: TrashRegistry;
  trash: TrashPort;
  taxonomies: SqlTaxonomyRepo;
  terms: SqlTermRepo;
  entryTerms: SqlEntryTermRepo;
  posts: SqlitePostRepo;
  outbox: TaxonomyEventOutboxPort & { events: Record<string, unknown>[] };
}

function recordingOutbox(): TaxonomyEventOutboxPort & { events: Record<string, unknown>[] } {
  const events: Record<string, unknown>[] = [];
  return { events, enqueue: async ({ event }) => void events.push(event) };
}

function harness(): Harness {
  const db = openContentDb({ filePath: ":memory:" });
  db.$client
    .prepare(`INSERT OR IGNORE INTO workspaces (id, name, slug, created_at) VALUES (?, ?, ?, ?)`)
    .run(WS, WS, WS, "2026-01-01T00:00:00.000Z");

  const registry = buildTrashRegistry();
  const trashDb = contentKernel({ store: db });

  const taxonomyRepo = new SqlTaxonomyRepo({ kernel: schemaErasedKernel({ store: db }), tables: TAXONOMY_TABLES, workspaceId: WS }, {});
  const termRepo = new SqlTermRepo({ kernel: schemaErasedKernel({ store: db }), tables: TAXONOMY_TABLES, workspaceId: WS }, {});
  const entryTermRepo = new SqlEntryTermRepo({ kernel: schemaErasedKernel({ store: db }), tables: TAXONOMY_TABLES, workspaceId: WS }, {});
  const revisions = new SqlTaxonomyRevisionRepo({ kernel: schemaErasedKernel({ store: db }), tables: TAXONOMY_TABLES, workspaceId: WS }, {});
  const outbox = recordingOutbox();
  const trashRepo = new SqliteTrashRepo({ store: db.$client });
  const clock = { nowMs: () => Date.parse(AT), nowIso: () => AT };

  // Same wiring `deps.ts` performs for `term`/`taxonomy` (T6 item 5): the generic table adapter is
  // wrapped with the purge-only follow-ups so a purge also writes the `taxonomy_revisions` row and
  // the outbox event `deleteTerm`/`deleteTaxonomy` used to write alongside their own hard delete.
  const adapters = new Map<string, TrashAdapter>(
    [...registry.values()].map((entry) => {
      const base = createTableTrashAdapter({ entry, kernel: trashDb, tables: TRASH_TABLES });
      if (entry.entityType === "term") {
        return [
          entry.entityType,
          withFollowUps({
            adapter: base
          }, createTermPurgeFollowUp({
            termRepo,
            trash: trashRepo,
            revisions,
            outbox,
            clock
          })),
        ];
      }
      if (entry.entityType === "taxonomy") {
        return [
          entry.entityType,
          withFollowUps({
            adapter: base
          }, createTaxonomyPurgeFollowUp({
            termRepo,
            trash: trashRepo,
            revisions,
            outbox,
            clock
          })),
        ];
      }
      return [entry.entityType, base];
    })
  );

  let seq = 0;
  const trash = createTrashService({
    repo: trashRepo,
    adapters,
    idGen: { newId: () => `trash-${(seq += 1)}` },
    transaction: ({ work }) => (createContentDbTransactionRunner({ store: db.$client }))(work),
    entityPolicy: ({ entityType }) => (adapters).has(entityType)
  }, { retentionDays: TRASH_RETENTION_DAYS, onError: ({ error }) => console.error("[trash] onChanged hook failed; the trash/restore/purge it followed already committed", error) });

  return {
    db,
    registry,
    trash,
    taxonomies: taxonomyRepo,
    terms: termRepo,
    entryTerms: entryTermRepo,
    posts: new SqlitePostRepo({ store: db, mediaAccessEvidence: createMediaAccessEvidence() }),
    outbox,
  };
}

async function seedTaxonomy(h: Harness, id: string, name: string, hierarchical = false): Promise<void> {
  await h.taxonomies.insert({ id, name, hierarchical, status: "active", updatedAt: AT, version: 1 });
}

async function seedTerm(h: Harness, id: string, taxonomyId: string, name: string, parentId: string | null = null): Promise<void> {
  await h.terms.insert({ id, taxonomyId, parentId, name, status: "active", updatedAt: AT, version: 1 });
}

async function assignTerm(h: Harness, termId: string, contentId: string): Promise<void> {
  await h.entryTerms.upsert({ contentType: "post", contentId, termId, addedAt: AT });
}

/** A minimal but real `posts` row, saved through the real `SqlitePostRepo` — the exact set of
 *  columns `posts.ts:1195` NOT NULLs, confirmed against `post.revisions.test.ts`'s own SqlitePostRepo
 *  seed shape rather than assumed. */
async function seedPost(h: Harness, id: string): Promise<void> {
  const record: PostRecord = {
    id,
    workspaceId: WS,
    title: `Post ${id}`,
    slug: `slug-${id}`,
    bodyJson: { type: "doc", content: [] },
    bodyFormat: "doc",
    bodyHtml: null,
    status: "draft",
    kind: "post",
    updatedAt: AT,
    version: 1,
  };
  await h.posts.save(record);
}

function entryTermCount(h: Harness, termId: string, contentId: string): number {
  return (
    h.db.$client
      .prepare(`SELECT COUNT(*) AS n FROM entry_terms WHERE term_id = ? AND content_id = ?`)
      .get(termId, contentId) as { n: number }
  ).n;
}

function termRowCount(h: Harness, termId: string): number {
  return (h.db.$client.prepare(`SELECT COUNT(*) AS n FROM terms WHERE id = ?`).get(termId) as { n: number }).n;
}

function taxonomyRevisionCount(h: Harness, taxonomyId: string): number {
  return (
    h.db.$client
      .prepare(`SELECT COUNT(*) AS n FROM taxonomy_revisions WHERE taxonomy_id = ?`)
      .get(taxonomyId) as { n: number }
  ).n;
}

const noopOutbox: OutboxPort = {
  enqueue: async () => {},
  claimPending: async () => [],
  markDelivered: async () => {},
  markFailed: async () => {},
};

async function trashItem(h: Harness, entityType: TrashEntityType, entityId: string): Promise<MoveToTrashOutcome> {
  return moveToTrash({ workspaceId: WS, entityType, entityId, actor: ACTOR }, { registry: h.registry, trash: h.trash, authorize: async () => ({ allowed: true, reason: "matched" }), clock: createFakeClock({ startIso: AT }), readLiveSnapshot: input => readLiveSnapshot(input, { kernel: contentKernel({ store: h.db }), registry: h.registry }) });
}

async function trashItemId(h: Harness, entityId: string): Promise<string> {
  const page = await h.trash.list({ workspaceId: WS, now: AT, limit: 50 });
  const item = page.items.find((row) => row.entityId === entityId);
  assert.ok(item, `a Trash row for '${entityId}' must exist`);
  return item.id;
}

test("a trashed tag disappears from the taxonomy's term list and from a post's assigned-term read, but the assignment survives saving the post (decision 5's key regression)", async () => {
  const h = harness();
  await seedTaxonomy(h, "tax-1", "Tags");
  await seedTerm(h, "red", "tax-1", "Red");
  await seedTerm(h, "blue", "tax-1", "Blue");
  await seedPost(h, "post-1");
  await assignTerm(h, "red", "post-1");
  await assignTerm(h, "blue", "post-1");

  const outcome = await trashItem(h, "term", "red");
  assert.deepEqual(outcome, { ok: true, version: 2 });

  assert.deepEqual(
    (await h.terms.listByTaxonomy({ taxonomyId: "tax-1" })).map((t) => t.id),
    ["blue"],
    "a trashed term drops out of its taxonomy's own list"
  );
  assert.deepEqual(
    (await h.entryTerms.listForContent({ contentType: "post", contentId: "post-1" })).map((t) => t.termId),
    ["blue"],
    "the render-facing read hides the trashed term too"
  );
  assert.equal(entryTermCount(h, "red", "post-1"), 1, "the entry_terms row itself is untouched by trashing");

  // The regression this test exists to catch: `updatePost` must never touch `entry_terms`, so saving
  // the post while one of its terms is trashed must not drop that assignment.
  await updatePost({
    deps: {reservedSegments: RESERVED_SEGMENTS, postPublicPath, isDeepStrictEqual,  repo: h.posts, clock: createFakeClock({ startIso: "2026-09-21T13:00:00.000Z" }), outbox: noopOutbox },
    input: { workspaceId: WS, id: "post-1", title: "Post 1 (edited)", slug: "slug-post-1", bodyJson: { type: "doc", content: [] }, status: "draft" },
  });
  assert.equal(entryTermCount(h, "red", "post-1"), 1, "saving the post must not drop the trashed term's assignment");

  const restored = await h.trash.restore({ workspaceId: WS, entityType: "term", entityId: "red", at: AT });
  assert.equal(restored, "restored");
  assert.deepEqual(
    (await h.entryTerms.listForContent({ contentType: "post", contentId: "post-1" })).map((t) => t.termId).sort(),
    ["blue", "red"],
    "restore brings the term back onto the post's read"
  );
});

test("trashing a taxonomy hides every one of its member terms (hiddenWithParent), and restoring the taxonomy brings them all back", async () => {
  const h = harness();
  await seedTaxonomy(h, "tax-2", "Colors");
  await seedTerm(h, "cyan", "tax-2", "Cyan");
  await seedPost(h, "post-2");
  await assignTerm(h, "cyan", "post-2");

  const outcome = await trashItem(h, "taxonomy", "tax-2");
  assert.deepEqual(outcome, { ok: true, version: 2 });

  assert.deepEqual(await h.terms.listByTaxonomy({ taxonomyId: "tax-2" }), [], "member terms read as hidden with no second write on them");
  assert.deepEqual(await h.entryTerms.listForContent({ contentType: "post", contentId: "post-2" }), []);
  assert.equal(termRowCount(h, "cyan"), 1, "the member term's own row is never touched by trashing the taxonomy");

  const restored = await h.trash.restore({ workspaceId: WS, entityType: "taxonomy", entityId: "tax-2", at: AT });
  assert.equal(restored, "restored");
  assert.deepEqual(
    (await h.terms.listByTaxonomy({ taxonomyId: "tax-2" })).map((t) => t.id),
    ["cyan"]
  );
  assert.deepEqual(
    (await h.entryTerms.listForContent({ contentType: "post", contentId: "post-2" })).map((t) => t.termId),
    ["cyan"]
  );
});

test("purging a trashed term removes its entry_terms assignments and the term row itself", async () => {
  const h = harness();
  await seedTaxonomy(h, "tax-3", "Tags");
  await seedTerm(h, "green", "tax-3", "Green");
  await seedPost(h, "post-3");
  await assignTerm(h, "green", "post-3");
  await trashItem(h, "term", "green");

  const purged = await h.trash.purgeSelected({
    workspaceId: WS,
    ids: [await trashItemId(h, "green")],
    actor: ACTOR,
    authorizeItem: async () => true,
  });
  assert.equal(purged.purged, 1);
  assert.equal(entryTermCount(h, "green", "post-3"), 0, "the entry_terms row must be gone");
  assert.equal(termRowCount(h, "green"), 0, "the term row itself must be gone");
});

test("a term with children is refused as TERM_HAS_CHILDREN with the child count, and is not trashed", async () => {
  const h = harness();
  await seedTaxonomy(h, "tax-4", "Categories", true);
  await seedTerm(h, "parent", "tax-4", "Parent");
  await seedTerm(h, "child-1", "tax-4", "Child 1", "parent");
  await seedTerm(h, "child-2", "tax-4", "Child 2", "parent");

  const outcome = await trashItem(h, "term", "parent");
  assert.deepEqual(outcome, { ok: false, reason: "blocked", code: "TERM_HAS_CHILDREN", count: 2 });
  assert.equal(termRowCount(h, "parent"), 1, "a blocked trash attempt must leave the term row untouched");
  assert.deepEqual(
    (await h.terms.listByTaxonomy({ taxonomyId: "tax-4" })).map((t) => t.id).sort(),
    ["child-1", "child-2", "parent"],
    "the term must still read as live"
  );
});

test("purging a trashed term writes exactly one taxonomy_revisions row and one taxonomy.term_deleted event", async () => {
  const h = harness();
  await seedTaxonomy(h, "tax-5", "Tags");
  await seedTerm(h, "t1", "tax-5", "Red");
  await trashItem(h, "term", "t1");

  const purged = await h.trash.purgeSelected({
    workspaceId: WS,
    ids: [await trashItemId(h, "t1")],
    actor: ACTOR,
    authorizeItem: async () => true,
  });
  assert.equal(purged.purged, 1);
  assert.equal(taxonomyRevisionCount(h, "tax-5"), 1);
  assert.deepEqual(await new SqlTaxonomyRevisionRepo({ kernel: schemaErasedKernel({ store: h.db }), tables: TAXONOMY_TABLES, workspaceId: WS }, {}).listForTests({ taxonomyId: "tax-5" }), [
    { taxonomyId: "tax-5", op: "delete", previousState: { termId: "t1", name: "Red" }, actorId: ACTOR.principalId, recordedAt: AT },
  ]);
  assert.equal(h.outbox.events.length, 1);
  assert.deepEqual(h.outbox.events[0], {
    name: "taxonomy.term_deleted",
    termId: "t1",
    taxonomyId: "tax-5",
    actorId: ACTOR.principalId,
    occurredAt: AT,
  });
});

test("purging a trashed taxonomy writes exactly one taxonomy_revisions row and one taxonomy.deleted event naming its member term ids", async () => {
  const h = harness();
  await seedTaxonomy(h, "tax-6", "Colors");
  await seedTerm(h, "c1", "tax-6", "Cyan");
  await trashItem(h, "taxonomy", "tax-6");

  const purged = await h.trash.purgeSelected({
    workspaceId: WS,
    ids: [await trashItemId(h, "tax-6")],
    actor: ACTOR,
    authorizeItem: async () => true,
  });
  assert.equal(purged.purged, 1);
  assert.equal(taxonomyRevisionCount(h, "tax-6"), 1);
  assert.deepEqual(await new SqlTaxonomyRevisionRepo({ kernel: schemaErasedKernel({ store: h.db }), tables: TAXONOMY_TABLES, workspaceId: WS }, {}).listForTests({ taxonomyId: "tax-6" }), [
    { taxonomyId: "tax-6", op: "delete", previousState: { deletedTermIds: ["c1"] }, actorId: ACTOR.principalId, recordedAt: AT },
  ]);
  assert.equal(h.outbox.events.length, 1);
  assert.deepEqual(h.outbox.events[0], {
    name: "taxonomy.deleted",
    taxonomyId: "tax-6",
    deletedTermIds: ["c1"],
    actorId: ACTOR.principalId,
    occurredAt: AT,
  });
});
