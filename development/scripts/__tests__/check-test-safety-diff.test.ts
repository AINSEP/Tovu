import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';

import { changedTestFiles, countUnsafeAsserts, findRegressions, parseNameStatus } from '../check-test-safety-diff.js';

/**
 * @file The rollout gate for the tsx assert-message hang (open-bugs 10-31): a failing message-less
 * `assert.ok` in a tsx-run test can pin a CPU for 20+ minutes. The lint config existed but nothing
 * ran it, so new hang risks landed freely. The gate compares each changed test file with its
 * merge-base copy: it may never gain a message-less assertion, while historical files stay green.
 */

const TEST_FILE = 'apps/website/src/features/example/__tests__/example.test.ts';
const HEADER = "import assert from 'node:assert/strict';\n";

function readers(head: Record<string, string>, base: Record<string, string>) {
  return {
    readHead: (path: string) => head[path] ?? '',
    readBase: (path: string) => base[path] ?? '',
  };
}

test('a test change that adds a message-less assert.ok is reported against its merge-base copy', () => {
  const files = parseNameStatus(`M\t${TEST_FILE}\n`);
  const regressions = findRegressions({
    files,
    ...readers({ [TEST_FILE]: `${HEADER}assert.ok(a, 'a exists');\nassert.ok(b);\n` }, { [TEST_FILE]: `${HEADER}assert.ok(a, 'a exists');\n` }),
  });
  assert.deepEqual(regressions, [{ file: TEST_FILE, before: 0, after: 1 }], 'the new message-less assert.ok must fail the gate');
});

test('name-status ignores blank records and retains modified paths when no rename destination is present', () => {
  assert.deepEqual(parseNameStatus('\n  \nM\told.test.ts\nR100\told.test.ts\t\n'), [
    { path: 'old.test.ts', basePath: 'old.test.ts' }, { path: 'old.test.ts', basePath: 'old.test.ts' },
  ]);
  assert.deepEqual(parseNameStatus('M'), [{ path: '', basePath: '' }]);
});

test('test-safety library APIs remain usable when an embedding host omits its argv filename', async t => {
  const argv = process.argv;
  t.after(() => { process.argv = argv; });
  process.argv = [process.execPath];
  const url = new URL('../check-test-safety-diff.ts', import.meta.url);
  url.searchParams.set('host', 'entryless');
  const api = await import(url.href);
  assert.deepEqual(api.parseNameStatus(`A\t${TEST_FILE}\n`), [{ path: TEST_FILE }]);
  assert.equal(api.countUnsafeAsserts({ text: `${HEADER}assert.ok(a);\n`, file: TEST_FILE }), 1);
});

function safetyCli({ scratch, responses }: {
  scratch: string; responses: Record<string, { text?: string; error?: string }>;
}, _options = {}) {
  const repo = resolve(import.meta.dirname, '../../..');
  const plan = join(scratch, 'git-plan.json');
  const trace = join(scratch, 'git-trace.json');
  writeFileSync(plan, JSON.stringify({ responses, trace, repo: `${repo}/` }));
  const env: NodeJS.ProcessEnv = { ...process.env, TOVU_TEST_GIT_PLAN: plan };
  delete env.ROUTE_COVERAGE_DIFF_BASE;
  const result = spawnSync(process.execPath, ['--import', 'tsx', '--import',
    join(import.meta.dirname, 'fixtures/test-safety-git-port.mjs'),
    join(repo, 'development/scripts/check-test-safety-diff.ts'), 'test-base'], {
    cwd: repo, encoding: 'utf8', env,
  });
  return { ...result, calls: JSON.parse(readFileSync(trace, 'utf8')) };
}

const mergeCommand = ['merge-base', 'test-base', 'HEAD'];
const diffCommand = ['diff', '--name-status', '-C', '--find-copies-harder', '--diff-filter=ACMR', 'base-sha', 'HEAD', '--', '*.ts'];

