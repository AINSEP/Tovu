import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { createPackage } from '@electron/asar';
import { resolvePackagedDesktopApp } from '../../e2e/desktop/_app-target.js';

function fixture({ t }: { t: TestContext }, _optional = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-target-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const install = path.join(root, 'Installed Tovu');
  const resources = path.join(install, 'resources');
  const payload = path.join(resources, 'tovu');
  fs.mkdirSync(payload, { recursive: true });
  const executablePath = path.join(install, 'Tovu.exe');
  fs.writeFileSync(executablePath, 'fixture executable', { mode: 0o600 });
  return { root, install, resources, payload, executablePath };
}

async function archive({ root, resources, manifest }: { root: string; resources: string; manifest: unknown }, _optional = {}) {
  const source = path.join(root, 'archive-input');
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, 'package.json'), JSON.stringify(manifest));
  await createPackage(source, path.join(resources, 'app.asar'));
}

test('Windows resolves the installed executable, archived desktop version and bundled payload without PlistBuddy or execute bits', async t => {
  const fx = fixture({ t });
  await archive({ ...fx, manifest: { name: 'tovu-desktop', version: '0.1.34-rc.2' } });
  fs.writeFileSync(path.join(fx.payload, 'package.json'), JSON.stringify({ version: '99.0.0' }));
  const app = resolvePackagedDesktopApp({ appPath: fx.executablePath }, {
    platform: 'win32', readPlist: () => assert.fail('Windows must not invoke PlistBuddy'),
  });
  assert.deepEqual(app, { inputPath: fx.executablePath, bundlePath: fx.install,
    executablePath: fx.executablePath, version: '0.1.34-rc.2', payloadRoot: fx.payload });
});

test('Windows rejects an installer or unrelated executable even beside valid resources', async t => {
  const fx = fixture({ t });
  await archive({ ...fx, manifest: { name: 'tovu-desktop', version: '0.1.34' } });
  for (const name of ['Tovu-windows-x64-setup.exe', 'Uninstall Tovu.exe', 'other.exe']) {
    const appPath = path.join(fx.install, name);
    fs.writeFileSync(appPath, 'not the installed app');
    assert.throws(() => resolvePackagedDesktopApp({ appPath }, { platform: 'win32' }), /installed Tovu\.exe/);
  }
});

for (const manifest of [{ name: 'other', version: '0.1.34' }, { name: 'tovu-desktop', version: '' },
  { name: 'tovu-desktop', version: 34 }, null]) {
  test(`Windows refuses invalid archived desktop identity: ${JSON.stringify(manifest)}`, async t => {
    const fx = fixture({ t });
    await archive({ ...fx, manifest });
    assert.throws(() => resolvePackagedDesktopApp({ appPath: fx.executablePath }, { platform: 'win32' }), /desktop identity.*app\.asar/);
  });
}

test('Windows reports an unreadable archive and missing executable or payload before launch', async t => {
  const fx = fixture({ t });
  assert.throws(() => resolvePackagedDesktopApp({ appPath: fx.executablePath }, { platform: 'win32' }), /cannot read.*app\.asar/);
  fs.writeFileSync(path.join(fx.resources, 'app.asar'), 'corrupt archive');
  assert.throws(() => resolvePackagedDesktopApp({ appPath: fx.executablePath }, { platform: 'win32' }), /cannot read.*app\.asar/);
  fs.rmSync(fx.executablePath);
  assert.throws(() => resolvePackagedDesktopApp({ appPath: fx.executablePath }, { platform: 'win32' }), /executable file/);
  fs.writeFileSync(fx.executablePath, 'fixture');
  fs.rmSync(fx.payload, { recursive: true });
  assert.throws(() => resolvePackagedDesktopApp({ appPath: fx.executablePath }, { platform: 'win32' }), /payload directory/);
});

test('macOS still resolves either bundle or declared binary using the native plist contract', t => {
  const fx = fixture({ t });
  const bundle = path.join(fx.root, 'Tovu.app');
  const executablePath = path.join(bundle, 'Contents', 'MacOS', 'Tovu');
  const payloadRoot = path.join(bundle, 'Contents', 'Resources', 'tovu');
  fs.mkdirSync(path.dirname(executablePath), { recursive: true });
  fs.mkdirSync(payloadRoot, { recursive: true });
  fs.writeFileSync(executablePath, 'fixture', { mode: 0o755 });
  const readPlist = ({ plistPath, key }: { plistPath: string; key: string }) => {
    assert.equal(plistPath, path.join(bundle, 'Contents', 'Info.plist'));
    return key === 'CFBundleExecutable' ? 'Tovu' : '0.1.34';
  };
  for (const appPath of [bundle, executablePath]) {
    const app = resolvePackagedDesktopApp({ appPath }, { platform: 'darwin', readPlist });
    assert.equal(app.executablePath, executablePath);
    assert.equal(app.version, '0.1.34');
    assert.equal(app.payloadRoot, payloadRoot);
  }
  assert.throws(() => resolvePackagedDesktopApp({ appPath: bundle }, {
    platform: 'darwin', readPlist: () => '../outside',
  }), /invalid CFBundleExecutable/);
  const wrong = path.join(path.dirname(executablePath), 'Other');
  assert.throws(() => resolvePackagedDesktopApp({ appPath: wrong }, { platform: 'darwin', readPlist }), /not the bundle's CFBundleExecutable/);
});
