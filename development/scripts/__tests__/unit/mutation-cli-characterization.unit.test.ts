import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import test, { mock, type TestContext } from 'node:test';

const repo = path.resolve(import.meta.dirname, '../../../..');

function preserveProcess(t: TestContext) {
  const argv = process.argv;
  const cwd = process.cwd();
  const exitCode = process.exitCode;
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP', 'exit', 'uncaughtException', 'unhandledRejection'];
  const listeners = new Map(signals.map((signal) => [signal, new Set(process.listeners(signal))]));
  t.after(() => {
    process.argv = argv;
    process.chdir(cwd);
    process.exitCode = exitCode;
    for (const [signal, prior] of listeners) {
      for (const listener of process.listeners(signal)) if (!prior.has(listener)) process.removeListener(signal, listener);
    }
  });
}

test('sweep CLI discovers reordered test tokens, emits each mutation, and restores its source', async (t) => {
  preserveProcess(t);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mutation-sweep-contract-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const src = 'feature/nested/adapter.stdio.ts';
  const testPath = 'feature/__tests__/mcp.stdio-adapter.test.ts';
  fs.mkdirSync(path.join(root, 'feature/nested'), { recursive: true });
  fs.mkdirSync(path.join(root, 'feature/__tests__'));
  fs.writeFileSync(path.join(root, testPath), '');
  fs.writeFileSync(path.join(root, 'feature/__tests__/stdio.test.ts'), '');
  const source = '// if (!ignored) return;\nif (allowed) return;\nconst x = input ?? 0;\nconst y = input?.value;\n';
  fs.writeFileSync(path.join(root, src), source);
  process.chdir(root);
  process.argv = [process.execPath, path.join(repo, 'development/scripts/mutation-sweep.mjs'), src, '--optional', '--json'];
  const observed: string[] = [];
  const childProcess = mock.module('node:child_process', { namedExports: {
    spawnSync(cmd: string, args: string[], options: { timeout: number }) {
      if (cmd === 'git') {
        assert.deepEqual(args, ['diff', '--quiet', '--', src]);
        return { status: 0 };
      }
      assert.equal(cmd, process.execPath);
      assert.deepEqual(args, ['--import', 'tsx', '--test', '--test-concurrency=1', '--experimental-test-module-mocks', testPath]);
      assert.equal(options.timeout, 120_000);
      observed.push(fs.readFileSync(src, 'utf8'));
      return { status: observed.length === 2 ? 1 : 0, stdout: observed.length === 2 ? 'assertion failed' : '', stderr: '' };
    },
  } });
  t.after(() => childProcess.restore());
  const outputs: string[] = [];
  t.mock.method(console, 'log', (line: string) => outputs.push(line));
  const exit = new Error('fixture process exited');
  t.mock.method(process, 'exit', (code: number) => { assert.equal(code, 0); throw exit; });
  await assert.rejects(import(new URL('../../mutation-sweep.mjs?characterization', import.meta.url).href), (error) => error === exit);
  assert.deepEqual(observed, [source,
    source.replace('if (allowed)', 'if (false)'),
    source.replace(' ?? 0', ''),
    source.replace('input?.value', 'input.value'),
  ]);
  const report = JSON.parse(outputs.join(''));
  assert.deepEqual(report.tests, [testPath]);
  assert.equal(report.total, 3);
  assert.equal(report.survived, 2);
  assert.equal(report.inconclusive, 0);
  assert.deepEqual(report.results.map(({ line, op, verdict }: { line: number; op: string; verdict: string }) => ({ line, op, verdict })), [
    { line: 2, op: 'guard-never-fires', verdict: 'killed' },
    { line: 3, op: 'drop-nullish-default', verdict: 'SURVIVED' },
    { line: 4, op: 'drop-optional-chain', verdict: 'SURVIVED' },
  ]);
  assert.equal(fs.readFileSync(src, 'utf8'), source);
});

let sweepId = 0;
type ChildResult = { status: number | null; stdout?: string; stderr?: string; signal?: string; error?: { code: string } };

