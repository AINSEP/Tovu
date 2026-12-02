import assert from 'node:assert/strict';
import test from 'node:test';
import type { AdminSurfaceConnectionsHost, AdminSurfaceDeclaredConnection } from '@jini-ai/core/contracts/site/admin-surfaces-connections';
import { createAdminSurfaceConnections } from '@jini-ai/agent-plugins/admin-surfaces/connections';
import { createAdminSurfaceCallbackInbox } from '@jini-ai/agent-plugins/admin-surfaces';

function harness() {
  const unavailable = new Error('Other host refusal.');
  const connection: AdminSurfaceDeclaredConnection = { pluginId: 'plugin', descriptor: { connectionId: 'account' }, scopeSets: ['read'] };
  const reads: string[] = [];
  const effects: unknown[] = [];
  const signal = new AbortController().signal;
  const view = { status: 'connected' as const, account: { accountId: 'account', displayName: 'Host account display' }, grantedScopes: ['read'], pendingSwitch: null };
  const host: AdminSurfaceConnectionsHost = {
    workspaceId: 'workspace', nowMs: () => 0, connectionKey: () => 'opaque-key',
    listConnections: async () => { reads.push('list'); return [connection]; }, requestedScopes: async () => ['read'],
    readRecord: async () => { reads.push('record'); return { ...view, staged: null }; },
    getAccessToken: async (input, options) => { assert.deepEqual(input, { workspaceId: 'workspace', pluginId: 'plugin', connectionRef: 'opaque-key' }); assert.deepEqual(options, { expectedAccountId: 'pinned' }); return 'host-token'; },
    startSignIn: async (input, options) => {
      effects.push({ input, options });
      return { authorizationUrl: 'https://issuer.example/authorize', attemptId: 'attempt-9', expiresAt: '2030-01-01T00:10:00.000Z',
        completion: Promise.resolve({ callbackFields: { picked_ids: 'T9' } }) };
    },
    service: input => {
      effects.push({ service: input });
      return {
        confirmSwitchAccount: async input => { effects.push({ confirm: input }); return view; },
        cancelSwitchAccount: async input => { effects.push({ cancel: input }); return view; },
        disconnect: async input => { effects.push({ disconnect: input }); return { status: 'disconnected', account: null, grantedScopes: [], pendingSwitch: null, remoteRevocation: 'confirmed' }; },
      };
    },
    attempts: new Map(), callbackInbox: createAdminSurfaceCallbackInbox({ now: () => 0 }), notAvailable: () => unavailable,
    pinnedTokenOptions: input => { assert.equal(input.signal, signal); assert.equal(input.connectionRef, 'opaque-key'); return { expectedAccountId: 'pinned' }; },
  };
  return { host, reads, signal, unavailable, effects, connection };
}

test('the local surface port preserves host token pins, opaque keys and account projections', async () => {
  const { host, reads, signal } = harness();
  const port = createAdminSurfaceConnections({ host, pluginId: 'plugin', workspaceId: 'workspace', principalId: 'admin', signal });
  assert.equal(await port.getAccessToken({ connectionId: 'account' }), 'host-token');
  assert.deepEqual(reads, ['list']);
  assert.deepEqual(await port.status({ connectionId: 'account' }), { connectionId: 'account', status: 'connected', accountLabel: 'Host account display', grantedScopeSetIds: ['read'], pendingSwitchAccountLabel: null, lastSignInAttempt: null });
  assert.deepEqual(reads, ['list', 'list', 'record']);
});

test('foreign workspace and missing actor preserve the supplied error identity before any read', async () => {
  const { host, reads, unavailable } = harness();
  const foreign = createAdminSurfaceConnections({ host, pluginId: 'plugin', workspaceId: 'foreign', principalId: 'admin' });
  await assert.rejects(foreign.status({ connectionId: 'account' }), error => error === unavailable);
  const anonymous = createAdminSurfaceConnections({ host, pluginId: 'plugin', workspaceId: 'workspace' });
  await assert.rejects(anonymous.getAccessToken({ connectionId: 'account' }), error => error === unavailable);
  assert.deepEqual(reads, []);
});

