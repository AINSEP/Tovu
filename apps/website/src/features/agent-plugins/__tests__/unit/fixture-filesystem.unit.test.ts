import assert from 'node:assert/strict';
import test from 'node:test';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { forceRemove } from '../fixtures/force-remove.js';
import { installLegacyRevision } from '../fixtures/install-legacy-revision.js';
import { selectedPluginSourceRoot } from '../fixtures/bundled-source-root.js';
import { installSupportingFilesFixture } from '../fixtures/supporting-files.js';
import { AgentPluginInstallError } from '../../lifecycle.js';
import { harness } from '../fixtures/plugin-exports.js';

test('selected source root omits retired ids and disposes its owned directory', async () => {
  const fixture = await selectedPluginSourceRoot({ pluginIds: ['deploy', 'formspree', 'tovuize-site'] });
  try {
    assert.deepEqual(await readdir(fixture.root), []);
  } finally { await fixture.dispose(); }
  await assert.rejects(stat(fixture.root), { code: 'ENOENT' });
});

test('forceRemove unfreezes nested files, tolerates dangling symlinks and is idempotent', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'force-remove-contract-'));
  try {
    await mkdir(path.join(root, 'nested'));
    await writeFile(path.join(root, 'nested/file'), 'frozen');
    await symlink(path.join(root, 'absent'), path.join(root, 'dangling'));
    await chmod(path.join(root, 'nested/file'), 0o400);
    await chmod(path.join(root, 'nested'), 0o500);
    await chmod(root, 0o500);
    await forceRemove(root);
    await assert.rejects(stat(root), { code: 'ENOENT' });
    await forceRemove(root);
    await assert.rejects(stat(root), { code: 'ENOENT' });
  } finally { await forceRemove(root); }
});

test('legacy revision helper restores pruned bytes but preserves a still-present revision', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'legacy-contract-'));
  try {
    await mkdir(path.join(root, 'pruned'));
    await mkdir(path.join(root, 'retained'));
    await writeFile(path.join(root, 'pruned/manifest'), 'original revision');
    await writeFile(path.join(root, 'retained/manifest'), 'before install');
    const result = await installLegacyRevision({ packagesDir: root, install: async () => {
      await rm(path.join(root, 'pruned'), { recursive: true });
      await writeFile(path.join(root, 'retained/manifest'), 'installer result');
      return { pluginId: 'current' };
    } });
    assert.deepEqual(result, { pluginId: 'current' });
    assert.equal(await readFile(path.join(root, 'pruned/manifest'), 'utf8'), 'original revision');
    assert.equal(await readFile(path.join(root, 'retained/manifest'), 'utf8'), 'installer result');
  } finally { await forceRemove(root); }
});

test('legacy revision helper accepts a not-yet-created store and propagates installer failure', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'legacy-missing-'));
  try {
    const packagesDir = path.join(root, 'new-store');
    assert.equal(await installLegacyRevision({ packagesDir, install: async () => { await mkdir(packagesDir); return 'installed'; } }), 'installed');
    assert.deepEqual(await readdir(packagesDir), []);
    const failure = new Error('installer refused');
    await assert.rejects(installLegacyRevision({ packagesDir, install: async () => { throw failure; } }), error => error === failure);
  } finally { await forceRemove(root); }
});

test('legacy revision helper preserves filesystem errors other than missing paths', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'legacy-errors-'));
  try {
    const notDirectory = path.join(root, 'file');
    await writeFile(notDirectory, 'not a package store');
    let calls = 0;
    await assert.rejects(installLegacyRevision({ packagesDir: notDirectory, install: async () => { calls += 1; } }), { code: 'ENOTDIR' });
    assert.equal(calls, 0);
    const packagesDir = path.join(root, 'packages');
    await mkdir(path.join(packagesDir, 'old'), { recursive: true });
    await assert.rejects(installLegacyRevision({ packagesDir, install: async () => {
      await rm(path.join(packagesDir, 'old'), { recursive: true });
      await symlink('old', path.join(packagesDir, 'old'));
      return 'installed';
    } }), { code: 'ELOOP' });
  } finally { await forceRemove(root); }
});

test('supporting-files fixture installs binary overrides byte for byte and removes its package', async () => {
  const bytes = Uint8Array.from([0, 128, 255, 10]);
  const fixture = await installSupportingFilesFixture({}, { files: { 'skills/ui-ux-design/references/binary.bin': bytes } });
  try {
    assert.deepEqual(await readFile(path.join(fixture.skillRoot, 'references/binary.bin')), Buffer.from([0, 128, 255, 10]));
    assert.equal(fixture.installed.pluginId, 'ui-ux-design');
  } finally { await fixture.cleanup(); }
  await assert.rejects(stat(fixture.root), { code: 'ENOENT' });
});

test('supporting-files fixture preserves manifest refusal rather than returning a partial install', async () => {
  await assert.rejects(installSupportingFilesFixture({}, { files: { 'plugin.json': '{' } }), error =>
    error instanceof AgentPluginInstallError && error.code === 'MANIFEST_INVALID');
});

test('export fixture serves PNG and CSS through the asset contract without reading a template', async () => {
  const fixture = harness();
  assert.deepEqual(await fixture.source.readAsset!({ plugin: { pluginId: 'demo', packageRoot: '/not-exposed/demo' }, filename: 'components/mark.png' }), Uint8Array.from([137, 80, 78, 71, 255]));
  assert.equal(await fixture.source.readAsset!({ plugin: { pluginId: 'demo', packageRoot: '/not-exposed/demo' }, filename: 'components/button.css' }), '@layer plugin-exports {}');
  assert.equal(fixture.reads(), 0);
});
