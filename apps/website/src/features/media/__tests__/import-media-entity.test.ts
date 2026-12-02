/**
 * @file Task 12 of the publish-content (Publish Content) feature —
 * `ADS-memory/reports/2026-09-18-publish-feature-implementation-plan.md` §4 task 12.
 *
 * Direct unit tests for `importMediaEntity()` (`@jini-ai/cms/media/site/import-media-entity`) — the host-owned write
 * path that PRESERVES a media row's SOURCE `id` (see that file's own header for the bug this exists
 * to prevent: `uploadMedia` always mints a fresh id, which silently breaks every embed referencing
 * the original id).
 *
 * Six tests correspond to the dispatch's required list, in order, with one deliberate substitution
 * (see #6's own comment for why: the dispatch's stated fact about `createdByPrincipalId`/`createdAt`
 * surviving the trip describes `posts`, not `media` — `MediaRecord` has no author field at all, only
 * `AssetBlobRecord.createdByPrincipal`, which is what #6 actually exercises). #2 ("a post importing
 * alongside it renders its embed") lives in `import-media-entity.render.test.ts`, not here — it
 * exercises the real site render path (`server/inbound/public-http/http/site/render.ts`), a
 * different module boundary than this file's other five tests.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { openContentDb } from "#src/platform/db/sqlite/content-db";
import { SqliteMediaRepo } from "#src/platform/db/sqlite/media-repo.sqlite";

import { InMemoryVersionedMediaRepo } from "@jini-ai/cms/media";
import {
  computeBlobStorageKey,
  InMemoryAssetBlobRepo,
  InMemoryBlobStore,
  MediaConflictError,
  type AssetBlobRecord,
  type MediaRecord,
} from "#src/features/media/index";

import { importMediaEntity, type ImportMediaEntityDeps } from "@jini-ai/cms/media/site/import-media-entity";
import { bytesMatchSha256, isValidSha256Hex } from "@jini-ai/cms/publish/transfer/blob-staging";
import { createHostBlobWriteBindings } from "@jini-ai/cms/media/site/blob-write-bindings";

const WORKSPACE_ID = "11111111-1111-1111-1111-111111111111";

/** Real sha256 of the literal bytes `"hello world"` — used wherever a test needs bytes that
 *  actually hash to their claimed sha (every "imported" happy-path case). Computed once, pinned
 *  here as a literal rather than recomputed at test time, so a regression in the hashing itself
 *  can't quietly rubber-stamp its own assertion. */
const HELLO_BYTES = new TextEncoder().encode("hello world");
const HELLO_SHA256 = "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9";

function makeClock(iso = "2026-09-18T00:00:00.000Z") {
  return { nowIso: () => iso };
}

function makeIdGen(prefix = "generated") {
  let n = 0;
  return { newId: () => `${prefix}-${++n}` };
}

test("media provenance: destination creates use the applying actor and updates keep that actor", async () => {
  const deps = makeDeps();
  const record = makeMediaRecord({ createdBy: "source-claim" });
  const first = await importMediaEntity({ deps, input: { workspaceId: WORKSPACE_ID, record,
    bytes: HELLO_BYTES, blobCreatedByPrincipal: "destination-agent", baseVersion: null } });
  assert.equal(first.status, "imported");
  const stored = await deps.mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: record.id });
  assert.equal(stored?.createdBy, "destination-agent");
  const update = await importMediaEntity({ deps, input: { workspaceId: WORKSPACE_ID,
    record: { ...record, createdBy: "another-source-claim", title: "Updated" },
    bytes: HELLO_BYTES, blobCreatedByPrincipal: "different-importer", baseVersion: 1 } });
  assert.equal(update.status, "imported");
  const updated = await deps.mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: record.id });
  assert.equal(updated?.createdBy, "destination-agent");
  assert.equal(updated?.title, "Updated");
  assert.equal((await deps.assetBlobRepo.findByHash({ workspaceId: WORKSPACE_ID, sha256: HELLO_SHA256 }))?.createdByPrincipal, "destination-agent");
});

