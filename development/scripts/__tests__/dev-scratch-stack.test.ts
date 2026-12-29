import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { createNodeDirectoryWorkspace } from '@jini-ai/platform/fs';
import { prepareDevSitesHome } from '../dev-sites-home.mjs';
import { reportScratchStackStartup, scratchStackLease } from '../dev-scratch-stack.mjs';

/** An initialized scratch site with a live record on port 3802, like a started `dev:scratch`. */
function liveScratch(t: TestContext) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tovu-stack-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const scratchRoot = path.join(home, 'scratch');
  const dir = path.join(scratchRoot, 'sites', 'tovu-scratch');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), '{}');
  fs.writeFileSync(path.join(dir, '.site-meta.json'), '{}');
  const workspace = createNodeDirectoryWorkspace({
    homeDir: home, defaultFolder: 'Tovu', envName: 'TOVU_SITES_HOME', settingsFile: path.join(home, 'settings.json'),
    registryName: 'sites.json', runningName: '.tovu-running.json', userConfig: { appName: 'Tovu', rootsEnvName: 'TOVU_SITE_ROOTS' },
  }, { env: {}, appDataDir: path.join(scratchRoot, 'profile') });
  assert.ok(workspace.claim({ path: dir, app: 'Web', scheme: 'http', port: 3802 }).acquired);
  return { home, scratchRoot, selectedSite: { dir, dbPath: path.join(dir, 'content.db') } };
}

function report(input: { selectedSite: unknown; ownerSignin: boolean }, scratchRoot: string) {
  const logs: string[] = [], warnings: string[] = [];
  reportScratchStackStartup({ ...input, scheme: 'http', apiPort: 3802 },
    { scratchRoot, log: (line: string) => logs.push(line), warn: (line: string) => warnings.push(line) });
  return { logs, warnings };
}

test('a ready stack with owner sign-in prints the seed command for its confirmed origin', t => {
  const { scratchRoot, selectedSite } = liveScratch(t);
  assert.deepEqual(report({ selectedSite, ownerSignin: true }, scratchRoot), {
    logs: ['tovu dev: seed it with: node development/scripts/seed-stress-ashgrove.mjs --base http://127.0.0.1:3802'],
    warnings: [],
  });
});

test('without owner sign-in no seed command is printed, only how to turn it on', t => {
  const { scratchRoot, selectedSite } = liveScratch(t);
  const { logs, warnings } = report({ selectedSite, ownerSignin: false }, scratchRoot);
  assert.deepEqual(warnings, []);
  assert.equal(logs.length, 1);
  assert.match(logs[0]!, /restart with TOVU_DEV_OWNER_SIGNIN=1/);
  assert.doesNotMatch(logs[0]!, /seed-stress-ashgrove/);
});

test('a linked temp folder is accepted, a redirected scratch site is not', t => {
  const { home, scratchRoot } = liveScratch(t);
  const linkedHome = path.join(home, 'linked-temp');
  fs.symlinkSync(home, linkedHome, 'junction');
  assert.equal(scratchStackLease({}, { scratchRoot: path.join(linkedHome, 'scratch') }).origin, 'http://127.0.0.1:3802');
  const redirected = path.join(home, 'redirected');
  fs.symlinkSync(scratchRoot, redirected, 'junction');
  assert.throws(() => scratchStackLease({}, { scratchRoot: redirected }), { code: 'SCRATCH_STACK_REDIRECTED' });
});

test('a ready stack that fell back to memory reports degradation without advertising a seed command', async t => {
  const repoRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tovu-stack-degraded-')));
  t.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
  const scratchRoot = path.join(repoRoot, 'scratch');
  fs.writeFileSync(scratchRoot, 'scratch root unavailable');
  const selectedSite = await prepareDevSitesHome({ repoRoot }, { env: {}, scratchRoot, log: () => {} });
  assert.equal(selectedSite.dbPath, ':memory:');
  const { logs, warnings } = report({ selectedSite, ownerSignin: true }, scratchRoot);
  assert.deepEqual(logs, []);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /\[SCRATCH_STACK_DEGRADED\].*running in memory/);
});

// `main()` starts real servers, so the two places it must treat the scratch stack differently are
// checked in its source.
test('dev gives the scratch stack its own plugin folder and reports how to seed it', () => {
  const source = fs.readFileSync(new URL('../dev.mjs', import.meta.url), 'utf8');
  assert.ok(source.includes('scratchRoot: SCRATCH ? scratchSiteRoot({ repoRoot: REPO_ROOT }) : undefined'));
  assert.ok(source.includes('if (ready && SCRATCH) {\n    reportScratchStackStartup('));
});
