import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { desktopCoverageArgs, rootCoverageCommand, runCoverage } from '../coverage-report-runner.js';
import { readShards, writeCoverageReport } from '../coverage-report.js';
import type { CoverageProcessInput, CoverageProcessResult } from '../coverage-report-runner.js';

function fixture(_required = {}, _optional = {}) {
  const repo = mkdtempSync(path.join(os.tmpdir(), 'coverage-evidence-'));
  const directory = path.join(repo, 'raw-coverage-root-1');
  mkdirSync(directory);
  writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ scripts: { test: 'node --test "apps/website/src/**/*.test.ts"' } }));
  const destination = path.join(directory, 'lcov.info');
  const read = ({ name }: { name: string }, _options = {}) => readFileSync(path.join(directory, name), 'utf8');
  const result = (_args = {}, _options = {}) => JSON.parse(read({ name: 'runner-result.json' }));
  const cleanup = (_args = {}, _options = {}) => rmSync(repo, { recursive: true, force: true });
  return { repo, directory, destination, read, result, cleanup };
}

test('root and both desktop passes keep TAP diagnostics beside LCOV and live dot output', () => {
  const destination = "/tmp/owner's evidence/lcov.info", tap = "/tmp/owner's evidence/test-results.tap";
  const command = rootCoverageCommand({ script: 'node --test "src/**/*.test.ts"', destination });
  assert.ok(command.includes('--test-reporter=tap'));
  assert.ok(command.includes("--test-reporter-destination=/tmp/owner'\\''s evidence/test-results.tap"));
  assert.ok(command.indexOf('--test-reporter=tap') < command.indexOf('"src/**/*.test.ts"'));
  for (const suite of ['desktop-node', 'desktop-tsx']) {
    const args = desktopCoverageArgs({ suite, shard: '1/4', destination, includes: ['src/**'] });
    assert.ok(args.includes('--test-reporter=tap'));
    assert.ok(args.includes(`--test-reporter-destination=${tap}`));
    assert.ok(args.includes('--test-reporter=lcov'));
    assert.ok(args.includes('--test-reporter=dot'));
    assert.ok(args.includes('--test-reporter-destination=stdout'));
  }
});

test('a red root run retains partial coverage, full stderr and actual process outcome', () => {
  const f = fixture();
  try {
    const runProcess = ({ executable, args, cwd, env, stderr }: CoverageProcessInput): CoverageProcessResult => {
      assert.equal(executable, 'bash');
      assert.equal(cwd, f.repo);
      assert.equal(env.TEST_SHARD, '2/8');
      assert.ok(args[1]!.includes('--test-reporter=tap'));
      assert.equal(f.result().completed, false);
      writeSync(stderr, 'Postgres connection refused at 127.0.0.1:5432\n');
      writeFileSync(f.destination, 'SF:apps/website/src/partial.ts\nDA:1,1\nend_of_record\n');
      writeFileSync(path.join(f.directory, 'test-results.tap'), 'not ok 1 - nested failure\n  ---\n  location: example.test.ts:4:2\n  ...\n');
      return { status: 7, signal: null };
    };
    assert.equal(runCoverage({ suite: 'root', shard: '2/8', destination: f.destination, repo: f.repo }, { runProcess }), 7);
    assert.match(f.read({ name: 'runner-stderr.txt' }), /Postgres connection refused/);
    assert.match(f.read({ name: 'test-results.tap' }), /location: example.test.ts:4:2/);
    assert.match(f.read({ name: 'lcov.info' }), /partial.ts/);
    assert.deepEqual(f.result(), { suite: 'root', shard: '2/8', node: process.version,
      platform: process.platform, arch: process.arch, completed: true, status: 7, signal: null, errorCode: null });
  } finally { f.cleanup(); }
});

test('signal and spawn errors remain nonzero and retries cannot reuse stale coverage or TAP', () => {
  const f = fixture();
  try {
    const outcomes = [{ status: null, signal: 'SIGTERM' },
      { status: null, signal: null, error: { code: 'ENOENT', message: 'token=super-secret' } },
      { status: 0, signal: 'SIGTERM' }, { status: 0, signal: null, error: { code: 'EIO' } }];
    for (const outcome of outcomes) {
      for (const name of ['lcov.info', 'test-results.tap', 'runner-stderr.txt', 'runner-result.json']) {
        writeFileSync(path.join(f.directory, name), 'stale evidence');
      }
      const runProcess = ({ stderr }: CoverageProcessInput): CoverageProcessResult => {
        assert.equal(f.result().completed, false);
        writeSync(stderr, 'current attempt only\n');
        return outcome;
      };
      assert.equal(runCoverage({ suite: 'root', shard: '1/8', destination: f.destination, repo: f.repo }, { runProcess }), 1);
      assert.equal(f.result().status, outcome.status);
      assert.equal(f.result().signal, outcome.signal);
      assert.equal(f.result().errorCode, outcome.error?.code ?? null);
      assert.doesNotMatch(f.read({ name: 'runner-result.json' }), /super-secret|token=/);
      assert.equal(f.read({ name: 'runner-stderr.txt' }), 'current attempt only\n');
      assert.throws(() => f.read({ name: 'lcov.info' }), /ENOENT/);
      assert.throws(() => f.read({ name: 'test-results.tap' }), /ENOENT/);
    }
  } finally { f.cleanup(); }
});