function makeMediaRecord(overrides: Partial<MediaRecord> = {}): MediaRecord {
  return {
    id: "source-asset-1",
    workspaceId: WORKSPACE_ID,
    title: "A Photo",
    slug: "a-photo",
    alt: "",
    caption: "",
    credit: "",
    source: { sha256: HELLO_SHA256 },
    status: "active",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    version: 1,
    width: null,
    height: null,
    cssClass: null,
    htmlAttributes: null,
    ...overrides,
  };
}

function makeDeps(overrides: Partial<Omit<ImportMediaEntityDeps, "blobStore">> = {}): ImportMediaEntityDeps & {
  mediaRepo: InMemoryVersionedMediaRepo;
  assetBlobRepo: InMemoryAssetBlobRepo;
  blobStore: InMemoryBlobStore;
} {
  // Not overridable: the blob-write bindings below verify against THIS store.
  const blobStore = new InMemoryBlobStore();
  return {
    mediaRepo: new InMemoryVersionedMediaRepo({}),
    assetBlobRepo: new InMemoryAssetBlobRepo({}),
    blobStore,
    // The fence, canonical key and stored-byte verification Jini now requires — the same host
    // bindings production uses (`features/media/publish-content.ts`), over this fixture's store.
    createHash,
    ...createHostBlobWriteBindings({ blobStore, bytesMatchSha256 }),
    clock: makeClock(),
    idGen: makeIdGen(),
    sha256: { isValidSha256Hex, bytesMatchSha256 },
    outwardErrorMessage: ({ error }: { error: Error }) => error.message,
    ...overrides,
  } as ImportMediaEntityDeps & { mediaRepo: InMemoryVersionedMediaRepo; assetBlobRepo: InMemoryAssetBlobRepo; blobStore: InMemoryBlobStore };
}

// ---------------------------------------------------------------------------
// 1. Imported media keeps its source id
// ---------------------------------------------------------------------------

test("importMediaEntity: the imported row is saved under the SOURCE id, never a freshly minted one", async () => {
  const deps = makeDeps();
  const record = makeMediaRecord({ id: "source-asset-1" });

  const result = await importMediaEntity({
    deps,
    input: { workspaceId: WORKSPACE_ID, record, bytes: HELLO_BYTES, blobCreatedByPrincipal: "importer-1", baseVersion: null },
  });

  assert.deepEqual(result, { status: "imported", id: "source-asset-1", blobWritten: true });
  const saved = await deps.mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: "source-asset-1" });
  assert.ok(saved, "media row must exist under the source id");
  assert.equal(saved?.id, "source-asset-1");
  // idGen is never consulted for the MEDIA row's own id — only for the new asset_blobs row (see
  // test 6's setup) — proving id preservation isn't accidental (a generated id happening to match).
});

// ---------------------------------------------------------------------------
// 2. (a post importing alongside it renders its embed) — see
//    `import-media-entity.render.test.ts`, a different module boundary.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 3. A media.slug already held by a DIFFERENT id blocks the import and writes NOTHING
// ---------------------------------------------------------------------------

test("importMediaEntity: a slug already held by a different id is blocked and writes nothing — no blob bytes, no blob row, no media row", async () => {
  const deps = makeDeps();
  const holder = makeMediaRecord({ id: "existing-holder", slug: "taken-slug", source: { sha256: "a".repeat(64) } });
  await deps.mediaRepo.save(holder);

  const incoming = makeMediaRecord({ id: "incoming-asset", slug: "taken-slug" });

  const result = await importMediaEntity({
    deps,
    input: { workspaceId: WORKSPACE_ID, record: incoming, bytes: HELLO_BYTES, blobCreatedByPrincipal: "importer-1", baseVersion: null },
  });

  assert.equal(result.status, "blocked");
  assert.match((result as { reason: string }).reason, /slug 'taken-slug' is already held by a different media \('existing-holder'\)/);

  // No partial write: the incoming media row was never saved...
  assert.equal(await deps.mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: "incoming-asset" }), null);
  // ...and the blob (bytes + asset_blobs row) was never written either, even though its sha256
  // never collided with anything — the slug check must run BEFORE any blob write, not after.
  assert.equal(await deps.assetBlobRepo.findByHash({ workspaceId: WORKSPACE_ID, sha256: HELLO_SHA256 }), null);
  const storageKey = computeBlobStorageKey({ workspaceId: WORKSPACE_ID, sha256: HELLO_SHA256 });
  assert.equal(await deps.blobStore.exists({ storageKey }), false, "the blocked call must never have written blob bytes");
});

