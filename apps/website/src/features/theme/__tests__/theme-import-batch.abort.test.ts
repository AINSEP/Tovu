import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { ToolExecutionContext } from '@jini-ai/core';
import { applyBatchInputs } from '../../../assistant/batch-tool-inputs.js';
import { buildImportThemeFileRegistrations, type ImportThemeFileToolDeps } from '../import-theme-file-tool.js';
import { themeBatchFixture } from './theme-batch-fixture.js';

type ImportToolId = 'theme_import_file_from_url' | 'theme_import_local_file';
const TOOL_IDS: readonly ImportToolId[] = ['theme_import_file_from_url', 'theme_import_local_file'];
const FONT = Buffer.from([0x77, 0x4f, 0x46, 0x32, 0xff, 0xfe, 0x00, 0x80]);
const PREVIOUS = Buffer.concat([FONT, Buffer.from([0])]);
const INCOMING = [1, 2, 3].map(value => Buffer.concat([FONT, Buffer.from([value])]));
const ABANDONED = /abandoned before the next change/;

/** Include directories as well as bytes: cancellation must not leave an empty destination or trash tree. */
function themeSnapshot({ themeDir }: { themeDir: string }, _optional = {}) {
  return fs.readdirSync(themeDir, { recursive: true }).map(String).sort().map(relativePath => {
    const file = path.join(themeDir, relativePath);
    return { path: relativePath, bytes: fs.statSync(file).isFile() ? fs.readFileSync(file) : null };
  });
}

type SourceRead = { index: number; controller: AbortController; themeDir: string };

/** Real registrations, chained batches and filesystem; only source transport/root and permission ports are supplied. */
function importBatchFixture(
  { t, toolId }: { t: test.TestContext; toolId: ImportToolId },
  { onRead = () => {} }: { onRead?: (required: SourceRead) => void } = {},
) {
  const f = themeBatchFixture(t, { files: {} });
  const controller = new AbortController();
  t.after(() => controller.abort());
  INCOMING.forEach((bytes, index) => fs.writeFileSync(path.join(f.root, `source-${index + 1}.woff2`), bytes));
  let reads = 0;
  const httpSignals: Array<AbortSignal | undefined> = [];
  const sourceRead = (_required = {}, _optional = {}) => {
    const index = ++reads;
    onRead({ index, controller, themeDir: f.themeDir });
    const bytes = INCOMING[index - 1];
    assert.ok(bytes, 'a cancelled batch must not read another source');
    return bytes;
  };
  const deps: ImportThemeFileToolDeps = { ...f.deps, siteBinding: { dir: f.root },
    resolveRoots: () => {
      sourceRead();
      return { repo: f.root, site: f.root, custom: f.root };
    },
    mediaImportHttpClient: { send: async request => {
      httpSignals.push(request.signal);
      // A transport can complete successfully after Stop. Persistence must still refuse its result.
      return { status: 200, headers: {}, bodyText: '', bodyBytes: sourceRead(), bodyTruncated: false };
    } },
  };
  const registration = applyBatchInputs({ registrations: buildImportThemeFileRegistrations(deps) })
    .find(entry => entry.descriptor.id === toolId);
  assert.ok(registration);
  const item = ({ index, destination }: { index: number; destination: string }, _options = {}) => ({
    themeId: 'copy', path: destination,
    ...(toolId === 'theme_import_local_file' ? { root: 'custom', sourcePath: `source-${index}.woff2` }
      : { url: `https://fonts.example.test/source-${index}.woff2` }),
  });
  const run = ({ items }: { items: unknown[] }, _options = {}) => {
    const ctx: ToolExecutionContext = { executionId: 'import-batch', run: { id: 'run' }, principal: { id: 'owner' },
      input: { items }, signal: controller.signal };
    return registration.handler(ctx, {});
  };
  return { ...f, controller, item, run, runThemeTool: f.run, reads: () => reads, httpSignals };
}

function assertSourceBytes({ root }: { root: string }, _optional = {}) {
  INCOMING.forEach((bytes, index) => assert.deepEqual(fs.readFileSync(path.join(root, `source-${index + 1}.woff2`)), bytes));
}

