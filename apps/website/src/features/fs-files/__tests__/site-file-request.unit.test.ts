/** s5: path spelling never grants access; only the site or the persisted human selection can. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setCustomFsRoot } from '@jini-ai/cms/fs-files/custom-root-store';
import { assistantCliPermissions } from '@tovu/contracts/assistant-native-fallbacks';
import { FS_FOLDER_READ_RECOVERY } from '@tovu/contracts/fs-folder-recovery';
import { runFilesystemAccess } from '#src/server/inbound/assistant/assistant-run-tool-policy';
import { resolveSiteFileRequest } from '../site-file-request.js';

/** The launch's own decision, reused rather than restated: local owner runs are `local-full`;
 *  hosted and non-owner runs stay `restricted`. */
function accessFor({ isOwner, lock }: { isOwner: boolean; lock?: string }): 'local-full' | 'restricted' {
  return runFilesystemAccess({ snapshot: { isOwner, lock, effective: assistantCliPermissions({ enabled: true }), def: { id: 'claude' } as never } });
}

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

test('an absolute path outside the site is read only on a local owner call; hosted and non-owner calls stay root-bound', t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tovu-local-full-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const site = path.join(base, 'site');
  const outside = path.join(base, 'clips');
  fs.mkdirSync(site);
  fs.mkdirSync(outside);
  const clip = path.join(outside, 'clip.mp4');
  fs.writeFileSync(clip, 'CLIP');
  const routeDeps = { workspaceId: 'ws', siteBinding: { dir: site }, resolveRoots: () => ({ site, custom: undefined, repo: base }) };
  const machineRoot = path.parse(clip).root;

  const cases = [
    { label: 'local owner', access: accessFor({ isOwner: true }), accepted: true },
    { label: 'hosted owner', access: accessFor({ isOwner: true, lock: 'hosted' }), accepted: false },
    { label: 'non-owner', access: accessFor({ isOwner: false, lock: 'not_owner' }), accepted: false },
  ] as const;
  assert.deepEqual(cases.map((entry) => [entry.label, entry.access]), [
    ['local owner', 'local-full'], ['hosted owner', 'restricted'], ['non-owner', 'restricted'],
  ]);
  for (const { label, access, accepted } of cases) {
    const callDeps = { ...routeDeps, filesystemAccess: () => access };
    if (accepted) {
      assert.deepEqual(resolveSiteFileRequest({ routeDeps: callDeps, root: 'site', relativePath: clip }), {
        rootPath: machineRoot, relativePath: path.relative(machineRoot, clip),
      }, label);
    } else {
      assert.throws(() => resolveSiteFileRequest({ routeDeps: callDeps, root: 'site', relativePath: clip }),
        /must be relative to the root|outside the allowed root/, label);
    }
  }
});

test('local-full absolute reads keep the deny list outside the site', t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tovu-local-full-deny-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const site = path.join(base, 'site');
  const outside = path.join(base, 'outside');
  fs.mkdirSync(site);
  fs.mkdirSync(path.join(outside, 'secrets'), { recursive: true });
  for (const [name, content] of [['.env', 'SECRET=1'], ['id_rsa', 'KEY'], [path.join('secrets', 'token.txt'), 'TOKEN']] as const) {
    fs.writeFileSync(path.join(outside, name), content);
  }
  const routeDeps = { workspaceId: 'ws', siteBinding: { dir: site }, resolveRoots: () => ({ site, custom: undefined, repo: base }),
    filesystemAccess: () => 'local-full' as const };

  assert.throws(() => resolveSiteFileRequest({ routeDeps, root: 'site', relativePath: path.join(outside, '.env') }), /denied filename pattern/);
  assert.throws(() => resolveSiteFileRequest({ routeDeps, root: 'site', relativePath: path.join(outside, 'id_rsa') }), /denied filename pattern/);
  assert.throws(() => resolveSiteFileRequest({ routeDeps, root: 'site', relativePath: path.join(outside, 'secrets', 'token.txt') }), /denied path segment/);
});

test('local-full absolute reads refuse a symlink that leads to a secret, and the Codex login file', t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tovu-local-full-link-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const site = path.join(base, 'site');
  const outside = path.join(base, 'outside');
  fs.mkdirSync(site);
  fs.mkdirSync(path.join(outside, '.ssh'), { recursive: true });
  fs.mkdirSync(path.join(outside, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(outside, '.ssh', 'config'), 'HOST');
  fs.writeFileSync(path.join(outside, '.env'), 'SECRET=1');
  fs.writeFileSync(path.join(outside, '.codex', 'auth.json'), '{}');
  fs.symlinkSync(path.join(outside, '.env'), path.join(outside, 'innocent.txt'));
  fs.symlinkSync(path.join(outside, '.ssh'), path.join(outside, 'innocent-dir'));
  fs.symlinkSync(path.join(outside, '.codex', 'auth.json'), path.join(outside, 'login.txt'));
  const routeDeps = { workspaceId: 'ws', siteBinding: { dir: site }, resolveRoots: () => ({ site, custom: undefined, repo: base }),
    filesystemAccess: () => 'local-full' as const };
  const refused = (relativePath: string) => assert.throws(() => resolveSiteFileRequest({ routeDeps, root: 'site', relativePath }), undefined, relativePath);

  refused(path.join(outside, 'innocent.txt'));
  refused(path.join(outside, 'innocent-dir', 'config'));
  refused(path.join(outside, '.ssh', 'config'));
  refused(path.join(outside, '.codex', 'auth.json'));
  refused(path.join(outside, 'login.txt'));
});

// Owner 2026-12-16: a local owner run asked for a video by absolute path with root:"custom" and no
// picked folder; it was told to pick a folder instead of reading the file it can already reach.
test('local-full absolute reads do not need a picked folder for root custom', t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tovu-local-full-custom-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const site = path.join(base, 'site');
  const outside = path.join(base, 'demo-video');
  fs.mkdirSync(site); fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'web.mp4'), 'video');
  const roots = () => ({ site, custom: undefined, repo: base });
  const local = { workspaceId: 'ws', siteBinding: { dir: site }, resolveRoots: roots, filesystemAccess: () => 'local-full' as const };
  const read = resolveSiteFileRequest({ routeDeps: local, root: 'custom', relativePath: path.join(outside, 'web.mp4') });
  assert.equal(fs.realpathSync(path.join(read.rootPath, read.relativePath)), fs.realpathSync(path.join(outside, 'web.mp4')));

  const hosted = { ...local, filesystemAccess: () => 'restricted' as const };
  assert.throws(() => resolveSiteFileRequest({ routeDeps: hosted, root: 'custom', relativePath: path.join(outside, 'web.mp4') }), /no folder has been set/);
});