function sweepFixture({ t, source = 'if (!ready) return;\n', flags = [], results = [], dirty = false, admin = false, discover = false, onChild }: {
  t: TestContext; source?: string; flags?: string[]; results?: ChildResult[]; dirty?: boolean; admin?: boolean;
  discover?: boolean; onChild?: (input: { iteration: number }) => void;
}, _options = {}) {
  preserveProcess(t);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mutation-gap-'));
  process.chdir(root);
  const src = admin ? 'apps/admin/src/guard.ts' : path.join(root, 'feature/nested/guard.ts');
  const testPath = admin ? 'apps/admin/src/guard.test.ts' : path.join(root, 'feature/__tests__/unit/guard.test.ts');
  const lock = path.join(os.tmpdir(), `mutation-sweep-${path.resolve(src).replace(/[^\w]/g, '_')}.lock`);
  t.after(() => { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(lock, { force: true }); });
  fs.mkdirSync(path.dirname(src), { recursive: true });
  fs.mkdirSync(path.dirname(testPath), { recursive: true });
  fs.writeFileSync(src, source); fs.writeFileSync(testPath, '');
  process.argv = [process.execPath, path.join(repo, 'development/scripts/mutation-sweep.mjs'), src, ...(discover ? [] : [testPath]), ...flags];
  const logs: string[] = [], errors: string[] = [], observed: { source: string; args: string[]; options: unknown }[] = [];
  t.mock.method(console, 'log', (line: string) => logs.push(String(line)));
  t.mock.method(console, 'error', (line: string) => errors.push(String(line)));
  const child = mock.module('node:child_process', { namedExports: {
    spawnSync(cmd: string, args: string[], options: unknown) {
      if (cmd === 'git') { assert.deepEqual(args, ['diff', '--quiet', '--', src]); return { status: dirty ? 1 : 0 }; }
      assert.equal(cmd, process.execPath);
      observed.push({ source: fs.readFileSync(src, 'utf8'), args, options });
      onChild?.({ iteration: observed.length });
      assert.ok(results.length > 0, 'unexpected child launch');
      return results.shift()!;
    },
  } });
  t.after(() => child.restore());
  const exited = new Error('controlled sweep exit');
  let exitCode: number | undefined;
  t.mock.method(process, 'exit', (code: number) => { exitCode = code; throw exited; });
  const run = async ({ expectedError = exited }: { expectedError?: Error } = {}, _optional = {}) => {
    await assert.rejects(import(new URL(`../../mutation-sweep.mjs?gap-${sweepId++}`, import.meta.url).href), error => error === expectedError);
    return exitCode;
  };
  return { root, src, testPath, lock, logs, errors, observed, run };
}

test('sweep refuses a dirty source before running any test child', async t => {
  const f = sweepFixture({ t, dirty: true });
  assert.equal(await f.run(), 5);
  assert.equal(f.observed.length, 0);
  assert.equal(fs.readFileSync(f.src, 'utf8'), 'if (!ready) return;\n');
  assert.equal(f.errors[0], `REFUSING TO SWEEP: ${f.src} has uncommitted changes.`);
  assert.equal(fs.existsSync(f.lock), false);
});

test('sweep refuses a live lock holder without changing its source or lock', async t => {
  const f = sweepFixture({ t });
  fs.writeFileSync(f.lock, String(process.pid));
  assert.equal(await f.run(), 6);
  assert.equal(f.observed.length, 0);
  assert.equal(fs.readFileSync(f.lock, 'utf8'), String(process.pid));
  assert.equal(fs.readFileSync(f.src, 'utf8'), 'if (!ready) return;\n');
  assert.equal(f.errors[0], `REFUSING TO SWEEP: another sweep (pid ${process.pid}) already holds ${f.src}.`);
});