for (const toolId of TOOL_IDS) {
  test(`${toolId}: an already stopped batch reads no source and creates no destination`, async t => {
    const f = importBatchFixture({ t, toolId });
    const before = themeSnapshot(f);
    f.controller.abort(new Error('owner stopped before batch preparation'));

    await assert.rejects(f.run({ items: [
      f.item({ index: 1, destination: 'assets/font.woff2' }),
      f.item({ index: 2, destination: 'other/font.woff2' }),
    ] }), ABANDONED);

    assert.equal(f.reads(), 0);
    assert.deepEqual(f.httpSignals, []);
    assert.deepEqual(themeSnapshot(f), before);
    assertSourceBytes(f);
  });

  for (const replace of [false, true]) {
    test(`${toolId}: Stop at the first source preserves ${replace ? 'existing bytes' : 'an absent destination'} and prevents both successors`, async t => {
      const f = importBatchFixture({ t, toolId }, { onRead: ({ controller }) => {
        controller.abort(new Error('owner stopped the first import'));
      } });
      if (replace) {
        fs.mkdirSync(path.join(f.themeDir, 'assets'));
        fs.writeFileSync(path.join(f.themeDir, 'assets/font.woff2'), PREVIOUS);
      }
      const before = themeSnapshot(f);

      await assert.rejects(f.run({ items: [
        f.item({ index: 1, destination: 'assets/font.woff2' }),
        f.item({ index: 2, destination: 'assets/font.woff2' }),
        f.item({ index: 3, destination: 'never/font.woff2' }),
      ] }), ABANDONED);

      assert.equal(f.reads(), 1, 'same-target and unrelated successors never read a source');
      assert.deepEqual(f.httpSignals, toolId === 'theme_import_file_from_url' ? [f.controller.signal] : []);
      assert.deepEqual(themeSnapshot(f), before, 'no bytes, directories or revisions change');
      assertSourceBytes(f);
    });
  }

  for (const sameTarget of [true, false]) {
    test(`${toolId}: Stop at a second ${sameTarget ? 'same-target' : 'different-target'} source keeps the first commit undoable and prevents the third import`, async t => {
      let committed: ReturnType<typeof themeSnapshot> | undefined;
      const f = importBatchFixture({ t, toolId }, { onRead: ({ index, controller, themeDir }) => {
        if (index !== 2) return;
        assert.deepEqual(fs.readFileSync(path.join(themeDir, 'assets/font.woff2')), INCOMING[0]);
        committed = themeSnapshot({ themeDir });
        controller.abort(new Error('owner stopped the second import'));
      } });
      fs.mkdirSync(path.join(f.themeDir, 'assets'));
      fs.writeFileSync(path.join(f.themeDir, 'assets/font.woff2'), PREVIOUS);

      await assert.rejects(f.run({ items: [
        f.item({ index: 1, destination: 'assets/font.woff2' }),
        f.item({ index: 2, destination: sameTarget ? 'assets/font.woff2' : 'other/font.woff2' }),
        f.item({ index: 3, destination: 'never/font.woff2' }),
      ] }), ABANDONED);

      assert.equal(f.reads(), 2, 'the third import never reads its source');
      assert.ok(committed, 'cancellation must occur after the first import committed');
      assert.deepEqual(themeSnapshot(f), committed, 'the cancelled import creates no second revision or destination');
      const revisions = committed.filter(entry => entry.bytes !== null && entry.path.startsWith('.trash/revisions/'));
      assert.equal(revisions.length, 1, 'only the first committed replacement retained a revision');
      assert.match(revisions[0]!.path, /\/assets\/font\.woff2$/);
      assert.deepEqual(revisions[0]!.bytes, PREVIOUS, 'the first import remains byte-for-byte undoable');
      assert.deepEqual(f.httpSignals, toolId === 'theme_import_file_from_url' ? [f.controller.signal, f.controller.signal] : []);
      assertSourceBytes(f);

      // Undo is a new execution: the stopped batch's signal cannot authorize further work.
      const displaced = await f.runThemeTool('theme_trash_file', { themeId: 'copy', path: 'assets/font.woff2' }) as { trashedPath: string };
      await f.runThemeTool('theme_restore_trashed_file', { themeId: 'copy', trashedPath: revisions[0]!.path });
      assert.deepEqual(fs.readFileSync(path.join(f.themeDir, 'assets/font.woff2')), PREVIOUS);
      assert.deepEqual(fs.readFileSync(path.join(f.themeDir, displaced.trashedPath)), INCOMING[0]);
    });
  }
}
