/**
 * Export must never write the snapshot into the source site's storage (Codex check 2026-10-26): the
 * database snapshot used to be created and deleted beside the live `content.db`. These tests use the
 * real SQLite `DbOpsPort` adapter on a file database inside the site folder. Each removes its folder.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import type { DbOpsPort } from "@jini-ai/core/contracts/site/gated-mutations-ports";
import { SqliteDbOpsAdapter } from "#src/platform/db/sqlite/db-ops";
import { openPreparedContentDb } from "../../../platform/db/sqlite/__tests__/helpers/open-prepared-content-db.js";
import { resolveAgentPluginLayout } from "../../agent-plugins/layout.js";
import { prepareShareContent } from "../share-preparation.js";
import { readSiteCopyId } from "@jini-ai/devops/backup/site/share-preparation";
import { captureDatabaseSnapshot } from "../sources.js";
import { createCopyCoordinator } from "@jini-ai/db/sqlite";
import type { OwnedTempRootScope } from "@jini-ai/devops/backup/site/owned-temp-root";
import { siteTempRoot, SITE_TEMP_PREFIXES } from "../../../platform/temp/site-temp-roots.js";
import { assertReporterDiagnostics, recordingComposedReporter } from "#src/server/__tests__/helpers/composed-reporter-probe";
import { TOVU_BUNDLED_PLUGIN_IDS } from "#src/server/runtime/composition/site-deps/bundled-plugin-ids";

/** Every path under `dir`, relative and sorted, so before/after listings compare exactly. */
function listTree(dir: string): string[] {
  return fs.readdirSync(dir, { recursive: true, encoding: "utf8" }).sort();
}

async function sourceSite(t: TestContext) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tovu-share-snapshot-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const siteDir = path.join(root, "site"), snapshotRoot = path.join(root, "private");
  fs.mkdirSync(path.join(siteDir, "data.nosync"), { recursive: true });
  fs.mkdirSync(snapshotRoot);
  const filePath = path.join(siteDir, "data.nosync", "content.db");
  const db = await openPreparedContentDb(filePath);
  t.after(() => db.$client.close());
  const real = new SqliteDbOpsAdapter({ db, filePath, copies: createCopyCoordinator({}, {}) });
  const captured: string[] = [];
  const dbOps: DbOpsPort = {
    getCapabilities: () => real.getCapabilities(),
    captureRestorePoint: async (required, optional) => { const point = await real.captureRestorePoint(required, optional); captured.push(point.artifactRef); return point; },
    restoreFromArtifact: async () => assert.fail("an export never restores"),
  };
  return { root, siteDir, snapshotRoot, dbOps, captured };
}

test("export uses the injected private snapshot folder and retains only the copy identity at the source", async t => {
  const h = await sourceSite(t);
  const before = listTree(h.siteDir);
  const snapshots: number[] = [];
  const plan = await prepareShareContent({
    dbOps: h.dbOps, snapshotRoot: h.snapshotRoot,
    sources: { siteDir: h.siteDir, themesDir: path.join(h.siteDir, "themes"), bundledPluginIds: TOVU_BUNDLED_PLUGIN_IDS, skillsDir: path.join(h.siteDir, "skills"), mediaUploadsDir: null, agentPlugins: resolveAgentPluginLayout({ siteDir: h.siteDir }, { env: {} }), tovuVersion: "test" },
    sanitize: async ({ snapshot }) => { snapshots.push(snapshot.length); return { bytes: Buffer.from("projected"), media: [] }; },
    rewriteMedia: async ({ bytes }) => bytes, imageTransformer: { transform: async () => assert.fail("no media") },
    blobStore: { sizeOf: async () => assert.fail("no media"), get: async () => assert.fail("no media") },
  });
  assert.equal(h.captured.length, 1);
  const artifact = h.captured[0]!;
  assert.ok(artifact.startsWith(h.snapshotRoot + path.sep), `snapshot ${artifact} must be inside ${h.snapshotRoot}`);
  assert.ok(!artifact.startsWith(h.siteDir + path.sep), `snapshot ${artifact} must not be inside the source site`);
  assert.ok(snapshots[0]! > 0, "the sanitizer still receives the real snapshot bytes");
  const copyId = await readSiteCopyId({ directory: h.siteDir });
  assert.ok(copyId);
  assert.deepEqual(plan.site, { name: "site", folderName: "site", copyId });
  assert.deepEqual(listTree(h.siteDir), [...before, ".site-copy-id"].sort(), "only the copy identity remains at the source");
  assert.deepEqual(fs.readdirSync(h.snapshotRoot), [], "the private snapshot folder is removed after the read");
});

