import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { coveragePath, desktopInventory, mergeShards, ranges, readShards, renderCoverageReport, writeCoverageReport } from '../coverage-report.js';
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
  const { markdown, summary } = renderCoverageReport({ shards, repo: '/repo', inventory: ['apps/desktop/src/missing.ts'] });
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

test('suite ownership rejects dependencies and foreign product images while retaining desktop records', () => {
  assert.equal(coveragePath({ file: ' ./src\\choose.ts ', repo: '/repo', suite: 'admin' }), 'apps/admin/src/choose.ts');
  assert.equal(coveragePath({ file: 'apps/website/src/x.ts', repo: '/repo', suite: 'admin' }), 'apps/website/src/x.ts');
  const { rows, warnings } = mergeShards({ repo: '/repo', shards: [
    shard({ suite: 'admin', text: lcov({ file: 'apps/website/src/foreign.ts' }) }),
    shard({ suite: 'desktop-node', text: lcov({ file: 'src/desktop.ts', left: 1, right: 1 })
      + lcov({ file: 'apps/website/src/foreign.ts' }) }),
    shard({ text: 'TN:no-source\nend_of_record\n' + lcov({ file: 'node_modules/vendor.ts' })
      + lcov({ file: 'apps/desktop/src/foreign.ts' }) + lcov({ file: '../outside.ts' }) }),
  ] });
  assert.deepEqual(rows.map(row => row.file), ['apps/desktop/src/desktop.ts']);
  assert.equal(rows[0]!.image!.line.hit, 2);
  assert.deepEqual(warnings, []);
});

test('reports escape Markdown paths and distinguish branch-only and function-only gaps', () => {
  const text = 'SF:apps/website/src/a|b.ts\nDA:1,1\nLF:1\nLH:1\nFN:1,unused\nFNDA:0,unused\nFNF:1\nFNH:0\nBRDA:1,0,0,0\nBRF:1\nBRH:0\nend_of_record\n';
  const branchOnly = text.replace('FNDA:0,unused', 'FNDA:1,unused').replace('FNH:0', 'FNH:1');
  const functionOnly = text.replace('a|b.ts', 'functions.ts').replace('BRDA:1,0,0,0', 'BRDA:1,0,0,1').replace('BRH:0', 'BRH:1');
  const { markdown } = renderCoverageReport({ repo: '/repo', shards: [shard({ text: branchOnly + functionOnly })],
    inventory: ['apps/website/src/a|b.ts'] });
  assert.match(markdown, /\*\*0\/2\*\*/);
  assert.ok(markdown.split('\n').includes('apps/website/src/a\\|b.ts | 100.0 | 0.00 | 100.0 | — / 1 / —'));
  assert.ok(markdown.split('\n').includes('apps/website/src/functions.ts | 100.0 | 100.0 | 0.00 | — / — / unused#1'));
});

test('desktop inventory deduplicates overlapping areas and ignores files outside production ownership', () => {
  const repo = mkdtempSync(path.join(os.tmpdir(), 'coverage-inventory-'));
  try {
    const root = path.join(repo, 'apps/desktop');
    mkdirSync(path.join(root, 'src/nested'), { recursive: true });
    mkdirSync(path.join(root, 'src/private'), { recursive: true });
    for (const file of ['owned.ts', 'owned.test.ts', 'notes.md']) writeFileSync(path.join(root, 'src', file), '');
    writeFileSync(path.join(root, 'src/nested/other.ts'), '');
    writeFileSync(path.join(root, 'src/private/unowned.ts'), '');
    writeFileSync(path.join(root, 'coverage-floors.json'), JSON.stringify({ areas: [
      { dirs: ['src'], extensions: ['.ts'], excludeDirs: ['src/private'] }, { dirs: ['src/nested'], extensions: ['.ts'] }, { files: ['not-scanned.ts'] },
    ] }));
    assert.deepEqual(desktopInventory({ repo }).sort(), ['apps/desktop/src/nested/other.ts', 'apps/desktop/src/owned.ts']);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('shard layouts reject missing suites and nonnumeric counts before reading artifacts', () => {
  for (const layout of [':2', 'root', 'root:', 'root:-1', 'root:1.5', 'root:no']) {
    assert.throws(() => readShards({ directory: '/unused', layout }), { name: 'Error', message: `Invalid shard layout: ${layout}` });
  }
  assert.deepEqual(readShards({ directory: '/unused', layout: 'root:0' }), []);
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

test('report writes both artifacts for failed/missing shards and includes never-loaded desktop area files', () => {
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
    writeCoverageReport({ directory, layout, out, repo });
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

test('the report CLI validates its arguments and writes isolated artifacts with and without a step summary', () => {
  const repo = mkdtempSync(path.join(os.tmpdir(), 'coverage-cli-'));
  try {
    const desktop = path.join(repo, 'apps/desktop'), directory = path.join(repo, 'inputs');
    const root = path.join(directory, 'raw-coverage-root-1'), out = path.join(repo, 'out');
    mkdirSync(desktop, { recursive: true });
    mkdirSync(root, { recursive: true });
    writeFileSync(path.join(desktop, 'coverage-floors.json'), JSON.stringify({ areas: [] }));
    writeFileSync(path.join(root, 'status.txt'), ' \n');
    writeFileSync(path.join(root, 'lcov.info'), lcov({ file: 'apps/website/src/choose.ts', left: 1, right: 1 }));
    assert.equal(readShards({ directory, layout: 'root:1' })[0]!.outcome, 'missing');
    const command = ['--import', import.meta.resolve('tsx'), fileURLToPath(new URL('../coverage-report.ts', import.meta.url))];
    for (const args of [[], [directory], [directory, 'root:1']]) {
      const refused = spawnSync(process.execPath, [...command, ...args], { cwd: repo, encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: '' }, timeout: 30_000 });
      assert.equal(refused.status, 1, refused.stderr);
      assert.match(refused.stderr, /Error: Usage: coverage-report.ts <artifact-dir> <suite:count,\.\.\.> <out>/);
    }
    const written = spawnSync(process.execPath, [...command, directory, 'root:1', out], {
      cwd: repo, encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: '' }, timeout: 30_000,
    });
    assert.equal(written.status, 0, written.stderr);
    const markdown = readFileSync(path.join(out, 'coverage-report.md'), 'utf8');
    assert.match(markdown, /Files at 100\/100\/100: \*\*1\/1\*\*/);
    assert.match(markdown, /1 shards unavailable, skipped, or missing coverage/);
    const summaryFile = path.join(repo, 'step-summary.md');
    writeFileSync(summaryFile, 'Earlier step\n');
    const appended = spawnSync(process.execPath, [...command, directory, 'root:1', out], {
      cwd: repo, encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: summaryFile }, timeout: 30_000,
    });
    assert.equal(appended.status, 0, appended.stderr);
    assert.equal(readFileSync(summaryFile, 'utf8'), 'Earlier step\n' + readFileSync(path.join(out, 'coverage-summary.md'), 'utf8'));
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('coverage helpers can be embedded in an eval process without invoking the CLI', () => {
  const moduleUrl = new URL('../coverage-report.ts', import.meta.url).href;
  const source = `const { coveragePath } = await import(${JSON.stringify(moduleUrl)});
    process.stdout.write(coveragePath({ file: 'src/chosen.ts', repo: '/repo', suite: 'admin' }));`;
  const result = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), '--input-type=module', '--eval', source], {
    encoding: 'utf8', timeout: 30_000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'apps/admin/src/chosen.ts');
});
