import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { edit, themeBatchFixture } from './theme-batch-fixture.js';

type Revision = { trashedPath: string; note: string };
type EditResult = { previousRevision?: Revision; occurrencesReplaced: number };
type BatchResult = { results: Array<{ ok: boolean; result: EditResult }> };

test('a targeted edit returns a readable revision that restores the exact previous bytes', async t => {
  const original = '/* café 😀 */\r\nbody { color: red; }\r\n';
  const f = themeBatchFixture(t, { files: { 'p.css': original } });
  const changed = await f.run('theme_edit_file', edit('p.css', 'red', 'blue')) as EditResult;
  assert.equal(f.read('p.css'), original.replace('red', 'blue'));
  assert.ok(changed.previousRevision, 'a changed edit must expose its retained revision');
  assert.match(changed.previousRevision.trashedPath, /^\.trash\/revisions\/\d+\/p\.css$/);
  assert.equal(changed.previousRevision.note,
    `Read the previous bytes with theme_read_file at '${changed.previousRevision.trashedPath}' and write them back to 'p.css' with theme_write_file to undo.`);

  const previous = await f.run('theme_read_file', { themeId: 'copy', path: changed.previousRevision.trashedPath }) as { content: string };
  assert.equal(previous.content, original);
  await f.run('theme_write_file', { themeId: 'copy', path: 'p.css', content: previous.content });
  assert.deepEqual(fs.readFileSync(path.join(f.themeDir, 'p.css')), Buffer.from(original));
});

test('replaceAll exposes the whole original file rather than only the replaced substring', async t => {
  const original = 'a { color: red; } b { color: red; }';
  const f = themeBatchFixture(t, { files: { 'p.css': original } });
  const changed = await f.run('theme_edit_file', { ...edit('p.css', 'red', 'blue'), replaceAll: true }) as EditResult;
  assert.equal(changed.occurrencesReplaced, 2);
  assert.equal(f.read('p.css'), 'a { color: blue; } b { color: blue; }');
  assert.ok(changed.previousRevision);
  assert.equal(f.read(changed.previousRevision.trashedPath), original);
});

test('an explicit edit that empties a file exposes its recoverable prior contents', async t => {
  const f = themeBatchFixture(t, { files: { 'p.css': 'body { color: red; }' } });
  const changed = await f.run('theme_edit_file', {
    ...edit('p.css', 'body { color: red; }', ''), intent: 'delete',
  }) as EditResult;
  assert.equal(f.read('p.css'), '');
  assert.ok(changed.previousRevision);
  assert.equal(f.read(changed.previousRevision.trashedPath), 'body { color: red; }');
});

test('ordered batch edits each return the revision immediately before their own write', async t => {
  const f = themeBatchFixture(t, { files: { 'p.css': 'a b c' } });
  const batch = await f.run('theme_edit_file', { items: [
    edit('p.css', 'a', 'A'), edit('p.css', 'b', 'B'), edit('p.css', 'c', 'C'),
  ] }) as BatchResult;
  assert.deepEqual(batch.results.map(item => item.ok), [true, true, true]);
  const revisions = batch.results.map(item => {
    assert.ok(item.result.previousRevision);
    return item.result.previousRevision.trashedPath;
  });
  assert.equal(new Set(revisions).size, 3);
  assert.deepEqual(revisions.map(file => f.read(file)), ['a b c', 'A b c', 'A B c']);
  assert.equal(f.read('p.css'), 'A B C');
});

test('a byte-identical edit returns no undo handle and creates no revision', async t => {
  const f = themeBatchFixture(t, { files: { 'p.css': 'a b' } });
  const inode = fs.statSync(path.join(f.themeDir, 'p.css')).ino;
  const unchanged = await f.run('theme_edit_file', edit('p.css', 'a', 'a')) as EditResult;
  assert.equal(unchanged.previousRevision, undefined);
  assert.equal(Object.hasOwn(unchanged, 'previousRevision'), false);
  assert.equal(fs.existsSync(path.join(f.themeDir, '.trash', 'revisions')), false);
  assert.equal(fs.statSync(path.join(f.themeDir, 'p.css')).ino, inode);
  assert.equal(f.read('p.css'), 'a b');
});

test('a no-op batch item creates no revision and leaves the next changed edit undoable', async t => {
  const f = themeBatchFixture(t, { files: { 'p.css': 'a b' } });
  const batch = await f.run('theme_edit_file', { items: [
    edit('p.css', 'a', 'a'), edit('p.css', 'b', 'B'),
  ] }) as BatchResult;
  assert.deepEqual(batch.results.map(item => item.ok), [true, true]);
  assert.equal(Object.hasOwn(batch.results[0]!.result, 'previousRevision'), false);
  const changed = batch.results[1]!.result;
  assert.ok(changed.previousRevision);
  assert.equal(f.read(changed.previousRevision.trashedPath), 'a b');
  assert.equal(fs.readdirSync(path.join(f.themeDir, '.trash', 'revisions')).length, 1);
  assert.equal(f.read('p.css'), 'a B');
});

test('a rejected ambiguous edit leaves bytes and revision storage untouched', async t => {
  const f = themeBatchFixture(t, { files: { 'p.css': 'red red' } });
  await assert.rejects(f.run('theme_edit_file', edit('p.css', 'red', 'blue')), /oldString matches 2 times/);
  assert.equal(f.read('p.css'), 'red red');
  assert.equal(fs.existsSync(path.join(f.themeDir, '.trash', 'revisions')), false);
});
