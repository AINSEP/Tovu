/** Cloud coverage adapter: reuse the suite definitions instead of maintaining another test list. */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { TEST_PASSES } from '../../apps/desktop/src/coverage-floors.js';

type Options = Record<string, never>;
interface RunInput { suite: string; shard: string; destination: string; repo: string }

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

/** Inherit live output: a failed suite must retain both its exit status and its partial LCOV. */
export function runCoverage({ suite, shard, destination, repo }: RunInput, _options: Options = {}): number {
  const output = path.resolve(repo, destination);
  if (suite === 'root') {
    const { scripts } = JSON.parse(readFileSync(path.join(repo, 'package.json'), 'utf8'));
    const command = rootCoverageCommand({ script: scripts.test, destination: output });
    return spawnSync('bash', ['-c', command], { cwd: repo, stdio: 'inherit',
      env: { ...process.env, TEST_SHARD: shard } }).status ?? 1;
  }
  const cwd = path.join(repo, 'apps/desktop');
  const { coverageInclude = [] } = JSON.parse(readFileSync(path.join(cwd, 'coverage-floors.json'), 'utf8'));
  const args = desktopCoverageArgs({ suite, shard, destination: output, includes: coverageInclude });
  return spawnSync(process.execPath, args, { cwd, stdio: 'inherit' }).status ?? 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [suite, shard, destination] = process.argv.slice(2);
  if (!suite || !shard || !destination) throw new Error('Usage: coverage-report-runner.ts <suite> <shard/total> <lcov>');
  process.exitCode = runCoverage({ suite, shard, destination, repo: process.cwd() });
}
