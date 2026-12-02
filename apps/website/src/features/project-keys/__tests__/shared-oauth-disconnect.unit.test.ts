import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import type { ApiConnectionRecord } from '@jini-ai/integrations/api-connections';
import type { SharedOAuthDisconnectStorage } from '@jini-ai/integrations/api-connections/shared-oauth-disconnect';
import { inspectSharedOAuthDisconnect } from '../shared-oauth-disconnect.js';
import { fakeAttachments } from './helpers.js';

function fixture(_required = {}, _optional = {}) {
  const credentialId = 'owner-oauth';
  const record: ApiConnectionRecord = { key: credentialId, workspaceId: 'project', pluginId: 'mail', connectionId: 'account', status: 'connected', revision: 1,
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
  const f = fixture();
  f.record.workspaceId = 'other-owner';
  await assert.rejects(inspectSharedOAuthDisconnect(f.required), {
    code: 'storage-conflict', message: 'This saved connection or its site grants changed. Review the disconnect confirmation again.',
  });
});