for (const action of ['confirmSwitch', 'cancelSwitch', 'disconnect'] as const) {
  test(`the local surface ${action} passes the opaque ref and workspace to the host service`, async () => {
    const { host, effects, connection } = harness();
    const port = createAdminSurfaceConnections({ host, pluginId: 'plugin', workspaceId: 'workspace', principalId: 'admin' });
    const outcome = await port[action]({ connectionId: 'account' });
    const expected = { connectionId: 'account', status: 'connected', accountLabel: 'Host account display', grantedScopeSetIds: ['read'], pendingSwitchAccountLabel: null, lastSignInAttempt: null };
    assert.deepEqual(outcome, action === 'disconnect'
      ? { ...expected, status: 'disconnected', accountLabel: null, grantedScopeSetIds: [], revocation: 'confirmed' }
      : expected);
    const input = { connectionRef: 'opaque-key', workspaceId: 'workspace' };
    const effect = action === 'confirmSwitch' ? { confirm: { ...input, actorId: 'admin' } }
      : action === 'cancelSwitch' ? { cancel: input } : { disconnect: input };
    assert.deepEqual(effects, [{ service: { connection } }, effect]);
  });
}

test('begin forwards scope sets and start parameters, reports the issued link and exposes completed fields once', async () => {
  const { host, effects, connection } = harness();
  const issued: unknown[] = [];
  const port = createAdminSurfaceConnections({ host, pluginId: 'plugin', workspaceId: 'workspace', principalId: 'admin', onSignInIssued: input => { issued.push(input); } });
  const begun = await port.begin({ connectionId: 'account', action: 'switch' }, { scopeSetIds: ['read'], startParams: { pick_mode: 'one' } });
  assert.deepEqual(begun, { authorizationUrl: 'https://issuer.example/authorize', attemptId: 'attempt-9', expiresAt: '2030-01-01T00:10:00.000Z' });
  assert.deepEqual(effects, [{ input: { connection, actorId: 'admin', intent: 'switch-account', scopeSetIds: ['read'] }, options: { startParams: { pick_mode: 'one' } } }]);
  assert.deepEqual(issued, [{ ...begun, pluginId: 'plugin', connectionId: 'account' }]);
  assert.deepEqual(await port.takeCallbackFields({ connectionId: 'account', attemptId: 'attempt-9' }), { picked_ids: 'T9' });
  assert.equal(await port.takeCallbackFields({ connectionId: 'account', attemptId: 'attempt-9' }), null);
});

for (const [expiresAt, pendingSwitchAccountLabel] of [['1970-01-01T00:00:00.001Z', 'Next account'], ['1970-01-01T00:00:00.000Z', null]] as const) {
  test(`staged account label is ${pendingSwitchAccountLabel === null ? 'hidden exactly at expiry' : 'visible one millisecond before expiry'}`, async () => {
    const { host } = harness();
    let reads = 0;
    host.readRecord = async input => {
      reads += 1;
      assert.deepEqual(input, { key: 'opaque-key' });
      return { status: 'connected', account: { accountId: 'account', displayName: 'Host account display' }, grantedScopes: ['read'],
        staged: { expiresAt, account: { accountId: 'next-account', displayName: 'Next account' } } };
    };
    const port = createAdminSurfaceConnections({ host, pluginId: 'plugin', workspaceId: 'workspace', principalId: 'admin' });
    assert.deepEqual(await port.status({ connectionId: 'account' }), { connectionId: 'account', status: 'connected', accountLabel: 'Host account display', grantedScopeSetIds: ['read'], pendingSwitchAccountLabel, lastSignInAttempt: null });
    assert.equal(reads, 1);
  });
}