test('sweep replaces a stale lock and distinguishes killed, survived and inconclusive results', async t => {
  const source = 'if (!ready) return;\nconst a = value ?? 0;\nconst b = value?.field;\n';
  const f = sweepFixture({ t, source, flags: ['--optional', '--json'], results: [
    { status: 0 }, { status: 1, stdout: 'assertion failed' }, { status: 0 }, { status: 1, stderr: 'SyntaxError: invalid mutant' },
  ] });
  fs.writeFileSync(f.lock, '987654');
  t.mock.method(process, 'kill', (pid: number, signal: string | number) => {
    assert.equal(pid, 987654); assert.equal(signal, 0);
    throw Object.assign(new Error('gone'), { code: 'ESRCH' });
  });
  assert.equal(await f.run(), 0);
  const report = JSON.parse(f.logs.join(''));
  assert.deepEqual(report.results.map(({ verdict, why }: { verdict: string; why: string }) => ({ verdict, why })), [
    { verdict: 'killed', why: 'fail' }, { verdict: 'SURVIVED', why: 'pass' }, { verdict: 'INCONCLUSIVE', why: 'invalid-mutant' },
  ]);
  assert.equal(report.survived, 1); assert.equal(report.inconclusive, 1); assert.equal(report.noop, 0);
  assert.equal(fs.readFileSync(f.src, 'utf8'), source);
  assert.equal(fs.existsSync(f.lock), false);
});

for (const baseline of [
  { result: { status: 1, stdout: 'assertion failed' }, exit: 4, message: 'BASELINE FAILS (fail). Fix the suite before sweeping; otherwise every mutant reports killed.' },
  { result: { status: null, signal: 'SIGTERM' }, exit: 130, message: 'BASELINE INTERRUPTED' },
]) {
  test(`sweep stops before mutation when ${baseline.message}`, async t => {
    const f = sweepFixture({ t, results: [baseline.result] });
    assert.equal(await f.run(), baseline.exit);
    assert.equal(f.observed.length, 1);
    assert.equal(f.errors[0], baseline.message);
    assert.equal(fs.readFileSync(f.src, 'utf8'), 'if (!ready) return;\n');
  });
}

test('sweep ranks short-circuit guards first, applies a limit and appends exact progress rows', async t => {
  const source = 'const keep = value ?? {};\nif (!ready) { wait(); }\nif (allowed) return;\n';
  const f = sweepFixture({ t, source, flags: ['--priority', '--limit=1', '--timeout=7', '--preload=./setup.ts'],
    results: [{ status: 0 }, { status: 0 }] });
  const progress = path.join(f.root, 'progress.jsonl');
  fs.writeFileSync(progress, 'stale progress\n');
  process.argv.push(`--progress=${progress}`);
  assert.equal(await f.run(), 0);
  assert.deepEqual(f.observed.map(row => row.source), [source, source.replace('if (allowed)', 'if (false)')]);
  assert.deepEqual(f.observed[1]!.args, ['--import', 'tsx', '--import', './setup.ts', '--test', '--test-concurrency=1',
    '--experimental-test-module-mocks', f.testPath]);
  assert.deepEqual(f.observed[1]!.options, { encoding: 'utf8', timeout: 7000 });
  assert.deepEqual(fs.readFileSync(progress, 'utf8').trim().split('\n').map(line => JSON.parse(line)), [{
    line: 3, op: 'guard-never-fires', before: 'if (allowed) return;', verdict: 'SURVIVED', why: 'pass',
  }]);
  assert.equal(f.logs.at(-1), `  ${f.src}:3  if (allowed) return;`);
  assert.equal(fs.readFileSync(f.src, 'utf8'), source);
});

test('sweep records a no-op fallback without running another test child', async t => {
  const source = 'const value = input ?? [fallback];\n';
  const f = sweepFixture({ t, source, flags: ['--json'], results: [{ status: 0 }] });
  assert.equal(await f.run(), 0);
  const report = JSON.parse(f.logs.join(''));
  assert.equal(report.noop, 1); assert.equal(report.total, 1);
  assert.equal(report.survived, 0); assert.equal(report.inconclusive, 0);
  assert.equal(report.results[0].verdict, 'no-op');
  assert.equal(f.observed.length, 1);
  assert.equal(fs.readFileSync(f.src, 'utf8'), source);
});

test('sweep interruption emits a partial report and restores the mutated source', async t => {
  const f = sweepFixture({ t, flags: ['--json'], results: [{ status: 0 }, { status: null, signal: 'SIGINT' }] });
  assert.equal(await f.run(), 130);
  const report = JSON.parse(f.logs.join(''));
  assert.equal(report.partial, true); assert.equal(report.inconclusive, 1);
  assert.deepEqual(report.results, [{ line: 1, op: 'guard-never-fires', before: 'if (!ready) return;', verdict: 'INCONCLUSIVE', why: 'interrupted' }]);
  assert.equal(fs.readFileSync(f.src, 'utf8'), 'if (!ready) return;\n');
  assert.equal(fs.existsSync(f.lock), false);
});

