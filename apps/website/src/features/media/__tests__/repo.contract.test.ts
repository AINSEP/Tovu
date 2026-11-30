import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { sql } from "kysely";

import { eachDialect } from "#src/platform/db/kernel/__tests__/dialect-matrix";
import {
  SqlAssetBlobRepo,
  SqlAssetRenditionRepo,
  SqlMediaRepo,
  SqlTransformDefinitionRepo,
} from "#src/platform/db/repos/media-repo";
import { openContentDb } from "#src/platform/db/sqlite/content-db";
import {
  SqliteAssetBlobRepo,
  SqliteAssetRenditionRepo,
  SqliteMediaRepo,
  SqliteTransformDefinitionRepo,
} from "#src/platform/db/sqlite/media-repo.sqlite";
import {
  InMemoryVersionedMediaRepo,
  InMemoryAssetBlobRepo,
  InMemoryAssetRenditionRepo,
  InMemoryMediaRepo,
  InMemoryTransformDefinitionRepo,
  MediaConflictError,
} from "@jini-ai/cms/media";
import type { VersionedMediaRepoPort, AssetBlobRepoPort, AssetRenditionRepoPort, TransformDefinitionRepoPort, AssetBlobRecord, AssetRenditionRecord, MediaRecord, TransformDefinitionRecord } from "@jini-ai/cms/media";
import type { MediaRepoPort } from "@jini-ai/core/contracts/site/cms-media";

/**
 * @file ADR-046 Phase 1 — shared contract-test suite for the four route-consumed media repo
 * ports, run against BOTH `repo.memory.ts` and the one Kysely body `db/repos/media-repo.ts` on
 * every dialect (SQLite + PGlite; rule-of-two, ADR-006). Same pattern as every other rule-of-two
 * contract suite in this codebase. The restart test at the end stays SQLite-only (a real file).
 */

const WORKSPACE_ID = "workspace-1";

function makeMedia(overrides: Partial<MediaRecord> = {}): MediaRecord {
  return {
    kind: "media",
    originalFilename: null,
    id: "media-1",
    workspaceId: WORKSPACE_ID,
    title: "A photo",
    slug: "a-photo",
    alt: "alt text",
    caption: "a caption",
    credit: "a credit",
    source: { sha256: "a".repeat(64) },
    status: "active",
    createdAt: "2026-07-16T00:00:00.000Z",
    updatedAt: "2026-07-16T00:00:00.000Z",
    version: 1,
    // Quick-and-dirty public-render sizing fields (owner-directed skip-the-ADR fix) — `null` by
    // default (no override set), matching `uploadMedia`'s own default.
    width: null,
    height: null,
    cssClass: null,
    htmlAttributes: null,
    // G7-9 video captions reference; the SQL repos read an unset one back as `null`.
    captions: null,
    ...overrides,
  };
}

function runMediaSuite(label: string, makeRepo: () => MediaRepoPort) {
  test(`[${label}] save() then findById() round-trips`, async () => {
    const repo = makeRepo();
    await repo.save(makeMedia());
    const found = await repo.findById({ workspaceId: WORKSPACE_ID, id: "media-1" });
    assert.deepEqual(found, makeMedia());
    assert.equal(await repo.findById({ workspaceId: "workspace-2", id: "media-1" }), null);
  });

  test(`[${label}] save() preserves populated nullable metadata and can clear it`, async () => {
    const repo = makeRepo();
    const record = makeMedia({ width: 1280, height: 720, cssClass: "video-cover", htmlAttributes: 'poster="/m/poster/original" controls' });
    await repo.save(record);
    assert.deepEqual(await repo.findById({ workspaceId: WORKSPACE_ID, id: record.id }), record);
    await repo.save(makeMedia({ version: 2 }));
    assert.deepEqual(await repo.findById({ workspaceId: WORKSPACE_ID, id: record.id }), makeMedia({ version: 2 }));
  });

  test(`[${label}] save() upserts (an update replaces the prior state)`, async () => {
    const repo = makeRepo();
    await repo.save(makeMedia());
    await repo.save(makeMedia({ title: "Updated title", version: 2 }));
    const found = await repo.findById({ workspaceId: WORKSPACE_ID, id: "media-1" });
    assert.equal(found?.title, "Updated title");
    assert.equal(found?.version, 2);
  });

  test(`[${label}] list() scopes strictly by workspace`, async () => {
    const repo = makeRepo();
    await repo.save(makeMedia({ id: "m-1", workspaceId: "workspace-1" }));
    await repo.save(makeMedia({ id: "m-2", workspaceId: "workspace-2" }));
    const list = await repo.list({ workspaceId: "workspace-1" });
    assert.deepEqual(list.map((r) => r.id), ["m-1"]);
  });

  test(`[${label}] remove() deletes the row`, async () => {
    const repo = makeRepo();
    await repo.save(makeMedia());
    await repo.remove({ workspaceId: "workspace-2", id: "media-1" });
    assert.deepEqual(await repo.findById({ workspaceId: WORKSPACE_ID, id: "media-1" }), makeMedia());
    await repo.remove({ workspaceId: WORKSPACE_ID, id: "media-1" });
    assert.equal(await repo.findById({ workspaceId: WORKSPACE_ID, id: "media-1" }), null);
  });

  test(`[${label}] findBySlug() round-trips and is scoped by workspace (2026-09-07)`, async () => {
    const repo = makeRepo();
    await repo.save(makeMedia());
    await repo.save(makeMedia({ id: "m-other-ws", workspaceId: "workspace-2", slug: "a-photo" }));

    const found = await repo.findBySlug({ workspaceId: WORKSPACE_ID, slug: "a-photo" });
    assert.equal(found?.id, "media-1");

    const miss = await repo.findBySlug({ workspaceId: WORKSPACE_ID, slug: "no-such-slug" });
    assert.equal(miss, null);

    // Same slug text in a DIFFERENT workspace must never resolve across the boundary — uniqueness
    // (and lookup) is (workspaceId, slug), never slug alone.
    const wrongWorkspace = await repo.findBySlug({ workspaceId: "workspace-3", slug: "a-photo" });
    assert.equal(wrongWorkspace, null);
  });
}

