import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Database from "better-sqlite3";
import { nodeRestoreFs, siteRestoreJournal, compactionRecoverySqlitePorts } from "../compaction-recovery-ports.js";
import type { RestoreJournalEntry } from "../compaction-recovery.types.js";

function journalEntry({ dir, database }: { dir: string; database: "content" | "chat" }, _optional: Record<string, never> = {}): RestoreJournalEntry {
  return {
    v: 1, database, step: "staged", mainPath: path.join(dir, `${database}.db`),
    stagedPath: path.join(dir, `${database}.db.restore.partial`), preservedPath: path.join(dir, `failed-${database}.db`),
    recoveryCopyPath: path.join(dir, `pre-compact-${database}.db`), sha256: "copy-digest", ledgerDigest: "ledger-digest",
    oldMainIdentity: "1:2", stagedIdentity: "1:3", at: 71,
  };
}

test("journal writes survive reopening and clearing one database preserves the other entry", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "restore-journal-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const content = journalEntry({ dir, database: "content" });
  const chat = journalEntry({ dir, database: "chat" });
  assert.equal(await siteRestoreJournal({ dir, database: "content" }).read(), undefined);
  await siteRestoreJournal({ dir, database: "content" }).write(content);
  await siteRestoreJournal({ dir, database: "chat" }).write(chat);
  assert.deepEqual(await siteRestoreJournal({ dir, database: "content" }).read(), content);
  assert.deepEqual(await siteRestoreJournal({ dir, database: "chat" }).read(), chat);
  await siteRestoreJournal({ dir, database: "content" }).clear();
  assert.equal(await siteRestoreJournal({ dir, database: "content" }).read(), undefined);
  assert.deepEqual(await siteRestoreJournal({ dir, database: "chat" }).read(), chat);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, "ops", "compaction-restore.json"), "utf8")), { v: 1, entries: { chat } });
});

for (const text of ["{broken", '{"v":2,"entries":{}}', '{"v":1,"entries":null}', '{"v":1,"entries":"wrong"}', '{"v":1}']) {
  test(`damaged journal ${text} refuses writes and clears without changing the record`, async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "restore-damaged-journal-"));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    await fs.mkdir(path.join(dir, "ops"));
    const file = path.join(dir, "ops", "compaction-restore.json");
    await fs.writeFile(file, text);
    const journal = siteRestoreJournal({ dir, database: "content" });
    assert.equal(await journal.read(), "damaged");
    const error = { name: "Error", message: `The restore record ${file} is damaged; it needs a person before anything else is written.` };
    await assert.rejects(journal.write(journalEntry({ dir, database: "content" })), error);
    await assert.rejects(journal.clear(), error);
    assert.equal(await fs.readFile(file, "utf8"), text);
  });
}

test("journal propagates filesystem read errors instead of treating them as an empty record", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "restore-unreadable-journal-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const parent = path.join(dir, "not-a-directory");
  await fs.writeFile(parent, "owner bytes");
  const journal = siteRestoreJournal({ dir: parent, database: "content" });
  await assert.rejects(journal.read(), { name: "Error", code: "ENOTDIR", message: /not a directory/ });
  await assert.rejects(journal.write(journalEntry({ dir, database: "content" })), { name: "Error", code: "ENOTDIR", message: /not a directory/ });
  assert.equal(await fs.readFile(parent, "utf8"), "owner bytes");
});

test("filesystem distinguishes symlinks, directories and missing files and removes only the symlink", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "restore-file-kinds-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "owner.db");
  const alias = path.join(dir, "alias.db");
  await fs.writeFile(file, "owner bytes");
  await fs.symlink(file, alias);
  assert.equal(await nodeRestoreFs.lstatKind(file), "file");
  assert.equal(await nodeRestoreFs.lstatKind(dir), "other");
  assert.equal(await nodeRestoreFs.lstatKind(alias), "symlink");
  await nodeRestoreFs.removeOwn(alias);
  assert.equal(await nodeRestoreFs.exists(alias), false);
  await nodeRestoreFs.removeOwn(alias);
  assert.equal(await fs.readFile(file, "utf8"), "owner bytes");
  await assert.rejects(nodeRestoreFs.exists(path.join(file, "child")), { name: "Error", code: "ENOTDIR", message: /not a directory/ });
  await assert.rejects(nodeRestoreFs.removeOwn(dir), { name: "Error", code: "EISDIR", message: /directory/ });
  assert.equal(await nodeRestoreFs.lstatKind(dir), "other");
});

test("stream hashing rejects a missing file instead of returning the digest of an empty stream", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "restore-hash-error-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await assert.rejects(nodeRestoreFs.sha256(path.join(dir, "missing.db")), { name: "Error", code: "ENOENT", message: /no such file or directory/ });
});

for (const failure of [new Error("link failed without a code"), null]) {
  test(`link propagates ${failure === null ? "null" : "an uncoded Error"} instead of using the unsupported fallback`, async t => {
    const calls: unknown[] = [];
    t.mock.method(fs, "link", async (from: string, to: string) => { calls.push([from, to]); throw failure; });
    const outcomes = await Promise.allSettled([nodeRestoreFs.link("/current.db", "/preserved.db")]);
    assert.deepEqual(outcomes, [{ status: "rejected", reason: failure }]);
    assert.deepEqual(calls, [["/current.db", "/preserved.db"]]);
  });
}

for (const row of [{ id: 7, checksum: "sum" }, { id: "migration", checksum: null }]) {
  test(`ledger refuses a row with ${row.checksum === null ? "a null checksum" : "a non-string id"}`, async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "restore-invalid-ledger-"));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const file = path.join(dir, "content.db");
    const db = new Database(file);
    try {
      // No affinities: SQLite must preserve the hostile value's original type.
      db.exec("CREATE TABLE tovu_migrations (id, checksum, applied_at)");
      db.prepare("INSERT INTO tovu_migrations VALUES (?, ?, ?)").run(row.id, row.checksum, "2026-01-01");
    } finally { db.close(); }
    const before = await nodeRestoreFs.sha256(file);
    assert.deepEqual(compactionRecoverySqlitePorts({ database: "content" }).readLedger({ path: file }), { kind: "unreadable" });
    assert.equal(await nodeRestoreFs.sha256(file), before);
  });
}
