import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { ApiConnectionError, type ApiConnectionRecord } from '@jini-ai/integrations/api-connections';
import type { SharedOAuthDisconnectStorage } from '@jini-ai/integrations/api-connections/shared-oauth-disconnect';
import type { SharedOAuthIssuingContext } from '@jini-ai/integrations/api-connections/shared-owner';
import { disconnectSharedOAuth, inspectSharedOAuthDisconnect } from '../shared-oauth-disconnect.js';
import { fakeAttachments } from './helpers.js';

function fixture({ workspaceId = 'project' }: { workspaceId?: string } = {}, _optional = {}) {
  const credentialId = 'owner-oauth';
  const record: ApiConnectionRecord = { key: credentialId, workspaceId, pluginId: 'mail', connectionId: 'account', status: 'connected', revision: 1,
    generation: 1, account: null, grantedScopes: [], staged: null, revocationFailure: null, updatedAt: '2026-01-01' };
  const storage = { readContext: async () => ({ identity: { pluginId: 'mail', connectionId: 'account' }, descriptor: { label: 'Mail' } }),
    records: { read: async () => record }, tokensFor: () => { throw new Error('Review must not read tokens'); } } as unknown as SharedOAuthDisconnectStorage;
  const required = { storage, attachments: fakeAttachments(), credentialId, clock: { nowMs: () => 0 },
    transaction: async <T>({ run }: { run: () => Promise<T> }) => run() };
  return { required, record };
}

test('Tovu binds the project owner and keeps existing confirmation digests', async () => {
  const f = fixture();
  const { report } = await inspectSharedOAuthDisconnect(f.required);
  assert.equal(report.id, f.required.credentialId);
  assert.equal(report.sourceDigest, createHash('sha256').update(JSON.stringify({ credentialId: report.id, revision: 1, sites: [] })).digest('hex'));
});

test('Tovu rejects another owner with its fixed confirmation copy', async () => {
  const f = fixture({ workspaceId: 'other-owner' });
  await assert.rejects(inspectSharedOAuthDisconnect(f.required), {
    code: 'storage-conflict', message: 'This saved connection or its site grants changed. Review the disconnect confirmation again.',
  });
});

async function disconnectFixture(_required = {}, _optional = {}) {
  const credentialId = 'owner-oauth';
  let record: ApiConnectionRecord = { key: credentialId, workspaceId: 'project', pluginId: 'mail', connectionId: 'account', status: 'connected', revision: 1,
    generation: 1, account: { accountId: 'person', displayName: 'Person' }, grantedScopes: ['read'], staged: null, revocationFailure: null, updatedAt: '2026-01-01' };
  const context: SharedOAuthIssuingContext = { credentialId, identity: { pluginId: 'mail', connectionId: 'account', tokenEndpoint: 'https://auth.example/token', clientId: 'issuing-client' },
    client: { clientId: 'issuing-client', authMethod: 'none' }, clientKind: 'public', descriptor: { pluginId: 'mail', connectionId: 'account', label: 'Mail',
      authorizationEndpoint: 'https://auth.example/authorize', tokenEndpoint: 'https://auth.example/token', authorizationParams: { public: {}, confidential: {} },
      forceConsentParams: {}, startParams: [], callbackFields: [] } };
  let inTransaction = false;
  let credentialPresent = true;
  const tokens = { accessToken: 'private-access', refreshToken: 'private-refresh', tokenType: 'Bearer' as const, scopes: ['read'], expiresAt: null };
  const attachments = fakeAttachments();
  await attachments.attach({ siteId: 'a', siteName: 'A', keyId: credentialId });
  await attachments.attach({ siteId: 'b', siteName: 'B', keyId: credentialId });
  const removeKey = attachments.removeKey;
  attachments.removeKey = async input => { assert.equal(inTransaction, true); assert.equal(record.status, 'revocation-pending'); return removeKey(input); };
  const storage = { readContext: async () => context, records: { read: async () => record,
    compareAndSet: async ({ expectedRevision, record: next }: { expectedRevision: number; record: ApiConnectionRecord }) => {
      if (record.revision !== expectedRevision) return false;
      record = next; return true;
    } }, tokensFor: () => ({ loadForRevocation: async ({ key }: { key: string }) => key === credentialId && credentialPresent ? tokens : null,
      delete: async () => { credentialPresent = false; } }) } as unknown as SharedOAuthDisconnectStorage;
  const required = { storage, attachments, credentialId, clock: { nowMs: () => 0 },
    transaction: async <T>({ run }: { run: () => Promise<T> }) => { inTransaction = true; try { return await run(); } finally { inTransaction = false; } } };
  return { required, record: () => record, credentialPresent: () => credentialPresent, inTransaction: () => inTransaction };
}

