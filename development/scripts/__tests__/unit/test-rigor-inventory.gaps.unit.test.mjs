import assert from 'node:assert/strict';
import test from 'node:test';
import * as fs from 'node:fs';
import * as childProcess from 'node:child_process';
import path from 'node:path';

const HEAD = 'b'.repeat(40);
let importId = 0;

function gitBoundary({ files, log, missing, since }) {
  return (binary, args, options) => {
    assert.equal(binary, 'git');
    if (args.join(' ') === 'rev-parse --show-toplevel') return '/fixture';
    assert.equal(options.cwd, '/fixture');
    if (args.join(' ') === 'rev-parse HEAD') return HEAD;
    if (args.join(' ') === 'ls-tree -r --name-only HEAD') return [...files.keys()].join('\n');
    if (args[0] === 'log') {
      assert.deepEqual(args, ['log', `--since=${since}`, '--no-renames', '--numstat', '--format=%H', 'HEAD']);
      return log;
    }
    assert.deepEqual(args, ['cat-file', '--batch']);
    if (options.input === '\n') return Buffer.from(' missing\n');
    return Buffer.concat(options.input.trimEnd().split('\n').map(entry => {
      assert.equal(entry.startsWith('HEAD:'), true);
      const file = entry.slice(5);
      if (missing.has(file)) return Buffer.from(`${entry} missing\n`);
      assert.equal(files.has(file), true, file);
      const source = files.get(file);
      return Buffer.from(`blob-id blob ${Buffer.byteLength(source)}\n${source}\n`);
    }));
  };
}

async function inventory({ t, files: inputFiles, args = [], log, missing = new Set() }) {
  const files = new Map(inputFiles);
  // Scanner-only cases still need a mutation source: empty-shard handling has its own regression.
  if (log === undefined) {
    files.set('development/scripts/inventory-fixture-source.mjs', 'export const fixture = 1;');
    log = `${HEAD}\n1\t0\tdevelopment/scripts/inventory-fixture-source.mjs`;
  }
  const writes = new Map();
  const stdout = [];
  const directories = [];
  const sinceIndex = args.indexOf('--since');
  const since = sinceIndex === -1 ? '2026-09-23T00:00' : args[sinceIndex + 1];
  t.mock.module('node:child_process', { defaultExport: { ...childProcess }, namedExports: { ...childProcess,
    execFileSync: gitBoundary({ files, log, missing, since }),
  } });
  t.mock.module('node:fs', { defaultExport: { ...fs }, namedExports: { ...fs,
    mkdirSync: (directory, options) => { assert.deepEqual(options, { recursive: true }); directories.push(directory); },
    writeFileSync: (file, data) => { assert.equal(path.dirname(file), directories[0]); writes.set(path.basename(file), data); },
  } });
  t.mock.method(process.stdout, 'write', chunk => { stdout.push(chunk); return true; });
  const original = process.argv;
  process.argv = [original[0], 'test-rigor-inventory.mjs', ...args];
  t.after(() => { process.argv = original; });
  await import(`../../test-rigor-inventory.mjs?fixture=${++importId}`);
  assert.deepEqual([...writes.keys()], ['test-files.json', 'changed-sources.json', 'shards-audit.json', 'shards-mutation.json', 'SUMMARY.md']);
  return {
    tests: JSON.parse(writes.get('test-files.json')), changed: JSON.parse(writes.get('changed-sources.json')),
    audit: JSON.parse(writes.get('shards-audit.json')), mutation: JSON.parse(writes.get('shards-mutation.json')),
    summary: writes.get('SUMMARY.md'), stdout, directories,
  };
}

test('inventory CLI rejects an unknown flag with its operator-facing error', async t => {
  await assert.rejects(inventory({ t, files: new Map(), args: ['--unexpected'] }),
    { name: 'Error', message: 'unknown argument: --unexpected' });
});

test('inventory CLI writes empty deterministic reports with explicit dates and shard caps', async t => {
  // BUG: an empty directory unit currently dereferences its nonexistent first file.
  const result = await inventory({ t, files: new Map(), log: '',
    args: ['--since', '2026-11-01', '--out', '/fixture/custom', '--audit-cap-kb', '2', '--mutation-cap-kb', '3'] });
  assert.deepEqual(result.tests, { head: HEAD, generatedBy: 'development/scripts/test-rigor-inventory.mjs', fileCount: 0, files: [] });
  assert.deepEqual(result.changed, { head: HEAD, since: '2026-11-01', commitCount: 0, fileCount: 0, files: [] });
  assert.equal(result.audit.capKb, 2);
  assert.equal(result.mutation.capKb, 3);
  assert.deepEqual(result.directories, ['/fixture/custom']);
  assert.deepEqual(result.stdout, ['wrote /fixture/custom: 0 test files, 0 changed sources, 0 audit shards, 0 mutation shards\n']);
  assert.match(result.summary, /0 Playwright spec\(s\).*: none/);
});