runMediaSuite("memory", () => new InMemoryMediaRepo({}));
const mediaDialects = eachDialect({ tables: ["media", "media_slug_history"], make: (kernel) => new SqlMediaRepo(kernel) });
for (const each of mediaDialects) runMediaSuite(each.name, each.make);
// `InMemoryVersionedMediaRepo` implements the plain `MediaRepoPort` surface identically to Jini's
// `InMemoryMediaRepo` (same `findById`/`findBySlug`/`list`/`save`/`remove` shape, see that class's
// own doc) — running it through the SAME order-agnostic suite proves that parity directly, rather
// than by inspection.
runMediaSuite("memory-versioned", () => new InMemoryVersionedMediaRepo({}));

/**
 * ADR-046 / sol-review 2026-09-20 finding 1 — the `VersionedMediaRepoPort` compare-and-set surface
 * (`saveIfVersion`, `insertIfAbsent`) both adapters gained so `importMediaEntity` can make the
 * publish-apply write atomic (see `versioned-media-repo.ts`'s file doc). Run against both adapters
 * that implement the port; `InMemoryMediaRepo` (Jini) has no CAS methods and is out of scope here.
 *
 * Every assertion below checks the FULL row state after the call, not just the returned
 * `{applied}` flag — a `saveIfVersion`/`insertIfAbsent` that silently degraded to `save()`
 * (unconditional, ignoring the version predicate or the existing-id check) would still return
 * `{applied: true}` half these tests expect, but would fail the row-state assertion: the "stale
 * version" test would find the row overwritten instead of untouched, and the "insertIfAbsent
 * refuses an existing row" test would find the original row's fields replaced instead of intact.
 */
function runVersionedMediaSuite(label: string, makeRepo: () => VersionedMediaRepoPort) {
  test(`[${label}] saveIfVersion() applies the write when the row is at the expected version`, async () => {
    const repo = makeRepo();
    await repo.save(makeMedia({ version: 3 }));

    const result = await repo.saveIfVersion({ record: makeMedia({ title: "Updated", version: 4 }), ifVersion: 3 });

    assert.deepEqual(result, { applied: true });
    const found = await repo.findById({ workspaceId: WORKSPACE_ID, id: "media-1" });
    assert.equal(found?.title, "Updated");
    assert.equal(found?.version, 4);
  });

  test(`[${label}] insertIfAbsent() and saveIfVersion() preserve authored nullable metadata`, async () => {
    const repo = makeRepo();
    const original = makeMedia({ width: 640, height: 360, cssClass: "original", htmlAttributes: 'poster="/m/first/original"' });
    assert.deepEqual(await repo.insertIfAbsent(original), { applied: true });
    assert.deepEqual(await repo.findById({ workspaceId: WORKSPACE_ID, id: original.id }), original);
    const updated = { ...original, width: 1280, height: 720, cssClass: "updated", htmlAttributes: 'poster="/m/second/original" controls', version: 2 };
    assert.deepEqual(await repo.saveIfVersion({ record: updated, ifVersion: 1 }), { applied: true });
    assert.deepEqual(await repo.findById({ workspaceId: WORKSPACE_ID, id: original.id }), updated);
  });

  test(`[${label}] saveIfVersion() refuses a stale version and leaves the row untouched`, async () => {
    const repo = makeRepo();
    await repo.save(makeMedia({ title: "Original", version: 3 }));

    const result = await repo.saveIfVersion({ record: makeMedia({ title: "Should not land", version: 3 }), ifVersion: 2 });

    assert.deepEqual(result, { applied: false });
    const found = await repo.findById({ workspaceId: WORKSPACE_ID, id: "media-1" });
    // An unconditional write (`save()`'s upsert behavior) would leave "Should not land"/version 3
    // here instead — this is the assertion that catches a CAS predicate silently dropped.
    assert.equal(found?.title, "Original");
    assert.equal(found?.version, 3);
  });

  test(`[${label}] saveIfVersion() refuses a missing row and inserts nothing`, async () => {
    const repo = makeRepo();

    const result = await repo.saveIfVersion({ record: makeMedia({ version: 1 }), ifVersion: 0 });

    assert.deepEqual(result, { applied: false });
    assert.equal(await repo.findById({ workspaceId: WORKSPACE_ID, id: "media-1" }), null);
  });

  test(`[${label}] saveIfVersion() refuses a row that exists only in a DIFFERENT workspace`, async () => {
    const repo = makeRepo();
    await repo.save(makeMedia({ workspaceId: "workspace-2", version: 3 }));

    const result = await repo.saveIfVersion({
      record: makeMedia({ workspaceId: "workspace-1", title: "Should not land", version: 4 }),
      ifVersion: 3,
    });

    assert.deepEqual(result, { applied: false });
    assert.equal(await repo.findById({ workspaceId: "workspace-1", id: "media-1" }), null);
    const otherWorkspaceRow = await repo.findById({ workspaceId: "workspace-2", id: "media-1" });
    assert.equal(otherWorkspaceRow?.title, "A photo");
    assert.equal(otherWorkspaceRow?.version, 3);
  });

  test(`[${label}] insertIfAbsent() inserts once, then refuses and leaves the original row intact`, async () => {
    const repo = makeRepo();

    const first = await repo.insertIfAbsent(makeMedia({ title: "Original" }));
    assert.deepEqual(first, { applied: true });

    const second = await repo.insertIfAbsent(makeMedia({ title: "Should not land" }));

    assert.deepEqual(second, { applied: false });
    const found = await repo.findById({ workspaceId: WORKSPACE_ID, id: "media-1" });
    // Same reasoning as the stale-version test above: an unconditional write here would leave
    // "Should not land" instead of the original title.
    assert.equal(found?.title, "Original");
  });
}