test('sweep timeout is inconclusive in human output rather than a killed guard', async t => {
  const f = sweepFixture({ t, results: [{ status: 0 }, { status: null, signal: 'SIGTERM', error: { code: 'ETIMEDOUT' } }] });
  assert.equal(await f.run(), 0);
  assert.ok(f.logs.includes('\n1 INCONCLUSIVE — the mutant did not compile, or the suite hung.'));
  assert.ok(f.logs.includes(`  ${f.src}:1  [timeout]  if (!ready) return;`));
  assert.equal(fs.readFileSync(f.src, 'utf8'), 'if (!ready) return;\n');
});

for (const bin of ['vitest.mjs', { vitest: 'vitest.mjs' }]) {
  test(`admin sweep resolves a ${typeof bin} vitest bin and bounds its worker pool`, async t => {
    const f = sweepFixture({ t, admin: true, flags: ['--json', '--preload=ignored-by-vitest'], results: [{ status: 0 }, { status: 1 }] });
    const manifest = path.join(f.root, 'apps/admin/node_modules/vitest/package.json');
    fs.mkdirSync(path.dirname(manifest), { recursive: true });
    fs.writeFileSync(manifest, JSON.stringify({ bin }));
    assert.equal(await f.run(), 0);
    assert.deepEqual(f.observed[0]!.args, [path.join(f.root, 'apps/admin/node_modules/vitest/vitest.mjs'), 'run',
      '--pool=forks', '--no-file-parallelism', '--maxWorkers=1', 'src/guard.test.ts']);
    assert.deepEqual(f.observed[0]!.options, { cwd: 'apps/admin', encoding: 'utf8', timeout: 120_000 });
    assert.equal(JSON.parse(f.logs.join('')).results[0].verdict, 'killed');
    assert.equal(fs.readFileSync(f.src, 'utf8'), 'if (!ready) return;\n');
  });
}

test('all-ifs includes ordinary conditionals while skipping comments and nullish assignment', async t => {
  const source = '// const comment = input ?? 0;\n/* docs\n * const documentation = input ?? null;\n */\nif (enabled) { work(); }\nvalue ??= fallback;\n';
  const f = sweepFixture({ t, source, flags: ['--all-ifs', '--json'], results: [{ status: 0 }, { status: 1 }] });
  assert.equal(await f.run(), 0);
  assert.deepEqual(f.observed.map(row => row.source), [source, source.replace('if (enabled)', 'if (false)')]);
  const report = JSON.parse(f.logs.join(''));
  assert.equal(report.total, 1);
  assert.equal(report.results[0].line, 5);
});

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  test(`sweep ${signal} handler restores source and emits a partial JSON report`, async t => {
    const before = new Set(process.listeners(signal));
    const f = sweepFixture({ t, flags: ['--json'], results: [{ status: 0 }], onChild: ({ iteration }) => {
      if (iteration !== 2) return;
      const added = process.listeners(signal).filter(listener => !before.has(listener));
      assert.equal(added.length, 1);
      (added[0] as () => void)();
    } });
    assert.equal(await f.run(), 130);
    assert.deepEqual(JSON.parse(f.logs.join('')), { file: f.src, tests: [f.testPath], total: 1,
      survived: 0, inconclusive: 0, noop: 0, results: [], partial: true });
    assert.equal(fs.readFileSync(f.src, 'utf8'), 'if (!ready) return;\n');
    assert.equal(fs.existsSync(f.lock), false);
  });
}

test('sweep uncaught-exception handler restores source and rethrows the original error', async t => {
  const before = new Set(process.listeners('uncaughtException'));
  const crash = new Error('controlled child launcher crash');
  const f = sweepFixture({ t, results: [{ status: 0 }], onChild: ({ iteration }) => {
    if (iteration !== 2) return;
    const added = process.listeners('uncaughtException').filter(listener => !before.has(listener));
    assert.equal(added.length, 1);
    (added[0] as (error: Error) => void)(crash);
  } });
  await f.run({ expectedError: crash });
  assert.equal(fs.readFileSync(f.src, 'utf8'), 'if (!ready) return;\n');
  assert.equal(fs.existsSync(f.lock), false);
});