test('inventory lexer ignores comments and escaped template text but scans interpolated assertions', async t => {
  const file = 'apps/website/src/lexer.test.ts';
  const source = [
    '/standalone/; function pattern() { return /final/; }',
    "// test('comment', () => { assert.equal(0, 1); });",
    "/* multiline\ntest('comment too', () => {}); */",
    "const text = `escaped \\` test('template', () => {}) \\${literal}`;",
    "const nested = `before ${ { value: `inner ${1}` }.value } after $plain\ntext`;",
    "const pattern = /[\\/\\]]test\\(/gi; const ratio = count / 2;",
    "const quote = 'test(\\'quoted\\')';",
    "test('interpolated', () => { const value = `${assert.equal(actual, 2)}`; });",
    "test('manual', function () { throw new Error('not implemented'); });",
    "/* unterminated comment: test('never', () => {});",
  ].join('\n');
  const { tests } = await inventory({ t, files: new Map([[file, source]]) });
  assert.equal(tests.fileCount, 1);
  assert.equal(tests.files[0].testCountEstimate, 2);
  assert.equal(tests.files[0].assertionCount, 2);
  assert.deepEqual(tests.files[0].tags, {});
});

test('inventory counts leaf tests, bare assertions and implicit queries without treating helper methods as tests', async t => {
  const file = 'apps/website/src/scanner.test.ts';
  const source = [
    "import { strictEqual as same, deepEqual, } from 'node:assert/strict';",
    "test('parent', t => { t.test('child', () => { same(value, 3); }); });",
    "test('implicit', () => { screen.getByRole('button'); });",
    "test('nested assertion', () => { expect.poll(() => expect(value).toBe(3)).toBe(3); });",
    "test('outer chain', () => { expect(value)?.toEqual({ keys: [3] }); });",
    "test('deep', () => { deepEqual(value, { ok: true }); });",
    "test.configure('helper'); t.test(options, callback); test(); test;",
  ].join('\n');
  const { tests } = await inventory({ t, files: new Map([[file, source]]) });
  assert.equal(tests.files[0].testCountEstimate, 5);
  assert.equal(tests.files[0].assertionCount, 4);
  assert.deepEqual(tests.files[0].tags, {});
});

test('inventory associates tag evidence with exact tests and preserves numeric source lines', async t => {
  const file = 'apps/website/src/tags.test.ts';
  const source = [
    "test('empty', () => {});",
    "test('calls', () => { expect(spy).toHaveBeenCalledWith({ id: 'x' }); });",
    "test('logs', () => { assert.equal(logs.length, 2); });",
    "test('weak', () => { assert.ok(value); });",
    "test('focus', () => { user.type(input, 'abc'); expect(output).toContain('ok'); });",
    "test('ordinary', () => { user.type(input, 'abc'); assert.equal(value, 3); });",
    "test('sleep', () => { setTimeout(resolve, 20); assert.equal(value, 3); });",
    "test.each`value ${1}`('table', () => { assert.equal(value, 3); });",
    "test.skip('later', () => {});",
    "test.only('selected', () => { assert.equal(value, 3); });",
    "describe.skip('suite', () => {});",
    "test('option', { skip: true }, () => {});",
    "test('allowed', { timeout:100 }, () => { assert.equal(value, 3); });",
    "test(title, () => {});",
    "xit('pending', () => {});",
  ].join('\n');
  const { tests } = await inventory({ t, files: new Map([[file, source]]) });
  const record = tests.files[0];
  assert.equal(record.testCountEstimate, 14);
  assert.equal(record.eachBlocks, 1);
  assert.deepEqual(Object.fromEntries(Object.entries(record.tags).map(([tag, hits]) => [tag, hits.map(hit => hit.line)])), {
    'no-assert': [1, 14], 'mock-call-only': [2], 'log-only': [3], 'weak-matcher': [4, 5],
    'synthetic-input': [5], timing: [7], 'skip/only/todo': [9, 10, 11, 12, 15],
  });
  assert.equal(record.tags['no-assert'][1].test, '(dynamic title)');
});