runVersionedMediaSuite("memory-versioned", () => new InMemoryVersionedMediaRepo({}));
for (const each of mediaDialects) runVersionedMediaSuite(each.name, each.make);

/**
 * Rename safety (readable-slugs plan, S2a, 2026-09-23) — `media_slug_history`. Run against both
 * `VersionedMediaRepoPort` adapters (the plain `MediaRepoPort` in-memory double from `@jini-ai/cms`
 * has no history at all, same scoping reason `runVersionedMediaSuite` above gives).
 */
function runSlugHistorySuite(label: string, makeRepo: () => VersionedMediaRepoPort) {
  test(`[${label}] a slug rename retires the old slug — findBySlug(old) still resolves the same asset`, async () => {
    const repo = makeRepo();
    await repo.save(makeMedia({ slug: "old-slug" }));
    await repo.save(makeMedia({ slug: "new-slug", version: 2, updatedAt: "2026-09-23T00:00:00.000Z" }));

    const byOld = await repo.findBySlug({ workspaceId: WORKSPACE_ID, slug: "old-slug" });
    assert.equal(byOld?.id, "media-1");
    const byNew = await repo.findBySlug({ workspaceId: WORKSPACE_ID, slug: "new-slug" });
    assert.equal(byNew?.id, "media-1");
  });

  test(`[${label}] a DIFFERENT asset cannot claim a slug still listed as retired`, async () => {
    const repo = makeRepo();
    await repo.save(makeMedia({ id: "media-1", slug: "old-slug" }));
    await repo.save(makeMedia({ id: "media-1", slug: "new-slug", version: 2 }));

    await assert.rejects(
      () => repo.save(makeMedia({ id: "media-2", slug: "old-slug" })),
      (err: unknown) => {
        assert.ok(err instanceof MediaConflictError, `expected MediaConflictError, got ${err}`);
        return true;
      }
    );
    assert.equal(await repo.findById({ workspaceId: WORKSPACE_ID, id: "media-2" }), null);
  });

  test(`[${label}] an asset may reclaim its own retired slug, which removes it from history`, async () => {
    const repo = makeRepo();
    await repo.save(makeMedia({ slug: "old-slug" }));
    await repo.save(makeMedia({ slug: "new-slug", version: 2 }));
    await repo.save(makeMedia({ slug: "old-slug", version: 3 }));

    const found = await repo.findById({ workspaceId: WORKSPACE_ID, id: "media-1" });
    assert.equal(found?.slug, "old-slug");
    assert.deepEqual(await repo.listRetiredSlugs({ workspaceId: WORKSPACE_ID, mediaId: "media-1" }), ["new-slug"]);
  });

  test(`[${label}] remove() drops that asset's retired-slug history too`, async () => {
    const repo = makeRepo();
    await repo.save(makeMedia({ slug: "old-slug" }));
    await repo.save(makeMedia({ slug: "new-slug", version: 2 }));

    await repo.remove({ workspaceId: WORKSPACE_ID, id: "media-1" });

    assert.deepEqual(await repo.listRetiredSlugs({ workspaceId: WORKSPACE_ID, mediaId: "media-1" }), []);
  });

  test(`[${label}] listRetiredSlugs lists every slug this asset has ever retired`, async () => {
    const repo = makeRepo();
    await repo.save(makeMedia({ slug: "a" }));
    await repo.save(makeMedia({ slug: "b", version: 2 }));
    await repo.save(makeMedia({ slug: "c", version: 3 }));

    const retired = await repo.listRetiredSlugs({ workspaceId: WORKSPACE_ID, mediaId: "media-1" });
    assert.deepEqual([...retired].sort(), ["a", "b"]);
  });

  // The two compare-and-set writers (the publish/import path) keep the same history rules as save().
  test(`[${label}] saveIfVersion renames retire the old slug too`, async () => {
    const repo = makeRepo();
    await repo.insertIfAbsent(makeMedia({ slug: "old-slug", version: 1 }));
    const outcome = await repo.saveIfVersion({ record: makeMedia({ slug: "new-slug", version: 2 }), ifVersion: 1 });

    assert.deepEqual(outcome, { applied: true });
    assert.equal((await repo.findBySlug({ workspaceId: WORKSPACE_ID, slug: "old-slug" }))?.id, "media-1");
    assert.deepEqual(await repo.listRetiredSlugs({ workspaceId: WORKSPACE_ID, mediaId: "media-1" }), ["old-slug"]);
  });

  test(`[${label}] saveIfVersion lets an asset reclaim its own retired slug, removing it from history`, async () => {
    const repo = makeRepo();
    await repo.insertIfAbsent(makeMedia({ slug: "old-slug", version: 1 }));
    await repo.saveIfVersion({ record: makeMedia({ slug: "new-slug", version: 2 }), ifVersion: 1 });
    const outcome = await repo.saveIfVersion({ record: makeMedia({ slug: "old-slug", version: 3 }), ifVersion: 2 });

    assert.deepEqual(outcome, { applied: true });
    assert.equal((await repo.findById({ workspaceId: WORKSPACE_ID, id: "media-1" }))?.slug, "old-slug");
    assert.deepEqual(await repo.listRetiredSlugs({ workspaceId: WORKSPACE_ID, mediaId: "media-1" }), ["new-slug"]);
  });

  test(`[${label}] a stale saveIfVersion leaves slug history untouched`, async () => {
    const repo = makeRepo();
    await repo.insertIfAbsent(makeMedia({ slug: "old-slug", version: 1 }));
    const outcome = await repo.saveIfVersion({ record: makeMedia({ slug: "new-slug", version: 2 }), ifVersion: 7 });

    assert.deepEqual(outcome, { applied: false });
    assert.deepEqual(await repo.listRetiredSlugs({ workspaceId: WORKSPACE_ID, mediaId: "media-1" }), []);
    assert.equal(await repo.findBySlug({ workspaceId: WORKSPACE_ID, slug: "new-slug" }), null);
  });

  test(`[${label}] insertIfAbsent of a DIFFERENT asset cannot claim a retired slug`, async () => {
    const repo = makeRepo();
    await repo.save(makeMedia({ id: "media-1", slug: "old-slug" }));
    await repo.save(makeMedia({ id: "media-1", slug: "new-slug", version: 2 }));

    await assert.rejects(
      () => repo.insertIfAbsent(makeMedia({ id: "media-2", slug: "old-slug" })),
      (err: unknown) => {
        assert.ok(err instanceof MediaConflictError, `expected MediaConflictError, got ${err}`);
        assert.equal((err as Error).message, "slug 'old-slug' is already used by another media asset in this workspace");
        return true;
      }
    );
    assert.equal((await repo.findBySlug({ workspaceId: WORKSPACE_ID, slug: "old-slug" }))?.id, "media-1");
  });

  test(`[${label}] remove() frees a retired slug for a different asset, which then owns it`, async () => {
    const repo = makeRepo();
    await repo.save(makeMedia({ id: "media-1", slug: "old-slug" }));
    await repo.save(makeMedia({ id: "media-1", slug: "new-slug", version: 2 }));
    await repo.remove({ workspaceId: WORKSPACE_ID, id: "media-1" });

    await repo.save(makeMedia({ id: "media-2", slug: "old-slug" }));
    assert.equal((await repo.findBySlug({ workspaceId: WORKSPACE_ID, slug: "old-slug" }))?.id, "media-2");
  });
}

