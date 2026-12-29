import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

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

test('npm ci uses the runner npm when npm run ci prepends a project npm to PATH', (t) => {
  const root = checkout(t);
  const projectBin = path.join(root, 'node_modules', '.bin');
  const runnerPaths = [path.join(root, 'npm-guard'), path.join(root, 'runner')];
  const seen: string[] = [];
  const spawn = (_command: string, _args: string[], options: { env?: NodeJS.ProcessEnv }) => {
    seen.push(options.env?.PATH ?? '');
    return { status: 0 };
  };
  const env = { PATH: [projectBin, ...runnerPaths].join(path.delimiter) };
  assert.equal(installWithoutDesktop({ root, npmArgs: ['ci'] }, { spawn, env }), 0);
  assert.deepEqual(seen, [runnerPaths.join(path.delimiter)]);
});
