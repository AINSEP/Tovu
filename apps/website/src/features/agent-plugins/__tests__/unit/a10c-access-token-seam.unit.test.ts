/**
 * A10c seam: the portable `agent_plugin_set_access_token` body driven by a second host's ports only
 * (own card lifecycle id/namespace, permission, copy, token rule R1, saved-token switch). Proves the
 * token save / cancel / invalid paths through the ports, that the host validator (not Tovu's) is used
 * and that Tovu's error identity and bytes are unchanged behind the T shim.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { ToolInputError, type ToolExecutionContext } from '@jini-ai/core';
import type { SurfaceCardSecretSpec, SurfaceCardSecretOptions, SurfaceCardSecretDeps, SurfaceCardsPort } from '@jini-ai/core/contracts/cards';
import {
  saveAgentPluginToken, type AgentPluginAccessTokenToolDeps, type SetAccessTokenResult, type TokenAuthTarget,
} from '@jini-ai/agent-plugins/connect';
import { probeToken, tovuAgentPluginAccessTokenHost, tovuTokenValidator } from '../../access-token-tool.js';
import { CredentialInputError } from '@jini-ai/platform/secrets/credential-token';
import { listTokenSignInPlugins, checkAgentPluginAccessToken } from '@jini-ai/agent-plugins/connect';
import { InMemoryExternalMcpServerRepo } from '../../../external-mcp/external-mcp-store.memory.js';
import { InMemoryKeyring } from '#src/features/webhooks/keyring.env';
import { AesGcmSecretSealer } from '@jini-ai/platform/secrets';
import { mcpTestPort } from '../fixtures/connection-service-ports.js';
import { withAgentPluginMcpPorts } from '../../mcp-host-bindings.js';
import { mcpServerTrustClassifier } from '../../lifecycle.js';
import { tovuFederationMessages } from '../../federate-mcp.js';
import { askThenReport, createSurfaceExchangeStore } from '@jini-ai/daemon/surface-exchanges';
import { createTimeoutScheduler } from '@jini-ai/daemon/scheduler';
import { createSystemClock, createRandomUuidGenerator } from '@jini-ai/platform/system';

function tokenSurfaces(_required: Record<string, never>, _optional: Record<string, never> = {}) {
  // The captured card never opens an exchange; a real store avoids unused fake open callbacks.
  return { surfaceExchanges: createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}),
    clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: 'mcp-ui' }) };
}

class AcmeTokenError extends Error { constructor(readonly acmeRule: string) { super('acme bad token'); } }
type Prep = { target: TokenAuthTarget; principalId: string; locale: string };

const TARGET: TokenAuthTarget = {
  pluginId: 'acme-crm', displayName: 'Acme Crm', connectionId: 'plugin-acme-crm',
  config: { type: 'streamable-http', url: 'https://mcp.acme.test/mcp', tokenAuth: { helpUrl: 'https://acme.test/tokens', probeUrl: 'https://acme.test/me' } },
};
const ROW = { serverId: 'plugin-acme-crm', label: null, enabled: true, url: 'https://mcp.acme.test/mcp', allowedToolNames: '["a"]', writeAllowedToolNames: null };

function acmeFixture({ probe = 'ok' as 'ok' | 'refused' | 'unavailable' } = {}) {
  const log: string[] = [];
  const saved: Record<string, unknown>[] = [];
  let captured: { spec: SurfaceCardSecretSpec<Prep, SetAccessTokenResult, SetAccessTokenResult>; options?: SurfaceCardSecretOptions; deps?: SurfaceCardSecretDeps } | undefined;
  const cards: Pick<SurfaceCardsPort, 'defineSecretCardTool'> = {
    defineSecretCardTool: ((spec: SurfaceCardSecretSpec<Prep, SetAccessTokenResult, SetAccessTokenResult>, options?: SurfaceCardSecretOptions) => {
      captured = { spec, options };
      return { toolId: spec.toolId, secretFieldNames: () => ['token'], handler: (deps: SurfaceCardSecretDeps) => { captured!.deps = deps; return async () => ({ saved: false, reason: 'cancelled' }); } };
    }) as unknown as SurfaceCardsPort['defineSecretCardTool'],
  };
  const deps = {
    workspaceId: 'w-acme',
    authorize: async ({ permission }: { permission: string }) => { log.push(`perm:${permission}`); return { allowed: false, reason: 'test' }; },
    mcp: {
      repo: { findByServerId: async () => ROW },
      saveServer: async (input: Record<string, unknown>) => { saved.push(input); },
      classifyError: () => 'other',
    },
    resolveInstalledPlugin: async () => null,
    federation: { classifyTrust: mcpServerTrustClassifier, messages: tovuFederationMessages },
    credentials: { apply: ({ form }: { form: unknown }) => form, find: async () => undefined, probe: async () => { log.push('probe'); return probe; } },
    preferences: { locale: async () => 'en' },
    tokenValidator: {
      assertToken: ({ value, field }: { value: unknown; field: string }) => { log.push(`assert:${field}`); if (typeof value !== 'string' || !value.trim().startsWith('acme_')) throw new AcmeTokenError(typeof value === 'string' ? 'acme-shape' : 'acme-type'); },
      inputErrorRule: ({ error }: { error: unknown }) => (error instanceof AcmeTokenError && error.acmeRule !== 'acme-type' ? error.acmeRule : null),
    },
    switchOnSavedToken: async ({ target }: { target: TokenAuthTarget }) => { log.push(`switch:${target.pluginId}`); return { state: 'on' as const }; },
    messages: {
      connectionNotSetUp: () => 'acme not set up', connectionRepointed: () => 'acme repointed', notInstalled: () => 'acme not installed',
      noTokenSignIn: () => 'acme none', multipleTokenSignIns: () => 'acme many', serverNotSetUp: () => 'acme server',
      onlyPluginId: () => 'acme only pluginId', pluginIdRequired: () => 'acme pluginId required',
      credentialText: ({ id }: { id: string }) => `acme text ${id}`, translateCredentialMessage: ({ message }: { message: string }) => `acme tr ${message}`,
      savedTokenSwitch: ({ outcome, target }: { outcome: { state: string }; target: TokenAuthTarget }) => `acme ${target.displayName} ${outcome.state}`,
    },
    host: {
      toolId: 'acme_secret_save', permission: 'acme.tokens', entityType: 'acme-plugin',
      cardIdentity: { uriNamespace: 'acme', appNames: { connect: 'acme-connect', tokenForm: 'acme-token', tokenOutcome: 'acme-token-outcome' } },
      cards, askThenReport, formMessages: { description: ({ helpUrl }: { helpUrl: string }) => `Acme checks it. ${helpUrl}` },
    },
  } as unknown as AgentPluginAccessTokenToolDeps;
  const ctx = { principal: { id: 'p-acme' }, run: {}, input: { pluginId: 'acme-crm' }, signal: new AbortController().signal } as unknown as ToolExecutionContext;
  return { deps, ctx, log, saved, askThenReport, captured: () => captured! };
}

const prep: Prep = { target: TARGET, principalId: 'p-acme', locale: 'en' };

test('other host: card lifecycle id, namespace, apps, form copy and askThenReport are host input; save goes through its ports', async () => {
  const f = acmeFixture();
  await saveAgentPluginToken({ routeDeps: f.deps, surfaces: tokenSurfaces({}), ctx: f.ctx });
  const { spec, options, deps } = f.captured();
  assert.equal(spec.toolId, 'acme_secret_save');
  assert.equal(options?.uriHost, 'acme');
  assert.equal(deps?.askThenReport, f.askThenReport);
  const form = spec.form({ prep }) as unknown as { app: unknown; description: string };
  assert.deepEqual(form.app, { appName: 'acme-token', appVersion: '1' });
  assert.equal(form.description, 'Acme checks it. https://acme.test/tokens');
  const result = await spec.save({ values: { token: ' acme_123 ' }, prep, signal: new AbortController().signal });
  assert.deepEqual(result, { saved: true, next: 'acme Acme Crm on' });
  assert.deepEqual(f.log, ['assert:token', 'assert:token', 'probe', 'switch:acme-crm']);
  assert.equal(f.saved.length, 1);
  assert.equal(f.saved[0]!.accessToken, 'acme_123');
  assert.equal(f.saved[0]!.authMode, 'static_env');
  const outcome = spec.outcome({ prep, run: { status: 'saved', saved: result } }) as unknown as { app: unknown; message: string };
  assert.deepEqual(outcome.app, { appName: 'acme-token-outcome', appVersion: '1' });
  assert.equal(outcome.message, 'acme Acme Crm on');
});

test('other host: invalid token uses the host rule and copy; an unclassified validator error is rethrown as the same object; nothing saved', async () => {
  const f = acmeFixture();
  await saveAgentPluginToken({ routeDeps: f.deps, surfaces: tokenSurfaces({}), ctx: f.ctx });
  const { spec } = f.captured();
  const signal = new AbortController().signal;
  assert.deepEqual(await spec.save({ values: { token: 'nope' }, prep, signal }), { saved: false, reason: 'invalid', message: 'acme text acme-shape' });
  await assert.rejects(spec.save({ values: { token: 42 }, prep, signal }), (err: unknown) => err instanceof AcmeTokenError && err.acmeRule === 'acme-type');
  assert.equal(f.saved.length, 0);
  assert.equal(f.log.includes('probe'), false);
});

test('other host: cancel / blank results, refusal copy, prepare refusals use host permission and copy', async () => {
  const f = acmeFixture({ probe: 'refused' });
  await saveAgentPluginToken({ routeDeps: f.deps, surfaces: tokenSurfaces({}), ctx: f.ctx });
  const { spec } = f.captured();
  assert.deepEqual(spec.result({ prep, run: { status: 'cancelled' } }), { saved: false, reason: 'cancelled' });
  assert.deepEqual(spec.result({ prep, run: { status: 'blank' } }), { saved: false, reason: 'invalid', message: 'acme text blank' });
  assert.equal(spec.outcome({ prep, run: { status: 'cancelled' } }), undefined);
  const refused = await spec.save({ values: { token: 'acme_1' }, prep, signal: new AbortController().signal });
  assert.equal(refused.saved, false);
  assert.equal(f.saved.length, 0);
  await assert.rejects(spec.prepare({ ctx: f.ctx }), /not authorized for 'acme.tokens'/);
  const g = acmeFixture();
  await saveAgentPluginToken({ routeDeps: g.deps, surfaces: tokenSurfaces({}), ctx: { ...g.ctx, input: { pluginId: 'acme-crm', token: 'acme_x' } } as ToolExecutionContext });
  await assert.rejects(g.captured().spec.prepare({ ctx: g.ctx }), /acme only pluginId/);
  assert.deepEqual(f.log.filter((l) => l.startsWith('perm:')), ['perm:acme.tokens']);
});

test('Tovu shim: same validator error identity/rule, probe classification and host bytes', async () => {
  let thrown: unknown;
  try { tovuTokenValidator.assertToken({ value: '', field: 'token' }); } catch (err) { thrown = err; }
  assert.ok(thrown instanceof CredentialInputError);
  assert.equal(tovuTokenValidator.inputErrorRule({ error: thrown }), (thrown as CredentialInputError).rule);
  assert.equal(tovuTokenValidator.inputErrorRule({ error: new Error('x') }), null);
  assert.equal(await probeToken({ probeUrl: 'https://x.test', token: '', credentials: { probe: async () => 'ok' } }), 'invalid');
  assert.equal(tovuAgentPluginAccessTokenHost.toolId, 'credential_save');
  assert.equal(tovuAgentPluginAccessTokenHost.cardIdentity.uriNamespace, 'tovu');
  assert.equal(tovuAgentPluginAccessTokenHost.permission, 'admin.integrations.manage');
  assert.equal(tovuAgentPluginAccessTokenHost.entityType, 'agent-plugin');
});

test('token sign-in: object API uses the host token rule and installed reads', async () => {
  const seen: string[] = [];
  const servers = { a: { type: 'streamable-http' as const, url: 'https://mcp.acme.test/mcp', tokenAuth: { helpUrl: 'https://acme.test/t', probeUrl: 'https://acme.test/me' } } };
  const listed = await listTokenSignInPlugins({ workspaceId: 'w', listPlugins: async (id) => { seen.push(`list:${id}`); return [{ pluginId: 'acme-crm', servers }, { pluginId: 'none', servers: {} }]; } });
  assert.deepEqual(listed, [{ pluginId: 'acme-crm', displayName: 'Acme Crm', helpUrl: 'https://acme.test/t' }]);
  const deps = {
    workspaceId: 'w', credentials: { probe: async () => { seen.push('probe'); return 'ok' as const; } }, resolveInstalledPlugin: async () => ({ servers }),
    tokenValidator: { assertToken: ({ value }: { value: unknown }) => { seen.push(`assert:${String(value)}`); if (value !== 'acme_ok') throw new AcmeTokenError('x'); } },
  };
  assert.equal(await checkAgentPluginAccessToken({ deps, input: { pluginId: 'acme-crm', token: 'longenoughbutnotacme' } }), 'invalid');
  assert.equal(await checkAgentPluginAccessToken({ deps, input: { pluginId: 'acme-crm', token: 'acme_ok' } }), 'ok');
  assert.deepEqual(seen, ['list:w', 'assert:longenoughbutnotacme', 'assert:acme_ok', 'probe']);
});

test('other host: an unavailable probe returns a failure card and never saves or switches on', async () => {
  const f = acmeFixture({ probe: 'unavailable' });
  await saveAgentPluginToken({ routeDeps: f.deps, surfaces: tokenSurfaces({}), ctx: f.ctx });
  const { spec } = f.captured();
  const result = await spec.save({ values: { token: 'acme_123' }, prep, signal: new AbortController().signal });
  assert.deepEqual(result, { saved: false, reason: 'unavailable', message: 'Acme Crm is unavailable right now. Try again shortly.' });
  const outcome = spec.outcome({ prep, run: { status: 'saved', saved: result } });
  assert.equal(outcome?.state, 'failure');
  assert.equal(outcome?.title, 'Token not saved');
  assert.equal(outcome?.message, 'Acme Crm is unavailable right now. Try again shortly.');
  assert.deepEqual(f.saved, []);
  assert.deepEqual(f.log, ['assert:token', 'assert:token', 'probe']);
});

test('other host: unexpected storage errors use safe fixed copy and failed runs preserve the safe message', async () => {
  const f = acmeFixture();
  await saveAgentPluginToken({ routeDeps: f.deps, surfaces: tokenSurfaces({}), ctx: f.ctx });
  const { spec, options } = f.captured();
  assert.ok(options?.safeError);
  assert.equal(options.safeError(new Error('sealer failed with acme_SECRET')), 'The access token could not be saved. Nothing was changed.');
  assert.deepEqual(spec.result({ prep, run: { status: 'failed', safeMessage: 'Storage is locked.' } }), {
    saved: false, reason: 'error', message: 'Storage is locked.',
  });
  assert.equal(spec.outcome({ prep, run: { status: 'failed', safeMessage: 'Storage is locked.' } })?.message, 'Storage is locked.');
});

test('other host: a missing, blank or non-string plugin id uses host copy before authorization', async () => {
  for (const input of [{}, { pluginId: '' }, { pluginId: ' ' }, { pluginId: 42 }]) {
    const f = acmeFixture();
    const ctx = { ...f.ctx, input };
    await saveAgentPluginToken({ routeDeps: f.deps, surfaces: tokenSurfaces({}), ctx });
    await assert.rejects(f.captured().spec.prepare({ ctx }), { constructor: ToolInputError, message: 'acme pluginId required' });
    assert.deepEqual(f.log, []);
    assert.deepEqual(f.saved, []);
  }
});

test('other host: an authorized request for a missing installation uses host copy without saving', async () => {
  const f = acmeFixture();
  const routeDeps = { ...f.deps, authorize: async () => ({ allowed: true, reason: 'matched' }) };
  await saveAgentPluginToken({ routeDeps, surfaces: tokenSurfaces({}), ctx: f.ctx });
  await assert.rejects(f.captured().spec.prepare({ ctx: f.ctx }), { constructor: ToolInputError, message: 'acme not installed' });
  assert.deepEqual(f.saved, []);
  assert.deepEqual(f.log, []);
});

test('other host: absent, ambiguous and unusable token declarations fail before probing or saving', async () => {
  const cases: { servers: Record<string, TokenAuthTarget['config']>; message: string }[] = [
    { servers: {}, message: 'acme none' },
    { servers: { first: TARGET.config, second: TARGET.config }, message: 'acme many' },
    { servers: { '!!!': TARGET.config }, message: 'acme server' },
  ];
  for (const { servers, message } of cases) {
    const f = acmeFixture();
    const routeDeps = { ...f.deps, authorize: async () => ({ allowed: true, reason: 'matched' }),
      resolveInstalledPlugin: async () => ({ servers }),
    };
    await saveAgentPluginToken({ routeDeps, surfaces: tokenSurfaces({}), ctx: f.ctx });
    await assert.rejects(f.captured().spec.prepare({ ctx: f.ctx }), { constructor: ToolInputError, message });
    assert.deepEqual(f.log, []);
    assert.deepEqual(f.saved, []);
  }
});

test('other host: deleting or repointing the row while the form is open refuses the save', async () => {
  for (const repointed of [false, true]) {
    const f = acmeFixture();
    const row = await f.deps.mcp.repo.findByServerId({ workspaceId: 'w-acme', serverId: TARGET.connectionId });
    assert.ok(row);
    const routeDeps = { ...f.deps, mcp: { ...f.deps.mcp, repo: { ...f.deps.mcp.repo,
      findByServerId: async () => repointed ? { ...row, url: 'https://other.example.test/mcp' } : null,
    } } };
    await saveAgentPluginToken({ routeDeps, surfaces: tokenSurfaces({}), ctx: f.ctx });
    await assert.rejects(f.captured().spec.save({ values: { token: 'acme_123' }, prep, signal: new AbortController().signal }), {
      constructor: ToolInputError, message: repointed ? 'acme repointed' : 'acme not set up',
    });
    assert.deepEqual(f.saved, []);
    assert.deepEqual(f.log, ['assert:token', 'assert:token', 'probe']);
  }
});

test('other host: saving carries the canonical token, principal and current row grants to the store exactly', async () => {
  const f = acmeFixture();
  await saveAgentPluginToken({ routeDeps: f.deps, surfaces: tokenSurfaces({}), ctx: f.ctx });
  const result = await f.captured().spec.save({ values: { token: ' acme_123 ' }, prep, signal: new AbortController().signal });
  assert.deepEqual(result, { saved: true, next: 'acme Acme Crm on' });
  assert.deepEqual(f.saved, [{
    workspaceId: 'w-acme', serverId: 'plugin-acme-crm', transport: 'streamable_http', authMode: 'static_env',
    enabled: true, command: '', url: 'https://mcp.acme.test/mcp', args: '', allowedToolNames: 'a',
    writeAllowedToolNames: '', accessToken: 'acme_123', principalId: 'p-acme',
  }]);
});

test('other host: successful preparation provisions the declared connection and saving seals its token in the same store', async () => {
  const f = acmeFixture();
  const repo = new InMemoryExternalMcpServerRepo();
  const keyring = new InMemoryKeyring();
  const mcp = withAgentPluginMcpPorts(mcpTestPort({ repo, keyring, sealer: new AesGcmSecretSealer({ keyring }), clock: { nowMs: () => 0 } }));
  const routeDeps = { ...f.deps, mcp, authorize: async () => ({ allowed: true, reason: 'matched' }),
    resolveInstalledPlugin: async () => ({ servers: { 'plugin-acme-crm': TARGET.config } }),
    federation: { classifyTrust: mcpServerTrustClassifier, messages: tovuFederationMessages },
  };
  assert.equal(await repo.findByServerId({ workspaceId: 'w-acme', serverId: TARGET.connectionId }), null);
  await saveAgentPluginToken({ routeDeps, surfaces: tokenSurfaces({}), ctx: f.ctx });
  const { spec } = f.captured();
  const prepared = await spec.prepare({ ctx: f.ctx });
  assert.deepEqual(prepared.target, TARGET);
  assert.equal(prepared.principalId, 'p-acme');
  assert.equal(prepared.locale, 'en');
  const provisioned = await repo.findByServerId({ workspaceId: 'w-acme', serverId: TARGET.connectionId });
  assert.ok(provisioned);
  assert.equal(provisioned.provisionedByPluginId, 'acme-crm');
  assert.equal(mcp.projections.hasStaticAccessToken(provisioned), false);
  assert.deepEqual(await spec.save({ values: { token: ' acme_123 ' }, prep: prepared, signal: new AbortController().signal }), {
    saved: true, next: 'acme Acme Crm on',
  });
  const saved = await repo.findByServerId({ workspaceId: 'w-acme', serverId: TARGET.connectionId });
  assert.ok(saved);
  assert.equal(saved.authMode, 'static_env');
  assert.equal(saved.url, 'https://mcp.acme.test/mcp');
  assert.equal(mcp.projections.hasStaticAccessToken(saved), true);
  assert.doesNotMatch(JSON.stringify(saved), /acme_123/, 'the saved record must contain only the sealed credential');
});

test('other host: a rule rejecting the canonical token fails closed before probing or saving', async () => {
  const f = acmeFixture();
  const validated: unknown[] = [];
  const routeDeps = { ...f.deps, tokenValidator: { ...f.deps.tokenValidator,
    assertToken: ({ value }: { value: unknown }) => {
      validated.push(value);
      // This host accepts the submitted representation but rejects the canonical wire token.
      if (value !== ' acme_123 ') throw new AcmeTokenError('canonical-shape');
    },
  } };
  await saveAgentPluginToken({ routeDeps, surfaces: tokenSurfaces({}), ctx: f.ctx });
  assert.deepEqual(await f.captured().spec.save({ values: { token: ' acme_123 ' }, prep, signal: new AbortController().signal }), {
    saved: false, reason: 'invalid', message: 'acme tr The server rejected this token.',
  });
  assert.deepEqual(validated, [' acme_123 ', 'acme_123']);
  assert.deepEqual(f.log, [], 'invalid canonical input must not reach the probe or saved-token switch');
  assert.deepEqual(f.saved, []);
});