runSlugHistorySuite("memory-versioned", () => new InMemoryVersionedMediaRepo({}));
for (const each of mediaDialects) runSlugHistorySuite(each.name, each.make);

/**
 * `idx_media_workspace_slug` is the REAL enforcement (2026-09-07) — `updateMediaMetadata`'s own
 * `findBySlug` check is only a friendly-error courtesy on top of it (see `MediaRecord.slug`'s doc
 * in `@jini-ai/cms`). Only the durable `SqlMediaRepo` has a real DB constraint to violate; `InMemoryMediaRepo`
 * has no such index, so this is deliberately not part of the shared `runMediaSuite` (that suite's
 * whole point is behavior both adapters must agree on — this one is durable-adapter-specific by construction).
 */
for (const each of mediaDialects) test(`[${each.name}] save() with a slug already claimed by a DIFFERENT row in the same workspace throws MediaConflictError, translated from the raw UNIQUE constraint violation`, async () => {
  const repo = each.make();
  await repo.save(makeMedia({ id: "media-1", slug: "taken-slug" }));

  await assert.rejects(
    () => repo.save(makeMedia({ id: "media-2", slug: "taken-slug" })),
    (err: unknown) => {
      assert.ok(err instanceof MediaConflictError, `expected MediaConflictError, got ${err}`);
      assert.match((err as Error).message, /taken-slug/);
      return true;
    }
  );

  // The second row must never have landed — the failed insert must not leave a partial row behind.
  assert.equal(await repo.findById({ workspaceId: WORKSPACE_ID, id: "media-2" }), null);
});

/**
 * The conflict target on `insertIfAbsent`'s `onConflictDoNothing({ target: media.id })` must be
 * `media.id` alone — a bare `onConflictDoNothing()` would also swallow `idx_media_workspace_slug`'s
 * unique-constraint violation, silently reporting `applied: false` for a slug collision instead of
 * throwing `MediaConflictError` like every other write on this repo. `InMemoryVersionedMediaRepo`
 * has no slug index (see this file's `runMediaSuite`/`runVersionedMediaSuite` doc), so this is
 * durable-adapter-only, matching this file's established pattern for adapter-specific behavior.
 */
for (const each of mediaDialects) test(`[${each.name}] insertIfAbsent() with a slug already claimed by a DIFFERENT row throws MediaConflictError, not a swallowed applied:false`, async () => {
  const repo = each.make();
  await repo.save(makeMedia({ id: "media-1", slug: "taken-slug" }));

  await assert.rejects(
    () => repo.insertIfAbsent(makeMedia({ id: "media-2", slug: "taken-slug" })),
    (err: unknown) => {
      assert.ok(err instanceof MediaConflictError, `expected MediaConflictError, got ${err}`);
      assert.match((err as Error).message, /taken-slug/);
      return true;
    }
  );

  assert.equal(await repo.findById({ workspaceId: WORKSPACE_ID, id: "media-2" }), null);
});

for (const each of mediaDialects) test(`[${each.name}] saveIfVersion() with a slug already claimed by a DIFFERENT row throws MediaConflictError`, async () => {
  const repo = each.make();
  await repo.save(makeMedia({ id: "media-1", slug: "taken-slug" }));
  await repo.save(makeMedia({ id: "media-2", slug: "media-2-slug", version: 1 }));

  await assert.rejects(
    () => repo.saveIfVersion({ record: makeMedia({ id: "media-2", slug: "taken-slug", version: 2 }), ifVersion: 1 }),
    (err: unknown) => {
      assert.ok(err instanceof MediaConflictError, `expected MediaConflictError, got ${err}`);
      assert.match((err as Error).message, /taken-slug/);
      return true;
    }
  );

  const found = await repo.findById({ workspaceId: WORKSPACE_ID, id: "media-2" });
  assert.equal(found?.slug, "media-2-slug");
  assert.equal(found?.version, 1);
});

