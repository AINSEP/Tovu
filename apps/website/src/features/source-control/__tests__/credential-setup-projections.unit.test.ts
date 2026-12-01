import { SOURCE_CONTROL_CREDENTIAL_DEPS } from "#src/features/source-control/store";
import { PROPOSE_CREDENTIAL_ABORTED, PROPOSE_CREDENTIAL_CANCELLED, PROPOSE_CREDENTIAL_CLOSED, abortGuardedSourceControlRepo } from "@jini-ai/devops/source-control/site/credential-setup";
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import type { ToolExecutionContext } from '@jini-ai/core';
import type { SecretCardSpec } from '@jini-ai/ui/mcp-ui/secret-card';
import type { SourceControlToolDeps } from '../tool-registrations.js';
import type { proposeSourceControlCredential } from '@jini-ai/devops/source-control/site/credential-setup';
import type { SourceControlProviderDescriptor } from '../provider-registry.js';
import type { createSourceControlCredential } from '../store.js';
import { InMemorySourceControlCredentialSetRepo } from '../repo.memory.js';
import { InMemoryKeyring } from '../../webhooks/keyring.env.js';
import { AesGcmSecretSealer } from '@jini-ai/platform/secrets';
import { githubFromSource } from './fixtures/github-from-source.js';
import { credentialText, formatCredentialHint } from '@tovu/contracts/credential-copy';

type Prep = { descriptor: SourceControlProviderDescriptor | undefined; provider: string; label: string; locale: string };
type Saved = Awaited<ReturnType<typeof createSourceControlCredential>>;
type Result = Awaited<ReturnType<typeof proposeSourceControlCredential>>;
let captured: SecretCardSpec<Prep, Saved, Result>;
mock.module('@jini-ai/ui/mcp-ui/secret-card', { namedExports: {
  defineSecretCardTool: (spec: SecretCardSpec<Prep, Saved, Result>) => {
    captured = spec;
    return { handler: () => async () => ({ saved: false }) };
  },
} });
const setup = await import('../tool-registrations.js');

async function capture({ input = { provider: 'github' }, onAuthorize = () => {} }: { input?: unknown; onAuthorize?: () => void }, _options = {}) {
  const keyring = new InMemoryKeyring();
  const deps: SourceControlToolDeps = {
    workspaceId: 'ws', authorize: async () => { onAuthorize(); return { allowed: true, reason: 'matched' }; },
    sourceControlCredentialSetRepo: new InMemorySourceControlCredentialSetRepo(),
    siteAssistantSecretKeyring: keyring, siteAssistantSecretSealer: new AesGcmSecretSealer({ keyring }),
    clock: { nowMs: () => 0 }, idGen: { newId: () => 'credential' },
    loadSourceControlProviders: githubFromSource,
    sourceControlExportRootDir: '/unused', exportSiteBound: async () => assert.fail('credential projection must not export'),
    staticSiteContext: async () => assert.fail('credential projection must not read export context'),
    staticSitePackager: { entryFile: 'index.html', packageSite: () => assert.fail('credential projection must not package') },
  };
  const ctx: ToolExecutionContext = { executionId: 'exec', principal: { id: 'person' },
    run: { id: 'run' }, input, signal: new AbortController().signal };
  // The captured card spec is the seam; no exchange or persistence is exercised here.
  await setup.buildSourceControlCredentialHandler({ deps, surfaces: { surfaceExchanges: { open: () => assert.fail('unused'), deliver: () => assert.fail('unused'), findTypedAnswerTarget: () => undefined, size: () => 0 } } })(ctx);
  return captured;
}

test('L146 result and outcome preserve every unsuccessful run and descriptor-dependent abandonment', async () => {
  const spec = await capture({});
  const descriptor = (await githubFromSource({ workspaceId: 'ws' })).get({ providerId: 'github' })!.descriptor;
  for (const declared of [undefined, descriptor]) {
    const prep: Prep = { descriptor: declared, provider: 'github', label: 'Original', locale: 'en' };
    const cases = [
      { run: { status: 'cancelled' } as const, message: PROPOSE_CREDENTIAL_CANCELLED },
      { run: { status: 'expired' } as const, message: PROPOSE_CREDENTIAL_CLOSED },
      { run: { status: 'abandoned' } as const, message: declared ? PROPOSE_CREDENTIAL_CLOSED : PROPOSE_CREDENTIAL_ABORTED },
      { run: { status: 'blank' } as const, message: credentialText({ id: 'blank', locale: 'en' }) },
      { run: { status: 'failed', safeMessage: 'Fixed safe failure' } as const, message: 'Fixed safe failure' },
    ];
    for (const { run, message } of cases) {
      assert.deepEqual(spec.result({ prep, run }), { saved: false, credentialId: null, provider: 'github', label: 'Original', cancelled: run.status === 'cancelled', message });
      assert.deepEqual(spec.outcome({ prep, run }), run.status === 'blank' || run.status === 'failed'
        ? { title: 'Credential not saved', state: 'failure', message } : undefined);
    }
  }
});

