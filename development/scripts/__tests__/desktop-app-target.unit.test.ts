import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { mock, type TestContext } from 'node:test';

let moduleId = 0;

async function fixture({ t }: { t: TestContext }, { accessError }: { accessError?: Error } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-app-target-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bundle = path.join(root, 'Released.APP');
  const executable = path.join(bundle, 'Contents', 'MacOS', 'Tovu');
  fs.mkdirSync(path.dirname(executable), { recursive: true });
  fs.writeFileSync(executable, 'fixture executable', { mode: 0o755 });
  const values: Record<string, string | Error> = { CFBundleExecutable: 'Tovu\n', CFBundleShortVersionString: ' 0.9.7\n' };
  const calls: string[] = [];
  const child = mock.module('node:child_process', { namedExports: {
    execFileSync(command: string, args: string[], options: unknown) {
      assert.equal(command, '/usr/libexec/PlistBuddy');
      assert.deepEqual(options, { encoding: 'utf8' });
      assert.equal(args[0], '-c');
      assert.equal(args[2], path.join(bundle, 'Contents', 'Info.plist'));
      const key = args[1]!.replace(/^Print :/, '');
      assert.ok(Object.hasOwn(values, key), `unexpected plist key ${key}`);
      calls.push(key);
      const value = values[key]!;
      if (value instanceof Error) throw value;
      return value;
    },
  } });
  t.after(() => child.restore());
  if (accessError) {
    const filesystem = mock.module('node:fs', { defaultExport: { ...fs, accessSync(target: string, mode: number) {
      assert.equal(target, executable); assert.equal(mode, fs.constants.X_OK); throw accessError;
    } } });
    t.after(() => filesystem.restore());
  }
  const target = await import(new URL(`../../e2e/desktop/_app-target.ts?target-${moduleId++}`, import.meta.url).href) as typeof import('../../e2e/desktop/_app-target.js');
  return { ...target, root, bundle, executable, values, calls };
}

test('packaged target resolves the bundle and its declared binary to the same release payload', async t => {
  const f = await fixture({ t });
  for (const appPath of [f.bundle, f.executable]) {
    assert.deepEqual(f.resolvePackagedDesktopApp({ appPath }), {
      inputPath: appPath, bundlePath: f.bundle, executablePath: f.executable,
      version: '0.9.7', payloadRoot: path.join(f.bundle, 'Contents', 'Resources', 'tovu'),
    });
  }
  assert.deepEqual(f.calls, ['CFBundleExecutable', 'CFBundleShortVersionString', 'CFBundleExecutable', 'CFBundleShortVersionString']);
});

test('packaged target refuses paths outside a bundle or outside its MacOS directory before reading a plist', async t => {
  const f = await fixture({ t });
  for (const appPath of [path.join(f.root, 'plain'), path.join(f.bundle, 'Resources', 'MacOS', 'Tovu')]) {
    assert.throws(() => f.resolvePackagedDesktopApp({ appPath }), {
      name: 'Error', message: `desktop journeys: TOVU_DESKTOP_E2E_APP must name a .app bundle or its Contents/MacOS binary: ${appPath}`,
    });
  }
  assert.deepEqual(f.calls, []);
});

for (const executable of ['.', '..', '../escape', 'nested/Tovu']) {
  test(`packaged target refuses unsafe CFBundleExecutable ${executable}`, async t => {
    const f = await fixture({ t });
    f.values.CFBundleExecutable = executable;
    assert.throws(() => f.resolvePackagedDesktopApp({ appPath: f.bundle }), {
      name: 'Error', message: `desktop journeys: invalid CFBundleExecutable in ${path.join(f.bundle, 'Contents', 'Info.plist')}: ${executable}`,
    });
    assert.deepEqual(f.calls, ['CFBundleExecutable']);
  });
}

test('packaged target refuses a binary that is not the plist executable', async t => {
  const f = await fixture({ t });
  const wrong = path.join(path.dirname(f.executable), 'Other');
  assert.throws(() => f.resolvePackagedDesktopApp({ appPath: wrong }), {
    name: 'Error', message: `desktop journeys: ${wrong} is not the bundle's CFBundleExecutable (${f.executable}).`,
  });
});

test('packaged target refuses an executable directory', async t => {
  const f = await fixture({ t });
  fs.unlinkSync(f.executable); fs.mkdirSync(f.executable);
  assert.throws(() => f.resolvePackagedDesktopApp({ appPath: f.bundle }), {
    name: 'Error', message: `desktop journeys: not an executable file: ${f.executable}`,
  });
});

test('packaged target reports a missing executable through the filesystem error contract', async t => {
  const f = await fixture({ t });
  fs.unlinkSync(f.executable);
  assert.throws(() => f.resolvePackagedDesktopApp({ appPath: f.bundle }), { code: 'ENOENT', syscall: 'stat', path: f.executable });
});

test('packaged target requires execute permission before reading the release version', async t => {
  const refusal = Object.assign(new Error('execute access refused'), { code: 'EACCES' });
  const f = await fixture({ t }, { accessError: refusal });
  assert.throws(() => f.resolvePackagedDesktopApp({ appPath: f.bundle }), error => error === refusal);
  assert.deepEqual(f.calls, ['CFBundleExecutable']);
});

for (const key of ['CFBundleExecutable', 'CFBundleShortVersionString']) {
  for (const failure of ['empty', 'reader error']) {
    test(`packaged target reports ${failure} for ${key} with its original cause`, async t => {
      const f = await fixture({ t });
      const cause = new Error('plist reader refused');
      f.values[key] = failure === 'empty' ? ' \n' : cause;
      assert.throws(() => f.resolvePackagedDesktopApp({ appPath: f.bundle }), error => {
        assert.ok(error instanceof Error);
        assert.equal(error.message, `desktop journeys: cannot read ${key} from ${path.join(f.bundle, 'Contents', 'Info.plist')}.`);
        if (failure === 'empty') assert.deepEqual(error.cause, new Error('empty value'));
        else assert.equal(error.cause, cause);
        return true;
      });
    });
  }
}