test('a revision race at the disconnect write preserves the winning owner record, tokens and all grants', async t => {
  const f = await disconnectFixture();
  const { report } = await inspectSharedOAuthDisconnect(f.required);
  const winningRecord = { ...f.record(), revision: 2, updatedAt: '2026-02-01T00:00:00.000Z' };
  // Inspection sees the confirmed snapshot; another owner write wins before compare-and-set.
  t.mock.method(f.required.storage.records, 'read', async () => {
    const snapshot = { ...f.record() };
    Object.assign(f.record(), winningRecord);
    return snapshot;
  });
  const writes = t.mock.method(f.required.storage.records, 'compareAndSet');
  let revocations = 0;

  await assert.rejects(disconnectSharedOAuth({ ...f.required, expectedRevision: report.revision, expectedDigest: report.sourceDigest },
    { revoke: async () => { revocations++; } }), (error: unknown) =>
    error instanceof ApiConnectionError && error.code === 'storage-conflict'
      && error.message === 'This saved connection or its site grants changed. Review the disconnect confirmation again.');

  assert.equal(writes.mock.callCount(), 1);
  assert.deepEqual(writes.mock.calls[0]!.arguments[0], {
    key: 'owner-oauth', expectedRevision: 1,
    record: { ...winningRecord, status: 'revocation-pending', revision: 2, generation: 2, updatedAt: '1970-01-01T00:00:00.000Z' },
  });
  assert.deepEqual(f.record(), winningRecord);
  assert.equal(f.credentialPresent(), true);
  assert.equal(revocations, 0);
  assert.equal(f.inTransaction(), false);
  assert.deepEqual(await f.required.attachments.usersOf({ keyId: 'owner-oauth' }), [
    { siteId: 'a', siteName: 'A' }, { siteId: 'b', siteName: 'B' },
  ]);
});

test('renaming a granted site invalidates the old disconnect confirmation without removing access', async () => {
  const f = await disconnectFixture();
  const before = structuredClone(f.record());
  const { report } = await inspectSharedOAuthDisconnect(f.required);
  await f.required.attachments.renameSite({ siteId: 'a', siteName: 'Renamed customer' });
  const current = await inspectSharedOAuthDisconnect(f.required);

  assert.deepEqual(report.sites, ['A', 'B']);
  assert.deepEqual([...current.report.sites].sort(), ['B', 'Renamed customer']);
  assert.notEqual(current.report.sourceDigest, report.sourceDigest);
  let revocations = 0;
  await assert.rejects(disconnectSharedOAuth({ ...f.required, expectedRevision: report.revision, expectedDigest: report.sourceDigest },
    { revoke: async () => { revocations++; } }), (error: unknown) =>
    error instanceof ApiConnectionError && error.code === 'storage-conflict'
      && error.message === 'This saved connection or its site grants changed. Review the disconnect confirmation again.');

  assert.deepEqual(f.record(), before);
  assert.equal(f.credentialPresent(), true);
  assert.equal(revocations, 0);
  assert.deepEqual(await f.required.attachments.usersOf({ keyId: 'owner-oauth' }), [
    { siteId: 'a', siteName: 'Renamed customer' }, { siteId: 'b', siteName: 'B' },
  ]);
});
