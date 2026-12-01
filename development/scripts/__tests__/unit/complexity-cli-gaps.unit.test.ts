import assert from 'node:assert/strict';
import test from 'node:test';
import { diffAgainstBaseline, functionLocations } from '../../check-src-complexity-drift.js';
import { runCli } from './cli-gap-fixture.js';

const script = 'development/scripts/check-src-complexity-drift.ts';
type Entry = { file: string; function: string; line: number; rule: string; value: number };
type Message = { ruleId: string | null; line: number; column: number; message: string; fatal?: boolean };
const finding: Message = { ruleId: 'complexity', line: 1, column: 10, message: 'Function has a complexity of 11.' };

function complexityPorts(
  { debt = { version: 2, violations: [] }, previous, messages = [], source = 'function fixture() { return 1; }\n', status = 0 }: {
    debt?: unknown; previous?: unknown; messages?: Message[]; source?: string; status?: number;
  }, _options = {},
) {
  return `
const fixture = path.join(root, 'fixture.ts');
fs.writeFileSync(fixture, ${JSON.stringify(source)});
const read = fs.readFileSync;
const debtPath = path.join(repo, 'development/scripts/src-complexity-debt.json');
const normalizeDebt = value => ({ ...value, violations: Array.isArray(value.violations) ? value.violations.map(entry => entry && typeof entry === 'object' ? ({ ...entry,
  file: entry.file === 'replaced-by-fixture-path' ? path.relative(repo, fixture).split(path.sep).join('/') : entry.file }) : entry) : value.violations });
fs.readFileSync = (file, ...args) => file === debtPath ? JSON.stringify(normalizeDebt(${JSON.stringify(debt)})) : read(file, ...args);
cp.execFileSync = (command, args, options) => {
  assert.equal(options.cwd, repo); assert.equal(options.encoding, 'utf8');
  if (command === 'git') {
    assert.deepEqual(args, ['show', 'fixture-base:development/scripts/src-complexity-debt.json']);
    return JSON.stringify(normalizeDebt(${JSON.stringify(previous ?? { version: 2, violations: [] })}));
  }
  assert.equal(command, process.execPath);
  assert.deepEqual(args, [path.join(repo, 'node_modules/eslint/bin/eslint.js'), '--no-config-lookup', '--config',
    'development/scripts/complexity-eslint.config.mjs', '--no-inline-config', '--no-error-on-unmatched-pattern', '--no-warn-ignored', '--format', 'json',
    'apps/*/src/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}', 'packages/*/src/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}', 'content/agent-plugins/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}']);
  const stdout = JSON.stringify([{ filePath: fixture, messages: ${JSON.stringify(messages)} }]);
  if (${status} !== 0) throw Object.assign(new Error('fixture scanner failed'), { status: ${status}, stdout: ${status === 3 ? "''" : 'stdout'} });
  return stdout;
};
`;
}

function entry({ value = 11, rule = 'complexity', name = 'fixture#1' }: { value?: number; rule?: string; name?: string } = {}, _options = {}): Entry {
  return { file: 'replaced-by-fixture-path', function: name, line: 1, rule, value };
}

test('function identities distinguish callbacks, property heads, static blocks and repeated anonymous functions', () => {
  const source = 'const arrow = () => 1; const object = { handler: function () {} };\n' +
    'class C { value = 3; task = () => 4; method() { return [1].map(x => x); } static {} }\n' +
    '[1].map(function () {}); [2].map(function () {});';
  const locations = functionLocations('fixture.tsx', source);
  assert.deepEqual(locations.map(location => [location.name, location.isFunction]), [
    ['arrow#1', true], ['handler#1', true], ['value#1', false], ['task#1', true], ['method#1', true],
    ['method#1.<anonymous>#1', true], ['<static block>#1', false], ['<anonymous>#1', true], ['<anonymous>#2', true],
  ]);
  const handler = locations.find(location => location.name === 'handler#1')!;
  assert.equal(source.slice(handler.headStart, handler.start), 'handler: ');
  const task = locations.find(location => location.name === 'task#1')!;
  assert.equal(source.slice(task.headStart, task.start), 'task = ');
});

test('function indexing omits declarations and interface signatures without bodies', () => {
  assert.deepEqual(functionLocations('fixture.ts', 'declare function external(): void; interface Port { run(): void; } class Empty { value?: string; }'), []);
});

test('complexity comparison pairs duplicate allowances by descending severity rather than input order', () => {
  const identity = { file: 'fixture.ts', function: 'work#1', line: 1, rule: 'complexity' as const };
  const baseline = [13, 11, 12].map(value => ({ ...identity, value }));
  const current = [12, 14, 11].map(value => ({ ...identity, value }));
  assert.deepEqual(diffAgainstBaseline(baseline, current), { added: [], removed: [],
    worsened: [{ baseline: { ...identity, value: 13 }, current: { ...identity, value: 14 } }] });
});

