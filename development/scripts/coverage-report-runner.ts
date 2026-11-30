/** Cloud coverage adapter: reuse the suite definitions instead of maintaining another test list. */
import { spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { TEST_PASSES } from '../../apps/desktop/src/coverage-floors.js';
import { SETUP_EVIDENCE_FILES, TEST_EVIDENCE_FILES } from './coverage-report-artifacts.mjs';

type Options = Record<string, never>;
interface RunInput { suite: string; shard: string; destination: string; repo: string }
export interface CoverageProcessInput {
  executable: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv; stderr: number;
}
export interface CoverageProcessResult { status: number | null; signal: string | null; error?: { code?: string; message?: string } }
interface RunOptions { runProcess?: (input: CoverageProcessInput) => CoverageProcessResult }
export const EVIDENCE_FILES = TEST_EVIDENCE_FILES;

/** Reporter flags must precede test globs: npm's trailing arguments can become file arguments. */
export function rootCoverageCommand({ script, destination }: { script: string; destination: string }, _options: Options = {}): string {
  if (!script.includes(' --test ')) throw new Error('Root npm test no longer has the expected node --test entry');
  const flags = coverageFlags({ destination });
  // The root coverage script overrides Node's filename exclusions so production test-*.ts is measured.
  flags.push('--test-coverage-exclude=**/__no_route_coverage_gate_exclusions__/**');
  const quoted = flags.map(flag => `'${flag.replaceAll("'", "'\\''")}'`).join(' ');
  return script.replace(' --test ', ` --test ${quoted} `);
}

function coverageFlags({ destination }: { destination: string }, _options: Options = {}): string[] {
  return ['--experimental-test-coverage', '--test-reporter=lcov', `--test-reporter-destination=${destination}`,
    '--test-reporter=tap', `--test-reporter-destination=${path.join(path.dirname(destination), 'test-results.tap')}`,
    '--test-reporter=dot', '--test-reporter-destination=stdout'];
}

/** Match check-coverage.ts, including its native/tsx split and configured coverage includes. */
export function desktopCoverageArgs({ suite, shard, destination, includes }: Omit<RunInput, 'repo'> & { includes: string[] }, _options: Options = {}): string[] {
  const pass = TEST_PASSES.find(candidate => `desktop-${candidate.id}` === suite);
  if (!pass) throw new Error(`Unknown desktop pass: ${suite}`);
  return [...pass.nodeArgs, '--test', `--test-shard=${shard}`, '--test-concurrency=2',
    ...coverageFlags({ destination }), ...includes.map(glob => `--test-coverage-include=${glob}`),
    '--test-coverage-exclude=src/**/*.test.ts', '--test-coverage-exclude=src/**/*.test.tsx', ...pass.globs];
}

/** Keep discovery and coverage policy in admin's existing npm/Vitest entry point. */
function adminCoverageInvocation({ shard, destination, repo }: Omit<RunInput, 'suite'>, _optional: Options = {}) {
  const directory = path.dirname(destination);
  return { executable: 'npm', args: ['run', 'test', '--', `--shard=${shard}`, '--maxWorkers=2', '--coverage',
    `--coverage.reportsDirectory=${directory}`,
    // Vitest otherwise removes the initialized process result and open stderr file with its report directory.
    '--coverage.clean=false', '--reporter=default', '--reporter=json',
    `--outputFile.json=${path.join(directory, 'test-results.json')}`],
    cwd: path.join(repo, 'apps/admin'), env: process.env };
}

/** Reuse each product's canonical entry point; only the reporter destinations change. */
function coverageInvocation({ suite, shard, destination, repo }: RunInput, _optional: Options = {}) {
  if (suite === 'root') {
    const { scripts } = JSON.parse(readFileSync(path.join(repo, 'package.json'), 'utf8'));
    const command = rootCoverageCommand({ script: scripts.test, destination });
    return { executable: 'bash', args: ['-c', command], cwd: repo, env: { ...process.env, TEST_SHARD: shard } };
  }
  if (suite === 'admin') return adminCoverageInvocation({ shard, destination, repo });
  const cwd = path.join(repo, 'apps/desktop');
  const { coverageInclude = [] } = JSON.parse(readFileSync(path.join(cwd, 'coverage-floors.json'), 'utf8'));
  const args = desktopCoverageArgs({ suite, shard, destination, includes: coverageInclude });
  return { executable: process.execPath, args, cwd, env: process.env };
}

function spawnCoverage({ executable, args, cwd, env, stderr }: CoverageProcessInput, _optional: Options = {}): CoverageProcessResult {
  // Direct file output preserves large startup/native diagnostics without spawnSync's buffer cap.
  return spawnSync(executable, args, { cwd, env, stdio: ['inherit', 'inherit', stderr] });
}

/** Live dot output plus durable diagnostics; neither a red suite nor a retry loses evidence. */
export function runCoverage({ suite, shard, destination, repo }: RunInput, { runProcess = spawnCoverage }: RunOptions = {}): number {
  const output = path.resolve(repo, destination), directory = path.dirname(output);
  if ([...EVIDENCE_FILES, ...SETUP_EVIDENCE_FILES].some(name => path.join(directory, name) === output)) {
    throw new Error('LCOV destination collides with a coverage evidence file; use a separate LCOV filename');
  }
  if (suite === 'admin' && path.basename(output) !== 'lcov.info') {
    throw new Error('Admin coverage requires the LCOV filename lcov.info; Vitest uses this fixed report name');
  }
  mkdirSync(directory, { recursive: true });
  for (const file of [output, ...EVIDENCE_FILES.map(name => path.join(directory, name))]) rmSync(file, { force: true });
  const resultFile = path.join(directory, 'runner-result.json');
  const started = { suite, shard, node: process.version, platform: process.platform, arch: process.arch,
    completed: false, status: null, signal: null, errorCode: null };
  // A parent killed by the cloud timeout cannot finalize this record. Do not infer success from it.
  writeFileSync(resultFile, JSON.stringify(started, null, 2) + '\n');
  const stderr = openSync(path.join(directory, 'runner-stderr.txt'), 'w');
  try {
    const command = coverageInvocation({ suite, shard, destination: output, repo });
    const result = runProcess({ ...command, stderr });
    // Error messages and environment values can contain credentials; retain only the system code.
    writeFileSync(resultFile, JSON.stringify({ ...started, completed: true, status: result.status,
      signal: result.signal, errorCode: result.error?.code ?? null }, null, 2) + '\n');
    return result.error || result.signal ? 1 : result.status ?? 1;
  } finally { closeSync(stderr); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [suite, shard, destination] = process.argv.slice(2);
  if (!suite || !shard || !destination) throw new Error('Usage: coverage-report-runner.ts <suite> <shard/total> <lcov>');
  process.exitCode = runCoverage({ suite, shard, destination, repo: process.cwd() });
}