for (const each of mediaDialects) test(`[${each.name}] save() lets a row keep re-claiming its OWN slug on every update (not a self-conflict against its own prior row)`, async () => {
  const repo = each.make();
  await repo.save(makeMedia({ id: "media-1", slug: "stable-slug" }));
  await repo.save(makeMedia({ id: "media-1", slug: "stable-slug", version: 2, title: "Updated" }));

  const found = await repo.findById({ workspaceId: WORKSPACE_ID, id: "media-1" });
  assert.equal(found?.slug, "stable-slug");
  assert.equal(found?.version, 2);
});

/**
 * Owner-directed (2026-09-11): "have a sort by to see our most recent images" — `list()` must
 * return newest-first. Durable-adapter-only, matching this file's own established pattern for
 * adapter-specific behavior (the two slug-conflict tests above) — `InMemoryMediaRepo` is out of
 * this fix's disclosed scope (see `SqlMediaRepo.list()`'s own doc for why).
 *
 * Rows are saved in an order that DIFFERS from their `createdAt` order — "m-old" (the earliest
 * timestamp) is saved LAST — so this assertion cannot pass by accident on natural insertion/rowid
 * order; it only passes if `list()` actually sorts by `createdAt`.
 */
/** Raw-row cases the domain API cannot produce itself: imported or pre-backfill data, and a write the database skips. */
for (const each of eachDialect({ tables: ["media", "media_slug_history", "asset_blobs", "asset_renditions"], make: (kernel) => kernel })) {
  test(`[${each.name}] image description survives create CAS update and reopen`, async () => {
    const kernel = each.make();
    const repo = new SqlMediaRepo(kernel);
    const created = makeMedia({ captions: null, description: "A red barn in a snowy field." });
    assert.deepEqual(await repo.insertIfAbsent(created), { applied: true });
    assert.deepEqual(await repo.findById({ workspaceId: WORKSPACE_ID, id: created.id }), created);
    const edited = { ...created, description: "A red barn at dusk, two horses by the fence.", version: 2 };
    assert.deepEqual(await repo.saveIfVersion({ record: edited, ifVersion: 1 }), { applied: true });
    const reopened = new SqlMediaRepo(kernel);
    assert.deepEqual(await reopened.findById({ workspaceId: WORKSPACE_ID, id: created.id }), edited);
    const cleared = { ...edited, description: "", version: 3 };
    assert.deepEqual(await reopened.saveIfVersion({ record: cleared, ifVersion: 2 }), { applied: true });
    assert.equal((await new SqlMediaRepo(kernel).findById({ workspaceId: WORKSPACE_ID, id: created.id }))?.description, "", "blank is an explicit clear, not never-described");
  });

  test(`[${each.name}] replacement cannot retain the previous video's codec`, async () => {
    const kernel = each.make();
    const repo = new SqlMediaRepo(kernel);
    const blobs = new SqlAssetBlobRepo(kernel);
    const find = () => new SqlMediaRepo(kernel).findById({ workspaceId: WORKSPACE_ID, id: "media-1" });
    const created = makeMedia({ source: { sha256: "a".repeat(64), contentType: "video/quicktime", provenance: { kind: "upload", path: "clip.mov" }, videoCodec: "hevc" } });
    assert.deepEqual(await repo.insertIfAbsent(created), { applied: true });
    assert.equal((await find())?.source.videoCodec, "hevc", "the probe result survives reopen");
    await blobs.save(makeAssetBlob({ id: "blob-b", sha256: "b".repeat(64), storageKey: "blobs/b" }));
    await blobs.save(makeAssetBlob({ id: "blob-c", sha256: "c".repeat(64), storageKey: "blobs/c" }));
    const base = { workspaceId: WORKSPACE_ID, id: "media-1", originalRenditionId: "rendition-1", updatedAt: "2026-07-18T00:00:00.000Z" };
    assert.deepEqual(await repo.replaceFileIfVersion({ ...base, ifVersion: 1, sha256: "b".repeat(64), storageKey: "blobs/b",
      contentType: "video/mp4", provenance: { kind: "upload", path: "clip.mp4" } }), { applied: true });
    const unknown = await find();
    assert.equal(unknown?.source.sha256, "b".repeat(64));
    assert.equal(unknown?.source.videoCodec, undefined, "new bytes with no probe result must not keep the old HEVC hint");
    assert.deepEqual(await repo.replaceFileIfVersion({ ...base, ifVersion: 2, sha256: "c".repeat(64), storageKey: "blobs/c",
      contentType: "video/mp4", provenance: { kind: "upload", path: "other.mp4" }, videoCodec: "h264" }), { applied: true });
    assert.equal((await find())?.source.videoCodec, "h264");
    // Rollback restores the previous source verbatim, so its (absent) hint comes back with it, not the newer one.
    assert.deepEqual(await repo.replaceFileIfVersion({ ...base, ifVersion: 3, sha256: "b".repeat(64), storageKey: "blobs/b",
      restore: { version: 2, updatedAt: base.updatedAt, source: unknown!.source } }), { applied: true });
    assert.equal((await find())?.source.videoCodec, undefined, "rollback must not keep the replaced video's codec");
  });

  test(`[${each.name}] a pre-backfill row with a NULL slug reads back under its own id`, async () => {
    const kernel = each.make();
    const repo = new SqlMediaRepo(kernel);
    await repo.save(makeMedia({ id: "legacy-media", slug: "temporary" }));
    await kernel.run((db) => db.updateTable("media").set({ slug: null }).where("id", "=", "legacy-media").execute());
    assert.equal((await repo.findById({ workspaceId: WORKSPACE_ID, id: "legacy-media" }))?.slug, "legacy-media");
  });

  test(`[${each.name}] insertIfAbsent reclaims an imported retired slug left by the same asset id, dropping that history row`, async () => {
    const kernel = each.make();
    const repo = new SqlMediaRepo(kernel);
    await kernel.run((db) => db.insertInto("media_slug_history").values({ workspace_id: WORKSPACE_ID, slug: "kept-slug", media_id: "media-1", retired_at: "2026-07-01T00:00:00.000Z" }).execute());
    assert.deepEqual(await repo.insertIfAbsent(makeMedia({ slug: "kept-slug" })), { applied: true });
    assert.equal((await repo.findBySlug({ workspaceId: WORKSPACE_ID, slug: "kept-slug" }))?.id, "media-1");
    assert.deepEqual(await repo.listRetiredSlugs({ workspaceId: WORKSPACE_ID, mediaId: "media-1" }), []);
  });

  test(`[${each.name}] replaceFileIfVersion refuses a source with no active blob and leaves the asset untouched`, async () => {
    const repo = new SqlMediaRepo(each.make());
    const record = makeMedia();
    await repo.insertIfAbsent(record);
    assert.deepEqual(await repo.replaceFileIfVersion({ workspaceId: WORKSPACE_ID, id: record.id, ifVersion: 1, sha256: "b".repeat(64),
      contentType: "image/jpeg", provenance: { kind: "upload", path: "replacement.jpg" },
      storageKey: "blobs/missing", originalRenditionId: "rendition-1", updatedAt: "2026-07-18T00:00:00.000Z" }), { applied: false });
    assert.deepEqual(await repo.findById({ workspaceId: WORKSPACE_ID, id: record.id }), record);
  });

  if (each.name === "sqlite") test(`[${each.name}] saveIfVersion refuses when the database skips the version-guarded UPDATE`, async () => {
    const kernel = each.make();
    const repo = new SqlMediaRepo(kernel);
    const record = makeMedia();
    await repo.insertIfAbsent(record);
    // A real skipped UPDATE exercises the defensive result check even while the slug lock holds.
    await kernel.execute(sql`CREATE TRIGGER skip_media_update BEFORE UPDATE ON media BEGIN SELECT RAISE(IGNORE); END`);
    try {
      assert.deepEqual(await repo.saveIfVersion({ record: makeMedia({ slug: "renamed", version: 2 }), ifVersion: 1 }), { applied: false });
      assert.deepEqual(await repo.listRetiredSlugs({ workspaceId: WORKSPACE_ID, mediaId: record.id }), [], "a skipped write retires nothing");
    } finally { await kernel.execute(sql`DROP TRIGGER skip_media_update`); }
    assert.deepEqual(await repo.findById({ workspaceId: WORKSPACE_ID, id: record.id }), record);
  });
}

