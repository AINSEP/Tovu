import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { sql } from "drizzle-orm";

import { openLegacyContentDb } from "../../migrations/__tests__/legacy-content-db.fixture.js";
import { CONTENT_MIGRATIONS } from "../../migrations/index.js";
import { migrateSqliteContentFile, openContentDbReadOnly, siteMigrationCopyPorts } from "../../sqlite/content-db.js";
import { SqliteDbOpsAdapter } from "../../sqlite/db-ops.js";

test("content.db upgrades a legacy file, rolls back a write and restores an online WAL backup", async t => {
  const dir = mkdtempSync(join(tmpdir(), "tovu-sqlite-pilot-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const filePath = join(dir, "content.db");
  const ports = siteMigrationCopyPorts({ filePath });
  const db = openLegacyContentDb({ filePath });
  const ops = new SqliteDbOpsAdapter({ db, filePath, copies: ports.copies });
  let artifactRef: string;
  try {
    assert.equal(db.$client.pragma("journal_mode", { simple: true }), "wal");
    const report = await migrateSqliteContentFile({ db, filePath, ...ports });
    assert.deepEqual(report.applied, CONTENT_MIGRATIONS.map(step => step.id));
    const copies = readdirSync(join(dir, "ops")).filter(name => name.endsWith(".db"));
    assert.equal(copies.length, 1);
    assert.equal(await ports.verify({ path: join(dir, "ops", copies[0]) }), true);

    db.run(sql`CREATE TABLE pilot (value TEXT)`);
    db.run(sql`INSERT INTO pilot VALUES ('captured')`);
    assert.throws(() => db.transaction(tx => {
      tx.run(sql`DELETE FROM pilot`);
      throw new Error("cancel");
    }), /cancel/);
    assert.deepEqual(db.all(sql`SELECT * FROM pilot`), [{ value: "captured" }]);
    ({ artifactRef } = await ops.captureRestorePoint({ scopeId: "pilot" }));
    db.run(sql`UPDATE pilot SET value = 'later'`);
  } finally { db.$client.close(); }

  assert.deepEqual(await ops.restoreFromArtifact({ artifactRef }), { restartRequired: true });
  const restored = openContentDbReadOnly({ filePath });
  try {
    assert.deepEqual(restored.all(sql`SELECT * FROM pilot`), [{ value: "captured" }]);
    assert.equal(restored.$client.pragma("quick_check", { simple: true }), "ok");
  } finally { restored.$client.close(); }
});