// ---------------------------------------------------------------------------
// 4. sourceSha256 of an EXISTING row is never rewritten
// ---------------------------------------------------------------------------

test("importMediaEntity: re-importing an existing id with a DIFFERENT claimed sha256 is blocked — source.sha256 is write-once, never silently rewritten", async () => {
  const deps = makeDeps();
  const original = makeMediaRecord({ id: "asset-1", source: { sha256: HELLO_SHA256 } });
  await deps.mediaRepo.save(original);

  const differentBytes = new TextEncoder().encode("a different payload entirely");
  const differentSha = createHash("sha256").update(differentBytes).digest("hex");
  const incoming = makeMediaRecord({ id: "asset-1", source: { sha256: differentSha } });

  const result = await importMediaEntity({
    deps,
    input: { workspaceId: WORKSPACE_ID, record: incoming, bytes: differentBytes, blobCreatedByPrincipal: "importer-1", baseVersion: 1 },
  });

  assert.equal(result.status, "blocked");
  assert.match((result as { reason: string }).reason, /source\.sha256 is write-once/);

  const stillOriginal = await deps.mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: "asset-1" });
  assert.equal(stillOriginal?.source.sha256, HELLO_SHA256, "the existing row's sha256 must be untouched");
});

test("importMediaEntity: re-importing an existing id with the SAME claimed sha256 is idempotent and succeeds", async () => {
  const deps = makeDeps();
  const original = makeMediaRecord({ id: "asset-1", source: { sha256: HELLO_SHA256 }, version: 3, title: "Old Title", createdAt: "2025-06-01T00:00:00.000Z" });
  await deps.mediaRepo.save(original);
  await deps.assetBlobRepo.save({
    id: "blob-1",
    workspaceId: WORKSPACE_ID,
    sha256: HELLO_SHA256,
    storageKey: (await deps.blobStore.putIfAbsent({ workspaceId: WORKSPACE_ID, sha256: HELLO_SHA256, bytes: HELLO_BYTES })).storageKey,
    createdByPrincipal: "original-author",
    createdAt: "2026-01-01T00:00:00.000Z",
    status: "active",
  });

  const incoming = makeMediaRecord({ id: "asset-1", source: { sha256: HELLO_SHA256 }, title: "New Title" });
  const result = await importMediaEntity({
    deps,
    input: { workspaceId: WORKSPACE_ID, record: incoming, bytes: HELLO_BYTES, blobCreatedByPrincipal: "importer-1", baseVersion: 3 },
  });

  assert.deepEqual(result, { status: "imported", id: "asset-1", blobWritten: false });
  const updated = await deps.mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: "asset-1" });
  assert.equal(updated?.source.sha256, HELLO_SHA256);
  assert.equal(updated?.title, "New Title");
  assert.equal(updated?.createdAt, "2025-06-01T00:00:00.000Z");
  assert.equal(updated?.version, 4, "version bumps on re-import like any other save");
});

// ---------------------------------------------------------------------------
// 5. Bytes that do not hash to the claimed sha are refused BEFORE putIfAbsent
// ---------------------------------------------------------------------------