test('test-safety CLI resolves the merge base and reads both revisions before accepting an unchanged allowance', t => {
  const scratch = mkdtempSync(join(tmpdir(), 'safety-cli-held-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const showHead = ['show', `HEAD:${TEST_FILE}`], showBase = ['show', `base-sha:${TEST_FILE}`];
  const unsafe = `${HEADER}assert.ok(a);\n`;
  const result = safetyCli({ scratch, responses: {
    [JSON.stringify(mergeCommand)]: { text: 'base-sha\n' },
    [JSON.stringify(diffCommand)]: { text: `M\t${TEST_FILE}\n` },
    [JSON.stringify(showHead)]: { text: unsafe }, [JSON.stringify(showBase)]: { text: unsafe },
  } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /1 changed \.ts file\(s\) vs test-base: no new message-less assertions\. OK/);
  assert.deepEqual(result.calls, [mergeCommand, diffCommand, showHead, showBase]);
});

test('test-safety CLI fails a new unsafe file with its exact path and before/after counts', t => {
  const scratch = mkdtempSync(join(tmpdir(), 'safety-cli-new-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const showHead = ['show', `HEAD:${TEST_FILE}`];
  const result = safetyCli({ scratch, responses: {
    [JSON.stringify(mergeCommand)]: { text: 'base-sha\n' },
    [JSON.stringify(diffCommand)]: { text: `A\t${TEST_FILE}\n` },
    [JSON.stringify(showHead)]: { text: `${HEADER}assert.ok(a);\nassert(b);\n` },
  } });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /check:test-safety — FAIL: message-less assertions added/);
  assert.equal(result.stderr.includes(`  - ${TEST_FILE}: 0 -> 2`), true, result.stderr);
  assert.deepEqual(result.calls, [mergeCommand, diffCommand, showHead]);
});

test('test-safety CLI explains an unfetched base and never attempts a diff or revision read', t => {
  const scratch = mkdtempSync(join(tmpdir(), 'safety-cli-base-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const result = safetyCli({ scratch, responses: { [JSON.stringify(mergeCommand)]: { error: 'unknown revision test-base' } } });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /could not compute merge-base against 'test-base' — is it fetched \(needs fetch-depth: 0\)\? \(unknown revision test-base\)/);
  assert.deepEqual(result.calls, [mergeCommand]);
});

test('a brand-new test file counts every message-less assertion as new', () => {
  const regressions = findRegressions({ files: parseNameStatus(`A\t${TEST_FILE}\n`), ...readers({ [TEST_FILE]: `${HEADER}assert(x);\nassert.strict.ok(y);\n` }, {}) });
  assert.deepEqual(regressions, [{ file: TEST_FILE, before: 0, after: 2 }], 'a new file has no historical allowance');
});

test('historical violations in a touched file pass while the count holds or shrinks', () => {
  const base = `${HEADER}assert.ok(a);\nassert.ok(b);\n`;
  const held = findRegressions({ files: parseNameStatus(`M\t${TEST_FILE}\n`), ...readers({ [TEST_FILE]: `${base}assert.equal(c, 1);\n` }, { [TEST_FILE]: base }) });
  const shrunk = findRegressions({ files: parseNameStatus(`M\t${TEST_FILE}\n`), ...readers({ [TEST_FILE]: `${HEADER}assert.ok(a);\n` }, { [TEST_FILE]: base }) });
  assert.deepEqual(held, [], 'an unchanged count is not a regression');
  assert.deepEqual(shrunk, [], 'a shrinking count is not a regression');
});

test('a renamed test file keeps the allowance of its source path', () => {
  const oldPath = 'apps/website/src/features/example/__tests__/old.test.ts';
  const files = parseNameStatus(`R091\t${oldPath}\t${TEST_FILE}\n`);
  assert.deepEqual(files, [{ path: TEST_FILE, basePath: oldPath }], 'a rename compares against the old path');
  const text = `${HEADER}assert.ok(a);\n`;
  assert.deepEqual(findRegressions({ files, ...readers({ [TEST_FILE]: text }, { [oldPath]: text }) }), [], 'a pure rename adds nothing');
});

test('files outside the tsx-run test roots and inline disables are handled by the shared config', () => {
  assert.equal(countUnsafeAsserts({ text: `${HEADER}assert.ok(a);\n`, file: 'apps/website/src/server/app.ts' }), 0, 'production source is out of scope');
  assert.equal(countUnsafeAsserts({ text: `${HEADER}assert.ok(a);\n`, file: 'apps/site-chat/src/chat/__tests__/chat.test.ts' }), 1, 'site-chat tests also run under tsx');
  const disabled = `${HEADER}// eslint-disable-next-line no-restricted-syntax\nassert.ok(a);\n`;
  assert.equal(countUnsafeAsserts({ text: disabled, file: TEST_FILE }), 1, 'an inline disable cannot hide a hang risk');
});

test('copying an unchanged test preserves its source allowance while new unsafe assertions still fail', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'test-safety-copies-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });
  git(['init', '-q']);
  git(['config', 'user.email', 'test@example.invalid']);
  git(['config', 'user.name', 'Test']);
  const source = TEST_FILE;
  const copy = source.replace('example.test.ts', 'copied.test.ts');
  const text = `${HEADER}${Array.from({ length: 30 }, (_, index) => `// existing case ${index}\n`).join('')}assert.ok(a);\n`;
  mkdirSync(dirname(join(cwd, source)), { recursive: true });
  writeFileSync(join(cwd, source), text);
  git(['add', '.']); git(['commit', '-qm', 'base']);
  const mergeBase = git(['rev-parse', 'HEAD']).trim();
  writeFileSync(join(cwd, copy), text);
  git(['add', '.']); git(['commit', '-qm', 'copy']);
  const files = changedTestFiles({ mergeBase }, { git });
  assert.deepEqual(files, [{ path: copy, basePath: source }], 'Git must identify a copy even when the source is unchanged');
  assert.deepEqual(findRegressions({ files, ...readers({ [copy]: text }, { [source]: text }) }), []);
  assert.deepEqual(findRegressions({ files, ...readers({ [copy]: `${text}assert.ok(b);\n` }, { [source]: text }) }), [{ file: copy, before: 1, after: 2 }]);
});