test('complexity CLI accepts a clean scan and reports both rule counts', (t) => {
  const result = runCli({ t, script, preload: complexityPorts({ debt: { version: 2, violations: [entry(), entry({ rule: 'sonarjs/cognitive-complexity', value: 12 })] }, messages: [finding,
    { ...finding, ruleId: 'sonarjs/cognitive-complexity', message: 'Cognitive Complexity from 12' }] }) });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'check:complexity — ok: 2 entries (1 cyclomatic, 1 cognitive).\n');
});

test('complexity CLI reports new, worsened and stale function debt together', (t) => {
  const result = runCli({ t, script, preload: complexityPorts({ debt: { version: 2, violations: [entry({ value: 10 }), entry({ name: 'gone#1' })] },
    messages: [finding, { ...finding, ruleId: 'sonarjs/cognitive-complexity', message: 'Cognitive Complexity from 12' }], status: 1 }) });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /New violation: .*fixture#1 \[sonarjs\/cognitive-complexity\] 12/);
  assert.match(result.stderr, /Worsened violation: .*fixture#1 \[complexity\] 11 \(baseline 10\)/);
  assert.match(result.stderr, /Delete stale debt entry: .*gone#1/);
});

test('complexity CLI chooses the innermost function for a nested diagnostic', (t) => {
  const result = runCli({ t, script, preload: complexityPorts({ source: 'function fixture() {\n  return [1].map(function inner(x) { return x; });\n}\n',
    messages: [{ ...finding, line: 2, column: 28 }] }) });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /fixture\.ts:2 fixture#1\.inner#1 \[complexity\] 11/);
});

for (const previous of [{ version: 2, violations: [] }, { version: 2, violations: [entry({ value: 10 })] }]) {
  test(`complexity CLI refuses ${previous.violations.length ? 'increased' : 'added'} debt against the CI base even when the scan matches`, (t) => {
    const result = runCli({ t, script, preload: complexityPorts({ debt: { version: 2, violations: [entry()] }, previous, messages: [finding] }) },
      { env: { COMPLEXITY_BASE_REF: 'fixture-base' } });
    assert.equal(result.status, 1);
    assert.match(result.stderr, previous.violations.length ? /Increased debt is not allowed: .*\(was 10\)/ : /Added debt is not allowed: .*fixture#1/);
    assert.equal(result.stdout, '');
  });
}

test('complexity CLI permits the legacy-format migration and unchanged modern history', (t) => {
  for (const previous of [{ violations: [{ reason: 'reviewed legacy allowance' }] }, { version: 2, violations: [] }]) {
    const result = runCli({ t, script, preload: complexityPorts({ previous }) }, { env: { COMPLEXITY_BASE_REF: 'fixture-base' } });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /ok: 0 entries \(0 cyclomatic, 0 cognitive\)/);
    if (!('version' in previous)) assert.match(result.stdout, /replacing the legacy baseline/);
  }
});

for (const previous of [{}, { violations: [null] }, { violations: [7] }, { violations: [{}] }]) {
  test(`complexity CLI refuses a malformed legacy CI baseline ${JSON.stringify(previous)}`, (t) => {
    const result = runCli({ t, script, preload: complexityPorts({ previous }) }, { env: { COMPLEXITY_BASE_REF: 'fixture-base' } });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Invalid complexity debt format/);
    assert.equal(result.stdout, '');
  });
}

test('complexity CLI ignores diagnostics belonging to other lint rules', (t) => {
  const result = runCli({ t, script, preload: complexityPorts({ messages: [{ ...finding, ruleId: 'max-lines', message: 'File length is outside this gate' }] }) });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'check:complexity — ok: 0 entries (0 cyclomatic, 0 cognitive).\n');
});

for (const debt of [{ version: 1, violations: [] }, { version: 2, violations: {} }]) {
  test(`complexity CLI rejects malformed debt format ${JSON.stringify(debt)}`, (t) => {
    const result = runCli({ t, script, preload: complexityPorts({ debt }) });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Invalid complexity debt format/);
  });
}

for (const change of [{ file: 7 }, { function: 7 }, { line: 0 }, { line: 1.5 }, { value: 0 }, { value: 1.5 }, { rule: 'max-lines' }]) {
  test(`complexity CLI rejects an invalid allowance ${JSON.stringify(change)}`, (t) => {
    const result = runCli({ t, script, preload: complexityPorts({ debt: { version: 2, violations: [{ ...entry(), ...change }] } }) });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Invalid complexity debt entry:/);
  });
}

for (const messages of [
  [{ ...finding, fatal: true }], [{ ...finding, ruleId: null }],
  [{ ...finding, message: 'Unrecognized complexity diagnostic' }], [{ ...finding, column: 200 }],
]) {
  test(`complexity CLI fails closed on diagnostic ${JSON.stringify(messages[0])}`, (t) => {
    const result = runCli({ t, script, preload: complexityPorts({ messages }) });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /fixture\.ts:1:/);
    assert.equal(result.stdout, '');
  });
}

for (const status of [2, 3]) {
  test(`complexity CLI propagates scanner failure ${status} instead of trusting its stdout`, (t) => {
    const result = runCli({ t, script, preload: complexityPorts({ status }) });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /fixture scanner failed/);
    assert.equal(result.stdout, '');
  });
}