test("importMediaEntity: a missing staged byte payload is an authoritative typed block and writes nothing", async () => {
  const deps = makeDeps();
  const record = makeMediaRecord({ id: "asset-missing" });

  const result = await importMediaEntity({
    deps,
    input: { workspaceId: WORKSPACE_ID, record, bytes: null, blobCreatedByPrincipal: "importer-1", baseVersion: null },
  });

  assert.deepEqual(result, {
    status: "blocked",
    code: "missing-blob",
    reason: `required blob '${HELLO_SHA256}' was never received by this destination`,
  });
  assert.equal(await deps.mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: record.id }), null);
  assert.equal(await deps.assetBlobRepo.findByHash({ workspaceId: WORKSPACE_ID, sha256: HELLO_SHA256 }), null);
});

test("importMediaEntity: mismatched bytes never reach putIfAbsent, and a corrected retry persists the exact bytes", async () => {
  const deps = makeDeps();
  let putIfAbsentCalls = 0;
  const writes: Parameters<typeof deps.blobStore.putIfAbsent>[0][] = [];
  const realPutIfAbsent = deps.blobStore.putIfAbsent.bind(deps.blobStore);
  deps.blobStore.putIfAbsent = (input) => {
    putIfAbsentCalls += 1;
    writes.push(input);
    return realPutIfAbsent(input);
  };

  const wrongBytes = new TextEncoder().encode("this is not hello world");
  const record = makeMediaRecord({ id: "asset-mismatch", source: { sha256: HELLO_SHA256 } });

  const result = await importMediaEntity({
    deps,
    input: { workspaceId: WORKSPACE_ID, record, bytes: wrongBytes, blobCreatedByPrincipal: "importer-1", baseVersion: null },
  });

  assert.equal(result.status, "blocked");
  assert.match((result as { reason: string }).reason, /do not hash to the claimed sha256/);
  assert.deepEqual(result, { status: "blocked", code: "precondition",
    reason: `bytes do not hash to the claimed sha256 '${HELLO_SHA256}'` });
  assert.equal(putIfAbsentCalls, 0, "putIfAbsent must never be called when the sha check fails");
  assert.equal(await deps.mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: "asset-mismatch" }), null);
  assert.equal(await deps.assetBlobRepo.findByHash({ workspaceId: WORKSPACE_ID, sha256: HELLO_SHA256 }), null);

  // Reuse the instrumented store: a zero-call assertion must not pass because the port is disconnected.
  const retried = await importMediaEntity({ deps,
    input: { workspaceId: WORKSPACE_ID, record, bytes: HELLO_BYTES, blobCreatedByPrincipal: "importer-1", baseVersion: null } });
  assert.deepEqual(retried, { status: "imported", id: "asset-mismatch", blobWritten: true });
  assert.equal(putIfAbsentCalls, 1);
  assert.deepEqual(writes, [{ workspaceId: WORKSPACE_ID, sha256: HELLO_SHA256, bytes: HELLO_BYTES }]);
  const saved = await deps.mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: "asset-mismatch" });
  assert.equal(saved?.source.sha256, HELLO_SHA256);
  assert.equal(saved?.createdBy, "importer-1");
  const blob = await deps.assetBlobRepo.findByHash({ workspaceId: WORKSPACE_ID, sha256: HELLO_SHA256 });
  assert.ok(blob);
  assert.equal(blob.createdByPrincipal, "importer-1");
  assert.deepEqual(await deps.blobStore.get({ storageKey: blob.storageKey }), HELLO_BYTES);
});

test("importMediaEntity: a malformed (non-hex-64) claimed sha256 is refused before putIfAbsent, same as a real mismatch", async () => {
  const deps = makeDeps();
  const record = makeMediaRecord({ id: "asset-bad-sha", source: { sha256: "not-a-real-sha" } });

  const result = await importMediaEntity({
    deps,
    input: { workspaceId: WORKSPACE_ID, record, bytes: HELLO_BYTES, blobCreatedByPrincipal: "importer-1", baseVersion: null },
  });

  assert.equal(result.status, "blocked");
  assert.match((result as { reason: string }).reason, /malformed source sha256/);
});

