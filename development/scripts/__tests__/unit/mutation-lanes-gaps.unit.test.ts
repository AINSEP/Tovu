import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { type TestContext } from 'node:test';
import { runCli } from './cli-gap-fixture.js';

const out = '/fixture/mutation/out';
const source = 'apps/website/src/fixture.ts';
const testPath = 'apps/website/src/__tests__/fixture.test.ts';
const defaults = ['--targets=/fixture/mutation/targets.md', `--out=${out}`, '--lanes=1'];
const ports = readFileSync(new URL('./mutation-lanes-ports.fixture.mjs', import.meta.url), 'utf8');
interface State {
  files: Record<string, string>; removed: string[]; kills: number[]; links: Record<string, string>;
  activeLinks: Record<string, string>;
  copied: string[][]; sweeps: number; commands: { command: string; args: string[]; cwd: string }[];
}

function runLanes({ t, scenario = {}, args = defaults }: { t: TestContext; scenario?: Record<string, unknown>; args?: string[] }, _options = {}) {
  const result = runCli({ t, script: 'development/scripts/mutation-lanes.mjs', args,
    preload: `const scenario = ${JSON.stringify(scenario)};\n${ports}` }, { env: { TOVU_ADMIN_PASSWORD: 'fixture-must-be-stripped' } });
  assert.equal(result.error, undefined, result.stderr);
  const marker = result.stdout.split('\n').find(line => line.startsWith('FIXTURE-STATE '));
  assert.equal(typeof marker, 'string', result.stderr);
  return { ...result, state: JSON.parse(marker!.slice('FIXTURE-STATE '.length)) as State };
}

function rows({ state }: { state: State }, _options = {}): Record<string, string>[] {
  const [header, ...lines] = state.files[`${out}/results.tsv`].trimEnd().split('\n');
  return lines.map(line => Object.fromEntries(line.split('\t').map((value, i) => [header.split('\t')[i], value])));
}

for (const invalid of [
  { args: ['--bogus=1'], message: 'Unknown option: --bogus' },
  { args: ['--lanes'], message: 'Expected --name=value: --lanes' },
  { args: [], message: 'Required: --targets=<TARGETS.md> --out=<dir>' },
  { args: [...defaults, '--lanes=0'], message: '--lanes must be positive' },
  { args: [...defaults, '--max-load=NaN'], message: '--max-load must be positive' },
  { args: [...defaults, '--limit=1.5'], message: '--limit must be an integer' },
]) {
  test(`mutation lanes refuses invalid options: ${invalid.message}`, (t) => {
    const result = runLanes({ t, args: invalid.args });
    assert.equal(result.status, 1);
    assert.equal(result.stderr.includes(invalid.message), true);
    assert.deepEqual(result.state.commands, []);
  });
}

for (const entry of [
  { path: '/outside.ts', test: testPath, message: 'Target must stay inside the copy: /outside.ts' },
  { path: '../outside.ts', test: testPath, message: 'Target must stay inside the copy: ../outside.ts' },
  { path: source, test: '/outside.test.ts', message: 'Test must stay inside the copy: /outside.test.ts' },
  { path: source, test: '../outside.test.ts', message: 'Test must stay inside the copy: ../outside.test.ts' },
]) {
  test(`mutation lanes refuses escaping paths: ${entry.message}`, (t) => {
    const result = runLanes({ t, scenario: { targets: `header\n| 1 | T1 | \`${entry.path}\` | \`${entry.test}\` |` } });
    assert.equal(result.status, 1);
    assert.equal(result.stderr.includes(entry.message), true);
    assert.deepEqual(result.state.commands, []);
  });
}

test('mutation lanes links workspace targets locally, copies build output and counts all verdicts', (t) => {
  const result = runLanes({ t, scenario: { preload: true, stale: true, staleLink: true, homeNames: true } });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(rows(result).map(({ mutants, killed, survived, inconclusive, noop, note }) => ({ mutants, killed, survived, inconclusive, noop, note })),
    [{ mutants: '4', killed: '1', survived: '1', inconclusive: '1', noop: '1', note: 'rc=0' }]);
  assert.equal(result.state.links[`${out}/lanes/lane-0/repo/node_modules/@tovu/contracts`], '../../packages/contracts');
  assert.equal(result.state.links[`${out}/lanes/lane-0/repo/apps/admin/node_modules`]?.endsWith('/apps/admin/node_modules'), true);
  assert.equal(result.state.copied.length, 1);
  assert.equal(result.state.copied[0][1], `${out}/lanes/lane-0/repo/packages/contracts/dist`);
  assert.equal(result.state.removed.includes(`${out}/lanes/lane-9/repo`), true);
  assert.match(result.state.files[`${out}/SURVIVORS.md`], /row 1 \(T1\).*fixture\.ts.*fixture-sha/);
  assert.match(result.state.files[`${out}/INCONCLUSIVE.md`], /line 2 \(drop-default\): ``/);
  assert.equal(result.state.files[`${out}/lanes/lane-0/repo/${source}`], undefined);
  assert.equal(result.state.sweeps, 1);
  assert.deepEqual(result.state.activeLinks, {});
});

