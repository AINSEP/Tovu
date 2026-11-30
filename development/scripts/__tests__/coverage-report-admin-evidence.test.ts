import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runCoverage } from '../coverage-report-runner.js';
import { readShards, writeCoverageReport } from '../coverage-report.js';
import type { CoverageProcessInput, CoverageProcessResult } from '../coverage-report-runner.js';

function fixture(_required = {}, _optional = {}) {
  const repo = mkdtempSync(path.join(os.tmpdir(), "admin's coverage evidence-"));
  const directory = path.join(repo, 'raw-coverage-admin-1');
  mkdirSync(directory);
  mkdirSync(path.join(repo, 'apps/admin'), { recursive: true });
  const file = ({ name }: { name: string }, _options = {}) => path.join(directory, name);
  const read = ({ name }: { name: string }, _options = {}) => readFileSync(file({ name }), 'utf8');
  const result = (_args = {}, _options = {}) => JSON.parse(read({ name: 'runner-result.json' }));
  const cleanup = (_args = {}, _options = {}) => rmSync(repo, { recursive: true, force: true });
  const input = { repo, suite: 'admin', shard: '1/8', destination: file({ name: 'lcov.info' }) };
  return { repo, directory, file, read, result, cleanup, input };
}

test('admin keeps its npm entry point, shard, live reporter and unmodified JSON failure diagnostics', () => {
  const f = fixture();
  const diagnostics = JSON.stringify({ success: false, testResults: [{ name: 'src/widget.test.tsx',
    assertionResults: [{ fullName: 'widget > rejects stale state', status: 'failed',
      location: { line: 12, column: 3 }, failureMessages: ['Expected ready; received stale\n  at widget.test.tsx:12:3'] }] }] });
  try {
    const runProcess = ({ executable, args, cwd, env, stderr }: CoverageProcessInput): CoverageProcessResult => {
      assert.equal(executable, 'npm');
      assert.equal(cwd, path.join(f.repo, 'apps/admin'));
      assert.deepEqual(args.slice(0, 3), ['run', 'test', '--']);
      for (const flag of ['--shard=1/8', '--maxWorkers=2', '--coverage', '--reporter=default', '--reporter=json',
        `--outputFile.json=${f.file({ name: 'test-results.json' })}`,
        `--coverage.reportsDirectory=${f.directory}`, '--coverage.clean=false']) assert.ok(args.includes(flag), flag);
      assert.equal(env.PATH, process.env.PATH);
      assert.equal(f.result().completed, false);
      writeSync(stderr, 'Failed to load widget fixture\n');
      writeFileSync(f.file({ name: 'test-results.json' }), diagnostics);
      writeFileSync(f.input.destination, 'SF:src/widget.tsx\nDA:1,0\nend_of_record\n');
      return { status: 9, signal: null };
    };
    assert.equal(runCoverage(f.input, { runProcess }), 9);
    assert.equal(f.read({ name: 'test-results.json' }), diagnostics);
    assert.equal(f.read({ name: 'runner-stderr.txt' }), 'Failed to load widget fixture\n');
    assert.match(f.read({ name: 'lcov.info' }), /SF:src\/widget.tsx/);
    assert.deepEqual(f.result(), { suite: 'admin', shard: '1/8', node: process.version,
      platform: process.platform, arch: process.arch, completed: true, status: 9, signal: null, errorCode: null });
  } finally { f.cleanup(); }
});