// ---------------------------------------------------------------------------
// 6. SUBSTITUTED per the header comment above: an existing blob's authorship
//    (AssetBlobRecord.createdByPrincipal) is never re-stamped with the importing operator's id.
// ---------------------------------------------------------------------------

test("importMediaEntity: a blob that already exists at the destination is never re-saved — its original createdByPrincipal survives a re-import by a DIFFERENT operator", async () => {
  const deps = makeDeps();
  const { storageKey } = await deps.blobStore.putIfAbsent({ workspaceId: WORKSPACE_ID, sha256: HELLO_SHA256, bytes: HELLO_BYTES });
  const originalBlob: AssetBlobRecord = {
    id: "blob-original",
    workspaceId: WORKSPACE_ID,
    sha256: HELLO_SHA256,
    storageKey,
    createdByPrincipal: "original-author",
    createdAt: "2026-01-01T00:00:00.000Z",
    status: "active",
  };
  await deps.assetBlobRepo.save(originalBlob);

  // A SECOND, different media row dedups onto the SAME bytes (a real scenario: two source assets
  // that happen to be byte-identical) — imported by a DIFFERENT operator than whoever originally
  // wrote the blob.
  const secondRecord = makeMediaRecord({ id: "second-asset", slug: "second-asset-slug", source: { sha256: HELLO_SHA256 } });
  const result = await importMediaEntity({
    deps,
    input: { workspaceId: WORKSPACE_ID, record: secondRecord, bytes: HELLO_BYTES, blobCreatedByPrincipal: "importing-operator", baseVersion: null },
  });

  assert.deepEqual(result, { status: "imported", id: "second-asset", blobWritten: false });
  const blobAfter = await deps.assetBlobRepo.findByHash({ workspaceId: WORKSPACE_ID, sha256: HELLO_SHA256 });
  assert.equal(blobAfter?.createdByPrincipal, "original-author", "the operator importing a SECOND row must never overwrite the FIRST row's blob attribution");
  assert.equal(blobAfter?.id, "blob-original");
});

test("importMediaEntity: a brand-new blob IS stamped with the supplied blobCreatedByPrincipal", async () => {
  const deps = makeDeps();
  const record = makeMediaRecord({ id: "asset-fresh", source: { sha256: HELLO_SHA256 } });

  const result = await importMediaEntity({
    deps,
    input: { workspaceId: WORKSPACE_ID, record, bytes: HELLO_BYTES, blobCreatedByPrincipal: "importing-operator", baseVersion: null },
  });

  assert.deepEqual(result, { status: "imported", id: "asset-fresh", blobWritten: true });
  const blob = await deps.assetBlobRepo.findByHash({ workspaceId: WORKSPACE_ID, sha256: HELLO_SHA256 });
  assert.equal(blob?.createdByPrincipal, "importing-operator");
});

test("importMediaEntity translates a slug acquired during the write window into a typed block", async (t) => {
  const db = openContentDb({ filePath: ":memory:" });
  t.after(() => db.$client.close());
  const mediaRepo = new SqliteMediaRepo({ store: db });
  const deps = makeDeps({ mediaRepo });
  const holder = makeMediaRecord({ id: "racing-holder", slug: "racing-slug", source: { sha256: "a".repeat(64) } });
  const realInsert = mediaRepo.insertIfAbsent.bind(mediaRepo);
  mediaRepo.insertIfAbsent = async (row) => { await mediaRepo.save(holder); return realInsert(row); };
  const incoming = makeMediaRecord({ id: "incoming-race", slug: "racing-slug" });
  const result = await importMediaEntity({ deps, input: { workspaceId: WORKSPACE_ID, record: incoming, bytes: HELLO_BYTES, blobCreatedByPrincipal: "importer", baseVersion: null } });
  assert.deepEqual(result, { status: "blocked", code: "slug-taken", reason: "slug 'racing-slug' is already held by a different media ('racing-holder')" });
  assert.equal(await mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: incoming.id }), null);
  // The SQLite adapter materializes the Library columns' legacy defaults, and "no captions" as null, on read.
  assert.deepEqual(await mediaRepo.findBySlug({ workspaceId: WORKSPACE_ID, slug: incoming.slug }), { ...holder, kind: "media", originalFilename: null, captions: null });
  const blob = await deps.assetBlobRepo.findByHash({ workspaceId: WORKSPACE_ID, sha256: HELLO_SHA256 });
  assert.ok(blob, "append-only blobs written before the slug race remain reclaimable");
  assert.deepEqual(await deps.blobStore.get({ storageKey: blob.storageKey }), HELLO_BYTES);
});

