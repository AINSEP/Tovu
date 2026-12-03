import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../check-feature-ranks.mjs', import.meta.url));

/** Fixture tree: two ranked features, one leaf that imports no feature, one tests-only folder. */
function fixtureTree(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'feature-ranks-'));
  for (const file of ['ranked/a.ts', 'leaf/only.ts', 'tests-only/__tests__/x.test.ts', 'nested/deep/inner/b.ts']) {
    const target = path.join(root, 'features', file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, 'export {};\n');
  }
  return root;
}

function runCheck(
  { ranks }: { ranks: Record<string, unknown> },
  { baseRanks = { ranked: 0, leaf: 0, nested: 1 } }: { baseRanks?: Record<string, unknown> | null } = {},
): { status: number | null; problems: string[]; summary: string } {
  const root = fixtureTree();
  try {
    const git = (args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
    git(['init', '-q']);
    const table = path.join(root, 'ranks.json');
    if (baseRanks !== null) {
      writeFileSync(table, JSON.stringify(baseRanks));
      git(['add', 'ranks.json']);
    }
    git(['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--no-gpg-sign', '--allow-empty', '-qm', 'base']);
    writeFileSync(table, JSON.stringify(ranks));
    const result = spawnSync(process.execPath, [script, root, table, '--features', 'features'], {
      encoding: 'utf8', env: { ...process.env, TOVU_DEBT_BASE_REF: 'HEAD' },
    });
    return { status: result.status, problems: result.stderr.split('\n').filter(Boolean).map((line) => line.replace(table, '<table>')), summary: result.stdout.trim() };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('feature rank check passes when every production feature folder has a rank', () => {
  assert.deepEqual(runCheck({ ranks: { ranked: 0, leaf: 0, nested: 1 } }), {
    status: 0,
    problems: [],
    summary: '3 feature folders with production code; 0 problem(s)',
  });
});

test('feature rank check reports a leaf feature with no rank, which an edge rule cannot see', () => {
  assert.deepEqual(runCheck({ ranks: { ranked: 0, nested: 1 } }), {
    status: 1,
    problems: ['unranked feature: leaf (add it to <table>)'],
    summary: '3 feature folders with production code; 1 problem(s)',
  });
});

test('feature rank check reports a rank for a folder that does not exist', () => {
  assert.deepEqual(runCheck({ ranks: { ranked: 0, leaf: 0, nested: 1, gone: 2 } }), {
    status: 1,
    problems: ['stale rank entry: gone (folder does not exist)'],
    summary: '3 feature folders with production code; 1 problem(s)',
  });
});

test('feature rank check reports a rank for a folder that holds only tests', () => {
  assert.deepEqual(runCheck({ ranks: { ranked: 0, leaf: 0, nested: 1, 'tests-only': 0 } }), {
    status: 1,
    problems: ['stale rank entry: tests-only (folder holds no production code)'],
    summary: '3 feature folders with production code; 1 problem(s)',
  });
});

test('feature rank check reports a rank that is not a non-negative integer', () => {
  assert.deepEqual(runCheck({ ranks: { ranked: 0, leaf: 1.5, nested: -1 } }), {
    status: 1,
    problems: [
      'bad rank for leaf: 1.5 (a rank is a non-negative integer)',
      'bad rank for nested: -1 (a rank is a non-negative integer)',
    ],
    summary: '3 feature folders with production code; 2 problem(s)',
  });
});

test('feature rank check freezes retained ranks and requires new features to start at rank 0', () => {
  const baseRanks = { ranked: 1, nested: 1 };
  const result = runCheck({ ranks: { ranked: 0, leaf: 2, nested: 1 } }, { baseRanks });
  assert.equal(result.status, 1);
  assert.deepEqual(result.problems.sort(), [
    'changed rank for ranked: 1 -> 0',
    'new feature leaf must start at rank 0 (found 2)',
  ]);
});

test('feature rank check accepts new rank-0 features and removes rows for deleted features', () => {
  const baseRanks = { ranked: 0, nested: 1, gone: 2 };
  const ranks = { ranked: 0, leaf: 0, nested: 1 };
  assert.equal(runCheck({ ranks }, { baseRanks }).status, 0);
  const stale = runCheck({ ranks: { ...ranks, gone: 2 } }, { baseRanks });
  assert.deepEqual(stale.problems, ['stale rank entry: gone (folder does not exist)']);
});

test('feature rank check fails on a missing or malformed base table', () => {
  const ranks = { ranked: 0, leaf: 0, nested: 1 };
  assert.equal(runCheck({ ranks }, { baseRanks: null }).status, 1);
  assert.equal(runCheck({ ranks }, { baseRanks: { ranked: '0', leaf: 0, nested: 1 } }).status, 1);
});
