import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { ToolExecutionContext } from '@jini-ai/core';
import { applyBatchInputs } from '../../../assistant/batch-tool-inputs.js';
import { buildImportThemeFileRegistrations, importThemeFileAgentToolCatalog } from '../import-theme-file-tool.js';
import { MAX_THEME_FILE_BYTES } from '../theme-files.js';
import { themeBatchFixture } from './theme-batch-fixture.js';

type ImportResult = { previousRevision?: { trashedPath: string; note: string }; status: string; errors: string[] };
type ImportToolId = 'theme_import_file_from_url' | 'theme_import_local_file';
const FONT = Buffer.from([0x77, 0x4f, 0x46, 0x32, 0xff, 0xfe, 0x00, 0x80]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe, 0x00, 0x80]);
const URL_INPUT = { themeId: 'copy', path: 'assets/font.woff2', url: 'https://fonts.example.test/font.woff2' };

/** Real registrations and filesystem; only the bounded HTTP response and permission port are fakes. */
function importFixture(
  { t, incoming }: { t: test.TestContext; incoming: Buffer[] }, _optional = {},
) {
  const f = themeBatchFixture(t, { files: {} });
  fs.mkdirSync(path.join(f.themeDir, 'assets'));
  const deps = { ...f.deps, siteBinding: { dir: f.root },
    resolveRoots: () => ({ repo: f.root, site: f.root, custom: f.root }),
    mediaImportHttpClient: { send: async () => {
      const bodyBytes = incoming.shift();
      assert.ok(bodyBytes, 'unexpected asset fetch');
      return { status: 200, headers: {}, bodyText: '', bodyBytes, bodyTruncated: false };
    } },
  };
  const registrations = applyBatchInputs({ registrations: buildImportThemeFileRegistrations(deps) });
  const runImport = ({ toolId, input }: { toolId: ImportToolId; input: unknown }, _options = {}) => {
    const ctx: ToolExecutionContext = { executionId: 'import', run: { id: 'run' }, principal: { id: 'owner' },
      input, signal: new AbortController().signal };
    return registrations.find(r => r.descriptor.id === toolId)!.handler(ctx, {});
  };
  const readBytes = ({ file }: { file: string }, _options = {}) => fs.readFileSync(path.join(f.themeDir, file));
  return { ...f, deps, runImport, readBytes };
}

test('a URL replacement exposes an oversized binary revision and its instructions undo without decoding either version', async t => {
  const f = importFixture({ t, incoming: [FONT] });
  const previous = Buffer.alloc(MAX_THEME_FILE_BYTES + 1, 0xff);
  previous.set(FONT);
  fs.writeFileSync(path.join(f.themeDir, URL_INPUT.path), previous);
  const result = await f.runImport({ toolId: 'theme_import_file_from_url', input: URL_INPUT }) as ImportResult;
  assert.ok(result.previousRevision, 'a replacement must expose its own retained revision');
  const { trashedPath, note } = result.previousRevision;
  assert.match(trashedPath, /^\.trash\/revisions\/\d+\/assets\/font\.woff2$/);
  assert.match(note, /theme_trash_file.*assets\/font\.woff2.*theme_restore_trashed_file/);
  assert.ok(note.includes(trashedPath));
  assert.match(note, /same themeId/);
  assert.doesNotMatch(note, /theme_read_file|theme_write_file/);
  assert.deepEqual(f.readBytes({ file: trashedPath }), previous);
  assert.deepEqual(f.readBytes({ file: URL_INPUT.path }), FONT);

  const displaced = await f.run('theme_trash_file', { themeId: 'copy', path: URL_INPUT.path }) as { trashedPath: string };
  await f.run('theme_restore_trashed_file', { themeId: 'copy', trashedPath });
  assert.deepEqual(f.readBytes({ file: URL_INPUT.path }), previous);
  assert.deepEqual(f.readBytes({ file: displaced.trashedPath }), FONT);
  assert.equal(result.status, f.deps.themes[0]!.status);
  assert.deepEqual(result.errors, f.deps.themes[0]!.errors);
});

test('a local image replacement exposes the previous bytes and leaves its source unchanged', async t => {
  const f = importFixture({ t, incoming: [] });
  const previous = Buffer.concat([PNG, Buffer.from([0xff, 0x00])]);
  fs.writeFileSync(path.join(f.themeDir, 'assets/logo.png'), previous);
  fs.writeFileSync(path.join(f.root, 'logo.png'), PNG);
  const result = await f.runImport({ toolId: 'theme_import_local_file', input: {
    themeId: 'copy', path: 'assets/logo.png', root: 'custom', sourcePath: 'logo.png',
  } }) as ImportResult;
  assert.ok(result.previousRevision);
  assert.deepEqual(f.readBytes({ file: result.previousRevision.trashedPath }), previous);
  assert.deepEqual(f.readBytes({ file: 'assets/logo.png' }), PNG);
  assert.deepEqual(fs.readFileSync(path.join(f.root, 'logo.png')), PNG);
});