for (const each of mediaDialects) test(`[${each.name}] list() returns newest-first by createdAt, regardless of insertion order`, async () => {
  const repo = each.make();
  await repo.save(makeMedia({ id: "m-mid", slug: "photo-mid", createdAt: "2026-07-16T12:00:00.000Z", updatedAt: "2026-07-16T12:00:00.000Z" }));
  await repo.save(makeMedia({ id: "m-newest", slug: "photo-newest", createdAt: "2026-07-17T00:00:00.000Z", updatedAt: "2026-07-17T00:00:00.000Z" }));
  await repo.save(makeMedia({ id: "m-old", slug: "photo-old", createdAt: "2026-07-16T00:00:00.000Z", updatedAt: "2026-07-16T00:00:00.000Z" }));

  const list = await repo.list({ workspaceId: WORKSPACE_ID });
  assert.deepEqual(list.map((r) => r.id), ["m-newest", "m-mid", "m-old"]);
});

/**
 * Same-millisecond `createdAt` tie: `list()` must still return a deterministic order (the `id`
 * tiebreaker in `SqlMediaRepo.list()`'s `orderBy`) rather than depending on the database's own
 * unordered-tie behavior, which is not guaranteed to stay stable across queries.
 */
for (const each of mediaDialects) test(`[${each.name}] list() breaks a createdAt tie deterministically by id`, async () => {
  const repo = each.make();
  const tiedAt = "2026-07-16T12:00:00.000Z";
  await repo.save(makeMedia({ id: "m-a", slug: "photo-a", createdAt: tiedAt, updatedAt: tiedAt }));
  await repo.save(makeMedia({ id: "m-b", slug: "photo-b", createdAt: tiedAt, updatedAt: tiedAt }));

  const first = await repo.list({ workspaceId: WORKSPACE_ID });
  const second = await repo.list({ workspaceId: WORKSPACE_ID });
  assert.deepEqual(
    first.map((r) => r.id),
    second.map((r) => r.id)
  );
  // The tiebreaker itself is `desc(media.id)` — "m-b" sorts after "m-a" descending.
  assert.deepEqual(
    first.map((r) => r.id),
    ["m-b", "m-a"]
  );
});

function makeAssetBlob(overrides: Partial<AssetBlobRecord> = {}): AssetBlobRecord {
  return {
    id: "blob-1",
    workspaceId: WORKSPACE_ID,
    sha256: "b".repeat(64),
    storageKey: "ws/workspace-1/blobs/bb/bbbb",
    createdByPrincipal: "principal-1",
    createdAt: "2026-07-16T00:00:00.000Z",
    status: "active",
    ...overrides,
  };
}

