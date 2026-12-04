import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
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

function fixtureGit(required: { root: string; args: string[] }): string {
  const result = spawnSync('git', required.args, { cwd: required.root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function commitBase(required: { root: string; table: string }, optional: { contents?: string } = {}): string {
  const { root, table } = required;
  fixtureGit({ root, args: ['init', '-q'] });
  if (optional.contents !== undefined) {
    writeFileSync(table, optional.contents);
    fixtureGit({ root, args: ['add', 'ranks.json'] });
  }
  fixtureGit({ root, args: [
    '-c', 'user.name=Tovu fixture', '-c', 'user.email=fixture@example.test', '-c', 'commit.gpgsign=false',
    '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'base ranks', '--allow-empty',
  ] });
  return fixtureGit({ root, args: ['rev-parse', 'HEAD'] });
}

function runCheck(
  required: { ranks: Record<string, unknown> },
  optional: { base?: { contents?: string; ref?: string; useDefault?: boolean } } = {},
): { status: number | null; problems: string[]; summary: string } {
  const root = fixtureTree();
  try {
    const table = path.join(root, 'ranks.json');
    const args = [script, root, table, '--features', 'features'];
    if (optional.base) {
      const commit = commitBase({ root, table }, optional.base);
      args.push('--strict', '--base', optional.base.ref ?? commit);
      if (optional.base.useDefault) {
        fixtureGit({ root, args: ['update-ref', 'refs/remotes/origin/main', commit] });
        fixtureGit({ root, args: ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'] });
      }
    }
    writeFileSync(table, JSON.stringify(required.ranks));
    const env = { ...process.env };
    delete env.TOVU_DEBT_DEFAULT_REF;
    const result = spawnSync(process.execPath, args, { encoding: 'utf8', env });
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

const BASE_RANKS = JSON.stringify({ ranked: 0, nested: 1 });

test('strict feature rank check rejects increases, decreases and positive ranks for new features', () => {
  const result = runCheck({ ranks: { ranked: 1, leaf: 2, nested: 0 } }, { base: { contents: BASE_RANKS } });
  assert.equal(result.status, 1);
  assert.deepEqual(result.problems, [
    'changed feature rank: ranked (0 -> 1)',
    'new feature must start at rank 0: leaf (found 2)',
    'changed feature rank: nested (1 -> 0)',
  ]);
});

test('strict feature rank check accepts unchanged ranks and a new rank-0 feature', () => {
  const result = runCheck({ ranks: { ranked: 0, leaf: 0, nested: 1 } }, { base: { contents: BASE_RANKS } });
  assert.equal(result.status, 0);
  assert.deepEqual(result.problems, []);
});

test('strict feature rank check uses the default branch for a zero base SHA', () => {
  const result = runCheck({ ranks: { ranked: 1, leaf: 0, nested: 1 } }, {
    base: { contents: BASE_RANKS, ref: '0'.repeat(40), useDefault: true },
  });
  assert.equal(result.status, 1);
  assert.deepEqual(result.problems, ['changed feature rank: ranked (0 -> 1)']);
});

test('strict feature rank check rejects a missing or unreadable base file', () => {
  const required = { ranks: { ranked: 0, leaf: 0, nested: 1 } };
  const missing = runCheck(required, { base: {} });
  assert.equal(missing.status, 1);
  assert.match(missing.problems.join('\n'), /Cannot read ranks\.json from debt base/);
  const malformed = runCheck(required, { base: { contents: '{' } });
  assert.equal(malformed.status, 1);
  assert.match(malformed.problems.join('\n'), /Invalid JSON in ranks\.json at debt base/);
  const unresolved = runCheck(required, { base: { contents: BASE_RANKS, ref: 'does-not-exist' } });
  assert.equal(unresolved.status, 1);
  assert.match(unresolved.problems.join('\n'), /Cannot resolve debt base does-not-exist/);
});
