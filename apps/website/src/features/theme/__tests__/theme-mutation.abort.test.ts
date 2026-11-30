import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { ToolExecutionContext, ToolRegistration } from '@jini-ai/core';
import { InMemoryPresentationSettingsRepo } from '../../presentation/index.js';
import { createFakeClock } from '../../../__tests__/support/fake-clock.js';
import { buildDuplicateThemeRegistrations, type DuplicateThemeToolDeps } from '../duplicate-theme-tool.js';
import { themeBatchFixture } from './theme-batch-fixture.js';

/** Compare folders as well as bytes, including originals, revisions and unpublished staging trees. */
function snapshot({ root }: { root: string }, _optional = {}) {
  return fs.readdirSync(root, { recursive: true }).map(String).sort().map(relativePath => {
    const file = path.join(root, relativePath);
    return { path: relativePath, bytes: fs.statSync(file).isFile() ? fs.readFileSync(file) : null };
  });
}

function fixture({ t }: { t: test.TestContext }, _optional = {}) {
  const f = themeBatchFixture(t, { files: { 'a.css': 'old a', 'b.css': 'old b', 'c.css': 'old c' } });
  const originalDir = path.join(f.root, '__original-themes__', 'static', 'copy');
  fs.mkdirSync(originalDir, { recursive: true });
  fs.copyFileSync(path.join(f.themeDir, 'theme.json'), path.join(originalDir, 'theme.json'));
  for (const name of ['a', 'b', 'c']) fs.writeFileSync(path.join(originalDir, `${name}.css`), `original ${name}`);
  const controller = new AbortController();
  t.after(() => controller.abort());
  return { ...f, originalDir, controller };
}

function execute(
  { registrations, toolId, input, signal }: {
    registrations: ToolRegistration[]; toolId: string; input: unknown; signal: AbortSignal;
  }, _optional = {},
) {
  const registration = registrations.find(entry => entry.descriptor.id === toolId);
  assert.ok(registration, `${toolId} must be registered`);
  const ctx: ToolExecutionContext = { executionId: 'theme-stop', run: { id: 'run' }, principal: { id: 'owner' }, input, signal };
  return registration.handler(ctx, { emitSurface: async () => assert.fail('unexpected confirmation inside the mutation handler') });
}

const replacements = [
  { toolId: 'theme_write_file', fields: { content: 'new a' }, expected: 'new a' },
  { toolId: 'theme_edit_file', fields: { oldString: 'old a', newString: 'new a' }, expected: 'new a' },
  { toolId: 'theme_reset_file', fields: {}, expected: 'original a' },
];

for (const { toolId, fields, expected } of replacements) {
  test(`${toolId}: Stop during final authorization preserves all bytes and revisions; a fresh run can retry`, async t => {
    const f = fixture({ t });
    const before = snapshot(f);
    const reason = new Error(`owner stopped ${toolId} during final authorization`);
    let authorizations = 0;
    f.deps.authorize = async () => {
      // The first check prepares the version pin; the second belongs to the actual write handler.
      if (++authorizations === 2) f.controller.abort(reason);
      return { allowed: true, reason: 'matched' };
    };
    await assert.rejects(execute({ registrations: f.registrations, toolId,
      input: { themeId: 'copy', path: 'a.css', ...fields }, signal: f.controller.signal }), error => error === reason);
    assert.equal(authorizations, 2);
    assert.deepEqual(snapshot(f), before, 'Stop creates no file, directory or revision');

    await f.run(toolId, { themeId: 'copy', path: 'a.css', ...fields });
    assert.equal(f.read('a.css'), expected, 'a fresh execution remains usable after Stop');
  });
}

test('theme_reset_file: Stop at the second batch write retains the first revision and prevents both later resets', async t => {
  const f = fixture({ t });
  let authorizations = 0;
  let committed: ReturnType<typeof snapshot> | undefined;
  f.deps.authorize = async () => {
    // All three items prepare first; calls four and five authorize their actual writes.
    if (++authorizations === 5) {
      assert.equal(f.read('a.css'), 'original a');
      committed = snapshot(f);
      f.controller.abort(new Error('owner stopped the second reset'));
    }
    return { allowed: true, reason: 'matched' };
  };
  await assert.rejects(execute({ registrations: f.registrations, toolId: 'theme_reset_file',
    input: { items: ['a', 'b', 'c'].map(name => ({ themeId: 'copy', path: `${name}.css` })) },
    signal: f.controller.signal }), /abandoned before the next change/);
  assert.equal(authorizations, 5, 'the third reset never reaches its write authorization');
  assert.ok(committed);
  assert.deepEqual(snapshot(f), committed, 'the cancelled reset cannot add a revision or replace b.css');
  const revisions = committed.filter(entry => entry.bytes !== null && entry.path.includes('/.trash/revisions/'));
  assert.equal(revisions.length, 1);
  assert.deepEqual(revisions[0]!.bytes, Buffer.from('old a'));
  assert.equal(f.read('b.css'), 'old b');
  assert.equal(f.read('c.css'), 'old c');

  const displaced = await f.run('theme_trash_file', { themeId: 'copy', path: 'a.css' }) as { trashedPath: string };
  await f.run('theme_restore_trashed_file', { themeId: 'copy', trashedPath: revisions[0]!.path.slice('copy/'.length) });
  assert.equal(f.read('a.css'), 'old a', 'the earlier committed reset stays undoable in a fresh execution');
  assert.equal(f.read(displaced.trashedPath), 'original a');
});

for (const stopAt of ['before call', 'copy permission', 'activation permission'] as const) {
  test(`theme_duplicate: Stop at ${stopAt} creates no copy, original or preview refresh`, async t => {
    const f = fixture({ t });
    const before = snapshot(f);
    const reason = new Error(`owner stopped duplication at ${stopAt}`);
    const presentationRepo = new InMemoryPresentationSettingsRepo({}, { initialRows: [
      { workspaceId: 'ws', activeThemeId: 'none', updatedAt: '2026-10-05T00:00:00.000Z' },
    ] });
    const saved = await presentationRepo.findByWorkspaceId({ workspaceId: 'ws' });
    const permissions: string[] = [];
    const deps: DuplicateThemeToolDeps = { ...f.deps, presentationRepo,
      clock: createFakeClock({ startIso: '2026-10-06T00:00:00.000Z' }),
      authorize: async request => {
        permissions.push(request.permission);
        if (permissions.length === (stopAt === 'activation permission' ? 2 : 1)) f.controller.abort(reason);
        return { allowed: true, reason: 'matched' };
      },
    };
    if (stopAt === 'before call') f.controller.abort(reason);
    await assert.rejects(execute({ registrations: buildDuplicateThemeRegistrations(deps), toolId: 'theme_duplicate',
      input: { sourceThemeId: 'copy', newName: 'New theme', newId: 'new-theme', activate: stopAt === 'activation permission' },
      signal: f.controller.signal }), error => error === reason);
    assert.deepEqual(permissions, stopAt === 'activation permission' ? ['theme.edit', 'theme.set'] : ['theme.edit']);
    assert.deepEqual(snapshot(f), before);
    assert.deepEqual(deps.themes.map(theme => theme.manifest.id), ['copy']);
    assert.deepEqual(await presentationRepo.findByWorkspaceId({ workspaceId: 'ws' }), saved);
  });
}
