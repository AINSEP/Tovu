import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "kysely";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import type { BlobStorePort, VersionedMediaRepoPort } from "@jini-ai/cms/media";
import { eachDialect } from "#src/platform/db/kernel/__tests__/dialect-matrix";
import { createMediaBytesPolicy } from "../media-bytes.js";
import { mediaBytesDeps, servingRecoveryArtifacts } from "../media-bytes-deps.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 10, 25);
const WS = "00000000-0000-4000-8000-000000000001";
const SHA = "a".repeat(64);
const KEY = `media/${WS}/${SHA}`;
const MEDIA_ID = "11111111-1111-4111-8111-111111111111";
const iso = (ms: number) => new Date(ms).toISOString();

type Kernel = KyselyKernel<unknown>;
type Extra = Partial<Pick<Parameters<typeof mediaBytesDeps>[0], "shareTransfers" | "recoveryArtifacts" | "mediaRepo">>;

/** The production deps on a real migrated kernel; only the media repo and blob sizes are stubbed. */
async function reportOn(kernel: Kernel, extra: Extra = {}) {
  await kernel.execute(sql`INSERT INTO blob_gc_journal (workspace_id, storage_key, sha256, kind, reason, journaled_at)
    VALUES (${WS}, ${KEY}, ${SHA}, 'original', 'manual', ${iso(NOW - 60 * DAY)})
    ON CONFLICT (workspace_id, storage_key) DO UPDATE SET sha256 = excluded.sha256, kind = excluded.kind, reason = excluded.reason, journaled_at = excluded.journaled_at`);
  const deps = mediaBytesDeps({
    workspaceId: WS, kernel, signal: new AbortController().signal, clock: { nowMs: () => NOW },
    mediaRepo: { list: async () => [] } as unknown as VersionedMediaRepoPort,
    blobStore: { sizeOf: async () => 5 } as unknown as BlobStorePort,
    shareTransfers: undefined, recoveryArtifacts: async () => [], ...extra,
  }, {});
  const report = await createMediaBytesPolicy(deps, {}).report();
  return { eligible: report.eligible.manual.map(item => item.storageKey), kept: report.kept.map(item => item.why) };
}

