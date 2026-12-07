import '../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { LocalSiteError } from '#src/platform/site-dir/index';
import { activateSiteWithWarmServer } from '../warm-switch.js';
import { SITE_SWITCH_RESTART_INSTRUCTIONS, SITE_SWITCH_RESTARTING_NOTICE } from '../site-admin.js';

test('switching back to an opened site returns its own URL without restarting the API', async () => {
  const selected: string[] = [];
  const result = await activateSiteWithWarmServer({ switcherBase: '/repo', name: 'other', restartNow: true }, {
    listSites: () => [{ name: 'other', dir: '/sites/other', displayName: 'Other', createdAt: '', active: false }],
    persistActiveSite: ({ name }) => { selected.push(name); },
    warmServer: async () => 'http://localhost:3101/admin/',
    devRestart: { requestRestart: () => assert.fail('warm switch must not restart') },
  });
  assert.equal(result.ok && result.url, 'http://localhost:3101/admin/');
  assert.equal(result.ok && result.restartRequired, false);
  assert.deepEqual(selected, ['other']);
});

test('a failed warm boot warns with a redacted cause and uses the existing restart switch', async () => {
  let restarted = false;
  const warnings: string[] = [];
  const result = await activateSiteWithWarmServer({ switcherBase: '/repo', name: 'other', restartNow: true }, {
    listSites: () => [{ name: 'other', dir: '/sites/other', displayName: 'Other', createdAt: '', active: false }],
    persistActiveSite() {}, readSiteRunning: () => null,
    warmServer: async () => { throw new Error('boot failed with password=private-fixture-value'); }, warn: message => warnings.push(message),
    devRestart: { requestRestart: () => { restarted = true; } },
  });
  assert.equal(result.ok && result.restarting, true);
  assert.equal(restarted, true);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /boot failed with password=\[REDACTED\]/);
  assert.doesNotMatch(warnings[0], /private-fixture-value/);
});

test('a full warm pool or failed retirement never restarts a busy site or persists a new selection', async () => {
  for (const code of ['SITE_LIMIT', 'SITE_STOP_FAILED'] as const) {
    const calls: unknown[] = [];
    const result = await activateSiteWithWarmServer({ switcherBase: '/repo', name: 'other', restartNow: true }, {
      listSites: options => {
        assert.deepEqual(options, { cwd: '/repo' });
        return [{ name: 'other', dir: '/repo/sites/other', displayName: 'Other', createdAt: '', active: false }];
      },
      warmServer: async required => { calls.push(required); throw new LocalSiteError({ code }); },
      persistActiveSite: () => assert.fail('capacity refusal must not persist'),
      readSiteRunning: () => assert.fail('capacity refusal must not fall back to activation'),
      devRestart: { requestRestart: () => assert.fail('capacity refusal must not restart') },
      warn: () => assert.fail('capacity refusal must not log a fallback'),
    });
    assert.deepEqual(calls, [{ name: 'other' }]);
    assert.deepEqual(result, {
      ok: false, code: 'SITE_ALREADY_RUNNING',
      error: 'The warm sites are busy. Finish their work or stop an idle site before opening another.',
    });
  }
});

test('save-only activation persists the choice without starting a warm server or restarting', async () => {
  const persisted: unknown[] = [];
  const starts: unknown[] = [];
  const restarts: unknown[] = [];
  const result = await activateSiteWithWarmServer({ switcherBase: '/repo', name: 'other', restartNow: false }, {
    listSites: () => [{ name: 'other', dir: '/repo/sites/other', displayName: 'Other', createdAt: '', active: false }],
    readSiteRunning: () => null,
    persistActiveSite: (required, optional) => { persisted.push([required, optional]); },
    warmServer: async required => { starts.push(required); return 'http://localhost:3101/admin/'; },
    devRestart: { requestRestart: required => { restarts.push(required); } },
  });
  assert.deepEqual(result, { ok: true, activeSiteName: 'other', restartRequired: true, restartInstructions: SITE_SWITCH_RESTART_INSTRUCTIONS });
  assert.deepEqual(persisted, [[{ name: 'other' }, { cwd: '/repo' }]]);
  assert.deepEqual(starts, []);
  assert.deepEqual(restarts, []);
});