test('the LCOV destination cannot overwrite a reserved evidence file', () => {
  const f = fixture();
  try {
    const destination = path.join(f.directory, 'test-results.tap');
    writeFileSync(destination, 'existing evidence');
    assert.throws(() => runCoverage({ suite: 'root', shard: '1/8', destination, repo: f.repo }, {
      runProcess: () => { assert.fail('a filename collision must not start a child'); },
    }), /LCOV destination collides with a coverage evidence file/);
    assert.equal(readFileSync(destination, 'utf8'), 'existing evidence');
  } finally { f.cleanup(); }
});

test('desktop execution uses its canonical cwd and records successful completion', () => {
  const f = fixture();
  try {
    const desktop = path.join(f.repo, 'apps/desktop');
    mkdirSync(desktop, { recursive: true });
    writeFileSync(path.join(desktop, 'coverage-floors.json'), JSON.stringify({ coverageInclude: ['src/**'] }));
    const runProcess = ({ executable, args, cwd }: CoverageProcessInput): CoverageProcessResult => {
      assert.equal(executable, process.execPath);
      assert.equal(cwd, desktop);
      assert.ok(args.includes('--test-shard=3/4'));
      assert.ok(args.includes('--test-coverage-include=src/**'));
      assert.ok(args.includes(`--test-reporter-destination=${path.join(f.directory, 'test-results.tap')}`));
      return { status: 0, signal: null };
    };
    assert.equal(runCoverage({ suite: 'desktop-node', shard: '3/4', destination: f.destination, repo: f.repo }, { runProcess }), 0);
    assert.equal(f.result().completed, true);
    assert.equal(f.result().status, 0);
  } finally { f.cleanup(); }
});

test('preparation failures leave an unfinished record rather than old success evidence', () => {
  const f = fixture();
  try {
    rmSync(path.join(f.repo, 'package.json'));
    assert.throws(() => runCoverage({ suite: 'root', shard: '1/8', destination: f.destination, repo: f.repo }, {
      runProcess: () => { assert.fail('preparation must not start a child'); },
    }), /ENOENT/);
    assert.equal(f.result().completed, false);
    assert.equal(f.result().status, null);
    assert.equal(f.read({ name: 'runner-stderr.txt' }), '');
  } finally { f.cleanup(); }
});

test('reports index raw failure evidence for red, empty, legacy and absent shards without assigning blame', () => {
  const f = fixture(), savedSummary = process.env.GITHUB_STEP_SUMMARY;
  try {
    delete process.env.GITHUB_STEP_SUMMARY;
    const tap = 'not ok 1 - assertion\n', result = '{"completed":false}\n';
    writeFileSync(path.join(f.directory, 'status.txt'), 'failure\n');
    writeFileSync(path.join(f.directory, 'test-results.tap'), tap);
    writeFileSync(path.join(f.directory, 'runner-stderr.txt'), '');
    writeFileSync(path.join(f.directory, 'runner-result.json'), result);
    const shards = readShards({ directory: f.repo, layout: 'root:2,admin:1' });
    assert.deepEqual(shards[0]!.evidence, [
      { file: 'raw-coverage-root-1/test-results.tap', bytes: Buffer.byteLength(tap) },
      { file: 'raw-coverage-root-1/runner-stderr.txt', bytes: 0 },
      { file: 'raw-coverage-root-1/runner-result.json', bytes: Buffer.byteLength(result) },
    ]);
    assert.ok(shards[1]!.evidence!.every(row => row.bytes === null));
    assert.ok(shards[2]!.evidence!.every(row => row.bytes === null));
    const out = path.join(f.repo, 'out');
    writeCoverageReport({ directory: f.repo, layout: 'root:2,admin:1', out, repo: f.repo }, { listTrackedFiles: () => [] });
    const inventory = JSON.parse(readFileSync(path.join(out, 'coverage-inventory.json'), 'utf8'));
    assert.deepEqual(inventory.shards[0].evidence, shards[0]!.evidence);
    assert.equal(inventory.complete, false);
    for (const name of ['coverage-report.md', 'coverage-summary.md']) {
      const markdown = readFileSync(path.join(out, name), 'utf8');
      assert.match(markdown, /Failure evidence/);
      assert.ok(markdown.includes('raw-coverage-root-1/test-results.tap'));
      assert.ok(markdown.includes('raw-coverage-root-2/test-results.tap | missing'));
      assert.match(markdown, /0 bytes/);
      assert.match(markdown, /unresolved/i);
      assert.doesNotMatch(markdown, /\| (?:product bug|fixture drift|environment failure) \|/i);
    }
  } finally {
    if (savedSummary === undefined) delete process.env.GITHUB_STEP_SUMMARY;
    else process.env.GITHUB_STEP_SUMMARY = savedSummary;
    f.cleanup();
  }
});