const TABLES = ["blob_gc_journal", "asset_blobs", "asset_renditions", "outbox_events", "media", "form_submissions", "form_definitions", "publish_content_runs"];
for (const adapter of eachDialect({ tables: TABLES, make: kernel => kernel as Kernel })) {
  const fresh = (t: { after(fn: () => void): void }) => {
    const kernel = adapter.make();
    if (adapter.dialect === "sqlite") t.after(() => kernel.close());
    return kernel;
  };

  test(`[${adapter.name}] all probes clear on a site that holds nothing else: the file is eligible`, async t => {
    assert.deepEqual(await reportOn(fresh(t)), { eligible: [KEY], kept: [] });
  });

  test(`[${adapter.name}] rendition reference kept`, async t => {
    const kernel = fresh(t);
    // Exact-key ownership across workspaces: a shared rendition object in another workspace still holds it.
    await kernel.execute(sql`INSERT INTO asset_renditions (id, workspace_id, asset_id, transform_name, version, storage_key, created_at) VALUES ('r1', 'other-ws', 'asset-1', 'thumb', 1, ${KEY}, ${iso(NOW)})`);
    assert.deepEqual(await reportOn(kernel), { eligible: [], kept: ["rendition"] });
  });

  test(`[${adapter.name}] form attachment reference kept`, async t => {
    const kernel = fresh(t);
    await kernel.execute(sql`INSERT INTO outbox_events (id, workspace_id, event_json, status, attempts, next_attempt_at, created_at) VALUES (${`forms:file:cleanup:${WS}:${MEDIA_ID}`}, ${WS}, ${JSON.stringify({ name: "form.attachment.cleanup", payload: { workspaceId: WS, sha256: SHA } })}, 'pending', 0, ${iso(NOW)}, ${iso(NOW)})`);
    assert.deepEqual(await reportOn(kernel), { eligible: [], kept: ["forms"] }, "a pending form file clean-up still owns these bytes");
    await kernel.execute(sql`UPDATE outbox_events SET status = 'delivered'`);
    assert.deepEqual(await reportOn(kernel), { eligible: [KEY], kept: [] }, "a delivered clean-up no longer holds them");
    await kernel.execute(sql`INSERT INTO media (id, workspace_id, title, alt, caption, credit, source_sha256, status, created_at, updated_at, version) VALUES (${MEDIA_ID}, ${WS}, 'cv', '', '', '', ${SHA}, 'trashed', ${iso(NOW)}, ${iso(NOW)}, 1)`);
    assert.deepEqual(await reportOn(kernel), { eligible: [KEY], kept: [] }, "a media row alone is the media probes' business, not a form's");
    await kernel.execute(sql`INSERT INTO form_definitions (id, workspace_id, name, slug, fields_json, notify_json, created_at, updated_at) VALUES ('f1', ${WS}, 'Jobs', 'jobs', '[]', '{}', ${iso(NOW)}, ${iso(NOW)})`);
    await kernel.execute(sql`INSERT INTO form_submissions (id, workspace_id, form_definition_id, data_json, source_ip, submitted_at, deleted_at) VALUES ('s1', ${WS}, 'f1', ${JSON.stringify({ cv: { mediaId: MEDIA_ID } })}, '', ${iso(NOW)}, ${iso(NOW)})`);
    assert.deepEqual(await reportOn(kernel), { eligible: [], kept: ["forms"] }, "a trashed submission can be restored with its attachment");
  });

  test(`[${adapter.name}] a media row holds the bytes only with the same sha256 and the probe's own status`, async t => {
    const kernel = fresh(t);
    const repo = (rows: Array<{ sha256: string; status: string }>) =>
      ({ list: async () => rows.map(row => ({ source: { sha256: row.sha256 }, status: row.status })) }) as unknown as VersionedMediaRepoPort;
    const OTHER = "b".repeat(64);
    assert.deepEqual(await reportOn(kernel, { mediaRepo: repo([{ sha256: OTHER, status: "active" }, { sha256: OTHER, status: "trashed" }, { sha256: SHA, status: "trashed" }]) }), { eligible: [], kept: ["trashed"] });
    assert.deepEqual(await reportOn(kernel, { mediaRepo: repo([{ sha256: OTHER, status: "trashed" }, { sha256: SHA, status: "active" }]) }), { eligible: [], kept: ["live"] });
    assert.deepEqual(await reportOn(kernel, { mediaRepo: repo([{ sha256: OTHER, status: "active" }, { sha256: SHA, status: "draft" }]) }), { eligible: [KEY], kept: [] }, "neither a different file nor another status holds it");
  });

  test(`[${adapter.name}] a form clean-up job naming the storage key holds it; an unreadable job keeps it as unknown`, async t => {
    const kernel = fresh(t);
    const job = (payload: unknown) => kernel.execute(sql`INSERT INTO outbox_events (id, workspace_id, event_json, status, attempts, next_attempt_at, created_at) VALUES (${`forms:file:cleanup:${WS}:${MEDIA_ID}`}, ${WS}, ${JSON.stringify({ name: "form.attachment.cleanup", ...(payload === undefined ? {} : { payload }) })}, 'pending', 0, ${iso(NOW)}, ${iso(NOW)})`);
    await job({ workspaceId: WS, sha256: "c".repeat(64), storageKeys: ["media/other", KEY] });
    assert.deepEqual(await reportOn(kernel), { eligible: [], kept: ["forms"] });
    await kernel.execute(sql`DELETE FROM outbox_events`);
    await job({ workspaceId: WS, sha256: "c".repeat(64), storageKeys: `${KEY}.old` });
    assert.deepEqual(await reportOn(kernel), { eligible: [KEY], kept: [] }, "only a list of storage keys names files; a string containing the key does not");
    for (const payload of [undefined, "forms-file-cleanup"]) {
      await kernel.execute(sql`DELETE FROM outbox_events`);
      await job(payload);
      assert.deepEqual(await reportOn(kernel), { eligible: [], kept: ["unknown"] }, `a job whose payload is ${String(payload)} is never read as releasing the file`);
    }
  });

  test(`[${adapter.name}] in-flight transfer keeps bytes`, async t => {
    const kernel = fresh(t);
    await kernel.execute(sql`INSERT INTO publish_content_runs (id, workspace_id, direction, peer_principal_id, phase, actor_id, started_at) VALUES ('run-1', ${WS}, 'import', 'peer', 'applying', 'owner', ${iso(NOW)})`);
    assert.deepEqual(await reportOn(kernel), { eligible: [], kept: ["transfer"] });
    await kernel.execute(sql`UPDATE publish_content_runs SET phase = 'completed'`);
    assert.deepEqual(await reportOn(kernel), { eligible: [KEY], kept: [] });
    assert.deepEqual(await reportOn(kernel, { shareTransfers: { hasWork: () => true } }), { eligible: [], kept: ["transfer"] }, "a share export is copying files");
    assert.deepEqual(await reportOn(kernel, { shareTransfers: {} }), { eligible: [], kept: ["unknown"] }, "a share backend that cannot say is never read as idle");
  });

  test(`[${adapter.name}] retained recovery artifact keeps bytes`, async t => {
    const kernel = fresh(t);
    // A copy taken before the file lost its owner would bring that owner back on restore.
    assert.deepEqual(await reportOn(kernel, { recoveryArtifacts: async () => [{ createdAt: iso(NOW - 90 * DAY) }] }), { eligible: [], kept: ["grace"] });
    assert.deepEqual(await reportOn(kernel, { recoveryArtifacts: async () => [{ createdAt: NOW - 59 * DAY }] }), { eligible: [KEY], kept: [] }, "a copy taken after the file was ownerless does not hold it");
    assert.deepEqual(await reportOn(kernel, { recoveryArtifacts: async () => [{ createdAt: "not a date" }] }), { eligible: [], kept: ["unknown"] });
    assert.deepEqual(await reportOn(kernel, { recoveryArtifacts: async () => { throw new Error("journal unreadable"); } }), { eligible: [], kept: ["unknown"] });
  });

  test(`[${adapter.name}] all probes bound in production deps`, async t => {
    const deps = mediaBytesDeps({
      workspaceId: WS, kernel: fresh(t), signal: new AbortController().signal, clock: { nowMs: () => NOW },
      mediaRepo: { list: async () => [] } as unknown as VersionedMediaRepoPort, blobStore: {} as BlobStorePort,
      shareTransfers: undefined, recoveryArtifacts: async () => [],
    }, {});
    const bound = Object.entries(deps.probes).filter(([, probe]) => typeof probe === "function").map(([name]) => name).sort();
    assert.deepEqual(bound, ["forms", "live", "recovery", "rendition", "transfer", "trashed"]);
  });

  test(`[${adapter.name}] an idle share backend still checks planned publishes and a failed share read keeps files`, async t => {
    const kernel = fresh(t);
    const asked: unknown[] = [];
    const shareTransfers = { hasWork: (input: Record<string, never>) => { asked.push(input); return false; } };
    assert.deepEqual(await reportOn(kernel, { shareTransfers }), { eligible: [KEY], kept: [] });
    await kernel.execute(sql`INSERT INTO publish_content_runs (id, workspace_id, direction, peer_principal_id, phase, actor_id, started_at) VALUES ('planned-run', ${WS}, 'export', 'peer', 'planned', 'owner', ${iso(NOW)})`);
    assert.deepEqual(await reportOn(kernel, { shareTransfers }), { eligible: [], kept: ["transfer"] });
    assert.deepEqual(asked, [{}, {}]);
    assert.deepEqual(await reportOn(kernel, { shareTransfers: { hasWork: () => { throw new Error("share catalog unavailable"); } } }), { eligible: [], kept: ["unknown"] });
  });

  test(`[${adapter.name}] the oldest recovery artifact wins regardless of list order`, async t => {
    const kernel = fresh(t);
    const old = { createdAt: iso(NOW - 90 * DAY) };
    const recent = { createdAt: NOW - DAY };
    const future = { createdAt: NOW + DAY };
    for (const artifacts of [[recent, old, future], [old, future, recent], [future, recent, old]]) {
      assert.deepEqual(await reportOn(kernel, { recoveryArtifacts: async () => artifacts }), { eligible: [], kept: ["grace"] });
    }
    assert.deepEqual(await reportOn(kernel, { recoveryArtifacts: async () => [future] }), { eligible: [KEY], kept: [] });
  });

  test(`[${adapter.name}] legacy orphan reads stay workspace-scoped and report-only through the bound deps`, async t => {
    const kernel = fresh(t);
    await kernel.execute(sql`INSERT INTO asset_blobs (id, workspace_id, sha256, storage_key, created_by_principal, created_at, status) VALUES
      ('legacy-here', ${WS}, 'legacy-sha', 'media/legacy', 'owner', ${iso(NOW)}, 'tombstoned'),
      ('legacy-other', 'other-ws', 'other-sha', 'media/other', 'owner', ${iso(NOW)}, 'tombstoned')`);
    const controller = new AbortController();
    const deps = mediaBytesDeps({ workspaceId: WS, kernel, signal: controller.signal,
      clock: { nowMs: () => NOW }, mediaRepo: { list: async () => [] } as unknown as VersionedMediaRepoPort,
      blobStore: { sizeOf: async () => 11 } as unknown as BlobStorePort,
      shareTransfers: undefined, recoveryArtifacts: async () => [],
    });
    assert.equal(deps.signal, controller.signal);
    assert.equal(deps.gc.now(), NOW);
    assert.deepEqual(await deps.gc.listLegacyOrphans({ workspaceId: WS }), [{ sha256: "legacy-sha", storageKey: "media/legacy" }]);
    const policy = createMediaBytesPolicy(deps);
    assert.deepEqual((await policy.report()).legacyOrphans, [{ sha256: "legacy-sha", storageKey: "media/legacy", reason: null, bytes: 11 }]);
    assert.deepEqual(await policy.measure(), { bytes: 0, items: 0 });
  });
}

