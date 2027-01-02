import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createCopyCoordinator } from "@jini-ai/db/sqlite";

import { closeSqliteConnection, openNativeSqlite } from "../../kernel/drivers/sqlite.js";
import { SqliteDbOpsAdapter } from "../db-ops.js";
import { openPreparedContentDb } from "./helpers/open-prepared-content-db.js";

/** The disconnected computers a database file holds, read through a connection of its own. */
function disconnectionsIn(filePath: string): unknown[] {
  const db = openNativeSqlite(filePath, {});
  try {
    return db.prepare("SELECT source_installation_id, revoked_at, note FROM publish_trust_revocations ORDER BY source_installation_id").all();
  } finally {
    db.close();
  }
}

test("restoring an earlier restore point keeps a computer disconnected after it was taken", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "restore-disconnections-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, "content.db");
  const db = await openPreparedContentDb(filePath);
  t.after(() => closeSqliteConnection({ source: db }));
  const adapter = new SqliteDbOpsAdapter({ db, filePath, copies: createCopyCoordinator({}, {}) });
  const { artifactRef } = await adapter.captureRestorePoint({ scopeId: "workspace-1" });
  db.$client.prepare("INSERT INTO publish_trust_revocations (source_installation_id, revoked_at, note) VALUES (?, ?, ?)")
    .run("old-laptop", "2026-12-26T10:00:00.000Z", "lost");

  assert.deepEqual(await adapter.restoreFromArtifact({ artifactRef }), { restartRequired: true });

  assert.deepEqual(disconnectionsIn(filePath), [{ source_installation_id: "old-laptop", revoked_at: "2026-12-26T10:00:00.000Z", note: "lost" }]);
  assert.deepEqual(disconnectionsIn(artifactRef), [], "the restore point itself is left as it was captured");
  assert.deepEqual(fs.readdirSync(dir).filter(name => name.includes("keeping")), [], "no working copy is left behind");
});

test("file replacement stops writes on the old connection, but a failed restore releases it", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "restore-writes-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, "content.db");
  const db = await openPreparedContentDb(filePath);
  t.after(() => closeSqliteConnection({ source: db }));
  const adapter = new SqliteDbOpsAdapter({ db, filePath, copies: createCopyCoordinator({}, {}) });
  const { artifactRef } = await adapter.captureRestorePoint({ scopeId: "workspace-1" });
  const save = () => db.$client.exec("INSERT INTO draft_probe VALUES (1)");
  db.$client.exec("CREATE TABLE draft_probe (id INTEGER)");
  await assert.rejects(adapter.restoreFromArtifact({ artifactRef: path.join(dir, "absent.db") }));
  save();
  const restoring = adapter.restoreFromArtifact({ artifactRef });
  try {
    assert.throws(save, { code: "SQLITE_READONLY" });
  } finally {
    await restoring;
  }
  assert.throws(save, { code: "SQLITE_READONLY" });
});
