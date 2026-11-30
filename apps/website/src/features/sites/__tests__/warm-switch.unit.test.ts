import assert from 'node:assert/strict';
import test from 'node:test';
import { LocalSiteError } from '#src/platform/site-dir/index';
import { activateSiteWithWarmServer } from '../warm-switch.js';
import { SITE_SWITCH_RESTART_INSTRUCTIONS } from '../site-admin.js';

test('save-only activation never opens a warm server', async () => {
  const writes: unknown[] = [];
  const result = await activateSiteWithWarmServer({ switcherBase: '/repo', name: 'other', restartNow: false }, {
    listSites: () => [{ name: 'other', dir: '/repo/sites/other', displayName: 'Other', createdAt: '', active: false }],
    readSiteRunning: () => null,
    persistActiveSite: (required, optional) => { writes.push([required, optional]); },
    warmServer: async () => assert.fail('save-only must not start a server'),
    devRestart: { requestRestart: () => assert.fail('save-only must not restart') },
  });
  assert.deepEqual(result, { ok: true, activeSiteName: 'other', restartRequired: true, restartInstructions: SITE_SWITCH_RESTART_INSTRUCTIONS });
  assert.deepEqual(writes, [[{ name: 'other' }, { cwd: '/repo' }]]);
});

test('without a warm port activation persists before requesting a restart', async () => {
  const events: unknown[] = [];
  const result = await activateSiteWithWarmServer({ switcherBase: '/repo', name: 'other', restartNow: true }, {
    listSites: () => [{ name: 'other', dir: '/repo/sites/other', displayName: 'Other', createdAt: '', active: false }],
    readSiteRunning: () => null,
    persistActiveSite: (required, optional) => { events.push(['persist', required, optional]); },
    devRestart: { requestRestart: required => { events.push(['restart', required]); } },
  });
  assert.equal(result.ok && result.restarting, true);
  assert.deepEqual(events, [['persist', { name: 'other' }, { cwd: '/repo' }], ['restart', { reason: "switch site to 'other'" }]]);
});

test('a missing warm target refuses before starting or persisting it', async () => {
  const result = await activateSiteWithWarmServer({ switcherBase: '/repo', name: 'missing', restartNow: true }, {
    listSites: () => [],
    warmServer: async () => assert.fail('missing target must not start'),
    persistActiveSite: () => assert.fail('missing target must not persist'),
  });
  assert.deepEqual(result, { ok: false, code: 'SITE_NOT_FOUND', error: "site 'missing' was not found" });
});

test('a target removed during warm startup returns the activation refusal without its URL', async () => {
  let present = true;
  const starts: unknown[] = [];
  const result = await activateSiteWithWarmServer({ switcherBase: '/repo', name: 'other', restartNow: true }, {
    listSites: () => present ? [{ name: 'other', dir: '/repo/sites/other', displayName: 'Other', createdAt: '', active: false }] : [],
    warmServer: async required => { starts.push(required); present = false; return 'http://localhost:3101/admin/'; },
    persistActiveSite: () => assert.fail('removed target must not persist'),
    devRestart: { requestRestart: () => assert.fail('removed target must not restart') },
  });
  assert.deepEqual(starts, [{ name: 'other' }]);
  assert.deepEqual(result, { ok: false, code: 'SITE_NOT_FOUND', error: "site 'other' was not found" });
});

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

test('a failed warm boot warns and uses the existing restart switch', async () => {
  let restarted = false;
  const warnings: string[] = [];
  const result = await activateSiteWithWarmServer({ switcherBase: '/repo', name: 'other', restartNow: true }, {
    listSites: () => [{ name: 'other', dir: '/sites/other', displayName: 'Other', createdAt: '', active: false }],
    persistActiveSite() {}, readSiteRunning: () => null,
    warmServer: async () => { throw new Error('boot failed'); }, warn: message => warnings.push(message),
    devRestart: { requestRestart: () => { restarted = true; } },
  });
  assert.equal(result.ok && result.restarting, true);
  assert.equal(restarted, true);
  assert.equal(warnings.length, 1);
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