test("recovery artifacts are the journal's restore points plus the pre-migration copies (with sidecars) beside the content database", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "recovery-artifacts-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ops = path.join(dir, "ops");
  fs.mkdirSync(ops);
  const older = path.join(ops, "pre-migrations-2026-11-01T10-00-00-000Z.db");
  const newer = path.join(ops, "pre-migrations-2026-11-02T10-00-00-000Z.db");
  fs.writeFileSync(older, "a".repeat(3));
  fs.writeFileSync(newer, "b".repeat(5));
  fs.writeFileSync(`${newer}-wal`, "w".repeat(7));
  fs.writeFileSync(path.join(ops, "notes.txt"), "not a copy");
  const restorePoint = { filePath: path.join(dir, "journal-point.db"), createdAt: 1, bytes: 11 };
  const list = servingRecoveryArtifacts({ restorePoints: { list: async () => [restorePoint] }, contentDbPath: path.join(dir, "content.db") });
  assert.deepEqual(await list(), [
    restorePoint,
    { filePath: newer, createdAt: Date.UTC(2026, 10, 2, 10), bytes: 12 },
    { filePath: older, createdAt: Date.UTC(2026, 10, 1, 10), bytes: 3 },
  ]);
  // Listing is read-only: every copy is still on disk.
  assert.deepEqual(fs.readdirSync(ops).sort(), [path.basename(older), path.basename(newer), `${path.basename(newer)}-wal`, "notes.txt"].sort());
});