test('mutation lanes indexes relative imports, deduplicates tests and prefers names matching the source', (t) => {
  const first = 'apps/website/src/__tests__/a.test.ts';
  const named = 'apps/website/src/__tests__/fixture-longer.test.ts';
  const result = runLanes({ t, scenario: {
    targets: `| 1 | T1 | \`${source}\` | |`,
    tracked: ['x/node_modules/ignored.test.ts', 'apps/website/src/__tests__/missing.test.ts', first, named],
    imports: [{ test: first, text: 'import "../fixture.js"; import "../fixture.js"; import "../absent.js";' },
      { test: named, text: 'export { x } from "../fixture.js";' }], statError: 'ENOTDIR', homeMissing: true,
  } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(rows(result)[0].tests, `${named} ${first}`);
  assert.equal(result.state.sweeps, 1);
});

test('mutation lanes caps discovered tests at six with stable equal-length ordering', (t) => {
  const names = ['ccc', 'fixture-z', 'fixture-a', 'bb', 'fixture', 'a', 'dddd', 'eeeee'];
  const tracked = names.map(name => `apps/website/src/__tests__/${name}.test.ts`);
  const result = runLanes({ t, scenario: { targets: `| 1 | T1 | \`${source}\` | |`, tracked,
    imports: tracked.map(test => ({ test, text: 'import "../fixture.js";' })) } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(rows(result)[0].tests, ['fixture', 'fixture-z', 'fixture-a', 'a', 'bb', 'ccc']
    .map(name => `apps/website/src/__tests__/${name}.test.ts`).join(' '));
});

test('mutation lanes retries incomplete rows, retains partial completions and prioritizes start-row', (t) => {
  const pathFor = (row: number) => `apps/website/src/r${row}.ts`;
  const prior = [
    `1\t${pathFor(1)}\t2\t1\t1\t0\t0\t1\tTIMEOUT-PARTIAL\t\t0\tsha\n`,
    `2\t${pathFor(2)}\t2\t0\t\t0\t0\t1\tTIMEOUT\t\t0\tsha\n`,
    `3\t${pathFor(3)}\t2\t0\t0\t0\t0\t1\tERROR refused\t\t0\tsha\n`,
  ].join('');
  const result = runLanes({ t, args: [...defaults, '--done=/fixture/mutation/done.tsv'], scenario: {
    targets: [1, 2, 3, 4, 20].map(row => `| ${row} | T1 | \`${pathFor(row)}\` | \`${testPath}\` |`).join('\n'), prior,
    done: `file\tmutants\tnote\n${pathFor(4)}\t0\t\n\nignored.ts\t\t\n`,
  } });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(rows(result).slice(3).map(row => row.row), ['20', '2', '3']);
  const status = JSON.parse(result.state.files[`${out}/lanes-status.json`]);
  assert.equal(status.rowsDone, 5);
  assert.equal(status.survivorsTotal, 4);
  assert.equal(result.state.commands.filter(command => command.args[0] === 'archive').length, 1);
});

test('mutation lanes accepts a valid zero-mutant report and initializes an empty results file', (t) => {
  const result = runLanes({ t, scenario: { results: [], priorEmpty: true } });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(rows(result).map(({ mutants, killed, survived, inconclusive, noop, note }) =>
    ({ mutants, killed, survived, inconclusive, noop, note })),
  [{ mutants: '0', killed: '0', survived: '0', inconclusive: '0', noop: '0', note: 'rc=0' }]);
  assert.equal(JSON.parse(result.state.files[`${out}/lanes-status.json`]).rowsDone, 1);
  assert.equal(result.state.files[`${out}/SURVIVORS.md`], undefined);
});

for (const scenario of [{ missing: true }, { targets: `| 1 | T1 | \`${source}\` | |` }, { baselineRed: true, stdout: 'baseline failed' },
  { stdout: '{\n  "file": "fixture", "results": {} }' }, { stdout: '{\n  "file": broken json' }]) {
  test(`mutation lanes records missing, undiscovered or non-JSON results: ${JSON.stringify(scenario)}`, (t) => {
    const result = runLanes({ t, scenario });
    assert.equal(result.status, 0, result.stderr);
    const row = rows(result)[0];
    assert.equal(row.mutants, '');
    assert.equal(row.note, 'missing' in scenario ? 'MISSING' : 'targets' in scenario ? 'NO-TESTS'
      : 'baselineRed' in scenario ? 'BASELINE-RED NO-JSON baseline failed'
        : `rc=0 NO-JSON ${scenario.stdout!.trim().split('\n').at(-1)}`);
  });
}

for (const progress of ['', '\n{"line":1,"op":"guard","before":"guard","verdict":"killed"}\n{"incomplete":']) {
  test(`mutation lanes recovers only completed progress lines on timeout (partial=${progress !== ''})`, (t) => {
    const result = runLanes({ t, scenario: { hold: true, timeout: true, progress } });
    assert.equal(result.status, 0, result.stderr);
    const row = rows(result)[0];
    assert.equal(row.note, progress ? 'TIMEOUT-PARTIAL' : 'TIMEOUT NO-JSON ');
    assert.equal(row.mutants, progress ? '1' : '');
    assert.equal(row.killed, progress ? '1' : '');
    assert.equal(result.state.kills.length > 0, true);
    assert.equal(result.state.files[`${out}/lanes/lane-0/repo/${source}`], undefined);
  });
}

for (const scenario of [{ highLoad: true }, { control: 'pause' }]) {
  test(`mutation lanes resumes claiming after an operator/load gate clears: ${JSON.stringify(scenario)}`, (t) => {
    const result = runLanes({ t, scenario });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.state.sweeps, 1);
    assert.equal(rows(result)[0].note, 'rc=0');
    assert.match(result.stdout, 'highLoad' in scenario ? /load 15\.00 > 14/ : /waiting for lanes.target/);
  });
}

for (const control of ['invalid', 'unsafe']) {
  test(`mutation lanes refuses ${control} operator lane counts`, (t) => {
    const result = runLanes({ t, scenario: { control } });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /lanes.target must contain a nonnegative integer/);
    assert.equal(result.state.sweeps, 0);
  });
}

test('mutation lanes stops below the 20 GiB disk boundary before preparing a copy', (t) => {
  const result = runLanes({ t, scenario: { lowDisk: true } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.state.files[`${out}/ALERT-DISK`], /minimum=20 GiB/);
  assert.match(result.state.files[`${out}/lanes-exit.txt`], /disk space below 20 GiB/);
  assert.equal(result.state.sweeps, 0);
  assert.deepEqual(rows(result), []);
});

for (const stop of ['now', 'drain']) {
  test(`mutation lanes honours STOP ${stop} and drains its isolated copy`, (t) => {
    const result = runLanes({ t, scenario: { stop, hold: stop === 'now' } });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.state.files[`${out}/lanes-exit.txt`], stop === 'now' ? /STOP now/ : /STOP\n/);
    assert.equal(rows(result)[0].note, stop === 'now' ? 'STOPPED NO-JSON ' : 'rc=0');
    assert.equal(result.state.files[`${out}/lanes/lane-0/repo/${source}`], undefined);
  });
}

test('mutation lanes writes a home-change alert with before/after names and stops immediately', (t) => {
  const result = runLanes({ t, scenario: { homeNames: true, homeChange: true } });
  assert.equal(result.status, 0, result.stderr);
  const alert = JSON.parse(result.state.files[`${out}/ALERT-HOME`]);
  assert.deepEqual(alert.before, { names: ['?', 'Zulu'], keys: 0, documents: [] });
  assert.deepEqual(alert.after, { names: ['new-site'], keys: 1, documents: ['new-site'] });
  assert.equal(alert.running[0].path, source);
  assert.equal(result.state.files[`${out}/STOP`], 'now\n');
  assert.match(result.state.files[`${out}/lanes-exit.txt`], /real home changed/);
});

for (const scenario of [{ absoluteLink: true }, { targetSymlink: true }, { spawnError: true }, { archiveFailure: true }]) {
  test(`mutation lanes records a failed row without publishing results: ${JSON.stringify(scenario)}`, (t) => {
    const result = runLanes({ t, scenario });
    assert.equal(result.status, 0, result.stderr);
    const expected = 'absoluteLink' in scenario ? 'Expected relative @tovu workspace link:' : 'targetSymlink' in scenario ? 'Symlink in target path:'
      : 'spawnError' in scenario ? 'fixture spawn failed' : 'fixture archive refused';
    assert.equal(rows(result)[0].note.includes(expected), true);
    assert.equal(rows(result)[0].mutants, '');
    assert.equal(result.state.files[`${out}/lanes/lane-0/repo/${source}`], undefined);
  });
}

test('mutation lanes aborts after three consecutive row errors', (t) => {
  const targets = [1, 2, 3, 4].map(row => `| ${row} | T1 | \`apps/website/src/r${row}.ts\` | \`${testPath}\` |`).join('\n');
  const result = runLanes({ t, scenario: { targets, archiveFailure: true } });
  assert.equal(result.status, 1);
  assert.equal(rows(result).length, 3);
  assert.match(result.state.files[`${out}/lanes-exit.txt`], /error: .*fixture archive refused/);
});

for (const scenario of [{ homeError: true }, { cleanupError: true }, { killError: 'EACCES' }, { statError: 'EACCES', tracked: [testPath],
  imports: [{ test: testPath, text: 'import "../fixture.js";' }] }]) {
  test(`mutation lanes fails closed on a guard/cleanup/tool error: ${JSON.stringify(scenario)}`, (t) => {
    const result = runLanes({ t, scenario });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /fixture (home unreadable|cleanup refused|group signal failed|source stat failed)/);
    assert.equal(result.state.files[`${out}/SURVIVORS.md`] === undefined || 'cleanupError' in scenario, true);
  });
}

test('mutation lanes tolerates an already-gone process group', (t) => {
  const result = runLanes({ t, scenario: { killError: 'ESRCH' } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(rows(result)[0].survived, '1');
});

test('mutation lanes escalates a draining STOP to an immediate group kill', (t) => {
  const result = runLanes({ t, scenario: { stop: 'drain', escalate: true, hold: true } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(rows(result)[0].note, 'STOPPED NO-JSON ');
  assert.match(result.state.files[`${out}/lanes-exit.txt`], /STOP now/);
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  test(`mutation lanes handles an operating-system ${signal} and removes its copy`, (t) => {
    const result = runLanes({ t, scenario: { signal, hold: true } });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(rows(result)[0].note, 'STOPPED NO-JSON ');
    assert.match(result.state.files[`${out}/lanes-exit.txt`], new RegExp(signal));
    assert.equal(result.state.files[`${out}/lanes/lane-0/repo/${source}`], undefined);
  });
}

test('mutation lanes reports an immediate-stop signal failure as a runner failure', (t) => {
  const result = runLanes({ t, scenario: { stop: 'now', hold: true, killErrorDuringSweep: true } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /fixture group signal failed/);
  assert.match(result.state.files[`${out}/lanes-exit.txt`], /fixture group signal failed/);
});

test('mutation lanes propagates a tracked-test read refusal instead of losing its discovery entry', (t) => {
  const result = runLanes({ t, scenario: { tracked: [testPath], readError: true } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /fixture test unreadable/);
  assert.equal(result.state.sweeps, 0);
});

for (const archiveFailure of ['signal', 'code']) {
  test(`mutation lanes reports archive ${archiveFailure} when stderr is empty`, (t) => {
    const result = runLanes({ t, scenario: { archiveFailure } });
    assert.equal(result.status, 0, result.stderr);
    assert.match(rows(result)[0].note, archiveFailure === 'signal' ? /: SIGKILL$/ : /: 2$/);
    assert.equal(result.state.sweeps, 0);
  });
}

test('mutation lanes records signal termination distinctly from a baseline-red exit code', (t) => {
  const result = runLanes({ t, scenario: { sweepSignal: 'SIGTERM' } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(rows(result)[0].note, 'rc=SIGTERM');
  assert.equal(rows(result)[0].survived, '1');
});

test('mutation lanes rejects a corrupt completed progress line without publishing partial counts', (t) => {
  const result = runLanes({ t, scenario: { hold: true, timeout: true, progress: 'malformed\n' } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(rows(result)[0].note, /^ERROR /);
  assert.equal(rows(result)[0].mutants, '');
  assert.equal(result.state.files[`${out}/SURVIVORS.md`], undefined);
});

for (const setupStop of ['stale-copy', 'archive']) {
  test(`mutation lanes prevents further extraction after shutdown during ${setupStop}`, (t) => {
    const result = runLanes({ t, scenario: { setupStop } });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Runner is stopping immediately/);
    assert.equal(result.state.commands.some(command => command.command === 'tar'), false);
    assert.equal(result.state.sweeps, 0);
    assert.equal(result.state.files[`${out}/lanes/lane-0/repo/${source}`], undefined);
  });
}

for (const emergency of ['uncaught', 'rejection', 'rejection-error']) {
  test(`mutation lanes cleans up after a real ${emergency} callback failure`, (t) => {
    const result = runLanes({ t, scenario: { emergency, hold: true } });
    assert.equal(result.status, 1);
    assert.match(result.state.files[`${out}/lanes-exit.txt`], emergency === 'uncaught' ? /fixture callback failed/
      : emergency === 'rejection' ? /fixture rejected string/ : /fixture rejected Error/);
    assert.equal(result.state.files[`${out}/lanes/lane-0/repo/${source}`], undefined);
    assert.equal(result.state.kills.length > 0, true);
  });
}