function runAssetBlobSuite(label: string, makeRepo: () => AssetBlobRepoPort) {
  test(`[${label}] save() then findByHash() round-trips`, async () => {
    const repo = makeRepo();
    await repo.save(makeAssetBlob());
    const found = await repo.findByHash({ workspaceId: WORKSPACE_ID, sha256: "b".repeat(64) });
    assert.deepEqual(found, makeAssetBlob());
    assert.equal(await repo.findByHash({ workspaceId: "workspace-2", sha256: "b".repeat(64) }), null);
  });

  test(`[${label}] save() upserts on (workspaceId, sha256)`, async () => {
    const repo = makeRepo();
    await repo.save(makeAssetBlob());
    await repo.save(makeAssetBlob({ status: "tombstoned", tombstonedAt: "2026-07-16T01:00:00.000Z" }));
    const found = await repo.findByHash({ workspaceId: WORKSPACE_ID, sha256: "b".repeat(64) });
    assert.equal(found?.status, "tombstoned");
  });

  test(`[${label}] list() scopes strictly by workspace`, async () => {
    const repo = makeRepo();
    await repo.save(makeAssetBlob({ id: "b-1", workspaceId: "workspace-1", sha256: "c".repeat(64) }));
    await repo.save(makeAssetBlob({ id: "b-2", workspaceId: "workspace-2", sha256: "d".repeat(64) }));
    const list = await repo.list({ workspaceId: "workspace-1" });
    assert.deepEqual(list.map((r) => r.id), ["b-1"]);
  });

  test(`[${label}] remove() deletes the row`, async () => {
    const repo = makeRepo();
    await repo.save(makeAssetBlob());
    await repo.remove({ workspaceId: "workspace-2", sha256: "b".repeat(64) });
    assert.deepEqual(await repo.findByHash({ workspaceId: WORKSPACE_ID, sha256: "b".repeat(64) }), makeAssetBlob());
    await repo.remove({ workspaceId: WORKSPACE_ID, sha256: "b".repeat(64) });
    assert.equal(await repo.findByHash({ workspaceId: WORKSPACE_ID, sha256: "b".repeat(64) }), null);
  });
}

runAssetBlobSuite("memory", () => new InMemoryAssetBlobRepo({}));
for (const each of eachDialect({ tables: ["asset_blobs"], make: (kernel) => new SqlAssetBlobRepo(kernel) })) {
  runAssetBlobSuite(each.name, each.make);
  test(`[${each.name}] blob list filters hashes within the requested workspace`, async () => {
    const repo = each.make();
    const sha256 = "b".repeat(64);
    const own = makeAssetBlob({ id: "own", sha256 });
    await repo.save(own);
    await repo.save(makeAssetBlob({ id: "other-workspace", workspaceId: "workspace-2", sha256, storageKey: "other/blob" }));
    await repo.save(makeAssetBlob({ id: "other-hash", sha256: "c".repeat(64) }));
    const rows = await repo.list({ workspaceId: WORKSPACE_ID }, { sha256s: [sha256] });
    assert.deepEqual(rows, [own], "the supplied hash excludes both foreign-workspace and unrelated blob rows");
  });
}

function makeRendition(overrides: Partial<AssetRenditionRecord> = {}): AssetRenditionRecord {
  return {
    id: "rendition-1",
    workspaceId: WORKSPACE_ID,
    assetId: "blob-1",
    transformName: "thumb",
    version: 1,
    storageKey: "ws/workspace-1/renditions/blob-1/thumb.v1",
    createdAt: "2026-07-16T00:00:00.000Z",
    ...overrides,
  };
}

function runRenditionSuite(label: string, makeRepo: () => AssetRenditionRepoPort) {
  test(`[${label}] save() then findOne() round-trips on (assetId, transformName, version)`, async () => {
    const repo = makeRepo();
    await repo.save(makeRendition());
    const found = await repo.findOne({ workspaceId: WORKSPACE_ID, assetId: "blob-1", transformName: "thumb", version: 1 });
    assert.deepEqual(found, makeRendition());
    assert.equal(await repo.findOne({ workspaceId: "workspace-2", assetId: "blob-1", transformName: "thumb", version: 1 }), null);
  });

  test(`[${label}] save() upserts (a second save with the same id replaces the prior row, not a duplicate)`, async () => {
    const repo = makeRepo();
    await repo.save(makeRendition());
    await repo.save(makeRendition({ storageKey: "ws/workspace-1/renditions/blob-1/thumb.v2" }));

    const list = await repo.listByAsset({ workspaceId: WORKSPACE_ID, assetId: "blob-1" });
    assert.equal(list.length, 1, "the same id must update in place, not create a second row");
    assert.equal(list[0].storageKey, "ws/workspace-1/renditions/blob-1/thumb.v2");
  });

  test(`[${label}] listByAsset returns every rendition for that asset`, async () => {
    const repo = makeRepo();
    await repo.save(makeRendition({ id: "r-1", transformName: "thumb" }));
    await repo.save(makeRendition({ id: "r-2", transformName: "hero" }));
    await repo.save(makeRendition({ id: "r-other-asset", assetId: "blob-other" }));
    await repo.save(makeRendition({ id: "r-other-workspace", workspaceId: "workspace-2" }));
    const list = await repo.listByAsset({ workspaceId: WORKSPACE_ID, assetId: "blob-1" });
    assert.equal(list.length, 2);
    assert.deepEqual(list.sort((a, b) => a.id.localeCompare(b.id)), [makeRendition({ id: "r-1", transformName: "thumb" }), makeRendition({ id: "r-2", transformName: "hero" })]);
  });

  test(`[${label}] removeByAsset deletes every rendition for that asset, none other`, async () => {
    const repo = makeRepo();
    await repo.save(makeRendition({ id: "r-1", assetId: "blob-1" }));
    await repo.save(makeRendition({ id: "r-2", assetId: "blob-2" }));
    await repo.removeByAsset({ workspaceId: "workspace-2", assetId: "blob-1" });
    assert.deepEqual(await repo.listByAsset({ workspaceId: WORKSPACE_ID, assetId: "blob-1" }), [makeRendition({ id: "r-1", assetId: "blob-1" })]);
    await repo.removeByAsset({ workspaceId: WORKSPACE_ID, assetId: "blob-1" });
    assert.equal((await repo.listByAsset({ workspaceId: WORKSPACE_ID, assetId: "blob-1" })).length, 0);
    assert.equal((await repo.listByAsset({ workspaceId: WORKSPACE_ID, assetId: "blob-2" })).length, 1);
  });
}