test("a memory-only site lists only its restore points", async () => {
  const restorePoint = { filePath: "/journal/point.db", createdAt: 2, bytes: 1 };
  const list = servingRecoveryArtifacts({ restorePoints: { list: async () => [restorePoint] }, contentDbPath: ":memory:" });
  assert.deepEqual(await list(), [restorePoint]);
});

test("stat reports a size only when the blob store returns a number", async () => {
  const depsWith = (blobStore: BlobStorePort) => mediaBytesDeps({
    workspaceId: WS, kernel: {} as Kernel, signal: new AbortController().signal, clock: { nowMs: () => NOW },
    mediaRepo: { list: async () => [] } as unknown as VersionedMediaRepoPort, blobStore,
    shareTransfers: undefined, recoveryArtifacts: async () => [],
  }, {});
  const asked: unknown[] = [];
  assert.deepEqual(await depsWith({ sizeOf: async (input: unknown) => { asked.push(input); return 7; } } as unknown as BlobStorePort).stat(KEY), { size: 7 });
  assert.deepEqual(asked, [{ storageKey: KEY }]);
  assert.equal(await depsWith({ sizeOf: async () => undefined } as unknown as BlobStorePort).stat(KEY), null);
  assert.equal(await depsWith({} as BlobStorePort).stat(KEY), null, "a store that cannot size files reports unknown");
});