test('inventory does not report a false skip option as disabled when whitespace precedes false', async t => {
  const { tests } = await inventory({ t, files: new Map([['apps/website/src/options.test.ts',
    "test('enabled', { skip: false }, () => { assert.equal(value, 3); });"]]) });
  // BUG: the whitespace quantifier backtracks past the negative lookahead for false.
  assert.deepEqual(tests.files[0].tags, {});
  assert.equal(tests.files[0].testCountEstimate, 1);
});

for (const source of ["test('missing', () => {", "test('mismatch', () => [})", 't.test(options, callback);', 'test();', 'test(',
  't.test(', 'test.each;', 'test.each`unclosed', "test.each([1]('missing table bracket'", "const text = `trailing\\",
  "const quote = 'unterminated\n", "const re = /unterminated\ntest('valid', () => { assert.equal(value, 3); });"]) {
  test(`inventory tolerates incomplete scanner input ${JSON.stringify(source)}`, async t => {
    const { tests } = await inventory({ t, files: new Map([['apps/website/src/broken.test.ts', source]]) });
    const count = source.startsWith('const re') ? 1 : 0;
    assert.equal(tests.files[0].testCountEstimate, count);
    assert.deepEqual(tests.files[0].tags, {});
  });
}

test('inventory resolves extension substitutions, index files, host aliases and transitive imports', async t => {
  const files = new Map([
    ['apps/website/src/value.ts', 'export const value = 1;'],
    ['apps/website/src/relay.ts', "export { value } from '#src/value.js';"],
    ['apps/website/src/relay.test.ts', "import './relay'; test('relay', () => assert.equal(value, 1));"],
    ['apps/website/src/types.mts', 'export const types = 1;'],
    ['apps/website/src/legacy.cts', 'export const legacy = 1;'],
    ['apps/website/src/view.tsx', 'export const view = 1;'],
    ['apps/website/src/folder/index.ts', 'export const folder = 1;'],
    ['apps/website/src/contracts/headless/index.ts', 'export const headless = 1;'],
    ['apps/website/src/contracts/headless/extra.ts', 'export const extra = 1;'],
    ['apps/admin/src/local.ts', 'export const local = 1;'],
    ['apps/admin/src/aliases.test.ts', [
      "import '@tovu/headless'; import '@tovu/headless/extra'; import '@/local'; import '@tovu/sdk';",
      "import '#src/types.mjs'; import '#src/view.jsx'; import '#src/folder';",
      "const legacy = require('#src/legacy.cjs'); import('#src/value.js'); import '#src/absent';",
      "test('aliases', () => assert.equal(value, 1));",
    ].join('\n')],
  ]);
  const log = `${HEAD}\n${[...files.keys()].map(file => `1\t2\t${file}`).join('\n')}\n`;
  const { changed } = await inventory({ t, files, log });
  const value = changed.files.find(record => record.path === 'apps/website/src/value.ts');
  assert.deepEqual(value.directTests, ['apps/admin/src/aliases.test.ts']);
  assert.deepEqual(value.transitiveTests, [{ test: 'apps/website/src/relay.test.ts', depth: 2 }]);
  assert.equal(value.reachableTestCount, 2);
  for (const record of changed.files.filter(record => record.path !== 'apps/website/src/relay.ts' && record.path !== 'apps/website/src/value.ts')) {
    assert.deepEqual(record.directTests, ['apps/admin/src/aliases.test.ts'], record.path);
  }
});

for (const source of ['assert(assert(other)', 'assert(value).again(assert(other)', 'assert([value}, assert(other)']) {
  test(`inventory retains an incomplete assertion for triage: ${source}`, async t => {
    const { tests } = await inventory({ t, files: new Map([['apps/website/src/incomplete.test.ts', source]]) });
    assert.equal(tests.files[0].testCountEstimate, 0);
    assert.equal(tests.files[0].assertionCount, 1);
    assert.deepEqual(tests.files[0].tags, {});
  });
}

