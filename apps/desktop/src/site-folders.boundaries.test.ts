/** F9 (Stryker L15 site-folders 83.6 %): the stored-settings shape guard one clause at a time (both
 * lists must be arrays; only absolute string roots survive), damaged settings must be preserved
 * before any write, and the shared-workspace path: filtered extra roots, the one-time legacy import
 * (skipped once migrated or when roots are overridden), and rememberCreated's no-op for a known parent. */
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSiteFolders } from './site-folders.ts';

function layout(t: { after: (fn: () => void) => void }, stored?: unknown) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tovu-site-folders-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const statePath = path.join(base, 'desktop-state.json');
  const settings = path.join(base, 'desktop-site-folders.json');
  if (stored !== undefined) fs.writeFileSync(settings, typeof stored === 'string' ? stored : JSON.stringify(stored));
  const extra = path.join(base, 'work', 'extra');
  fs.mkdirSync(extra, { recursive: true });
  return { base, statePath, settings, extra };
}

test('legacy roots import accepts only absolute strings, retaining extra and creation roots', t => {
  const { statePath } = layout(t, { creationRoots: ['/abs/created', 'relative', 5, null], extraRoots: ['/abs/extra', 'rel', {}, '/abs/extra'] });
  const ws = workspace();
  createSiteFolders({ statePath, workspace: ws as never });
  assert.deepEqual(ws.updates, [{ add: ['/abs/extra', '/abs/extra', '/abs/created'] }]);
});

test('malformed legacy settings are preserved before migration and a missing file needs no quarantine', t => {
  for (const stored of [{ creationRoots: [], extraRoots: 'x' }, { creationRoots: 'x', extraRoots: [] }, { extraRoots: [] }, null, 'not json']) {
    const { statePath, settings } = layout(t, stored);
    const quarantined: string[] = [];
    const ws = workspace();
    t.mock.method(console, 'warn', () => {});
    const folders = createSiteFolders({ statePath, workspace: ws as never }, { quarantine: ({ filePath }) => { quarantined.push(filePath); return false; } });
    assert.deepEqual(folders.read({}).extraRoots, ['/ws/extra']);
    assert.deepEqual(quarantined, [settings]);
    assert.deepEqual(ws.merges, [], 'unpreserved bytes leave migration pending');
    assert.equal(fs.readFileSync(settings, 'utf8'), typeof stored === 'string' ? stored : JSON.stringify(stored));
  }
  let asked = 0;
  createSiteFolders({ statePath: layout(t).statePath, workspace: workspace() as never }, { quarantine: () => { asked++; return true; } });
  assert.equal(asked, 0, 'a missing settings file is not damaged');
});

function workspace({ migrated = false, overridden = false, roots = ['/ws/home'], fail = false } = {}) {
  const updates: unknown[] = [];
  const merges: unknown[] = [];
  return {
    updates, merges,
    homeDir: '/home/u',
    home: () => '/ws/home',
    roots: () => roots,
    config: () => {
      if (fail) throw new Error('config unreadable');
      return { sitesHome: '/ws/home', defaultRoots: ['/ws/default'], extraRoots: ['/ws/home', '/ws/default', '/ws/extra'], databases: [], warning: undefined, configPath: '/ws/c.json', overrides: { siteRoots: overridden } };
    },
    registry: () => ({ hasMigration: () => migrated, merge: (input: unknown) => { merges.push(input); } }),
    updateRoots: (input: unknown) => { updates.push(input); },
  };
}

test('shared workspace: extra roots exclude the sites home and default roots', t => {
  const { statePath } = layout(t);
  const ws = workspace({ migrated: true });
  assert.deepEqual(createSiteFolders({ statePath, workspace: ws as never }).read({}).extraRoots, ['/ws/extra']);
  assert.deepEqual(ws.updates, []);
});

test('shared workspace: the legacy import runs once, in order, and never over overridden roots', t => {
  const legacy = { creationRoots: ['/legacy/created'], extraRoots: ['/legacy/extra'] };
  const fresh = workspace();
  createSiteFolders({ statePath: layout(t, legacy).statePath, createdSiteDirs: () => ['/made/site-a'], workspace: fresh as never });
  assert.deepEqual(fresh.updates, [{ add: ['/legacy/extra', '/legacy/created', '/made'] }]);
  assert.deepEqual(fresh.merges, [{ entries: [], migration: 'desktop-roots-config-v1' }]);
  const empty = workspace();
  createSiteFolders({ statePath: layout(t).statePath, workspace: empty as never });
  assert.deepEqual([empty.updates, empty.merges.length], [[], 1]);
  const overridden = workspace({ overridden: true });
  createSiteFolders({ statePath: layout(t, legacy).statePath, workspace: overridden as never });
  assert.deepEqual([overridden.updates, overridden.merges], [[], []]);
  const migrated = workspace({ migrated: true });
  createSiteFolders({ statePath: layout(t, legacy).statePath, workspace: migrated as never });
  assert.deepEqual([migrated.updates, migrated.merges], [[], []]);
});

test('shared workspace: rememberCreated adds only an unknown parent; a failing import is survivable', t => {
  const { statePath } = layout(t);
  const ws = workspace({ migrated: true, roots: ['/ws/home', '/known'] });
  const folders = createSiteFolders({ statePath, workspace: ws as never });
  folders.rememberCreated({ siteDir: '/known/site' });
  assert.deepEqual(ws.updates, []);
  folders.rememberCreated({ siteDir: '/new/site' });
  assert.deepEqual(ws.updates, [{ add: ['/new'] }]);
  const warned: unknown[] = [];
  t.mock.method(console, 'warn', (message: unknown) => { warned.push(message); });
  assert.doesNotThrow(() => createSiteFolders({ statePath, workspace: workspace({ fail: true }) as never }));
  assert.deepEqual(warned, ['tovu desktop: legacy sites folder import could not complete; using shared settings and retrying next boot.']);
});
