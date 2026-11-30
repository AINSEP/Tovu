import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { desktopLaunchEnv, desktopProfileEnv, prepareDesktopProfile, refuseRealUserData, scrubbedDesktopEnv } from '../../e2e/desktop/_journey-profile.js';

test('Windows keeps process essentials once with case-insensitive names and drops owner credentials and profiles', () => {
  const env = scrubbedDesktopEnv({ env: {
    Path: 'tools', PATH: 'duplicate', SystemRoot: 'system', windir: 'windows', ComSpec: 'command',
    PATHEXT: '.EXE;.CMD', TEMP: 'owner-temp', USERPROFILE: 'owner-home', APPDATA: 'owner-roaming',
    ANTHROPIC_API_KEY: 'secret', NODE_OPTIONS: '--require owner-code', TOVU_DESKTOP_E2E_APP: 'runner-only',
  } }, { platform: 'win32' });
  assert.deepEqual(env, { PATH: 'tools', SystemRoot: 'system', windir: 'windows', ComSpec: 'command', PATHEXT: '.EXE;.CMD' });
});

test('all desktop profile and temp locations belong to scratch HOME on Windows', () => {
  const home = 'C:\\scratch\\journey home';
  assert.deepEqual(desktopProfileEnv({ home }, { platform: 'win32' }), {
    HOME: home, USERPROFILE: home, APPDATA: `${home}\\AppData\\Roaming`,
    LOCALAPPDATA: `${home}\\AppData\\Local`, XDG_CONFIG_HOME: `${home}\\.config`,
    XDG_DATA_HOME: `${home}\\.local\\share`, XDG_CACHE_HOME: `${home}\\.cache`,
    TMPDIR: `${home}\\tmp`, TMP: `${home}\\tmp`, TEMP: `${home}\\tmp`,
  });
});

test('desktop launch honors a fixture HOME override without accepting roaming-profile or temp overrides', () => {
  const env = desktopLaunchEnv({ home: 'C:\\scratch\\default', userDataDir: 'C:\\scratch\\profile', siteKey: 'fake' }, {
    platform: 'win32', runnerEnv: { Path: 'tools', OPENAI_API_KEY: 'owner-key', APPDATA: 'owner-profile' },
    env: { HOME: 'C:\\scratch\\cli', APPDATA: 'unsafe-profile', TEMP: 'unsafe-temp', FIXTURE_FLAG: 'yes' },
  });
  assert.equal(env.HOME, 'C:\\scratch\\cli');
  assert.equal(env.USERPROFILE, env.HOME);
  assert.equal(env.APPDATA, 'C:\\scratch\\cli\\AppData\\Roaming');
  assert.equal(env.TEMP, 'C:\\scratch\\cli\\tmp');
  assert.equal(env.PATH, 'tools');
  assert.equal(env.OPENAI_API_KEY, '');
  assert.equal(env.TOVU_DESKTOP_USER_DATA_DIR, 'C:\\scratch\\profile');
  assert.equal(env.FIXTURE_FLAG, 'yes');
});

test('preparing a desktop profile creates Documents, configuration and temp directories under scratch HOME', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-home-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = prepareDesktopProfile({ home });
  assert.equal(env.HOME, home);
  for (const dir of [...Object.values(env), path.join(home, 'Documents')]) {
    assert.ok(fs.statSync(dir).isDirectory(), dir);
    assert.ok(dir === home || dir.startsWith(`${home}${path.sep}`), dir);
  }
});

test('Windows protects relocated roaming profiles, descendants and case variants but permits sibling scratch paths', () => {
  const options = { platform: 'win32', home: 'C:\\Users\\owner', env: { APPDATA: 'D:\\Roaming' }, canonicalize: ({ dir }: { dir: string }) => dir };
  for (const userDataDir of ['D:\\Roaming\\Tovu', 'd:\\roaming\\TOVU\\child', 'D:\\Roaming\\tovu-desktop']) {
    assert.throws(() => refuseRealUserData({ userDataDir }, options), /inside the real/);
  }
  assert.doesNotThrow(() => refuseRealUserData({ userDataDir: 'D:\\Roaming\\Tovu-fixture' }, options));
  assert.doesNotThrow(() => refuseRealUserData({ userDataDir: 'C:\\scratch\\profile' }, options));
});

test('profile guard resolves existing symlink aliases and missing descendants before writing tracked sites', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-profile-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const appData = path.join(home, 'Library', 'Application Support');
  const real = path.join(appData, 'Tovu');
  fs.mkdirSync(real, { recursive: true });
  const alias = path.join(home, 'alias');
  fs.symlinkSync(real, alias, 'junction');
  const options = { platform: process.platform, home, env: { APPDATA: appData, XDG_CONFIG_HOME: appData } };
  assert.throws(() => refuseRealUserData({ userDataDir: path.join(alias, 'not-created') }, options), /inside the real/);
  assert.doesNotThrow(() => refuseRealUserData({ userDataDir: path.join(home, 'scratch') }, options));
});

test('Linux uses XDG_CONFIG_HOME for real Electron profiles and scrubs Windows-only essentials', () => {
  const options = { platform: 'linux', home: '/owner', env: { XDG_CONFIG_HOME: '/relocated' }, canonicalize: ({ dir }: { dir: string }) => dir };
  assert.throws(() => refuseRealUserData({ userDataDir: '/relocated/Tovu/child' }, options), /inside the real/);
  assert.deepEqual(scrubbedDesktopEnv({ env: { PATH: '/tools', SystemRoot: 'windows', API_KEY: 'secret' } }, { platform: 'linux' }), { PATH: '/tools' });
  assert.equal(desktopProfileEnv({ home: '/scratch' }, { platform: 'linux' }).HOME, '/scratch');
});