test('inventory identifies subject and admin API mocks while ignoring unrelated and type-only imports', async t => {
  const files = new Map([
    ['apps/admin/src/widget.ts', 'export const widget = 1;'],
    ['apps/admin/src/features/posts/api/posts-api.ts', 'export const api = 1;'],
    ['apps/admin/src/unrelated.ts', 'export const other = 1;'],
    ['apps/admin/src/widget.unit.test.ts', [
      "import { widget } from './widget'; import type { Type } from './unrelated';",
      "vi.mock('./widget');",
      "vi.mock('./features/posts/api/posts-api');",
      "vi.mock('./unrelated'); vi.mock('./absent');",
      "test('result', () => assert.equal(widget, 1));",
    ].join('\n')],
  ]);
  const { tests } = await inventory({ t, files });
  assert.deepEqual(tests.files[0].tags, { 'self-mock': [
    { line: 2, test: null, detail: 'mocks its own subject apps/admin/src/widget.ts' },
    { line: 3, test: null, detail: 'mocks the admin API client apps/admin/src/features/posts/api/posts-api.ts' },
  ] });
  assert.equal(tests.files[0].testCountEstimate, 1);
});

test('inventory deduplicates overlapping bare assertion imports and recognizes plan-only tests', async t => {
  const files = new Map([['apps/website/src/assertions.test.ts', [
    "import { strictEqual as assertValue } from 'node:assert/strict';",
    "test('alias', () => { assertValue(value, 3); });",
    "test('plan', t => { t.plan(1); });",
  ].join('\n')]]);
  const { tests } = await inventory({ t, files });
  assert.equal(tests.files[0].testCountEstimate, 2);
  assert.equal(tests.files[0].assertionCount, 2);
  assert.deepEqual(tests.files[0].tags, {});
});

test('inventory attributes filename-based synthetic input and helper timing to no test', async t => {
  const files = new Map([['apps/website/src/keyboard.test.ts', [
    "user.type(input, 'abc');",
    'setTimeout(resolve, 10);',
    "test('result', () => assert.equal(value, 3));",
  ].join('\n')]]);
  const { tests } = await inventory({ t, files });
  assert.deepEqual(tests.files[0].tags, {
    'synthetic-input': [{ line: 1, test: null, detail: "user.type(input, 'abc');" }],
    timing: [{ line: 2, test: null, detail: 'setTimeout(resolve, 10);' }],
  });
});

test('inventory limits graph depth and excludes deep examples from runnable mutation shards', async t => {
  const files = new Map([['apps/website/src/value.ts', 'export const value = 1;']]);
  for (let depth = 1; depth <= 8; depth++) files.set(`apps/website/src/node${depth}.ts`,
    `import './${depth === 1 ? 'value' : `node${depth - 1}`}'; export const node = 1;`);
  for (const depth of [2, 7, 8]) files.set(`apps/website/src/depth${depth}.test.ts`,
    `import './node${depth}'; test('leaf', () => assert.equal(value, 1));`);
  const { changed, mutation } = await inventory({ t, files, log: `${HEAD}\n1\t0\tapps/website/src/value.ts` });
  assert.deepEqual(changed.files[0].transitiveTests, [
    { test: 'apps/website/src/depth2.test.ts', depth: 3 }, { test: 'apps/website/src/depth7.test.ts', depth: 8 },
  ]);
  assert.equal(changed.files[0].reachableTestCount, 2);
  assert.deepEqual(mutation.shards[0].tests, []);
});

test('inventory abbreviates long zero-test and mention lists without losing source ownership', async t => {
  const files = new Map([['apps/website/src/ghost.ts', 'export const ghost = 1;']]);
  for (let index = 0; index < 16; index++) files.set(`apps/website/src/zero-${String(index).padStart(2, '0')}.test.ts`, 'export {};');
  for (let index = 0; index < 5; index++) files.set(`apps/website/src/mention-${index}.test.ts`,
    "const mention = 'ghost.ts'; test('mention', () => assert.equal(value, 1));");
  const { changed, summary } = await inventory({ t, files, log: `${HEAD}\n1\t0\tapps/website/src/ghost.ts` });
  assert.deepEqual(changed.files[0].mentionedByTests, [0, 1, 2, 3, 4].map(index => `apps/website/src/mention-${index}.test.ts`));
  assert.match(summary, /16 test file\(s\) where no `it`\/`test` call was recognised/);
  assert.match(summary, /`apps\/website\/src\/zero-14.test.ts`, …/);
  assert.doesNotMatch(summary, /`apps\/website\/src\/zero-15.test.ts`/);
  assert.match(summary, /mentioned by `apps\/website\/src\/mention-0.test.ts`, `apps\/website\/src\/mention-1.test.ts`, `apps\/website\/src\/mention-2.test.ts`, …/);
});