test("the private snapshot folder is removed even when the capture fails", async t => {
  const h = await sourceSite(t);
  const failing: DbOpsPort = { ...h.dbOps, captureRestorePoint: async (_required, optional) => {
    const directory = optional?.directory;
    assert.ok(directory !== undefined && directory.startsWith(h.snapshotRoot + path.sep));
    fs.writeFileSync(path.join(directory, "partial.db"), "half written");
    throw new Error("disk full");
  } };
  const result = await captureDatabaseSnapshot({ dbOps: failing, scopeId: "site-share" }, { snapshotRoot: h.snapshotRoot });
  assert.deepEqual({ ok: result.ok, message: result.ok ? undefined : result.message }, { ok: false, message: "the database snapshot failed; nothing was backed up" });
  assert.deepEqual(fs.readdirSync(h.snapshotRoot), []);
});

test("a missing snapshot root refuses with the caller-safe message and captures nothing", async t => {
  const h = await sourceSite(t);
  const { reporter, records } = recordingComposedReporter();
  const result = await captureDatabaseSnapshot({ dbOps: h.dbOps, scopeId: "site-share" }, { snapshotRoot: path.join(h.root, "missing"), reporter });
  assert.equal(result.ok, false);
  // Why: Jini 0.7.43 shows the fixed sentence plus an error id and keeps the cause (ENOENT) in the incident record only.
  assert.match(result.ok ? "" : result.message, /^the database snapshot failed; nothing was backed up \(error ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}\)$/);
  assertReporterDiagnostics({ records, operation: "Snapshot site database", diagnostics: [/ENOENT/] });
  assert.deepEqual(h.captured, []);
});

test("an injected owned snapshot scope takes precedence over snapshotRoot and cleans up after reading", async t => {
  const h = await sourceSite(t);
  const roots: string[] = [];
  const owned = siteTempRoot({ parent: h.snapshotRoot, prefix: SITE_TEMP_PREFIXES.snapshot });
  const tempRoot: OwnedTempRootScope = ({ work }) => owned({ work: async ({ root }) => {
    roots.push(root);
    return work({ root });
  } });
  // A missing fallback parent distinguishes using the supplied scope from creating another one.
  const unused = path.join(h.root, "unused-parent");
  const result = await captureDatabaseSnapshot({ dbOps: h.dbOps, scopeId: "owned-copy" }, { tempRoot, snapshotRoot: unused });

  if (!result.ok) assert.fail(result.message);
  assert.equal(result.bytes.subarray(0, 16).toString("utf8"), "SQLite format 3\u0000");
  assert.equal(roots.length, 1);
  assert.equal(h.captured.length, 1);
  assert.equal(path.dirname(h.captured[0]!), roots[0]);
  assert.equal(path.dirname(roots[0]!), h.snapshotRoot);
  assert.deepEqual(fs.readdirSync(h.snapshotRoot), []);
  assert.equal(fs.existsSync(unused), false);
});

test("an injected owned snapshot scope removes partial files when capture fails", async t => {
  const h = await sourceSite(t);
  const directories: string[] = [];
  const failing: DbOpsPort = { ...h.dbOps, captureRestorePoint: async (required, optional) => {
    assert.deepEqual(required, { scopeId: "owned-failure" });
    const directory = optional?.directory;
    assert.equal(typeof directory, "string");
    if (directory === undefined) assert.fail("capture must receive the owned directory");
    directories.push(directory);
    fs.writeFileSync(path.join(directory, "partial.db"), "partial snapshot");
    throw new Error("disk full");
  } };
  const result = await captureDatabaseSnapshot({ dbOps: failing, scopeId: "owned-failure" }, {
    tempRoot: siteTempRoot({ parent: h.snapshotRoot, prefix: SITE_TEMP_PREFIXES.snapshot }),
  });

  assert.equal(result.ok, false);
  if (result.ok) assert.fail("capture must fail");
  assert.equal(result.message, "the database snapshot failed; nothing was backed up");
  assert.equal(directories.length, 1);
  assert.equal(path.dirname(directories[0]!), h.snapshotRoot);
  assert.equal(fs.existsSync(directories[0]!), false);
  assert.deepEqual(fs.readdirSync(h.snapshotRoot), []);
  assert.deepEqual(h.captured, []);
});
