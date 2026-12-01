import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { DESKTOP_ONLY, desktopLeaks, desktopManifestPaths, installWithoutDesktop } from '../install-without-desktop.mjs';

/** A checkout with an apps/desktop manifest, cleaned up by the test. */
function checkout(t: { after: (fn: () => void) => void }): string {
  const root = mkdtempSync(path.join(tmpdir(), 'website-install-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, 'apps', 'desktop'), { recursive: true });
  writeFileSync(path.join(root, 'apps', 'desktop', 'package.json'), '{"name":"tovu-desktop"}');
  return root;
}

test('npm runs while the desktop manifest is parked, and the manifest comes back', (t) => {
  const root = checkout(t);
  const { manifest } = desktopManifestPaths({ root });
  const seen: unknown[] = [];
  const spawn = (command: string, args: string[], options: { cwd: string }) => {
    seen.push({ command, args, cwd: options.cwd, manifestPresent: existsSync(manifest) });
    return { status: 0 };
  };
  assert.equal(installWithoutDesktop({ root, npmArgs: ['ci', '--ignore-scripts'] }, { spawn }), 0);
  assert.deepEqual(seen, [{ command: 'npm', args: ['ci', '--ignore-scripts'], cwd: root, manifestPresent: false }]);
  assert.equal(readFileSync(manifest, 'utf8'), '{"name":"tovu-desktop"}');
});

test('a failed npm returns its own exit code and still restores the manifest', (t) => {
  const root = checkout(t);
  assert.equal(installWithoutDesktop({ root, npmArgs: ['ci'] }, { spawn: () => ({ status: 7 }) }), 7);
  assert.ok(existsSync(desktopManifestPaths({ root }).manifest));
});

test('npm killed by a signal counts as a failure', (t) => {
  const root = checkout(t);
  assert.equal(installWithoutDesktop({ root, npmArgs: ['ci'] }, { spawn: () => ({ status: null }) }), 1);
});

test('a throwing spawn still restores the manifest', (t) => {
  const root = checkout(t);
  assert.throws(() => installWithoutDesktop({ root, npmArgs: ['ci'] }, { spawn: () => { throw new Error('no npm'); } }), /no npm/);
  assert.ok(existsSync(desktopManifestPaths({ root }).manifest));
});

test('a manifest an interrupted run left parked is restored before the next install', (t) => {
  const root = checkout(t);
  const { manifest, parked } = desktopManifestPaths({ root });
  writeFileSync(parked, readFileSync(manifest));
  rmSync(manifest);
  assert.equal(installWithoutDesktop({ root, npmArgs: ['ci'] }, { spawn: () => ({ status: 0 }) }), 0);
  assert.ok(existsSync(manifest));
  assert.equal(existsSync(parked), false);
});

test('any desktop-only package in node_modules fails the install and is named', (t) => {
  const root = checkout(t);
  const logged: string[] = [];
  const spawn = () => {
    mkdirSync(path.join(root, 'node_modules', 'electron'), { recursive: true });
    mkdirSync(path.join(root, 'node_modules', 'node-pty'), { recursive: true });
    return { status: 0 };
  };
  assert.equal(installWithoutDesktop({ root, npmArgs: ['ci'] }, { spawn, log: (line: string) => logged.push(line) }), 1);
  assert.match(logged.join('\n'), /desktop-only packages reached the website install: electron, node-pty\./);
});

test('the leak list covers electron, its builder, the updater, node-pty and the workspace link', (t) => {
  const root = checkout(t);
  for (const name of DESKTOP_ONLY) mkdirSync(path.join(root, 'node_modules', name), { recursive: true });
  assert.deepEqual(desktopLeaks({ root }), ['electron', 'electron-builder', 'app-builder-lib', 'electron-updater', 'node-pty', 'tovu-desktop']);
});

test('import is inert and the CLI defaults to ci or forwards explicit arguments without invoking npm', () => {
  const script = fileURLToPath(new URL('../install-without-desktop.mjs', import.meta.url));
  const root = path.resolve(path.dirname(script), '..', '..');
  const manifest = path.join(root, 'apps', 'desktop', 'package.json');
  const parked = `${manifest}.parked-for-website-install`;
  // CLI has no injectable root. Scope the effect fakes to a child so the real entry point runs
  // without parking this checkout's manifest, installing dependencies, or leaking patched globals.
  const driver = `
    import fs from 'node:fs';
    import child from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';
    import { pathToFileURL } from 'node:url';
    const [script, manifest, parked, mode, ...args] = process.argv.slice(1);
    const files = new Set([manifest]);
    const renames = [], spawns = [];
    fs.existsSync = file => files.has(file);
    fs.renameSync = (from, to) => {
      if (!files.has(from) || files.has(to)) throw new Error('invalid manifest transition');
      files.delete(from); files.add(to); renames.push([from, to]);
    };
    child.spawnSync = (command, npmArgs, options) => {
      if (command !== 'npm' || files.has(manifest) || !files.has(parked)) throw new Error('unsafe spawn');
      spawns.push({ command, args: npmArgs, options });
      return { status: 0 };
    };
    syncBuiltinESMExports();
    process.argv = mode === 'entry' ? [process.execPath, script, ...args] : [process.execPath];
    await import(pathToFileURL(script).href);
    console.log(JSON.stringify({ renames, spawns, files: [...files] }));
  `;
  for (const { mode, args } of [{ mode: 'import', args: [] }, { mode: 'entry', args: [] }, { mode: 'entry', args: ['install', '--ignore-scripts'] }]) {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', driver, script, manifest, parked, mode, ...args], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.deepEqual(JSON.parse(result.stdout), {
      renames: mode === 'entry' ? [[manifest, parked], [parked, manifest]] : [],
      spawns: mode === 'entry' ? [{ command: 'npm', args: args.length ? args : ['ci'], options: { cwd: root, stdio: 'inherit' } }] : [],
      files: [manifest],
    });
  }
});
