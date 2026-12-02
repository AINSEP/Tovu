/** s5: path spelling never grants access; only the site or the persisted human selection can. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setCustomFsRoot } from '@jini-ai/cms/fs-files/custom-root-store';
import { FS_FOLDER_READ_RECOVERY } from '@tovu/contracts/fs-folder-recovery';
import { resolveSiteFileRequest } from '../site-file-request.js';

test('picked-folder relative, absolute and home-relative paths resolve to the same guarded read', t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 's5-picked-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const site = path.join(base, 'site');
  const picked = path.join(base, 'Additional Assets');
  fs.mkdirSync(site); fs.mkdirSync(picked);
  fs.writeFileSync(path.join(picked, 'logo.svg'), '<svg/>');
  const routeDeps = { workspaceId: 'ws', siteBinding: { dir: site }, resolveRoots: () => ({ site, custom: picked, repo: base }) };
  const expected = { rootPath: fs.realpathSync(picked), relativePath: 'logo.svg' };
  for (const source of ['logo.svg', path.join(picked, 'logo.svg'), '~/Additional Assets/logo.svg']) {
    assert.deepEqual(resolveSiteFileRequest({ routeDeps, root: 'custom', relativePath: source }, { homeDir: base }), expected);
  }
  assert.deepEqual(resolveSiteFileRequest({ routeDeps, root: 'site' }), { rootPath: fs.realpathSync(site), relativePath: '.' });
  for (const source of ['../unpicked.svg', path.join(base, 'unpicked.svg'), '.env']) {
    assert.throws(() => resolveSiteFileRequest({ routeDeps, root: 'custom', relativePath: source }), /folder button.*root.*custom/);
  }
  assert.throws(() => resolveSiteFileRequest({ routeDeps, root: 'repo' }), /repo is unavailable/);
  if (process.platform !== 'win32') {
    fs.symlinkSync(site, path.join(picked, 'escape'));
    assert.throws(() => resolveSiteFileRequest({ routeDeps, root: 'custom', relativePath: 'escape/private.txt' }), /symbolic link/);
  }
});

test('an absolute selection of the picked directory itself lists its root, not an empty path', t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'picked-root-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const site = path.join(base, 'site');
  const picked = path.join(base, 'picked');
  fs.mkdirSync(site);
  fs.mkdirSync(picked);
  const routeDeps = { workspaceId: 'ws', siteBinding: { dir: site }, resolveRoots: () => ({ site, custom: picked, repo: base }) };

  assert.deepEqual(resolveSiteFileRequest({ routeDeps, root: 'custom', relativePath: picked }), {
    rootPath: fs.realpathSync(picked), relativePath: '.',
  });
});

test('default read resolution follows the persisted workspace selection and refuses it after clearing', t => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tovu-read-workspaces-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const site = path.join(base, 'site');
  const first = path.join(base, 'first');
  const second = path.join(base, 'second');
  for (const dir of [site, first, second]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(first, 'notes.txt'), 'first workspace');
  fs.writeFileSync(path.join(second, 'notes.txt'), 'second workspace');
  setCustomFsRoot({ workspaceId: 'first-workspace', path: first, optional: { siteDir: site } });
  setCustomFsRoot({ workspaceId: 'second-workspace', path: second, optional: { siteDir: site } });
  const routeDeps = { workspaceId: 'first-workspace', siteBinding: { dir: site } };

  assert.deepEqual(resolveSiteFileRequest({ routeDeps, root: 'custom', relativePath: 'notes.txt' }), {
    rootPath: first, relativePath: 'notes.txt',
  });
  routeDeps.workspaceId = 'second-workspace';
  assert.deepEqual(resolveSiteFileRequest({ routeDeps, root: 'custom', relativePath: '~/second/notes.txt' }, { homeDir: base }), {
    rootPath: second, relativePath: 'notes.txt',
  });
  setCustomFsRoot({ workspaceId: 'second-workspace', path: null, optional: { siteDir: site } });
  assert.throws(() => resolveSiteFileRequest({ routeDeps, root: 'custom', relativePath: 'notes.txt' }), {
    name: 'FsRootNotFoundError',
    message: `no folder has been set for the 'custom' root yet — ask the operator to set one from the chat composer, then retry. ${FS_FOLDER_READ_RECOVERY}`,
  });
  routeDeps.workspaceId = 'first-workspace';
  assert.deepEqual(resolveSiteFileRequest({ routeDeps, root: 'custom', relativePath: 'notes.txt' }), {
    rootPath: first, relativePath: 'notes.txt',
  });
});
