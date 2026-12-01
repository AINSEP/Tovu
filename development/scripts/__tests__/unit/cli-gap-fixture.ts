import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';

export const repo = path.resolve(import.meta.dirname, '../../../..');

/** Execute the unchanged entry point; only the explicit external boundaries in preload are faked. */
export function runCli(
  { t, script, preload, args = [] }: { t: TestContext; script: string; preload: string; args?: string[] },
  { env = {} }: { env?: NodeJS.ProcessEnv } = {},
): SpawnSyncReturns<string> {
  const root = mkdtempSync(path.join(tmpdir(), 'tovu-cli-gap-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  symlinkSync(path.join(repo, 'node_modules'), path.join(root, 'node_modules'), 'dir');
  const hook = path.join(root, 'ports.mjs');
  writeFileSync(hook, `import assert from 'node:assert/strict';
import fs from 'node:fs';
import cp from 'node:child_process';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { mock } from 'node:test';
const root = ${JSON.stringify(root)};
const repo = ${JSON.stringify(repo)};
${preload}
syncBuiltinESMExports();\n`);
  return spawnSync(process.execPath, ['--experimental-test-module-mocks', '--import', import.meta.resolve('tsx'),
    '--import', pathToFileURL(hook).href, path.join(repo, script), ...args], {
    cwd: repo, encoding: 'utf8', timeout: 20_000,
    env: { ...process.env, HOME: root, USERPROFILE: root, XDG_DATA_HOME: root, XDG_CONFIG_HOME: root,
      APPDATA: root, TOVU_ADMIN_PASSWORD: undefined, TOVU_SITE_DIR: undefined, TOVU_SITES_HOME: undefined,
      TSX_TSCONFIG_PATH: path.join(repo, 'apps/site-chat/tsconfig.json'),
      COMPLEXITY_BASE_REF: undefined, ROUTE_COVERAGE_DIFF_BASE: undefined, ...env },
  });
}
