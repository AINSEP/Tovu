import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { requiredScenarioFailures } from './boundary-results.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const reporter = new URL('./boundary-test-reporter.mjs', import.meta.url).href;
const scenarios = JSON.parse(readFileSync(new URL('./boundary-scenarios.json', import.meta.url), 'utf8'));
const desktop = path.join(root, 'apps/desktop');
const nodeLanes = {
  website: { cwd: root, imports: ['tsx', './development/test-support/composed-bundle-env.ts'], tsconfig: 'apps/site-chat/tsconfig.json' },
  'gate-fixtures': { cwd: root, imports: ['tsx'] },
  'desktop-main': { cwd: desktop, imports: ['./scripts/resolve-ts-ext.ts'] },
  'desktop-renderer': { cwd: desktop, imports: ['./scripts/one-react.ts', 'tsx'] },
};

function relativeFile(file, cwd) {
  return path.relative(root, path.resolve(cwd, file)).split(path.sep).join('/');
}

function execNode({ args, cwd, env }) {
  const result = spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8', timeout: 240_000, maxBuffer: 8 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.signal) throw new Error(`Boundary test runner terminated with ${result.signal}`);
  return result;
}

export function runNodeBoundaryTests({ lane, files }, { pattern } = {}) {
  const { cwd, imports, tsconfig } = nodeLanes[lane];
  const env = tsconfig ? { ...process.env, TSX_TSCONFIG_PATH: tsconfig } : process.env;
  const args = [...imports.flatMap(module => ['--import', module]), '--test', '--experimental-test-module-mocks',
    '--test-concurrency=2', '--test-timeout=60000', `--test-reporter=${reporter}`,
    ...(pattern ? ['--test-name-pattern', pattern] : []), ...files.map(file => path.relative(cwd, path.join(root, file)))];
  const result = execNode({ args, cwd, env });
  if (result.stderr) process.stderr.write(result.stderr);
  const rows = result.stdout.split('\n').filter(Boolean).map(line => JSON.parse(line));
  const results = rows.filter(entry => entry.file).map(entry => ({ ...entry, file: relativeFile(entry.file, cwd) }));
  return { status: result.status, results };
}

function readVitestReport({ args, cwd }) {
  const directory = mkdtempSync(path.join(tmpdir(), 'tovu-boundary-vitest-'));
  const reportPath = path.join(directory, 'result.json');
  try {
    const result = execNode({ args: [...args, `--outputFile=${reportPath}`], cwd, env: process.env });
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.stdout) process.stderr.write(result.stdout);
    return { status: result.status, report: JSON.parse(readFileSync(reportPath, 'utf8')) };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function runAdminBoundaryTests({ files }) {
  const cwd = path.join(root, 'apps/admin');
  const vitest = path.join(cwd, 'node_modules/vitest/vitest.mjs');
  const args = [vitest, 'run', '--maxWorkers=2', '--reporter=json', ...files.map(file => path.relative(cwd, path.join(root, file)))];
  const { status, report } = readVitestReport({ args, cwd });
  const results = report.testResults.flatMap(suite => suite.assertionResults.map(entry => ({
    file: relativeFile(suite.name, cwd), name: entry.title, passed: entry.status === 'passed',
    skipped: ['skipped', 'pending', 'todo', 'disabled'].includes(entry.status), error: entry.failureMessages?.join('\n'),
  })));
  return { status, results };
}

function run({ lane }, _optional = {}) {
  const required = scenarios[lane];
  if (!required?.length || required.some(entry => !entry.tests?.length)) throw new Error(`No boundary scenarios for ${lane}`);
  const files = required.map(entry => entry.file);

  const pattern = `^(?:${required.flatMap(entry => entry.tests).map(name => RegExp.escape(name)).join('|')})$`;
  const { status, results } = lane === 'admin' ? runAdminBoundaryTests({ files }) : runNodeBoundaryTests({ lane, files }, { pattern });
  const missing = requiredScenarioFailures({ scenarios: required, results });
  const evidence = JSON.stringify({ lane, missing, results }, null, 2);
  console.log(evidence);
  if (process.env.BOUNDARY_REPORT_DIR) writeFileSync(path.join(process.env.BOUNDARY_REPORT_DIR, `${lane}.json`), `${evidence}\n`);
  return status !== 0 || missing.length > 0 ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = run({ lane: process.argv[2] });