test('inventory bounds transitive examples while counting every reachable test and terminating cycles', async t => {
  const files = new Map([
    ['apps/website/src/value.ts', "import './relay'; export const value = 1;"],
    ['apps/website/src/relay.ts', "import './value'; export const relay = 1;"],
  ]);
  for (let index = 0; index < 30; index++) files.set(`apps/website/src/leaf-${String(index).padStart(2, '0')}.test.ts`,
    "import './relay'; test('leaf', () => assert.equal(value, 1));");
  const { changed, mutation } = await inventory({ t, files, log: `${HEAD}\n3\t1\tapps/website/src/value.ts\n` });
  const record = changed.files[0];
  assert.deepEqual(record.directTests, []);
  assert.equal(record.reachableTestCount, 30);
  assert.deepEqual(record.transitiveTests, Array.from({ length: 25 }, (_, index) => ({
    test: `apps/website/src/leaf-${String(index).padStart(2, '0')}.test.ts`, depth: 2,
  })));
  assert.equal(mutation.shards[0].tests.length, 25);
});

test('inventory classifies sources, ignores deleted and generated paths, and retains binary churn as zero', async t => {
  const files = new Map([
    ['apps/website/src/value.ts', 'export const value = 1;'],
    ['apps/website/src/types.ts', 'export interface Port { read(): void; }'],
    ['apps/website/src/__fixtures__/seed.ts', 'export const seed = 1;'],
    ['apps/website/src/seed.fixture.ts', 'export const seed = 2;'],
    ['apps/website/src/ghost.ts', ''],
    ['apps/website/src/value.d.ts', 'export declare const value: number;'],
    ['apps/website/dist/bundle.js', 'export const bundle = 1;'],
    ['apps/website/src/mentions.test.ts', "const mention = 'ghost.ts'; test('mention', () => assert.equal(value, 1));"],
  ]);
  const log = [HEAD, HEAD, '1\t2\tapps/website/src/value.ts', '-\t-\tapps/website/src/value.ts',
    '2\t0\tapps/website/src/types.ts', '2\t0\tapps/website/src/__fixtures__/seed.ts', '1\t0\tapps/website/src/ghost.ts',
    '1\t0\tapps/website/src/seed.fixture.ts',
    '1\t0\tapps/website/src/value.d.ts', '1\t0\tapps/website/dist/bundle.js', '1\t0\tapps/website/src/deleted.ts',
    '1\t0\tapps/website/src/mentions.test.ts', 'not a numstat line', '1\t0\tREADME.md'].join('\n');
  const { changed, mutation, summary } = await inventory({ t, files, log, missing: new Set(['apps/website/src/ghost.ts']) });
  assert.equal(changed.commitCount, 1);
  assert.deepEqual(changed.files.map(record => [record.path, record.testSupport, record.typeOnly]), [
    ['apps/website/src/__fixtures__/seed.ts', true, false], ['apps/website/src/ghost.ts', false, false],
    ['apps/website/src/seed.fixture.ts', true, false],
    ['apps/website/src/types.ts', false, true], ['apps/website/src/value.ts', false, false],
  ]);
  const value = changed.files.find(record => record.path.endsWith('/value.ts'));
  assert.deepEqual([value.linesAdded, value.linesDeleted, value.commits], [1, 2, 2]);
  assert.deepEqual(changed.files.find(record => record.path.endsWith('/ghost.ts')).mentionedByTests,
    ['apps/website/src/mentions.test.ts']);
  assert.deepEqual(mutation.shards.flatMap(shard => shard.sources.map(source => source.path)),
    ['apps/website/src/ghost.ts', 'apps/website/src/value.ts']);
  assert.match(summary, /`apps\/website\/src\/ghost.ts` \(1 lines\) — mentioned by `apps\/website\/src\/mentions.test.ts`/);
});