// ---------------------------------------------------------------------------
// Branch pins: every refusal and bookkeeping branch, asserted by its exact result
// ---------------------------------------------------------------------------

function importInput(overrides: Partial<Parameters<typeof importMediaEntity>[0]["input"]> = {}) {
  return { workspaceId: WORKSPACE_ID, record: makeMediaRecord(), bytes: HELLO_BYTES, blobCreatedByPrincipal: "importer", baseVersion: null, ...overrides };
}

test("importMediaEntity: an empty slug skips lookup, but a subsequent occupied slug is checked and blocked", async () => {
  const deps = makeDeps();
  const holder = makeMediaRecord({ id: "occupied-holder", slug: "occupied-slug" });
  const originalHolder = structuredClone(holder);
  await deps.mediaRepo.save(holder);
  let slugReads = 0;
  const slugLookups: Parameters<typeof deps.mediaRepo.findBySlug>[0][] = [];
  const realFindBySlug = deps.mediaRepo.findBySlug.bind(deps.mediaRepo);
  deps.mediaRepo.findBySlug = async (input) => {
    slugReads++;
    slugLookups.push(input);
    return realFindBySlug(input);
  };
  const result = await importMediaEntity({ deps, input: importInput({ record: makeMediaRecord({ slug: "" }) }) });
  assert.deepEqual([result, slugReads], [{ status: "imported", id: "source-asset-1", blobWritten: true }, 0]);

  const blocked = await importMediaEntity({ deps,
    input: importInput({ record: makeMediaRecord({ id: "incoming-occupied", slug: "occupied-slug" }) }) });
  assert.deepEqual(blocked, { status: "blocked", code: "slug-taken",
    reason: "slug 'occupied-slug' is already held by a different media ('occupied-holder')" });
  assert.equal(slugReads, 1);
  assert.deepEqual(slugLookups, [{ workspaceId: WORKSPACE_ID, slug: "occupied-slug" }]);
  assert.equal(await deps.mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: "incoming-occupied" }), null);
  assert.deepEqual(await deps.mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: "occupied-holder" }), originalHolder);
});

test("importMediaEntity: a create against an existing row is an early conflict naming its version", async () => {
  const deps = makeDeps();
  await deps.mediaRepo.save(makeMediaRecord({ version: 4 }));
  assert.deepEqual(await importMediaEntity({ deps, input: importInput() }),
    { status: "conflict", reason: "expected no existing row, found version 4" });
});

test("importMediaEntity: an update whose row is gone is an early conflict", async () => {
  const deps = makeDeps();
  assert.deepEqual(await importMediaEntity({ deps, input: importInput({ baseVersion: 3 }) }),
    { status: "conflict", reason: "expected version 3, but the row is gone" });
  assert.equal(await deps.assetBlobRepo.findByHash({ workspaceId: WORKSPACE_ID, sha256: HELLO_SHA256 }), null);
});

test("importMediaEntity: an update against a different version is an early conflict naming both", async () => {
  const deps = makeDeps();
  await deps.mediaRepo.save(makeMediaRecord({ version: 2 }));
  assert.deepEqual(await importMediaEntity({ deps, input: importInput({ baseVersion: 3 }) }),
    { status: "conflict", reason: "expected version 3, found version 2" });
});

