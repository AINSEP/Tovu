import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { compactionRecoverySqlitePorts, nodeRestoreFs, siteRestoreJournal } from '../compaction-recovery-ports.js';
import type { RestoreJournalEntry } from '../compaction-recovery.types.js';

test('recovery filesystem identifies symlinks without following them and distinguishes directories', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'restore-fs-kinds-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'copy.db');
  const alias = path.join(dir, 'alias.db');
  await fs.writeFile(file, 'owner bytes');
  await fs.symlink(file, alias);
  assert.equal(await nodeRestoreFs.lstatKind(file), 'file');
  assert.equal(await nodeRestoreFs.lstatKind(dir), 'other');
  assert.equal(await nodeRestoreFs.lstatKind(alias), 'symlink');
  await nodeRestoreFs.removeOwn(alias);
  assert.equal(await nodeRestoreFs.exists(alias), false);
  assert.equal(await fs.readFile(file, 'utf8'), 'owner bytes');
  await nodeRestoreFs.removeOwn(alias);
  assert.equal(await nodeRestoreFs.exists(file), true);
});

test('recovery filesystem propagates path errors and exclusive copy never overwrites an existing file', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'restore-fs-errors-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const source = path.join(dir, 'source.db');
  const destination = path.join(dir, 'retained.db');
  await fs.writeFile(source, 'source');
  await fs.writeFile(destination, 'retained');
  await assert.rejects(nodeRestoreFs.exists(path.join(source, 'child')), { code: 'ENOTDIR' });
  await assert.rejects(nodeRestoreFs.removeOwn(path.join(source, 'child')), { code: 'ENOTDIR' });
  await assert.rejects(nodeRestoreFs.sha256(path.join(dir, 'absent.db')), { code: 'ENOENT' });
  await assert.rejects(nodeRestoreFs.copyExclusive(source, destination), { code: 'EEXIST' });
  assert.equal(await fs.readFile(source, 'utf8'), 'source');
  assert.equal(await fs.readFile(destination, 'utf8'), 'retained');
});

test('restore journals persist each database separately and clearing content preserves chat', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'restore-journal-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const content = siteRestoreJournal({ dir, database: 'content' });
  const chat = siteRestoreJournal({ dir, database: 'chat' });
  assert.equal(await content.read(), undefined);
  const entry: RestoreJournalEntry = {
    v: 1, database: 'content', step: 'staged', mainPath: '/site/content.db', stagedPath: '/site/content.db.restore.partial',
    preservedPath: '/site/failed-content.db', recoveryCopyPath: '/site/copy-content.db', sha256: 'copy-proof',
    ledgerDigest: 'ledger-proof', oldMainIdentity: '1:2', stagedIdentity: '1:3', at: 47,
  };
  const chatEntry: RestoreJournalEntry = { ...entry, database: 'chat', mainPath: '/site/chat.db', at: 59 };
  await content.write(entry);
  await chat.write(chatEntry);
  assert.deepEqual(await siteRestoreJournal({ dir, database: 'content' }).read(), entry);
  assert.deepEqual(await siteRestoreJournal({ dir, database: 'chat' }).read(), chatEntry);
  await content.clear();
  assert.equal(await siteRestoreJournal({ dir, database: 'content' }).read(), undefined);
  assert.deepEqual(await siteRestoreJournal({ dir, database: 'chat' }).read(), chatEntry);
  assert.deepEqual(await fs.readdir(path.join(dir, 'ops')), ['compaction-restore.json']);
});

for (const text of ['{', '{"v":2,"entries":{}}', '{"v":1,"entries":null}', '{"v":1,"entries":"wrong"}']) {
  test(`a damaged restore journal refuses writes and preserves its bytes: ${text}`, async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'restore-damaged-journal-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const ops = path.join(dir, 'ops');
    await fs.mkdir(ops);
    const file = path.join(ops, 'compaction-restore.json');
    await fs.writeFile(file, text);
    const journal = siteRestoreJournal({ dir, database: 'content' });
    assert.equal(await journal.read(), 'damaged');
    await assert.rejects(journal.clear(), { message: `The restore record ${file} is damaged; it needs a person before anything else is written.` });
    assert.equal(await fs.readFile(file, 'utf8'), text);
    assert.deepEqual(await fs.readdir(ops), ['compaction-restore.json']);
  });
}

test('the chat recovery port reads its own ledger in applied order and rejects non-string ids or checksums', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'restore-chat-ledger-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'chat.db');
  const db = new Database(file);
  t.after(() => { if (db.open) db.close(); });
  db.exec('CREATE TABLE tovu_chat_migrations (id, checksum, applied_at); CREATE TABLE tovu_migrations (id, checksum, applied_at)');
  db.prepare('INSERT INTO tovu_migrations VALUES (?, ?, ?)').run('content-only', 'wrong-ledger', 0);
  const insert = db.prepare('INSERT INTO tovu_chat_migrations VALUES (?, ?, ?)');
  insert.run('late', 'sum-late', 30);
  insert.run('tie-b', 'sum-b', 10);
  insert.run('tie-a', 'sum-a', 10);
  const ports = compactionRecoverySqlitePorts({ database: 'chat' });
  assert.deepEqual(ports.readLedger({ path: file }), { kind: 'ok', steps: [
    { id: 'tie-a', checksum: 'sum-a' }, { id: 'tie-b', checksum: 'sum-b' }, { id: 'late', checksum: 'sum-late' },
  ] });
  db.prepare('UPDATE tovu_chat_migrations SET checksum = ? WHERE id = ?').run(42, 'tie-b');
  assert.deepEqual(ports.readLedger({ path: file }), { kind: 'unreadable' });
  db.prepare('UPDATE tovu_chat_migrations SET checksum = ?, id = ? WHERE id = ?').run('sum-b', 42, 'tie-b');
  assert.deepEqual(ports.readLedger({ path: file }), { kind: 'unreadable' });
  db.close();
});

test('the recovery journal propagates I/O errors rather than treating an unreadable record as absent', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'restore-journal-io-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dir, 'ops'), 'not a directory');
  const journal = siteRestoreJournal({ dir, database: 'content' });
  await assert.rejects(journal.read(), { code: 'ENOTDIR' });
  await assert.rejects(journal.clear(), { code: 'ENOTDIR' });
  assert.equal(await fs.readFile(path.join(dir, 'ops'), 'utf8'), 'not a directory');
});