test('L146 saved projections preserve absent hints and connection fallback without exposing extra data', async () => {
  const spec = await capture({});
  const prep: Prep = { descriptor: undefined, provider: 'github', label: 'Original', locale: 'en' };
  for (const tokenHint of [undefined, null, { length: 12, last4: 'tail' }]) {
    for (const connection of [undefined, 'connected', 'saved'] as const) {
      const saved: Saved = { id: 'credential', providerId: 'github', label: 'Human label', tokenHint,
        configured: true, isDefault: true, accountLabel: null,
        createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z',
        ...(connection === undefined ? {} : { connection }) };
      const run = { status: 'saved', saved } as const;
      const hint = formatCredentialHint({ hint: tokenHint, locale: prep.locale });
      const message = `${hint ? `${hint}. ` : ''}${credentialText({ id: connection ?? 'saved', locale: prep.locale })}`;
      assert.deepEqual(spec.result({ prep, run }), { saved: true, credentialId: saved.id, provider: 'github',
        label: saved.label, tokenHint, connection: connection ?? 'saved', message });
      assert.deepEqual(spec.outcome({ prep, run }), { title: 'Credential saved', state: 'success', message });
    }
  }
});

test('L146 public input rejects extra keys, missing provider and long labels before authorization', async () => {
  const secretLabel = ['gh', 'p', '_'].join('') + 'a'.repeat(36);
  for (const input of [null, [], {}, { provider: 3 }, { provider: '' }, { provider: 'github', label: secretLabel }, { provider: 'github', token: 'human-only' },
    { provider: 'github', label: 3 }, { provider: 'github', label: 'a'.repeat(201) }]) {
    let authorized = 0;
    await assert.rejects(capture({ input, onAuthorize: () => { authorized += 1; } }));
    assert.equal(authorized, 0);
  }
  await assert.rejects(capture({ input: { provider: 'github', unexpected: true } }), {
    message: 'source_control_propose_credential accepts only provider and label; enter secrets in the human form.',
  });
  await assert.rejects(capture({ input: { provider: 'github', label: 'a'.repeat(201) } }), {
    message: 'Credential label must be at most 200 characters.',
  });
});

test('L146 public label defaults and the maximum label are preserved in preparation', async () => {
  for (const [input, label] of [
    [{ provider: 'github' }, 'default'],
    [{ provider: 'github', label: 'a'.repeat(200) }, 'a'.repeat(200)],
  ] as const) {
    const spec = await capture({ input });
    const prep = await spec.prepare({ ctx: { executionId: 'exec', principal: { id: 'person' }, input,
      run: { id: 'run' }, signal: new AbortController().signal } });
    assert.equal(prep.label, label);
    assert.equal(prep.provider, 'github');
  }
});

// Stop in the chat must stop every write of a save already past its async seal, not only insert.
test('an ended run cannot update, delete or relabel a credential, and a live run still can', async () => {
  const calls: string[] = [];
  const write = (name: string) => async () => { calls.push(name); return undefined; };
  const store = { insert: write('insert'), update: write('update'), delete: write('delete'), updateAccountLabel: write('updateAccountLabel'),
    findById: write('findById'), findDefaultByProvider: write('findDefault'), listByProvider: write('listByProvider'), listByWorkspace: write('listByWorkspace') } as never as SourceControlToolDeps['sourceControlCredentialSetRepo'];
  const controller = new AbortController();
  const repo = abortGuardedSourceControlRepo({ store, signal: controller.signal, deps: SOURCE_CONTROL_CREDENTIAL_DEPS });
  const writes = [() => repo.update({} as never), () => repo.delete({} as never), () => repo.updateAccountLabel!({} as never)];
  for (const write of writes) await write();
  assert.deepEqual(calls, ['update', 'delete', 'updateAccountLabel']);
  calls.length = 0;
  controller.abort();
  for (const write of writes) assert.throws(write, { name: 'AbortError' });
  await repo.findById({} as never);
  await repo.listByWorkspace({} as never);
  assert.deepEqual(calls, ['findById', 'listByWorkspace'], 'nothing was written after the run ended; reads still work');
});
