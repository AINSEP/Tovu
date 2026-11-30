import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { coveragePath, mergeShards, ranges, readShards, renderCoverageReport, writeCoverageReport } from '../coverage-report.js';
import type { Shard } from '../coverage-report.js';
import { desktopCoverageArgs, rootCoverageCommand } from '../coverage-report-runner.js';
import { TEST_PASSES } from '../../../apps/desktop/src/coverage-floors.js';

function lcov({ file, left = 0, right = 0 }: { file: string; left?: number; right?: number }, _options = {}): string {
  return `SF:${file}\nFN:1,choose\nFNDA:${left},choose\nDA:1,${left}\nDA:2,${right}\nLF:2\nLH:${Number(left > 0) + Number(right > 0)}\nBRDA:2,0,0,${left}\nBRDA:2,0,1,${right}\nBRF:2\nBRH:${Number(left > 0) + Number(right > 0)}\nFNF:1\nFNH:${Number(left > 0)}\nend_of_record\n`;
}

function shard({ text, outcome = 'success', suite = 'root', id = 'root-1' }: Partial<Shard> & { text: string }, _options = {}): Shard {
  return { text, outcome, suite, id };
}

test('shards union complementary hits without doubling denominators, retaining zero-hit include files', () => {
  const file = 'apps/admin/src/choose.ts', unloaded = 'apps/admin/src/unloaded.ts';
  const shards = [shard({ suite: 'admin', text: lcov({ file, left: 1 }) + lcov({ file: unloaded }) }),
    shard({ suite: 'admin', text: lcov({ file, right: 1 }), outcome: 'failure' })];
  const { rows } = mergeShards({ shards, repo: '/repo' });
  assert.equal(rows[0]!.image!.line.found, 2);
  assert.equal(rows[0]!.image!.branch.hit, 2);
  assert.equal(rows[0]!.image!.funcs.found, 1);
  const { markdown } = renderCoverageReport({ shards, repo: '/repo' });
  assert.match(markdown, /\*\*1\/2\*\*/);
  assert.match(markdown, /\*\*1 shards had failing tests\*\*/);
  assert.match(markdown, /unloaded.ts \| 0.00 \| 0.00 \| 0.00 \| 1-2 \/ 2 \/ choose#1/);
  assert.doesNotMatch(markdown, /^apps\/admin\/src\/choose.ts \|/m);
});

test('full table sorts paths, summary caps worst files at 40, missing desktop files stay visible', () => {
  const files = Array.from({ length: 45 }, (_, index) => `apps/website/src/file-${String(index).padStart(2, '0')}.ts`);
  const shards = [shard({ text: [...files].reverse().map(file => lcov({ file })).join('') }),
    shard({ text: '', outcome: 'missing', id: 'root-2' })];
  const { markdown, summary } = renderCoverageReport({ shards, repo: '/repo', inventory: [...files, 'apps/desktop/src/missing.ts'] });
  assert.match(markdown, /\*\*0\/46\*\*/);
  assert.match(markdown, /axis: \*\*46\*\*/);
  assert.match(markdown, /1 shards unavailable/);
  assert.match(markdown, /missing.ts \| 0.00 \| 0.00 \| 0.00 \| whole file \(no coverage\)/);
  const rows = markdown.split('\n').filter(line => line.startsWith('apps/'));
  assert.deepEqual(rows, [...rows].sort());
  assert.equal(summary.split('\n').filter(line => line.startsWith('apps/')).length, 40);
  assert.equal(ranges({ positions: [6, 1, 2, 4, 4, 5] }), '1-2,4-6');
});

test('paths normalize per suite and ownership prevents mixing Vitest and Node denominators', () => {
  assert.equal(coveragePath({ file: '/repo/apps/website/src/x.ts', repo: '/repo', suite: 'root' }), 'apps/website/src/x.ts');
  assert.equal(coveragePath({ file: 'src/x.ts', repo: '/repo', suite: 'admin' }), 'apps/admin/src/x.ts');
  assert.equal(coveragePath({ file: 'src/x.ts', repo: '/repo', suite: 'desktop-node' }), 'apps/desktop/src/x.ts');
  const shards = [shard({ text: lcov({ file: 'apps/admin/src/x.ts', left: 1, right: 1 }) }),
    shard({ suite: 'admin', text: lcov({ file: 'src/x.ts' }) }),
    shard({ text: lcov({ file: '/elsewhere/external.ts' }) })];
  const { rows } = mergeShards({ shards, repo: '/repo' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.image!.line.hit, 0);
});

test('truncated tails are omitted and called out while empty axes are perfect for measured files', () => {
  const text = 'SF:apps/website/src/plain.ts\nDA:1,1\nLF:1\nLH:1\nBRF:0\nBRH:0\nFNF:0\nFNH:0\nend_of_record\nSF:truncated.ts\n';
  const { markdown } = renderCoverageReport({ shards: [shard({ text })], repo: '/repo' });
  assert.match(markdown, /\*\*1\/1\*\*/);
  assert.match(markdown, /truncated final LCOV record omitted/);
});

test('runner injects coverage before existing root test globs and preserves desktop pass/config flags', () => {
  const script = 'TSX_TSCONFIG_PATH=config.json node --import tsx --test ${TEST_SHARD:+--test-shard=$TEST_SHARD} "src/**/*.test.ts"';
  const command = rootCoverageCommand({ script, destination: "/tmp/owner's report/lcov.info" });
  assert.ok(command.indexOf('--experimental-test-coverage') < command.indexOf('"src/**/*.test.ts"'));
  assert.ok(command.includes('${TEST_SHARD:+--test-shard=$TEST_SHARD}'));
  assert.ok(command.includes("owner'\\''s report"));
  assert.throws(() => rootCoverageCommand({ script: 'different-runner', destination: '/tmp/cov' }), /expected/);
  for (const pass of TEST_PASSES) {
    const args = desktopCoverageArgs({ suite: `desktop-${pass.id}`, shard: '2/4', destination: '/tmp/cov', includes: ['src/**', 'bin/**'] });
    assert.deepEqual(args.slice(0, pass.nodeArgs.length), pass.nodeArgs);
    assert.deepEqual(args.slice(-pass.globs.length), pass.globs);
    assert.ok(args.includes('--test-shard=2/4'));
    assert.ok(args.includes('--test-coverage-include=bin/**'));
    assert.ok(args.includes('--test-reporter=lcov'));
  }
});

test('report writes artifacts for failed/missing shards and includes never-loaded tracked desktop files', () => {
  const repo = mkdtempSync(path.join(os.tmpdir(), 'cloud-coverage-'));
  const savedSummary = process.env.GITHUB_STEP_SUMMARY;
  try {
    const desktop = path.join(repo, 'apps/desktop');
    mkdirSync(path.join(desktop, 'src'), { recursive: true });
    writeFileSync(path.join(desktop, 'src/unloaded.ts'), 'export const unloaded = 1;\n');
    writeFileSync(path.join(desktop, 'coverage-floors.json'), JSON.stringify({ areas: [{ dirs: ['src'], extensions: ['.ts'] }] }));
    const directory = path.join(repo, 'inputs'), root = path.join(directory, 'raw-coverage-root-1');
    mkdirSync(root, { recursive: true });
    writeFileSync(path.join(root, 'status.txt'), 'failure\n');
    writeFileSync(path.join(root, 'lcov.info'), lcov({ file: 'apps/website/src/red.ts', left: 1 }));
    const layout = 'root:2,admin:1', out = path.join(repo, 'out');
    assert.deepEqual(readShards({ directory, layout }).map(row => row.outcome), ['failure', 'missing', 'missing']);
    process.env.GITHUB_STEP_SUMMARY = path.join(repo, 'summary.md');
    writeCoverageReport({ directory, layout, out, repo }, {
      listTrackedFiles: () => ['apps/website/src/red.ts', 'apps/desktop/src/unloaded.ts'],
    });
    const markdown = readFileSync(path.join(out, 'coverage-report.md'), 'utf8');
    assert.match(markdown, /1 shards had failing tests/);
    assert.match(markdown, /2 shards unavailable/);
    assert.match(markdown, /apps\/desktop\/src\/unloaded.ts/);
    assert.equal(readFileSync(process.env.GITHUB_STEP_SUMMARY, 'utf8'), readFileSync(path.join(out, 'coverage-summary.md'), 'utf8'));
  } finally {
    if (savedSummary === undefined) delete process.env.GITHUB_STEP_SUMMARY;
    else process.env.GITHUB_STEP_SUMMARY = savedSummary;
    rmSync(repo, { recursive: true, force: true });
  }
});

function assertCensusTables({ markdown, excluded }: { markdown: string; excluded: string }, _optional = {}): void {
  // Excluded files belong in the separate audit table, never in the coverage denominator.
  const [coverageTable, exclusionNotes] = markdown.split('## Tracked source exclusions');
  assert.doesNotMatch(coverageTable!, /^apps\/website\/src\/(helper\.test|leftover)\.ts \|/m);
  assert.ok(exclusionNotes!.includes(`${excluded} | test or fixture`));
}

test('cloud artifacts retain never-loaded files in every scope and reject non-census LCOV records', () => {
  const repo = mkdtempSync(path.join(os.tmpdir(), 'tracked-cloud-coverage-'));
  const savedSummary = process.env.GITHUB_STEP_SUMMARY;
  const missing = [
    'apps/website/src/absent.ts', 'apps/admin/src/absent.tsx', 'apps/desktop/src/absent.ts',
    'apps/site-chat/src/absent.ts', 'packages/contracts/src/absent.ts', 'packages/sdk/src/absent.ts',
    'development/scripts/absent.mjs', 'scripts/absent.js', 'content/agent-plugins/demo/absent.mjs',
  ];
  const measured = 'apps/website/src/measured.ts', zero = 'apps/website/src/zero.ts';
  const excluded = 'apps/website/src/helper.test.ts', untracked = 'apps/website/src/leftover.ts';
  try {
    process.env.GITHUB_STEP_SUMMARY = path.join(repo, 'summary.md');
    const directory = path.join(repo, 'inputs'), root = path.join(directory, 'raw-coverage-root-1');
    mkdirSync(root, { recursive: true });
    writeFileSync(path.join(root, 'status.txt'), 'failure\n');
    writeFileSync(path.join(root, 'lcov.info'), lcov({ file: measured, left: 1, right: 1 })
      + lcov({ file: zero }) + lcov({ file: excluded }) + lcov({ file: untracked }));
    const out = path.join(repo, 'out');
    writeCoverageReport({ directory, layout: 'root:8,admin:1,desktop-node:1,desktop-tsx:1', out, repo }, {
      listTrackedFiles: () => [...missing, measured, zero, excluded],
    });
    const markdown = readFileSync(path.join(out, 'coverage-report.md'), 'utf8');
    const inventory = JSON.parse(readFileSync(path.join(out, 'coverage-inventory.json'), 'utf8'));
    assert.equal(inventory.complete, false);
    assert.equal(inventory.files.length, missing.length + 2);
    assert.equal(inventory.shards.length, 11);
    assert.equal(inventory.shards.filter((row: { outcome: string }) => row.outcome === 'missing').length, 10);
    for (const file of missing) {
      assert.ok(markdown.includes(`${file} | 0.00 | 0.00 | 0.00 | whole file (no coverage)`), file);
      const row = inventory.files.find((row: { file: string }) => row.file === file);
      assert.equal(row.status, 'ABSENT-FROM-LCOV');
      assert.deepEqual(row.coverage, { line: null, branch: null, funcs: null });
    }
    assert.deepEqual(inventory.files.find((row: { file: string }) => row.file === measured).coverage.line,
      { found: 2, hit: 2, pct: 100 });
    assert.equal(inventory.files.find((row: { file: string }) => row.file === zero).status, 'MEASURED');
    assert.deepEqual(inventory.excluded, [{ file: excluded, reason: 'test or fixture' }]);
    assert.deepEqual(inventory.ignoredCoverage, [excluded, untracked].sort());
    assert.match(markdown, /\*\*1\/11\*\*/);
    assert.match(markdown, /10 shards unavailable/);
    assert.ok(inventory.areas.some((row: { area: string; absent: number }) => row.area === 'site-chat' && row.absent === 1));
    assertCensusTables({ markdown, excluded });
    assert.match(markdown, /Tracked source exclusions/);
  } finally {
    if (savedSummary === undefined) delete process.env.GITHUB_STEP_SUMMARY;
    else process.env.GITHUB_STEP_SUMMARY = savedSummary;
    rmSync(repo, { recursive: true, force: true });
  }
});

test('complete means every expected shard succeeded with coverage, including a legitimately empty census', () => {
  const file = 'apps/website/src/covered.ts';
  const good = shard({ text: lcov({ file, left: 1, right: 1 }) });
  const render = ({ shards }: { shards: Shard[] }, _optional = {}) =>
    renderCoverageReport({ shards, repo: '/repo', inventory: [file] }).inventory;
  assert.equal(render({ shards: [good] }).complete, true);
  assert.equal(render({ shards: [{ ...good, outcome: 'failure' }] }).complete, false);
  assert.equal(render({ shards: [{ ...good, outcome: 'missing' }] }).complete, false);
  assert.equal(render({ shards: [{ ...good, text: '' }] }).complete, false);
  assert.equal(render({ shards: [{ ...good, text: 'diagnostics without LCOV' }] }).complete, false);
  assert.equal(render({ shards: [{ ...good, text: good.text + 'SF:truncated.ts\n' }] }).complete, false);
  assert.equal(render({ shards: [] }).complete, false);
  const empty = renderCoverageReport({ shards: [good], repo: '/repo', inventory: [] });
  assert.deepEqual(empty.inventory.files, []);
  assert.deepEqual(empty.inventory.ignoredCoverage, [file]);
});