test('activation without a warm-server port persists before requesting the supervisor restart', async () => {
  const effects: unknown[] = [];
  const result = await activateSiteWithWarmServer({ switcherBase: '/repo', name: 'other', restartNow: true }, {
    listSites: () => [{ name: 'other', dir: '/repo/sites/other', displayName: 'Other', createdAt: '', active: false }],
    readSiteRunning: () => null,
    persistActiveSite: (required, optional) => { effects.push(['persist', required, optional]); },
    devRestart: { requestRestart: required => { effects.push(['restart', required]); } },
  });
  assert.deepEqual(result, { ok: true, activeSiteName: 'other', restartRequired: true, restartInstructions: SITE_SWITCH_RESTARTING_NOTICE, restarting: true });
  assert.deepEqual(effects, [
    ['persist', { name: 'other' }, { cwd: '/repo' }],
    ['restart', { reason: "switch site to 'other'" }],
  ]);
});

test('an unknown warm target is refused before starting a server or changing the selection', async () => {
  const reads: unknown[] = [];
  const effects: unknown[] = [];
  const result = await activateSiteWithWarmServer({ switcherBase: '/repo', name: 'missing', restartNow: true }, {
    listSites: optional => {
      reads.push(optional);
      return [{ name: 'other', dir: '/repo/sites/other', displayName: 'Other', createdAt: '', active: false }];
    },
    warmServer: async required => { effects.push(['warm', required]); return 'http://localhost:3101/'; },
    persistActiveSite: required => { effects.push(['persist', required]); },
    devRestart: { requestRestart: required => { effects.push(['restart', required]); } },
  });
  assert.deepEqual(result, { ok: false, code: 'SITE_NOT_FOUND', error: "site 'missing' was not found" });
  assert.deepEqual(reads, [{ cwd: '/repo' }]);
  assert.deepEqual(effects, []);
});

test('default site discovery refuses a missing target with and without a warm-server port', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'tovu-warm-discovery-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const starts: unknown[] = [];
  const required = { switcherBase: root, name: 'missing-warm-discovery-target', restartNow: true };
  const refusal = { ok: false, code: 'SITE_NOT_FOUND', error: "site 'missing-warm-discovery-target' was not found" };

  assert.deepEqual(await activateSiteWithWarmServer(required), refusal);
  assert.deepEqual(await activateSiteWithWarmServer(required, {
    warmServer: async input => { starts.push(input); return 'http://localhost:3101/admin/'; },
  }), refusal);
  assert.deepEqual(starts, []);
});

test('a site removed during warm startup returns the activation refusal without a navigation URL', async () => {
  let sites = [{ name: 'other', dir: '/repo/sites/other', displayName: 'Other', createdAt: '', active: false }];
  const effects: unknown[] = [];
  const result = await activateSiteWithWarmServer({ switcherBase: '/repo', name: 'other', restartNow: true }, {
    listSites: () => sites,
    warmServer: async required => {
      effects.push(['warm', required]);
      // Simulate deletion while the supervisor is awaiting readiness.
      sites = [];
      return 'http://localhost:3101/admin/';
    },
    persistActiveSite: required => { effects.push(['persist', required]); },
    devRestart: { requestRestart: required => { effects.push(['restart', required]); } },
    warn: message => { effects.push(['warn', message]); },
  });
  assert.deepEqual(result, { ok: false, code: 'SITE_NOT_FOUND', error: "site 'other' was not found" });
  assert.deepEqual(effects, [['warm', { name: 'other' }]]);
});

test('a non-capacity supervisor error uses the default warning and falls back to a persisted restart', async t => {
  const effects: unknown[] = [];
  t.mock.method(console, 'warn', (message: string) => { effects.push(['warn', message]); });
  const result = await activateSiteWithWarmServer({ switcherBase: '/repo', name: 'other', restartNow: true }, {
    listSites: () => [{ name: 'other', dir: '/repo/sites/other', displayName: 'Other', createdAt: '', active: false }],
    warmServer: async required => { effects.push(['warm', required]); throw new LocalSiteError({ code: 'SITE_START_FAILED' }); },
    readSiteRunning: () => null,
    persistActiveSite: (required, optional) => { effects.push(['persist', required, optional]); },
    devRestart: { requestRestart: required => { effects.push(['restart', required]); } },
  });
  assert.deepEqual(result, { ok: true, activeSiteName: 'other', restartRequired: true, restartInstructions: SITE_SWITCH_RESTARTING_NOTICE, restarting: true });
  assert.deepEqual(effects, [
    ['warm', { name: 'other' }],
    ['warn', 'tovu dev: warm site could not start; falling back to the restart switch. Cause: SITE_START_FAILED'],
    ['persist', { name: 'other' }, { cwd: '/repo' }],
    ['restart', { reason: "switch site to 'other'" }],
  ]);
});