test('sweep reports human-readable interruption without losing the source', async t => {
  const f = sweepFixture({ t, results: [{ status: 0 }, { status: null, signal: 'SIGTERM' }] });
  assert.equal(await f.run(), 130);
  assert.equal(f.logs.at(-1), 'Sweep interrupted.');
  assert.equal(fs.readFileSync(f.src, 'utf8'), 'if (!ready) return;\n');
});

test('sweep persists and explains no-op sites without counting them as executed mutants', async t => {
  const source = 'const result = value ?? [fallback];\n';
  const f = sweepFixture({ t, source, results: [{ status: 0 }] });
  const progress = path.join(f.root, 'noops.jsonl');
  process.argv.push(`--progress=${progress}`);
  assert.equal(await f.run(), 0);
  assert.equal(f.observed.length, 1);
  assert.equal(JSON.parse(fs.readFileSync(progress, 'utf8')).verdict, 'no-op');
  assert.equal(f.logs.at(-1), '\n1 mutant site(s) produced no textual change and were not run.');
  assert.equal(fs.readFileSync(f.src, 'utf8'), source);
});

test('sweep rejects a missing source with usage before discovering tests', async t => {
  const f = sweepFixture({ t });
  fs.unlinkSync(f.src);
  assert.equal(await f.run(), 2);
  assert.deepEqual(f.errors, ['usage: node scripts/mutation-sweep.mjs <source-file> [test-target]']);
  assert.deepEqual(f.observed, []);
});

test('sweep discovers a unit test in its parent without accepting a substring-only match', async t => {
  const f = sweepFixture({ t, discover: true, flags: ['--json'], results: [{ status: 0 }, { status: 1 }] });
  fs.writeFileSync(path.join(path.dirname(f.testPath), 'guarding.test.ts'), '');
  fs.writeFileSync(path.join(path.dirname(f.testPath), 'guard.test.mjs'), '');
  assert.equal(await f.run(), 0);
  assert.deepEqual(JSON.parse(f.logs.join('')).tests, [f.testPath]);
  assert.equal(f.observed.length, 2);
});

test('sweep reports an undiscovered test rather than testing an unrelated file', async t => {
  const f = sweepFixture({ t, discover: true });
  fs.unlinkSync(f.testPath);
  fs.writeFileSync(path.join(path.dirname(f.testPath), 'other.test.ts'), '');
  assert.equal(await f.run(), 3);
  assert.equal(f.errors[0], `no test file found for ${f.src} — pass one explicitly.`);
  assert.deepEqual(f.observed, []);
  assert.equal(fs.readFileSync(f.src, 'utf8'), 'if (!ready) return;\n');
});

test('sweep refuses to infer a test from an index basename without meaningful tokens', async t => {
  const f = sweepFixture({ t, discover: true });
  const src = path.join(path.dirname(f.src), 'index.ts');
  fs.renameSync(f.src, src); process.argv[2] = src;
  assert.equal(await f.run(), 3);
  assert.equal(f.errors[0], `no test file found for ${src} — pass one explicitly.`);
  assert.deepEqual(f.observed, []);
});

test('sweep requires a source argument before touching the filesystem', async t => {
  const f = sweepFixture({ t });
  process.argv.length = 2;
  assert.equal(await f.run(), 2);
  assert.deepEqual(f.errors, ['usage: node scripts/mutation-sweep.mjs <source-file> [test-target]']);
  assert.deepEqual(f.observed, []);
});

test('default sweep leaves ordinary conditionals and optional chains outside its guard scope', async t => {
  const source = 'if (enabled) { work(); }\nconst x = input?.value;\n';
  const f = sweepFixture({ t, source, flags: ['--json'], results: [{ status: 0 }] });
  assert.equal(await f.run(), 0);
  const report = JSON.parse(f.logs.join(''));
  assert.equal(report.total, 0); assert.deepEqual(report.results, []);
  assert.equal(f.observed.length, 1);
  assert.equal(fs.readFileSync(f.src, 'utf8'), source);
});

