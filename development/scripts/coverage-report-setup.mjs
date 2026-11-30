/** Dependency-free coverage setup recorder: usable before npm or tsx installation succeeds. */
import { spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, openSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import { availableParallelism, freemem, totalmem } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { SETUP_EVIDENCE_FILES, TEST_EVIDENCE_FILES } from './coverage-report-artifacts.mjs';

/** @typedef {{ executable: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, stdout: number, stderr: number }} SetupProcessInput */
/** @typedef {{ status: number | null, signal: string | null, error?: { code?: string, message?: string } }} SetupProcessResult */

/** @param {SetupProcessInput} input */
function spawnSetup({ executable, args, cwd, env, stdout, stderr }, _optional = {}) {
  // File descriptors retain large install/native diagnostics without spawnSync's output buffer limit.
  return spawnSync(executable, args, { cwd, env, stdio: ['inherit', stdout, stderr] });
}

/** A missing filesystem statistic must not prevent recording the actual setup command outcome. */
function filesystemCapacity({ directory }, _optional = {}) {
  try {
    const stats = statfsSync(directory);
    return { totalBytes: stats.blocks * stats.bsize, availableBytes: stats.bavail * stats.bsize };
  } catch (error) {
    const errorCode = error && typeof error === 'object' && 'code' in error ? error.code : null;
    return { totalBytes: null, availableBytes: null, errorCode };
  }
}

function setupResources({ directory }, _optional = {}) {
  return { phase: 'setup-start', node: process.version, platform: process.platform, arch: process.arch,
    availableParallelism: availableParallelism(), memory: { totalBytes: totalmem(), freeBytes: freemem() },
    filesystem: filesystemCapacity({ directory }) };
}

/**
 * Wrap one complete setup attempt; retries cannot inherit test evidence from an older attempt.
 * @param {{ suite: string, shard: string, directory: string, repo: string, executable: string, args: string[] }} input
 * @param {{ runProcess?: (input: SetupProcessInput) => SetupProcessResult }} [options]
 */
export function runCoverageSetup({ suite, shard, directory, repo, executable, args }, { runProcess = spawnSetup } = {}) {
  const output = path.resolve(repo, directory);
  mkdirSync(output, { recursive: true });
  for (const name of ['lcov.info', 'status.txt', ...TEST_EVIDENCE_FILES, ...SETUP_EVIDENCE_FILES]) rmSync(path.join(output, name), { force: true });
  const started = { suite, shard, node: process.version, platform: process.platform, arch: process.arch,
    completed: false, status: null, signal: null, errorCode: null };
  const resultFile = path.join(output, 'setup-result.json');
  writeFileSync(resultFile, JSON.stringify(started, null, 2) + '\n');
  writeFileSync(path.join(output, 'setup-resources.json'), JSON.stringify(setupResources({ directory: output }), null, 2) + '\n');
  const stdout = openSync(path.join(output, 'setup-stdout.txt'), 'w');
  try {
    const stderr = openSync(path.join(output, 'setup-stderr.txt'), 'w');
    try {
      const result = runProcess({ executable, args, cwd: repo, env: process.env, stdout, stderr });
      // Command arguments, environment and error messages may contain credentials; omit them all.
      writeFileSync(resultFile, JSON.stringify({ ...started, completed: true, status: result.status,
        signal: result.signal, errorCode: result.error?.code ?? null }, null, 2) + '\n');
      return result.error || result.signal ? 1 : result.status ?? 1;
    } finally { closeSync(stderr); }
  } finally { closeSync(stdout); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [suite, shard, directory, separator, executable, ...args] = process.argv.slice(2);
  if (!suite || !shard || !directory || separator !== '--' || !executable) {
    throw new Error('Usage: coverage-report-setup.mjs <suite> <shard/total> <artifact-dir> -- <executable> [args...]');
  }
  process.exitCode = runCoverageSetup({ suite, shard, directory, repo: process.cwd(), executable, args });
}
