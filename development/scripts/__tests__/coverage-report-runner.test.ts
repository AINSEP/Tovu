import assert from 'node:assert/strict';
import * as childProcess from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { TEST_PASSES } from '../../../apps/desktop/src/coverage-floors.js';

function runnerHarness({ t }: { t: TestContext }, _options = {}) {
  const repo = mkdtempSync(path.join(os.tmpdir(), 'coverage-adapter-'));
  const cwd = path.join(repo, 'apps/desktop');
  mkdirSync(cwd, { recursive: true });
  writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ scripts: { test: 'node --test "src/**/*.test.ts"' } }));
  writeFileSync(path.join(cwd, 'coverage-floors.json'), JSON.stringify({ coverageInclude: ['src/**', 'bin/**'] }));
  const calls: Array<{ bin: string; args: string[]; options: childProcess.SpawnSyncOptions }> = [];
  const result: { status: number | null } = { status: 0 };
  // The boundary records every launch. No suite or coverage process is ever started by this test.
  t.mock.module('node:child_process', { defaultExport: { ...childProcess }, namedExports: {
    ...childProcess, spawnSync: (bin: string, args: string[], options: childProcess.SpawnSyncOptions) => {
      calls.push({ bin, args, options });
      return { ...result };
    },
  } });
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  return { repo, cwd, calls, result };
}

test('coverage adapter forwards launch contracts and preserves failed or unavailable process statuses', async t => {
  const h = runnerHarness({ t });
  const { runCoverage, desktopCoverageArgs } = await import('../coverage-report-runner.js');
  const input = { repo: h.repo, destination: "reports/owner's run.info", shard: '2/4' };
  const destination = path.join(h.repo, input.destination);
  const escapedDestination = path.join(h.repo, "reports/owner'\\''s run.info");

  await t.test('root uses the repository script, absolute report path, inherited output and shard environment', () => {
    h.calls.length = 0;
    h.result.status = 7;
    assert.equal(runCoverage({ ...input, suite: 'root' }), 7);
    assert.equal(h.calls.length, 1);
    assert.deepEqual(h.calls[0], { bin: 'bash', args: ['-c',
      `node --test '--experimental-test-coverage' '--test-reporter=lcov' '--test-reporter-destination=${escapedDestination}' '--test-reporter=dot' '--test-reporter-destination=stdout' '--test-coverage-exclude=**/__no_route_coverage_gate_exclusions__/**' "src/**/*.test.ts"`],
    options: { cwd: h.repo, stdio: 'inherit', env: { ...process.env, TEST_SHARD: '2/4' } } });
    h.result.status = null;
    assert.equal(runCoverage({ ...input, suite: 'root' }), 1);
    assert.equal(h.calls.length, 2);
  });

  await t.test('desktop uses the native executable, desktop cwd and both configured includes', () => {
    h.calls.length = 0;
    const pass = TEST_PASSES[0]!;
    h.result.status = 9;
    assert.equal(runCoverage({ ...input, suite: `desktop-${pass.id}` }), 9);
    const launched = h.calls[0]!;
    assert.deepEqual(launched, { bin: process.execPath, args: [...pass.nodeArgs, '--test', '--test-shard=2/4', '--test-concurrency=2',
      '--experimental-test-coverage', '--test-reporter=lcov', `--test-reporter-destination=${destination}`,
      '--test-reporter=dot', '--test-reporter-destination=stdout', '--test-coverage-include=src/**', '--test-coverage-include=bin/**',
      '--test-coverage-exclude=src/**/*.test.ts', '--test-coverage-exclude=src/**/*.test.tsx', ...pass.globs],
    options: { cwd: h.cwd, stdio: 'inherit' } });
    writeFileSync(path.join(h.cwd, 'coverage-floors.json'), '{}');
    h.result.status = null;
    assert.equal(runCoverage({ ...input, suite: `desktop-${pass.id}` }), 1);
    assert.equal(h.calls.length, 2);
    assert.equal(h.calls[1]!.args.some(arg => arg.startsWith('--test-coverage-include=')), false);
  });

  await t.test('an unknown desktop pass is rejected before any launch', () => {
    h.calls.length = 0;
    assert.throws(() => desktopCoverageArgs({ suite: 'desktop-unknown', shard: '1/1', destination, includes: [] }),
      { name: 'Error', message: 'Unknown desktop pass: desktop-unknown' });
    assert.throws(() => runCoverage({ ...input, suite: 'desktop-unknown' }),
      { name: 'Error', message: 'Unknown desktop pass: desktop-unknown' });
    assert.equal(h.calls.length, 0);
  });
});

test('coverage runner CLI rejects each missing positional argument before launching anything', () => {
  for (const args of [[], ['root'], ['root', '1/1']]) {
    const result = childProcess.spawnSync(process.execPath, ['--import', 'tsx',
      path.resolve(import.meta.dirname, '../coverage-report-runner.ts'), ...args], { encoding: 'utf8' });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /Usage: coverage-report-runner\.ts <suite> <shard\/total> <lcov>/);
  }
});

test('coverage runner CLI forwards its cwd and arguments and exits with the launched process status', t => {
  const repo = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'coverage-cli-dispatch-')));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ scripts: { test: 'node --test "fixture.test.ts"' } }));
  const trace = path.join(repo, 'launch.json');
  const result = childProcess.spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), '--import',
    path.join(import.meta.dirname, 'fixtures/coverage-launch-port.mjs'),
    path.resolve(import.meta.dirname, '../coverage-report-runner.ts'), 'root', '3/5', 'out/lcov.info'], {
    cwd: repo, encoding: 'utf8',
    env: { ...process.env, TOVU_TEST_LAUNCH_TRACE: trace },
  });
  assert.equal(result.status, 13, result.stderr);
  const calls = JSON.parse(readFileSync(trace, 'utf8'));
  assert.equal(calls.length, 1);
  const [launched] = calls;
  assert.equal(launched.bin, 'bash');
  assert.deepEqual(launched.args, ['-c', `node --test '--experimental-test-coverage' '--test-reporter=lcov' '--test-reporter-destination=${path.join(repo, 'out/lcov.info')}' '--test-reporter=dot' '--test-reporter-destination=stdout' '--test-coverage-exclude=**/__no_route_coverage_gate_exclusions__/**' "fixture.test.ts"`]);
  assert.equal(launched.options.env.TEST_SHARD, '3/5');
  assert.equal(launched.options.stdio, 'inherit');
  assert.equal(launched.options.cwd, repo);
});

test('coverage command API works in an entryless module host without dispatching a CLI run', () => {
  const moduleUrl = new URL('../coverage-report-runner.ts', import.meta.url).href;
  const expected = `node --test '--experimental-test-coverage' '--test-reporter=lcov' '--test-reporter-destination=/tmp/result.info' '--test-reporter=dot' '--test-reporter-destination=stdout' '--test-coverage-exclude=**/__no_route_coverage_gate_exclusions__/**' "fixture.test.ts"`;
  const program = `import assert from 'node:assert/strict';
    const { rootCoverageCommand } = await import(${JSON.stringify(moduleUrl)});
    const command = rootCoverageCommand({ script: 'node --test "fixture.test.ts"', destination: '/tmp/result.info' });
    assert.equal(command, ${JSON.stringify(expected)});
    console.log('library command verified');`;
  const result = childProcess.spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', program], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'library command verified\n');
});