runRenditionSuite("memory", () => new InMemoryAssetRenditionRepo({}));
for (const each of eachDialect({ tables: ["asset_renditions"], make: (kernel) => new SqlAssetRenditionRepo(kernel) })) runRenditionSuite(each.name, each.make);

function makeTransformDef(overrides: Partial<TransformDefinitionRecord> = {}): TransformDefinitionRecord {
  return {
    id: "def-1",
    workspaceId: WORKSPACE_ID,
    name: "thumb",
    version: 1,
    params: { width: 200, height: 200, fit: "cover", format: "webp" },
    owner: "core",
    createdAt: "2026-07-16T00:00:00.000Z",
    ...overrides,
  };
}

function runTransformDefSuite(label: string, makeRepo: () => TransformDefinitionRepoPort) {
  test(`[${label}] insert() then findByNameVersion() round-trips`, async () => {
    const repo = makeRepo();
    await repo.insert(makeTransformDef());
    const found = await repo.findByNameVersion({ workspaceId: WORKSPACE_ID, name: "thumb", version: 1 });
    assert.deepEqual(found, makeTransformDef());
    assert.equal(await repo.findByNameVersion({ workspaceId: "workspace-2", name: "thumb", version: 1 }), null);
    assert.deepEqual(await repo.listByName({ workspaceId: "workspace-2", name: "thumb" }), []);
  });

  test(`[${label}] listByName returns every version`, async () => {
    const repo = makeRepo();
    await repo.insert(makeTransformDef({ id: "d-1", version: 1 }));
    const second = makeTransformDef({ id: "d-2", version: 2, params: { width: 640, height: 480, format: "jpeg", fit: "contain" } });
    await repo.insert(second);
    await repo.insert(makeTransformDef({ id: "d-other-name", name: "hero" }));
    await repo.insert(makeTransformDef({ id: "d-other-workspace", workspaceId: "workspace-2" }));
    const list = await repo.listByName({ workspaceId: WORKSPACE_ID, name: "thumb" });
    assert.equal(list.length, 2);
    assert.deepEqual(list.sort((a, b) => a.version - b.version), [makeTransformDef({ id: "d-1", version: 1 }), second]);
  });

  test(`[${label}] insert() rejects a duplicate (workspaceId, name, version) — append-only`, async () => {
    const repo = makeRepo();
    await repo.insert(makeTransformDef());
    await assert.rejects(() => repo.insert(makeTransformDef()), /already exists — append-only violation/);
  });
}

runTransformDefSuite("memory", () => new InMemoryTransformDefinitionRepo({}));
const transformDialects = eachDialect({ tables: ["transform_registry"], make: (kernel) => new SqlTransformDefinitionRepo(kernel) });
for (const each of transformDialects) runTransformDefSuite(each.name, each.make);

for (const each of transformDialects) test(`SqlTransformDefinitionRepo [${each.name}] insert() re-throws a non-unique-violation error raw, rather than wrapping it as the append-only error`, async () => {
  const repo = each.make();

  // `name` is NOT NULL with no default -- omitting it produces a real NOT NULL constraint error
  // (SQLite's or Postgres's wording) that is not a unique violation, so isUniqueViolation() must
  // return false and the raw error must propagate, never mistaken for the append-only duplicate case.
  await assert.rejects(
    () => repo.insert(makeTransformDef({ name: undefined as unknown as string })),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.doesNotMatch((err as Error).message, /already exists — append-only violation/);
      assert.match((err as Error).message, /NOT NULL constraint failed|violates not-null constraint/);
      return true;
    }
  );
});

test("ADR-046 Phase 1: media + asset_blobs + asset_renditions + transform_registry all survive a simulated process restart (real on-disk file)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tovu-media-restart-test-"));
  const dbPath = join(dir, "content.db");
  try {
    const db1 = openContentDb({ filePath: dbPath });
    const media = makeMedia({ width: 1280, height: 720, cssClass: "restart-video", htmlAttributes: 'poster="/m/poster/original"' });
    await new SqliteMediaRepo({ store: db1 }).save(media);
    await new SqliteAssetBlobRepo({ store: db1 }).save(makeAssetBlob());
    await new SqliteAssetRenditionRepo({ store: db1 }).save(makeRendition());
    await new SqliteTransformDefinitionRepo({ store: db1 }).insert(makeTransformDef());

    db1.$client.close();
    // "Restart": brand-new content.db handles against the SAME on-disk file — the in-memory
    // adapters this replaces would have lost all four rows entirely.
    const db2 = openContentDb({ filePath: dbPath });
    assert.deepEqual(await new SqliteMediaRepo({ store: db2 }).findById({ workspaceId: WORKSPACE_ID, id: "media-1" }), media);
    assert.deepEqual(await new SqliteAssetBlobRepo({ store: db2 }).findByHash({ workspaceId: WORKSPACE_ID, sha256: "b".repeat(64) }), makeAssetBlob());
    assert.deepEqual(await new SqliteAssetRenditionRepo({ store: db2 }).findOne({ workspaceId: WORKSPACE_ID, assetId: "blob-1", transformName: "thumb", version: 1 }), makeRendition());
    assert.deepEqual(await new SqliteTransformDefinitionRepo({ store: db2 }).findByNameVersion({ workspaceId: WORKSPACE_ID, name: "thumb", version: 1 }), makeTransformDef());
    db2.$client.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
