import assert from 'node:assert/strict';
import test from 'node:test';
import { runCli } from './cli-gap-fixture.js';

type Message = { ruleId: string | null; message: string };
type Result = { filePath: string; messages: Message[] };
const script = 'development/scripts/report-churn-hotspots.ts';

function churnPorts(
  { results, history = {}, failure = '' }: { results: Result[]; history?: Record<string, string | null>; failure?: string },
  _options = {},
) {
  return `
const historyCalls = [];
process.on('exit', () => assert.deepEqual(historyCalls, ${JSON.stringify(Object.keys(history))}.map(file =>
  ['log', '--since=2 months ago', '--follow', '--format=%H', '--', file])));
cp.execFileSync = (command, args, options) => {
  assert.equal(options.cwd, repo); assert.equal(options.encoding, 'utf8');
  if (command === 'npx') {
    assert.deepEqual(args, ['eslint', '--no-error-on-unmatched-pattern',
      ...['**/*.js', '**/*.mjs', '**/*.cjs', 'content/themes/**', 'development/fixtures/theme-archive/**'].flatMap(pattern => ['--ignore-pattern', pattern]),
      '--rule', JSON.stringify({ complexity: ['error', 9], 'sonarjs/cognitive-complexity': ['error', 9] }), '-f', 'json', 'fixture-scope']);
    const stdout = JSON.stringify(${JSON.stringify(results)}.map(result => ({ ...result, filePath: path.join(repo, result.filePath) })));
    ${failure === 'empty' ? "throw Object.assign(new Error('fixture tooling crash'), { stdout: '' });" : failure === 'buffer' ? "throw Object.assign(new Error('fixture tooling crash'), { stdout: Buffer.from(stdout) });" : failure === 'findings' ? "throw Object.assign(new Error('fixture findings'), { stdout });" : 'return stdout;'}
  }
  historyCalls.push(args);
  assert.equal(command, 'git');
  assert.deepEqual(args.slice(0, 5), ['log', '--since=2 months ago', '--follow', '--format=%H', '--']);
  assert.equal(args.length, 6);
  const history = ${JSON.stringify(history)};
  assert.equal(Object.hasOwn(history, args[5]), true, 'unexpected history query ' + args[5]);
  if (history[args[5]] === null) throw new Error('fixture untracked file');
  return history[args[5]];
};
`;
}

test('hotspot CLI extracts maxima, skips test results and prints only the requested top row', (t) => {
  const results: Result[] = [
    { filePath: 'src/hot.ts', messages: [
      { ruleId: 'complexity', message: 'Function has a complexity of 12.' },
      { ruleId: 'complexity', message: 'Function has a complexity of 18.' },
      { ruleId: 'sonarjs/cognitive-complexity', message: 'Reduce Cognitive Complexity from 11.' },
      { ruleId: 'sonarjs/cognitive-complexity', message: 'Reduce Cognitive Complexity from 14.' },
      { ruleId: 'ignored', message: 'not complexity' },
    ] },
    { filePath: 'src/flat.ts', messages: [{ ruleId: 'complexity', message: 'Function has a complexity of 13.' }] },
    ...['src/__tests__/fake.ts', 'src/__measurements__/fake.ts', 'src/fake.test.ts'].map(filePath => ({ filePath, messages: [{ ruleId: 'complexity', message: 'complexity of 90' }] })),
    { filePath: 'src/clean.ts', messages: [{ ruleId: null, message: 'ignored' }] },
  ];
  const result = runCli({ t, script, args: ['--months=2', '--top=1', '--scope=fixture-scope'],
    preload: churnPorts({ results, history: { 'src/hot.ts': 'b\n\na\nc\n', 'src/flat.ts': null }, failure: 'findings' }) });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /2 violating file\(s\), top 1 by score/);
  assert.match(result.stdout, /96\s+3\s+18\s+14\s+4\s+src\/hot\.ts/);
  assert.doesNotMatch(result.stdout, /\d\s+src\/flat\.ts/);
  assert.match(result.stdout, /FLAT_WIRING \(1\)/);
  assert.match(result.stdout, /COLD \(1\).*last 2 months/);
  assert.match(result.stdout, /Diagnostic only/);
});

test('hotspot CLI prints a warm row without flags and the zero-cold explanation', (t) => {
  const result = runCli({ t, script, args: ['--months=2', '--scope=fixture-scope'], preload: churnPorts({
    results: [{ filePath: 'src/warm.ts', messages: [{ ruleId: 'sonarjs/cognitive-complexity', message: 'Cognitive Complexity from 12' }] }],
    history: { 'src/warm.ts': 'commit\n' },
  }) });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /12\s+1\s+0\s+12\s+1\s+src\/warm\.ts\n/);
  assert.match(result.stdout, /COLD \(0\) — every violating file was touched/);
  assert.doesNotMatch(result.stdout, /FLAT_WIRING/);
});

test('hotspot CLI retains counts when a rule changes its message format', (t) => {
  const result = runCli({ t, script, args: ['--months=2', '--scope=fixture-scope', '--json'], preload: churnPorts({
    results: [{ filePath: 'src/unparsed.ts', messages: [{ ruleId: 'complexity', message: 'new format' }, { ruleId: 'sonarjs/cognitive-complexity', message: 'new format' }] }],
    history: { 'src/unparsed.ts': '' },
  }) });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout.slice(result.stdout.indexOf('{'))), { months: 2, scope: 'fixture-scope', threshold: 9,
    hotspots: [{ file: 'src/unparsed.ts', cyclomatic: 0, cognitive: 0, violations: 2, churn: 0, score: 0, flags: ['COLD'] }] });
});

test('hotspot CLI explains an empty scan without querying history', (t) => {
  const result = runCli({ t, script, args: ['--months=2', '--scope=fixture-scope'], preload: churnPorts({ results: [] }) });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /no file in fixture-scope violates 9\/9\./);
});

for (const failure of ['empty', 'buffer']) {
  test(`hotspot CLI rethrows tooling failures with ${failure} stdout`, (t) => {
    const result = runCli({ t, script, args: ['--scope=fixture-scope'], preload: churnPorts({ results: [], failure }) });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /fixture tooling crash/);
    assert.doesNotMatch(result.stdout, /no file|"hotspots"|Diagnostic only/);
  });
}
