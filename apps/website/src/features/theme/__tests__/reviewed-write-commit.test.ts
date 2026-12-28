import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runReviewedThemeFileWrite } from '@jini-ai/cms/themes/files/reviewed-write';
import { readThemeFileVersion } from "@jini-ai/cms/themes/files/atomic-write";
import { themeFileWritePorts } from "../theme-file-write-ports.js";
import { writeThemeFile } from "../theme-file-writing.js";

/** @file A reviewed write reports the version it committed, taken from its own temp file, never from a re-read. */

function themeFolder(t: test.TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reviewed-write-'));
  const themeDir = path.join(root, 'copy');
  fs.mkdirSync(themeDir);
  fs.writeFileSync(path.join(themeDir, 'p.css'), 'old');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, themeDir, file: { themeDir, themesRoot: root, relativePath: 'p.css' } };
}

test('the committed version is the SHA-256 of the bytes the write published', async t => {
  const { file, themeDir } = themeFolder(t);
  const prepared = { file, ...readThemeFileVersion({ ...file, ports: themeFileWritePorts }) };
  const { result, committedVersion } = await runReviewedThemeFileWrite({ prepared, run: async () => { writeThemeFile({ ...file, content: 'new' }); return 'handler result'; } });
  assert.equal(result, 'handler result');
  assert.equal(committedVersion, createHash('sha256').update('new').digest('hex'));
  assert.equal(committedVersion, readThemeFileVersion({ ...file, themeDir, ports: themeFileWritePorts }).version);
});

test('a handler that writes nothing commits nothing', async t => {
  const { file } = themeFolder(t);
  const prepared = { file, ...readThemeFileVersion({ ...file, ports: themeFileWritePorts }) };
  const { committedVersion } = await runReviewedThemeFileWrite({ prepared, run: async () => 'no write' });
  assert.equal(committedVersion, undefined);
});

test('a write that fails the pin commits nothing and the error propagates', async t => {
  const { file } = themeFolder(t);
  const prepared = { file, ...readThemeFileVersion({ ...file, ports: themeFileWritePorts }) };
  fs.writeFileSync(path.join(file.themeDir, 'p.css'), 'foreign');
  await assert.rejects(runReviewedThemeFileWrite({ prepared, run: async () => { writeThemeFile({ ...file, content: 'new' }); } }), /changed after it was read/);
  assert.equal(fs.readFileSync(path.join(file.themeDir, 'p.css'), 'utf8'), 'foreign');
});

test('a write outside any reviewed scope behaves as before', t => {
  const { file } = themeFolder(t);
  writeThemeFile({ ...file, content: 'plain' });
  assert.equal(fs.readFileSync(path.join(file.themeDir, 'p.css'), 'utf8'), 'plain');
});

test('a retention cleanup failure reports the error and preserves the saved replacement', t => {
  const { file, themeDir } = themeFolder(t);
  const revisionRoot = path.join(fs.realpathSync(themeDir), '.trash', 'revisions');
  for (let revision = 1; revision <= 20; revision++) {
    const directory = path.join(revisionRoot, String(revision));
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, file.relativePath), 'retained');
  }

  const oldest = path.join(revisionRoot, '1', file.relativePath);
  const failure = new Error('revision cleanup temporarily unavailable');
  const originalRm = fs.rmSync;
  const remove = t.mock.method(fs, 'rmSync', (target: fs.PathLike, options?: fs.RmOptions) => {
    // Fail only the first retention deletion, after the replacement was committed.
    if (target === oldest) throw failure;
    originalRm(target, options);
  });
  const warn = t.mock.method(console, 'warn', () => {});
  syncBuiltinESMExports();
  try {
    assert.equal(writeThemeFile({ ...file, content: 'saved' }, { now: () => 21 }), path.join(fs.realpathSync(themeDir), file.relativePath));
    assert.equal(fs.readFileSync(path.join(themeDir, file.relativePath), 'utf8'), 'saved');
    assert.equal(fs.readFileSync(path.join(revisionRoot, '21', file.relativePath), 'utf8'), 'old');
    assert.deepEqual(warn.mock.calls.map(call => call.arguments), [
      ['[theme-files] File saved; revision cleanup failed and will retry on the next replacement.', failure],
    ]);
  } finally {
    remove.mock.restore();
    syncBuiltinESMExports();
  }
  writeThemeFile({ ...file, content: 'next' }, { now: () => 22 });
  assert.equal(fs.existsSync(oldest), false);
  assert.equal(fs.readFileSync(path.join(revisionRoot, '22', file.relativePath), 'utf8'), 'saved');
});