test('admin retries discard old reporter evidence and preserve unrelated setup files for every outcome', () => {
  const f = fixture();
  try {
    writeFileSync(f.file({ name: 'setup-result.json' }), '{"completed":true}\n');
    const outcomes = [{ status: 0, signal: null }, { status: null, signal: 'SIGTERM' },
      { status: null, signal: null, error: { code: 'ENOENT', message: 'credential=secret' } }];
    for (const outcome of outcomes) {
      for (const name of ['lcov.info', 'test-results.json', 'test-results.tap', 'runner-stderr.txt', 'runner-result.json']) {
        writeFileSync(f.file({ name }), 'old attempt');
      }
      const runProcess = ({ stderr }: CoverageProcessInput): CoverageProcessResult => {
        assert.equal(f.result().completed, false);
        for (const name of ['lcov.info', 'test-results.json', 'test-results.tap']) assert.equal(existsSync(f.file({ name })), false, name);
        writeSync(stderr, 'this attempt\n');
        return outcome;
      };
      assert.equal(runCoverage(f.input, { runProcess }), outcome.status === 0 ? 0 : 1);
      assert.equal(f.result().completed, true);
      assert.equal(f.result().status, outcome.status);
      assert.equal(f.result().signal, outcome.signal);
      assert.equal(f.result().errorCode, outcome.error?.code ?? null);
      assert.doesNotMatch(f.read({ name: 'runner-result.json' }), /credential|secret/);
      assert.equal(f.read({ name: 'runner-stderr.txt' }), 'this attempt\n');
      assert.equal(f.read({ name: 'setup-result.json' }), '{"completed":true}\n');
    }
  } finally { f.cleanup(); }
});

test('admin rejects unsupported LCOV filenames before deleting evidence or starting Vitest', () => {
  const f = fixture();
  try {
    writeFileSync(f.file({ name: 'test-results.json' }), 'keep evidence');
    for (const name of ['custom.info', 'test-results.json', 'runner-result.json']) {
      assert.throws(() => runCoverage({ ...f.input, destination: f.file({ name }) }, {
        runProcess: () => { assert.fail('an invalid destination must not start Vitest'); },
      }), /(?:Admin coverage requires the LCOV filename lcov.info|LCOV destination collides)/);
      assert.equal(f.read({ name: 'test-results.json' }), 'keep evidence');
    }
  } finally { f.cleanup(); }
});

test('reports index admin JSON rather than TAP with absent and empty evidence remaining explicit', () => {
  const f = fixture(), savedSummary = process.env.GITHUB_STEP_SUMMARY;
  try {
    delete process.env.GITHUB_STEP_SUMMARY;
    const json = '{"success":false,"testResults":[]}\n';
    writeFileSync(f.file({ name: 'test-results.json' }), json);
    writeFileSync(f.file({ name: 'runner-stderr.txt' }), '');
    writeFileSync(f.file({ name: 'status.txt' }), 'failure\n');
    const layout = 'root:1,admin:2,desktop-node:1';
    const shards = readShards({ directory: f.repo, layout });
    const expected = [
      { file: 'raw-coverage-admin-1/test-results.json', bytes: Buffer.byteLength(json) },
      { file: 'raw-coverage-admin-1/runner-stderr.txt', bytes: 0 },
      { file: 'raw-coverage-admin-1/runner-result.json', bytes: null },
    ];
    assert.deepEqual(shards[1]!.evidence, expected);
    assert.equal(shards[2]!.evidence![0]!.file, 'raw-coverage-admin-2/test-results.json');
    assert.ok(shards[2]!.evidence!.every(row => row.bytes === null));
    for (const index of [0, 3]) assert.match(shards[index]!.evidence![0]!.file, /test-results\.tap$/);
    const out = path.join(f.repo, 'report');
    writeCoverageReport({ directory: f.repo, layout, out, repo: f.repo }, { listTrackedFiles: () => [] });
    const inventory = JSON.parse(readFileSync(path.join(out, 'coverage-inventory.json'), 'utf8'));
    assert.deepEqual(inventory.shards[1].evidence, expected);
    assert.equal(inventory.complete, false);
    for (const name of ['coverage-report.md', 'coverage-summary.md']) {
      const markdown = readFileSync(path.join(out, name), 'utf8');
      assert.ok(markdown.includes(`raw-coverage-admin-1/test-results.json | ${Buffer.byteLength(json)} bytes`));
      assert.ok(markdown.includes('raw-coverage-admin-2/test-results.json | missing'));
      assert.doesNotMatch(markdown, /raw-coverage-admin-\d+\/test-results\.tap/);
      assert.match(markdown, /unresolved/);
    }
  } finally {
    if (savedSummary === undefined) delete process.env.GITHUB_STEP_SUMMARY;
    else process.env.GITHUB_STEP_SUMMARY = savedSummary;
    f.cleanup();
  }
});