test('ordered binary import batch results identify the bytes immediately before each replacement', async t => {
  const first = Buffer.concat([FONT, Buffer.from([1])]);
  const second = Buffer.concat([FONT, Buffer.from([2])]);
  const f = importFixture({ t, incoming: [first, second] });
  fs.writeFileSync(path.join(f.themeDir, URL_INPUT.path), FONT);
  const batch = await f.runImport({ toolId: 'theme_import_file_from_url', input: { items: [URL_INPUT, { ...URL_INPUT, url: 'https://fonts.example.test/font-v2.woff2' }] } }) as {
    results: Array<{ ok: boolean; result: ImportResult }>;
  };
  assert.deepEqual(batch.results.map(item => item.ok), [true, true]);
  const revisions = batch.results.map(item => {
    assert.ok(item.result.previousRevision);
    return item.result.previousRevision.trashedPath;
  });
  assert.equal(new Set(revisions).size, 2);
  assert.deepEqual(revisions.map(file => f.readBytes({ file })), [FONT, first]);
  assert.deepEqual(f.readBytes({ file: URL_INPUT.path }), second);
});

test('binary undo instructions use the canonical asset path when the import used dot segments', async t => {
  const f = importFixture({ t, incoming: [FONT] });
  const previous = Buffer.concat([FONT, Buffer.from([0xff])]);
  fs.writeFileSync(path.join(f.themeDir, URL_INPUT.path), previous);
  const result = await f.runImport({ toolId: 'theme_import_file_from_url', input: {
    ...URL_INPUT, path: 'assets/./font.woff2',
  } }) as ImportResult;
  assert.ok(result.previousRevision);
  assert.match(result.previousRevision.note, /theme_trash_file at 'assets\/font\.woff2'/);
  assert.doesNotMatch(result.previousRevision.note, /assets\/\.\/font/);
  await f.run('theme_trash_file', { themeId: 'copy', path: 'assets/font.woff2' });
  await f.run('theme_restore_trashed_file', { themeId: 'copy', trashedPath: result.previousRevision.trashedPath });
  assert.deepEqual(f.readBytes({ file: URL_INPUT.path }), previous);
});

test('a newly imported asset has no previousRevision property or revision directory', async t => {
  const f = importFixture({ t, incoming: [FONT] });
  const result = await f.runImport({ toolId: 'theme_import_file_from_url', input: URL_INPUT }) as ImportResult;
  assert.equal(Object.hasOwn(result, 'previousRevision'), false);
  assert.equal(fs.existsSync(path.join(f.themeDir, '.trash/revisions')), false);
  assert.deepEqual(f.readBytes({ file: URL_INPUT.path }), FONT);
});

test('a refused binary replacement preserves destination bytes and creates no revision', async t => {
  const f = importFixture({ t, incoming: [PNG] });
  fs.writeFileSync(path.join(f.themeDir, URL_INPUT.path), FONT);
  await assert.rejects(f.runImport({ toolId: 'theme_import_file_from_url', input: URL_INPUT }), /needs a \.png extension/);
  assert.deepEqual(f.readBytes({ file: URL_INPUT.path }), FONT);
  assert.equal(fs.existsSync(path.join(f.themeDir, '.trash/revisions')), false);
});

test('an external asset change during a download refuses the import without creating a revision', async t => {
  const f = importFixture({ t, incoming: [] });
  fs.writeFileSync(path.join(f.themeDir, URL_INPUT.path), FONT);
  const external = Buffer.concat([FONT, Buffer.from([0xff])]);
  f.deps.mediaImportHttpClient.send = async () => {
    fs.writeFileSync(path.join(f.themeDir, URL_INPUT.path), external);
    return { status: 200, headers: {}, bodyText: '', bodyBytes: FONT, bodyTruncated: false };
  };
  await assert.rejects(f.runImport({ toolId: 'theme_import_file_from_url', input: URL_INPUT }), /changed after it was read/);
  assert.deepEqual(f.readBytes({ file: URL_INPUT.path }), external);
  assert.equal(fs.existsSync(path.join(f.themeDir, '.trash/revisions')), false);
});

test('binary import discovery explains the returned revision and byte-preserving restore tools', () => {
  // Discovery must offer the same usable instructions as the successful replacement result.
  for (const entry of importThemeFileAgentToolCatalog) {
    assert.match(entry.description, /previousRevision/);
    assert.match(entry.description, /theme_trash_file.*theme_restore_trashed_file/);
  }
});
