import assert from "node:assert/strict";
import test from "node:test";
import { assertOpensAllThree, VALID_AT, wire } from "./fixtures/frozen-db-harness.js";
import {
  closeFrozenDb, dumpFrozenRows, FROZEN_PLAINTEXT, FROZEN_WORKSPACE, insertFrozenWorkspace,
  loadFrozenSql, openFrozenDb, readFrozenSql, snapshotFrozenRows,
} from "./fixtures/mcp-credentials-frozen.fixture.js";

test("insertFrozenWorkspace seeds the exact parent row and an empty frozen dump contains no inserts", async t => {
  const { db } = await openFrozenDb(":memory:");
  t.after(() => closeFrozenDb(db));
  assert.equal(dumpFrozenRows({ db }), "\n");

  insertFrozenWorkspace({ db });

  assert.deepEqual(db.$client.prepare("SELECT id, name, slug, created_at FROM workspaces WHERE id = ?").get(FROZEN_WORKSPACE), {
    id: "workspace-frozen", name: "workspace-frozen", slug: "workspace-frozen", created_at: "2026-08-25T12:00:00.000Z",
  });
});

// Exercise SQL value serialization on real SQLite cells, including a lossless 64-bit integer.
// Extra columns belong only to these disposable databases; the frozen artifact stays untouched.
const PROBE_COLUMNS = `ALTER TABLE workspaces ADD COLUMN fixture_blob BLOB;
ALTER TABLE workspaces ADD COLUMN fixture_real REAL;
ALTER TABLE workspaces ADD COLUMN fixture_integer INTEGER;`;

test("dumpFrozenRows reloads only the frozen workspace with exact values and usable credential pointers", async t => {
  const source = await openFrozenDb(":memory:");
  t.after(() => closeFrozenDb(source.db));
  const target = await openFrozenDb(":memory:");
  t.after(() => closeFrozenDb(target.db));
  loadFrozenSql({ db: source.db, sqlText: readFrozenSql() });
  source.db.$client.exec(PROBE_COLUMNS);
  target.db.$client.exec(PROBE_COLUMNS);
  source.db.$client.prepare("UPDATE workspaces SET name = ?, fixture_blob = ?, fixture_real = ?, fixture_integer = ? WHERE id = ?")
    .run("Owner's 'quoted' workspace\nsecond line", Buffer.from([0, 39, 255]), 1.25, 9007199254740993n, FROZEN_WORKSPACE);
  source.db.$client.prepare("INSERT INTO workspaces (id, name, slug, created_at) VALUES (?, ?, ?, ?)")
    .run("other-workspace", "Must not be dumped", "other-workspace", "2026-08-25T12:00:00.000Z");
  source.db.$client.defaultSafeIntegers(true);

  loadFrozenSql({ db: target.db, sqlText: dumpFrozenRows({ db: source.db }) });

  assert.deepEqual(target.db.$client.prepare("SELECT id FROM workspaces ORDER BY id").all(), [{ id: "workspace-frozen" }]);
  assert.deepEqual(target.db.$client.prepare("SELECT name, fixture_blob, fixture_real, fixture_integer FROM workspaces WHERE id = ?")
    .safeIntegers().get(FROZEN_WORKSPACE), {
      name: "Owner's 'quoted' workspace\nsecond line", fixture_blob: Buffer.from([0, 39, 255]), fixture_real: 1.25,
      fixture_integer: 9007199254740993n,
    });
  target.db.$client.defaultSafeIntegers(true);
  assert.deepEqual(snapshotFrozenRows({ db: target.db }), snapshotFrozenRows({ db: source.db }));
  target.db.$client.defaultSafeIntegers(false);
  await assertOpensAllThree(wire({ kernel: target.kernel, clockIso: VALID_AT }), {
    envKey: FROZEN_PLAINTEXT.envBlock.FAKE_API_KEY,
    accessToken: FROZEN_PLAINTEXT.accessToken, refreshToken: FROZEN_PLAINTEXT.refreshToken,
  });
});
