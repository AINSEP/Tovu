import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runCoverageSetup } from '../coverage-report-setup.mjs';
import { runCoverage } from '../coverage-report-runner.js';
import { readShards, writeCoverageReport } from '../coverage-report.js';

function fixture(_required = {}, _optional = {}) {
  const repo = mkdtempSync(path.join(os.tmpdir(), 'coverage-setup-'));
  const directory = path.join(repo, 'raw-coverage-root-1');
  mkdirSync(directory);
  const file = ({ name }: { name: string }, _options = {}) => path.join(directory, name);
  const read = ({ name }: { name: string }, _options = {}) => readFileSync(file({ name }), 'utf8');
  const result = (_args = {}, _options = {}) => JSON.parse(read({ name: 'setup-result.json' }));
  const cleanup = (_args = {}, _options = {}) => rmSync(repo, { recursive: true, force: true });
  const input = { suite: 'root', shard: '1/8', repo, directory, executable: 'bash', args: ['-e', '-c', 'existing setup commands'] };
  return { repo, directory, file, read, result, cleanup, input };
}

test('setup captures a failed pre-install command without requiring a package manifest or dependencies', () => {
  const f = fixture();
  try {
    const exit = runCoverageSetup(f.input, { runProcess: ({ executable, args, cwd, env, stdout, stderr }) => {
      assert.equal(executable, f.input.executable);
      assert.deepEqual(args, f.input.args);
      assert.equal(cwd, f.repo);
      assert.equal(env.PATH, process.env.PATH);
      assert.equal(f.result().completed, false);
      assert.equal(existsSync(f.file({ name: 'setup-resources.json' })), true);
      writeSync(stdout, 'npm dependency resolution started\n');
      writeSync(stderr, 'npm registry request failed\n');
      return { status: 17, signal: null };
    } });
    assert.equal(exit, 17);
    assert.equal(f.read({ name: 'setup-stdout.txt' }), 'npm dependency resolution started\n');
    assert.equal(f.read({ name: 'setup-stderr.txt' }), 'npm registry request failed\n');
    assert.deepEqual(f.result(), { suite: 'root', shard: '1/8', node: process.version,
      platform: process.platform, arch: process.arch, completed: true, status: 17, signal: null, errorCode: null });
    assert.equal(existsSync(path.join(f.repo, 'package.json')), false);
  } finally { f.cleanup(); }
});

test('setup retries clear stale test and setup files but preserve unrelated artifacts', () => {
  const f = fixture();
  const stale = ['lcov.info', 'test-results.tap', 'test-results.json', 'runner-result.json', 'runner-stderr.txt', 'status.txt',
    'setup-result.json', 'setup-stdout.txt', 'setup-stderr.txt', 'setup-resources.json'];
  try {
    for (const outcome of [{ status: 0, signal: null }, { status: 0, signal: 'SIGTERM' },
      { status: 0, signal: null, error: { code: 'ENOENT', message: 'token=secret' } }]) {
      for (const name of stale) writeFileSync(f.file({ name }), 'previous attempt');
      writeFileSync(f.file({ name: 'operator-note.txt' }), 'keep note');
      const exit = runCoverageSetup({ ...f.input, args: ['password=hidden'] }, { runProcess: ({ stderr }) => {
        assert.equal(f.result().completed, false);
        for (const name of stale.slice(0, 6)) assert.equal(existsSync(f.file({ name })), false, name);
        writeSync(stderr, 'current attempt\n');
        return outcome;
      } });
      assert.equal(exit, outcome.signal || outcome.error ? 1 : 0);
      assert.equal(f.result().status, 0);
      assert.equal(f.result().signal, outcome.signal);
      assert.equal(f.result().errorCode, outcome.error?.code ?? null);
      assert.equal(f.result().completed, true);
      assert.doesNotMatch(f.read({ name: 'setup-result.json' }), /password|hidden|token|secret/);
      assert.equal(f.read({ name: 'setup-stdout.txt' }), '');
      assert.equal(f.read({ name: 'setup-stderr.txt' }), 'current attempt\n');
      assert.equal(f.read({ name: 'operator-note.txt' }), 'keep note');
    }
  } finally { f.cleanup(); }
});

test('the plain Node setup CLI retains real child diagnostics and propagates failure before dependencies exist', () => {
  const f = fixture();
  try {
    const script = fileURLToPath(new URL('../coverage-report-setup.mjs', import.meta.url));
    const command = "process.stdout.write('install started\\n'); process.stderr.write('install failed\\n'); process.exitCode = 6;";
    const result = spawnSync(process.execPath, [script, 'root', '1/8', 'raw-coverage-root-1', '--',
      process.execPath, '--input-type=module', '-e', command], { cwd: f.repo, encoding: 'utf8' });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 6, result.stderr);
    assert.equal(result.signal, null);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
    assert.equal(f.read({ name: 'setup-stdout.txt' }), 'install started\n');
    assert.equal(f.read({ name: 'setup-stderr.txt' }), 'install failed\n');
    assert.equal(f.result().status, 6);
    assert.equal(f.result().completed, true);
    assert.equal(existsSync(path.join(f.repo, 'node_modules')), false);
  } finally { f.cleanup(); }
});

