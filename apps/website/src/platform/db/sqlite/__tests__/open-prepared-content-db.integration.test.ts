import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Database from "better-sqlite3";
import { sqlitePrototype } from "#src/platform/db/kernel/__tests__/sqlite-prototype";
import { openContentDb } from "../content-db.js";
import { openPreparedContentDb } from "./helpers/open-prepared-content-db.js";

test("a prepared content database returns an open connection with the watermark singleton and preserves its value on reopen", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prepared-content-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "content.db");
  const first = await openPreparedContentDb(file);
  try {
    assert.equal(first.$client.open, true);
    assert.deepEqual(first.$client.prepare("SELECT * FROM database_write_watermark").all(), [
      { id: 1, value: 0, last_stamped_at: null },
    ]);
    first.$client.prepare("UPDATE database_write_watermark SET value = 27, last_stamped_at = '2026-11-29T01:02:03Z' WHERE id = 1").run();
  } finally {
    first.$client.close();
  }
  const second = await openPreparedContentDb(file);
  try {
    assert.equal(second.$client.open, true);
    assert.deepEqual(second.$client.prepare("SELECT * FROM database_write_watermark").all(), [
      { id: 1, value: 27, last_stamped_at: "2026-11-29T01:02:03Z" },
    ]);
  } finally {
    second.$client.close();
  }
});

test("a watermark preparation failure closes the failed connection and propagates the SQLite rejection", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prepared-content-refusal-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "content.db");
  const seed = openContentDb({ filePath: file });
  try {
    seed.$client.exec("CREATE TRIGGER reject_watermark BEFORE INSERT ON database_write_watermark BEGIN SELECT RAISE(ABORT, 'watermark preparation refused'); END");
  } finally {
    seed.$client.close();
  }
  const close = sqlitePrototype.close;
  const closed: Database.Database[] = [];
  // Observe the native lifecycle while retaining the driver's real close and error behavior.
  const observer = t.mock.method(sqlitePrototype, "close", function (this: Database.Database) {
    closed.push(this);
    return close.call(this);
  });
  t.after(() => {
    observer.mock.restore();
    for (const handle of closed) if (handle.open) close.call(handle);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await assert.rejects(openPreparedContentDb(file), {
    code: "SQLITE_CONSTRAINT_TRIGGER", message: "watermark preparation refused",
  });
  assert.equal(closed.length, 1);
  assert.equal(closed[0]!.name, file);
  assert.equal(closed[0]!.open, false);
  observer.mock.restore();

  const inspect = new Database(file, { readonly: true, fileMustExist: true });
  try {
    assert.deepEqual(inspect.prepare("SELECT * FROM database_write_watermark").all(), []);
    assert.deepEqual(inspect.prepare("SELECT name FROM sqlite_schema WHERE type = 'trigger' AND name = 'reject_watermark'").all(), [{ name: "reject_watermark" }]);
  } finally {
    inspect.close();
  }
});