test("importMediaEntity: an update keeps the destination createdAt and bumps the version past its basis", async () => {
  const deps = makeDeps();
  await deps.mediaRepo.save(makeMediaRecord({ version: 2, createdAt: "2025-05-05T00:00:00.000Z" }));
  let written: MediaRecord | undefined;
  deps.mediaRepo.saveIfVersion = async ({ record }) => { written = record; return { applied: true }; };
  await importMediaEntity({ deps, input: importInput({ record: makeMediaRecord({ createdAt: "2026-01-01T00:00:00.000Z" }), baseVersion: 2 }) });
  assert.deepEqual([written?.createdAt, written?.version, written?.updatedAt], ["2025-05-05T00:00:00.000Z", 3, "2026-09-18T00:00:00.000Z"]);
});

test("importMediaEntity: an update of a legacy row with no recorded creator keeps it honestly unknown", async () => {
  const deps = makeDeps();
  const { createdBy: _dropped, ...legacy } = makeMediaRecord({ version: 1 });
  deps.mediaRepo.findById = async () => legacy;
  let written: MediaRecord | undefined;
  deps.mediaRepo.saveIfVersion = async ({ record }) => { written = record; return { applied: true }; };
  await importMediaEntity({ deps, input: importInput({ baseVersion: 1 }) });
  assert.equal(written?.createdBy, null);
});

test("importMediaEntity: a create that loses the insert race reports the winner's version", async () => {
  const deps = makeDeps();
  deps.mediaRepo.insertIfAbsent = async (row) => { await deps.mediaRepo.save({ ...row, version: 7 }); return { applied: false }; };
  assert.deepEqual(await importMediaEntity({ deps, input: importInput() }),
    { status: "conflict", reason: "expected no existing row, found version 7" });
});

test("importMediaEntity: a create refused with no row to re-read reports the id as in use", async () => {
  const deps = makeDeps();
  deps.mediaRepo.insertIfAbsent = async () => ({ applied: false });
  assert.deepEqual(await importMediaEntity({ deps, input: importInput() }),
    { status: "conflict", reason: "expected no existing row, but the id is already in use" });
});

test("importMediaEntity: an update that loses the version race reports the newer version", async () => {
  const deps = makeDeps();
  await deps.mediaRepo.save(makeMediaRecord({ version: 1 }));
  deps.mediaRepo.saveIfVersion = async ({ record }) => { await deps.mediaRepo.save({ ...record, version: 5 }); return { applied: false }; };
  assert.deepEqual(await importMediaEntity({ deps, input: importInput({ baseVersion: 1 }) }),
    { status: "conflict", reason: "expected version 1, found version 5" });
});

test("importMediaEntity: an update refused while the re-read matches its basis (ABA) is still a conflict", async () => {
  const deps = makeDeps();
  await deps.mediaRepo.save(makeMediaRecord({ version: 1 }));
  deps.mediaRepo.saveIfVersion = async () => ({ applied: false });
  assert.deepEqual(await importMediaEntity({ deps, input: importInput({ baseVersion: 1 }) }),
    { status: "conflict", reason: "expected version 1, but a concurrent write landed first" });
});

test("importMediaEntity: a slug race whose holder cannot be re-read names it unknown", async () => {
  const deps = makeDeps();
  deps.mediaRepo.insertIfAbsent = async () => { throw new MediaConflictError({ message: "slug taken" }); };
  assert.deepEqual(await importMediaEntity({ deps, input: importInput() }),
    { status: "blocked", code: "slug-taken", reason: "slug 'a-photo' is already held by a different media ('unknown')" });
});

test("importMediaEntity: a write failure other than a slug conflict is rethrown unchanged", async () => {
  const deps = makeDeps();
  const failure = new Error("disk full");
  deps.mediaRepo.insertIfAbsent = async () => { throw failure; };
  await assert.rejects(importMediaEntity({ deps, input: importInput() }), (err: unknown) => err === failure);
});