test('priority sweep orders risky guards before semantic defaults, bare defaults and optional chains', async t => {
  const source = 'const a = input?.value;\nconst b = input ?? 0;\nconst c = input ?? fallback;\nif (!ready) { work(); }\nif (allowed) return;\n';
  const f = sweepFixture({ t, source, flags: ['--priority', '--optional', '--json'],
    results: Array.from({ length: 6 }, () => ({ status: 0 })) });
  assert.equal(await f.run(), 0);
  const report = JSON.parse(f.logs.join(''));
  assert.deepEqual(report.results.map((row: { line: number }) => row.line), [5, 4, 3, 2, 1]);
  assert.equal(report.survived, 5);
  assert.equal(fs.readFileSync(f.src, 'utf8'), source);
});

test('restoration tolerates a lock removed while the test child was running', async t => {
  let lock = '';
  const f = sweepFixture({ t, results: [{ status: 0 }, { status: 1 }], onChild: ({ iteration }) => {
    if (iteration === 2) fs.unlinkSync(lock);
  } });
  lock = f.lock;
  assert.equal(await f.run(), 0);
  assert.equal(fs.existsSync(f.lock), false);
  assert.equal(fs.readFileSync(f.src, 'utf8'), 'if (!ready) return;\n');
});

test('lanes CLI records a sweep and a no-test row, then removes its isolated copy', async (t) => {
  preserveProcess(t);
  const out = '/fixture/mutation-out';
  const target = '/fixture/targets.md';
  const laneRepo = path.join(out, 'lanes/lane-0/repo');
  const source = 'apps/website/src/guard.ts';
  const noTests = 'apps/website/src/untested.ts';
  const testPath = 'apps/website/src/__tests__/guard.test.ts';
  const files = new Map([[target, `| 1 | T1 | \`${source}\` | \`${testPath}\` |\n| 2 | T1 | \`${noTests}\` | |`]]);
  const dirs = new Set<string>();
  const fds = new Map<number, string>();
  const removed: string[] = [];
  const commands: { cmd: string; args: string[]; cwd: string }[] = [];
  let nextFd = 10;
  // Node's CommonJS mock bridge must receive a writable copy, not the builtin's default export.
  const fakeFs = mock.module('node:fs', { defaultExport: { ...fs }, namedExports: {
    ...fs,
    existsSync: (name: string) => files.has(name) || dirs.has(name),
    mkdirSync: (name: string) => dirs.add(name),
    readdirSync(name: string) {
      assert.ok([path.join(repo, 'packages'), path.join(out, 'lanes'), path.join(repo, 'node_modules')].includes(name)
        || name.startsWith('/fixture/home/'), `unexpected listing ${name}`);
      return [];
    },
    readFileSync(name: string) { assert.ok(files.has(name), `missing fixture file ${name}`); return files.get(name)!; },
    writeFileSync: (name: string, text: string) => files.set(name, String(text)),
    appendFileSync: (name: string, text: string) => files.set(name, (files.get(name) ?? '') + text),
    openSync(name: string, mode: string) { assert.equal(mode, 'w'); const fd = nextFd; nextFd++; fds.set(fd, name); files.set(name, ''); return fd; },
    closeSync: (fd: number) => assert.ok(fds.has(fd)),
    statSync(name: string) { assert.ok(files.has(name)); return { size: files.get(name)!.length }; },
    lstatSync(name: string) { assert.ok(dirs.has(name) || files.has(name)); return { isSymbolicLink: () => false }; },
    statfsSync: () => ({ bavail: 100n, bsize: 1024n ** 3n }),
    rmSync(name: string) {
      removed.push(name);
      for (const file of files.keys()) if (file === name || file.startsWith(`${name}/`)) files.delete(file);
      for (const dir of dirs) if (dir === name || dir.startsWith(`${name}/`)) dirs.delete(dir);
    },
    cpSync: () => assert.fail('fixture has no build outputs to copy'),
    symlinkSync: () => assert.fail('fixture has no dependencies to link'),
  } });
  t.after(() => fakeFs.restore());
  const fakeOs = mock.module('node:os', { defaultExport: { ...os }, namedExports: { ...os, homedir: () => '/fixture/home', loadavg: () => [0, 0, 0] } });
  t.after(() => fakeOs.restore());
  const fakeChild = mock.module('node:child_process', { namedExports: {
    spawn(cmd: string, args: string[], options: { cwd: string; detached: boolean; stdio: (string | number)[] }) {
      commands.push({ cmd, args, cwd: options.cwd });
      assert.equal(options.detached, true);
      const child = Object.assign(new EventEmitter(), {
        stdout: Object.assign(new EventEmitter(), { setEncoding: () => {} }),
        stderr: Object.assign(new EventEmitter(), { setEncoding: () => {} }),
      });
      let stdout = '';
      if (cmd === 'git') {
        if (args[0] === 'ls-files') { assert.deepEqual(args, ['ls-files', '-z', '*.test.ts', '*.test.tsx', '*.test.mjs']); }
        else if (args[0] === 'rev-parse') { assert.deepEqual(args, ['rev-parse', 'HEAD']); stdout = 'fixture-sha\n'; }
        else if (args[0] === 'archive') { assert.deepEqual(args, ['archive', '--format=tar', '-o', path.join(out, 'lanes/lane-0/copy.tar'), 'fixture-sha']); }
        else { assert.ok([`fixture-sha:${source}`, `fixture-sha:${noTests}`].includes(args[1])); assert.equal(args[0], 'show'); stdout = 'if (!allowed) return;'; }
      } else if (cmd === 'tar') {
        assert.deepEqual(args, ['-xf', path.join(out, 'lanes/lane-0/copy.tar'), '-C', laneRepo]);
      } else if (cmd === 'chmod') {
        assert.deepEqual(args, ['-R', 'u+w', laneRepo]);
      } else {
        assert.equal(cmd, process.execPath);
        assert.deepEqual(args, [path.join(repo, 'development/scripts/mutation-sweep.mjs'), source, testPath,
          '--json', '--priority', '--limit=15', '--timeout=180', `--progress=${out}/logs/1.progress.jsonl`]);
        assert.equal(options.cwd, laneRepo);
        assert.equal(files.get(path.join(laneRepo, source)), 'if (!allowed) return;');
        files.set(fds.get(options.stdio[1] as number)!, JSON.stringify({ file: source, results: [
          { line: 1, op: 'guard-never-fires', before: 'if (!allowed) return;', verdict: 'SURVIVED' },
        ] }, null, 2));
      }
      queueMicrotask(() => { child.stdout.emit('data', stdout); child.emit('close', 0, null); });
      return child;
    },
  } });
  t.after(() => fakeChild.restore());
  process.argv = [process.execPath, path.join(repo, 'development/scripts/mutation-lanes.mjs'), `--targets=${target}`, `--out=${out}`, '--lanes=1'];
  t.mock.method(console, 'log', () => {});
  await import(new URL('../../mutation-lanes.mjs?characterization', import.meta.url).href);
  const lines = files.get(path.join(out, 'results.tsv'))!.trimEnd().split('\n').map((line) => line.split('\t'));
  assert.equal(lines.length, 3);
  assert.deepEqual(lines[1].slice(0, 7), ['1', source, '1', '0', '1', '0', '0']);
  assert.equal(lines[1][8], 'rc=0');
  assert.deepEqual(lines[2].slice(0, 7), ['2', noTests, '', '', '', '', '']);
  assert.equal(lines[2][8], 'NO-TESTS');
  assert.equal(commands.filter(({ cmd }) => cmd === process.execPath).length, 1);
  assert.equal(files.has(path.join(laneRepo, source)), false);
  assert.equal(dirs.has(laneRepo), false);
  assert.match(files.get(path.join(out, 'SURVIVORS.md'))!, /row 1 \(T1\).*guard\.ts.*fixture-sha/);
  const status = JSON.parse(files.get(path.join(out, 'lanes-status.json'))!);
  assert.equal(status.rowsDone, 2);
  assert.equal(status.survivorsTotal, 1);
  assert.equal(status.lanes[0].state, 'done');
  assert.ok(removed.includes(laneRepo));
  assert.match(files.get(path.join(out, 'lanes-exit.txt'))!, / completed\n$/);
});