test('inventory maps desktop, package and browser runners including missing and conflicting browser configs', async t => {
  const body = "test('runner', () => assert.equal(value, 3));";
  const files = new Map([
    ['apps/desktop/src/service.test.ts', body], ['apps/desktop/src/contracts/port.test.ts', body],
    ['packages/contracts/src/value.test.ts', body], ['development/scripts/local.test.mjs', body],
    ['development/e2e/matched.spec.ts', body], ['development/e2e/unmatched.spec.ts', body],
    ['development/e2e/helper.test.ts', body],
    ['development/playwright.one.config.ts', 'export default { testMatch: /^matched\\.spec\\.ts$/ };'],
    ['development/playwright.two.config.ts', 'export default { testMatch: /^matched\\..*$/ };'],
    ['development/playwright.empty.config.ts', 'export default {};'],
    ['development/playwright.invalid.config.ts', 'export default { testMatch: /matched/z };'],
  ]);
  const { tests, summary } = await inventory({ t, files, args: ['--audit-cap-kb', '0.1'],
    missing: new Set(['development/playwright.empty.config.ts']) });
  const byPath = new Map(tests.files.map(record => [record.path, record]));
  assert.equal(byPath.get('apps/desktop/src/service.test.ts').command,
    'cd apps/desktop && node --test src/service.test.ts');
  assert.equal(byPath.get('apps/desktop/src/contracts/port.test.ts').command,
    'cd apps/desktop && node --import tsx --test src/contracts/port.test.ts');
  assert.equal(byPath.get('packages/contracts/src/value.test.ts').tree, 'packages/*');
  assert.equal(byPath.get('development/scripts/local.test.mjs').tree, 'other');
  assert.deepEqual(byPath.get('development/e2e/matched.spec.ts').playwrightConfigs,
    ['development/playwright.one.config.ts', 'development/playwright.two.config.ts']);
  assert.equal(byPath.get('development/e2e/unmatched.spec.ts').command,
    "(no playwright config's testMatch covers unmatched.spec.ts)");
  assert.match(summary, /1 Playwright spec\(s\) matched by more than one config: `development\/e2e\/matched.spec.ts` \(2\)/);
});

test('inventory reports missing HEAD blobs as empty files rather than shifting the next blob', async t => {
  const files = new Map([
    ['apps/website/src/a.test.ts', 'missing'],
    ['apps/website/src/b.test.ts', "test('present', () => assert.equal(value, 3));"],
  ]);
  const { tests } = await inventory({ t, files, missing: new Set(['apps/website/src/a.test.ts']) });
  assert.deepEqual(tests.files.map(record => [record.path, record.testCountEstimate]), [
    ['apps/website/src/a.test.ts', 0], ['apps/website/src/b.test.ts', 1],
  ]);
  assert.equal(tests.files[0].bytes, 0);
});

test('inventory packs folder units under the cap and reports oversized indivisible files and long folder lists', async t => {
  const files = new Map();
  for (let index = 0; index < 24; index++) {
    const folder = `apps/website/src/folder-${String(index).padStart(2, '0')}`;
    files.set(`${folder}/value.test.ts`, "test('empty', () => {});");
    files.set(`${folder}/value.ts`, 'export const v = 1;');
  }
  files.set('apps/website/src/direct-a.test.ts', `test('large', () => {});\ntest('second', () => {});\n/*${'x'.repeat(300)}*/`);
  files.set('apps/website/src/direct-b.test.ts', `test('large', () => {});\n/*${'y'.repeat(300)}*/`);
  const log = `${HEAD}\n${[...files.keys()].filter(file => !file.endsWith('.test.ts')).map(file => `1\t0\t${file}`).join('\n')}`;
  const { audit, mutation, summary } = await inventory({ t, files, log,
    args: ['--audit-cap-kb', '0.2', '--mutation-cap-kb', '0.2'] });
  assert.deepEqual(audit.shards.flatMap(shard => shard.files).sort(),
    [...files.keys()].filter(file => file.endsWith('.test.ts')).sort());
  assert.deepEqual(audit.shards.filter(shard => shard.oversize).flatMap(shard => shard.files),
    ['apps/website/src/direct-a.test.ts', 'apps/website/src/direct-b.test.ts']);
  assert.equal(mutation.shards.flatMap(shard => shard.sources).length, 24);
  assert.equal(mutation.shards.every(shard => shard.unmappedCount === shard.sources.length), true);
  assert.match(summary, /2 audit shard\(s\) exceed the cap/);
  assert.match(summary, /… \(\+\d+\)/);
  assert.match(summary, /## Unmapped changed sources \(24\)/);
});

test('inventory shards never mix application trees even when their combined source fits under the cap', async t => {
  const files = new Map([
    ['apps/admin/src/value.test.ts', "test('admin', () => assert.equal(value, 3));"],
    ['apps/website/src/value.test.ts', "test('website', () => assert.equal(value, 3));"],
  ]);
  const { audit } = await inventory({ t, files });
  // BUG: packShards collapses the common root before partitioning by treeOf.
  assert.deepEqual(audit.shards.map(shard => ({ tree: shard.tree, files: shard.files })), [
    { tree: 'apps/admin', files: ['apps/admin/src/value.test.ts'] },
    { tree: 'root/website', files: ['apps/website/src/value.test.ts'] },
  ]);
});