test('a custom test LCOV destination cannot overwrite setup evidence', () => {
  const f = fixture();
  try {
    for (const name of ['setup-result.json', 'setup-stdout.txt', 'setup-stderr.txt', 'setup-resources.json']) {
      writeFileSync(f.file({ name }), 'preserved setup evidence');
      assert.throws(() => runCoverage({ suite: 'root', shard: '1/8', destination: f.file({ name }), repo: f.repo }, {
        runProcess: () => { assert.fail('a setup filename collision must not start tests'); },
      }), /LCOV destination collides with a coverage evidence file/);
      assert.equal(f.read({ name }), 'preserved setup evidence');
    }
  } finally { f.cleanup(); }
});

test('an interrupted setup leaves unfinished evidence and setup-start resource availability', () => {
  const f = fixture();
  try {
    assert.throws(() => runCoverageSetup(f.input, { runProcess: ({ stdout }) => {
      writeSync(stdout, 'build started\n');
      throw new Error('parent interrupted');
    } }), /parent interrupted/);
    assert.equal(f.result().completed, false);
    assert.equal(f.result().status, null);
    assert.equal(f.read({ name: 'setup-stdout.txt' }), 'build started\n');
    const resources = JSON.parse(f.read({ name: 'setup-resources.json' }));
    assert.equal(resources.phase, 'setup-start');
    assert.equal(resources.node, process.version);
    assert.equal(resources.platform, process.platform);
    assert.equal(resources.arch, process.arch);
    assert.ok(Number.isInteger(resources.availableParallelism) && resources.availableParallelism > 0);
    assert.ok(resources.memory.totalBytes >= resources.memory.freeBytes);
    assert.ok(resources.memory.freeBytes >= 0);
    assert.ok(resources.filesystem.totalBytes >= resources.filesystem.availableBytes);
    assert.ok(resources.filesystem.availableBytes >= 0);
  } finally { f.cleanup(); }
});

test('test execution preserves setup evidence and reports index present, empty and missing setup files', () => {
  const f = fixture(), savedSummary = process.env.GITHUB_STEP_SUMMARY;
  try {
    delete process.env.GITHUB_STEP_SUMMARY;
    assert.equal(runCoverageSetup(f.input, { runProcess: ({ stdout }) => {
      writeSync(stdout, 'setup complete\n');
      return { status: 0, signal: null };
    } }), 0);
    const names = ['setup-result.json', 'setup-stdout.txt', 'setup-stderr.txt', 'setup-resources.json'];
    const before = names.map(name => f.read({ name }));
    writeFileSync(path.join(f.repo, 'package.json'), JSON.stringify({ scripts: { test: 'node --test "src/**/*.test.ts"' } }));
    assert.equal(runCoverage({ suite: 'root', shard: '1/8', destination: f.file({ name: 'lcov.info' }), repo: f.repo }, {
      runProcess: () => ({ status: 0, signal: null }),
    }), 0);
    assert.deepEqual(names.map(name => f.read({ name })), before);
    const layout = 'root:2,admin:1,desktop-node:1';
    const shards = readShards({ directory: f.repo, layout });
    const expected = names.map((name, index) => ({ file: `raw-coverage-root-1/${name}`, bytes: Buffer.byteLength(before[index]!) }));
    assert.deepEqual(shards[0]!.setupEvidence, expected);
    for (const shard of shards.slice(1)) assert.ok(shard.setupEvidence!.every(row => row.bytes === null));
    const out = path.join(f.repo, 'report');
    writeCoverageReport({ directory: f.repo, layout, out, repo: f.repo }, { listTrackedFiles: () => [] });
    const inventory = JSON.parse(readFileSync(path.join(out, 'coverage-inventory.json'), 'utf8'));
    assert.deepEqual(inventory.shards[0].setupEvidence, expected);
    assert.equal(inventory.complete, false);
    assert.equal(inventory.shards[0].outcome, 'missing');
    for (const name of ['coverage-report.md', 'coverage-summary.md']) {
      const markdown = readFileSync(path.join(out, name), 'utf8');
      assert.ok(markdown.includes('raw-coverage-root-1/setup-stderr.txt | 0 bytes'));
      assert.ok(markdown.includes('raw-coverage-root-2/setup-result.json | missing'));
      assert.match(markdown, /unresolved/);
    }
  } finally {
    if (savedSummary === undefined) delete process.env.GITHUB_STEP_SUMMARY;
    else process.env.GITHUB_STEP_SUMMARY = savedSummary;
    f.cleanup();
  }
});
