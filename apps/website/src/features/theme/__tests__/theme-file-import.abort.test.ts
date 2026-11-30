import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { ToolExecutionContext } from '@jini-ai/core';
import { buildImportThemeFileRegistrations } from '../import-theme-file-tool.js';
import { importThemeFileFromLocalFile } from '../theme-file-import.js';
import { themeBatchFixture } from './theme-batch-fixture.js';

const FONT = Buffer.from([0x77, 0x4f, 0x46, 0x32, 0xff, 0xfe, 0x00, 0x80]);
const PREVIOUS = Buffer.concat([FONT, Buffer.from([0x01])]);

/** Real guarded source reads and theme persistence; cancellation timing uses no sleeps or mocks. */
function localImportFixture({ t }: { t: test.TestContext }, _optional = {}) {
  const rootPath = fs.mkdtempSync(path.join(os.tmpdir(), 'theme-import-abort-'));
  const themeDir = path.join(rootPath, 'theme');
  fs.mkdirSync(themeDir);
  fs.writeFileSync(path.join(rootPath, 'font.woff2'), FONT);
  t.after(() => fs.rmSync(rootPath, { recursive: true, force: true }));
  return { rootPath, themeDir, themesRoot: rootPath, sourcePath: 'font.woff2' };
}

test('local theme import refuses an already aborted read before touching a missing source', async t => {
  const f = localImportFixture({ t });
  const controller = new AbortController();
  const reason = new DOMException('owner stopped theme import', 'AbortError');
  controller.abort(reason);

  await assert.rejects(importThemeFileFromLocalFile({ ...f, sourcePath: 'missing.woff2',
    relativePath: 'assets/font.woff2' }, { signal: controller.signal }), error => error === reason);
  assert.deepEqual(fs.readdirSync(f.themeDir), []);
});

for (const replace of [false, true]) {
  test(`local theme import cancelled during its source read preserves ${replace ? 'the previous bytes' : 'an absent destination'}`, async t => {
    const f = localImportFixture({ t });
    const relativePath = 'assets/font.woff2';
    const target = path.join(f.themeDir, relativePath);
    if (replace) {
      fs.mkdirSync(path.dirname(target));
      fs.writeFileSync(target, PREVIOUS);
    }
    const before = fs.readdirSync(f.themeDir, { recursive: true });
    const controller = new AbortController();
    const reason = new DOMException('owner stopped theme import', 'AbortError');

    const importing = importThemeFileFromLocalFile({ ...f, relativePath }, { signal: controller.signal });
    // The source read yields before persistence; cancel in the same turn, before its continuation.
    controller.abort(reason);

    await assert.rejects(importing, error => error === reason);
    assert.deepEqual(fs.readdirSync(f.themeDir, { recursive: true }), before, 'no directory, temp file or revision is created');
    assert.equal(fs.existsSync(target), replace);
    if (replace) assert.deepEqual(fs.readFileSync(target), PREVIOUS);
    assert.deepEqual(fs.readFileSync(path.join(f.rootPath, f.sourcePath)), FONT);
  });
}

test('local theme import tool forwards cancellation that arrives after its initial abort check', async t => {
  const f = themeBatchFixture(t, { files: {} });
  fs.writeFileSync(path.join(f.root, 'font.woff2'), FONT);
  fs.mkdirSync(path.join(f.themeDir, 'assets'));
  const target = path.join(f.themeDir, 'assets/font.woff2');
  fs.writeFileSync(target, PREVIOUS);
  const before = fs.readdirSync(f.themeDir, { recursive: true });
  const controller = new AbortController();
  const reason = new DOMException('owner stopped theme import', 'AbortError');
  let rootReads = 0;
  const deps = { ...f.deps, siteBinding: { dir: f.root },
    resolveRoots: () => {
      rootReads++;
      // Root resolution happens after the tool's first check, before it calls the local importer.
      controller.abort(reason);
      return { repo: f.root, site: f.root, custom: f.root };
    },
    mediaImportHttpClient: { send: async () => assert.fail('a local import must not use HTTP') },
  };
  const registration = buildImportThemeFileRegistrations(deps).find(r => r.descriptor.id === 'theme_import_local_file');
  assert.ok(registration);
  const ctx: ToolExecutionContext = { executionId: 'import', run: { id: 'run' }, principal: { id: 'owner' },
    input: { themeId: 'copy', path: 'assets/font.woff2', root: 'custom', sourcePath: 'font.woff2' }, signal: controller.signal };

  await assert.rejects(registration.handler(ctx, {}), error => error === reason);
  assert.equal(rootReads, 1, 'cancellation occurred inside source resolution');
  assert.deepEqual(fs.readFileSync(target), PREVIOUS);
  assert.deepEqual(fs.readdirSync(f.themeDir, { recursive: true }), before);
  assert.deepEqual(fs.readFileSync(path.join(f.root, 'font.woff2')), FONT);
});
