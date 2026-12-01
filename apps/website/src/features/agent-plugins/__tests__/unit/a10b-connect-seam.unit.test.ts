
/**
 * A10b seam: the portable `agent_plugin_connect` body driven by a second host's ports only (alternate
 * tool id, permissions, approval owner, copy and card waiter). Proves R4: approve -> provision -> sign in
 * -> revalidate, no provisioning/grant/sign-in before consent, one sign-in start, and the permission
 * re-check inside the approval's `run`. Real in-memory external-MCP store, no on-disk install.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { ToolInputError, type ToolExecutionContext, type ToolHandler } from '@jini-ai/core';
import { InMemoryExternalMcpServerRepo } from '../../../external-mcp/external-mcp-store.memory.js';
import { InMemoryKeyring } from '#src/features/webhooks/keyring.env';
import { AesGcmSecretSealer } from '@jini-ai/platform/secrets';
import { mcpTestPort } from '../fixtures/connection-service-ports.js';
import { withAgentPluginMcpPorts } from '../../mcp-host-bindings.js';
import { mcpServerTrustClassifier } from '../../lifecycle.js';
import { tovuEnableAccessMessages } from '../../enable-access.js';
import { runAgentPluginConnect, type AgentPluginConnectDeps, type AgentPluginConnectHost, type AgentPluginConnectMessages } from '@jini-ai/agent-plugins/connect';
import { tovuAgentPluginConnectHost, agentPluginConnectAgentToolCatalog } from "#src/features/agent-plugins/connect-bindings";
import type { McpServerConfig } from '@jini-ai/agent-plugins/lifecycle';

const WORKSPACE_ID = '77777777-7777-4777-8777-777777777777';
const CLOCK = { nowMs: () => Date.parse('2026-09-27T00:00:00.000Z') };
const OAUTH_SERVER: McpServerConfig = { type: 'streamable-http', url: 'https://mcp.example.com/mcp', authMode: 'oauth' };

/** A second host's opaque surfaces: the portable body only passes them through to host ports. */
interface AcmeSurfaces { readonly acme: true }

const acmeMessages: AgentPluginConnectMessages = {
  signInRefused: ({ detail }) => `acme refused: ${detail}`, unsupportedSignIn: ({ kind }) => `acme unsupported ${kind}`,
  connectionNotSetUp: ({ serverKey }) => `acme not set up ${serverKey}`, multipleTokenServers: () => 'acme many tokens',
  noTokenCardAdapter: () => 'acme no adapter', pluginOff: ({ pluginId }) => `acme off ${pluginId}`, notInstalled: () => 'acme not installed',
  noOAuthService: () => 'acme no oauth', multipleOAuthServers: () => 'acme many oauth', noConnection: () => 'acme none',
  multipleApiConnections: () => 'acme many api', missingEmitter: () => 'acme no emitter',
};

function fixture({ decide }: { decide: 'approve' | 'expire' }) {
  const log: string[] = [];
  const permissions: string[] = [];
  const repo = new InMemoryExternalMcpServerRepo();
  const store = { repo, keyring: new InMemoryKeyring(), sealer: new AesGcmSecretSealer({ keyring: new InMemoryKeyring() }), clock: CLOCK };
  const port = mcpTestPort(store);
  const mcp = withAgentPluginMcpPorts({
    ...port,
    saveServer: async (input: Parameters<typeof port.saveServer>[0]) => { log.push('provision'); return port.saveServer(input); },
    applyAccess: async (input: Parameters<typeof port.applyAccess>[0]) => { log.push('grant'); return port.applyAccess(input); },
  });
  const described: { toolId: string; errorCode: string }[] = [];
  const host: AgentPluginConnectHost<AcmeSurfaces> = {
    toolId: 'acme_connect', permissions: { connect: 'acme.connect', apiConnectionWrite: 'acme.write' }, entityType: 'acme-plugin', approvalErrorCode: 'ACME',
    approvals: {
      accessApprovalHandler: (required, optional): ToolHandler => async (ctx, options = {}) => {
        assert.deepEqual(required.surfaces, { acme: true });
        const prepared = await required.prepare({ ctx }, options);
        log.push('approval:prepare');
        described.push(required.describe({ ctx, prepared }));
        optional.ask({ prepared });
        if (decide === 'expire') { log.push('approval:expired'); return optional.declined({ reason: 'expired', prepared }); }
        log.push('approval:run');
        return required.run({ ctx, prepared }, options);
      },
      notConfirmedResult: ({ reason }) => ({ cancelled: false, note: `acme not confirmed: ${reason}` }),
    },
    messages: acmeMessages,
    publicUrl: { redirectUri: ({ serverId }) => `https://acme.test/cb/${serverId}` },
    federation: { classifyTrust: mcpServerTrustClassifier, messages: tovuEnableAccessMessages },
    actors: { connectDeclined: 'acme:declined' },
    waitAtSignInCard: async (required) => {
      log.push('sign-in-card');
      assert.equal(required.pluginDisplayName, 'Widget Store');
      return required.connect({ signal: new AbortController().signal, showSignIn: async ({ signInUrl }) => {
        log.push(`show:${signInUrl}`);
        const row = await repo.findByServerId({ workspaceId: WORKSPACE_ID, serverId: 'widget' });
        await repo.upsert({ ...row!, oauthStatus: 'connected' });
      } });
    },
    chooseDestination: async () => null,
  };
  const deps: AgentPluginConnectDeps<AcmeSurfaces, never> = {
    workspaceId: WORKSPACE_ID, mcp, host,
    authorize: async ({ permission }: { permission: string }) => { permissions.push(permission); return { allowed: true, reason: 'test' }; },
    credentials: { loadSafe: async () => [] },
    isPluginEnabled: async () => { log.push('activation'); return true; },
    resolveInstalledPlugin: async () => ({ servers: { widget: OAUTH_SERVER } }),
    externalMcpOAuth: {
      beginConnect: async ({ serverId, redirectUri }) => { log.push(`begin:${redirectUri}`); return { kind: 'redirect_required', authorizationUrl: `https://idp.test/${serverId}`, expiresAt: '2026-09-27T00:10:00.000Z' }; },
      isSignInRefusal: () => false,
    },
    pollIntervalMs: 1, waitTimeoutMs: 200,
  };
  const ctx = { executionId: 'e', principal: { id: 'p1' }, run: { id: 'r' }, input: { pluginId: 'widget-store' }, signal: new AbortController().signal } as unknown as ToolExecutionContext;
  return { log, permissions, described, deps, ctx, repo };
}

test('R4 other host: approve -> provision -> sign in -> revalidate, one sign-in start, host ids on every approval', async () => {
  const f = fixture({ decide: 'approve' });
  const result = await runAgentPluginConnect({ routeDeps: f.deps, surfaces: { acme: true }, ctx: f.ctx, pluginId: 'widget-store' }, { emitSurface: async () => {} });
  assert.equal(result.status, 'connected');
  const flow = f.log.filter(entry => !entry.startsWith('grant'));
  assert.deepEqual(flow, [
    'activation', 'approval:prepare', 'approval:run', 'activation', 'provision',
    'begin:https://acme.test/cb/widget', 'sign-in-card', 'show:/widget',
    'approval:prepare', 'approval:run', 'activation',
  ]);
  assert.equal(f.log.filter(entry => entry.startsWith('begin:')).length, 1);
  assert.ok(f.described.length === 2 && f.described.every(d => d.toolId === 'acme_connect' && d.errorCode === 'ACME'));
  // The permission is checked up front AND re-checked inside each approval's run, with the host's name.
  assert.deepEqual(f.permissions, ['acme.connect', 'acme.connect', 'acme.connect']);
});

test('R4: no provisioning, grant or sign-in start before consent; host not-confirmed bytes returned', async () => {
  const f = fixture({ decide: 'expire' });
  const result = await runAgentPluginConnect({ routeDeps: f.deps, surfaces: { acme: true }, ctx: f.ctx, pluginId: 'widget-store' }, { emitSurface: async () => {} });
  assert.deepEqual(result, { status: 'not-connected', cancelled: false, note: 'acme not confirmed: expired' });
  assert.deepEqual(f.log, ['activation', 'approval:prepare', 'approval:expired']);
  assert.equal(await f.repo.findByServerId({ workspaceId: WORKSPACE_ID, serverId: 'widget' }), null);
});

test('host copy and ids: other host refusals use its messages; Tovu bytes stay in the T shim', async () => {
  const f = fixture({ decide: 'approve' });
  const off = { ...f.deps, isPluginEnabled: async () => false };
  await assert.rejects(runAgentPluginConnect({ routeDeps: off, surfaces: { acme: true }, ctx: f.ctx, pluginId: 'widget-store' }), { message: 'acme off widget-store' });
  assert.equal(tovuAgentPluginConnectHost.toolId, 'agent_plugin_connect');
  assert.deepEqual(tovuAgentPluginConnectHost.permissions, { connect: 'admin.integrations.manage', apiConnectionWrite: 'system.write' });
  assert.equal(tovuAgentPluginConnectHost.messages.connectionNotSetUp({ pluginId: 'p', serverKey: 's' }), "agent_plugin_connect: 'p''s 's' connection could not be set up in this Tovu version.");
  assert.equal(agentPluginConnectAgentToolCatalog[0]?.name, 'agent_plugin_connect');
  assert.match(agentPluginConnectAgentToolCatalog[0]!.description, /Never ask the person to restart Tovu\./);
});

test('other host: missing installation and declarations use host refusals without provisioning', async () => {
  for (const plugin of [null, { servers: {} }]) {
    const f = fixture({ decide: 'approve' });
    const routeDeps = { ...f.deps, resolveInstalledPlugin: async () => plugin };
    await assert.rejects(runAgentPluginConnect({ routeDeps, surfaces: { acme: true }, ctx: f.ctx, pluginId: 'widget-store' }), {
      constructor: ToolInputError, message: plugin === null ? 'acme not installed' : 'acme none',
    });
    assert.deepEqual(f.log, ['activation']);
    assert.deepEqual(await f.repo.listByWorkspaceId(WORKSPACE_ID), []);
  }
});

test('other host: OAuth declarations require the host OAuth service before provisioning', async () => {
  const f = fixture({ decide: 'approve' });
  const { externalMcpOAuth: _oauth, ...routeDeps } = f.deps;
  await assert.rejects(runAgentPluginConnect({ routeDeps, surfaces: { acme: true }, ctx: f.ctx, pluginId: 'widget-store' }), {
    constructor: Error, message: 'acme no oauth',
  });
  assert.deepEqual(f.log, ['activation']);
  assert.deepEqual(await f.repo.listByWorkspaceId(WORKSPACE_ID), []);
});

test('other host: ambiguous token servers, unusable ids and missing token adapters refuse without writes', async () => {
  const token: McpServerConfig = { type: 'streamable-http', url: 'https://mcp.example.com/mcp',
    tokenAuth: { helpUrl: 'https://example.com/tokens', probeUrl: 'https://example.com/me' } };
  const cases: { servers: Record<string, McpServerConfig>; message: string }[] = [
    { servers: { first: token, second: token }, message: 'acme many tokens' },
    { servers: { '!!!': token }, message: 'acme not set up !!!' },
    { servers: { widget: token }, message: 'acme no adapter' },
  ];
  for (const { servers, message } of cases) {
    const f = fixture({ decide: 'approve' });
    const routeDeps = { ...f.deps, resolveInstalledPlugin: async () => ({ servers }) };
    await assert.rejects(runAgentPluginConnect({ routeDeps, surfaces: { acme: true }, ctx: f.ctx, pluginId: 'widget-store' }), {
      constructor: ToolInputError, message,
    });
    assert.deepEqual(f.log, ['activation']);
    assert.deepEqual(await f.repo.listByWorkspaceId(WORKSPACE_ID), []);
  }
});

test('other host: a classified OAuth refusal uses host copy and never opens the sign-in card', async () => {
  const f = fixture({ decide: 'approve' });
  const refusal = new Error('provider declined sign-in');
  const routeDeps = { ...f.deps, externalMcpOAuth: {
    beginConnect: async () => { throw refusal; },
    isSignInRefusal: ({ error }: { error: unknown }) => error === refusal,
  } };
  await assert.rejects(runAgentPluginConnect({ routeDeps, surfaces: { acme: true }, ctx: f.ctx, pluginId: 'widget-store' }, { emitSurface: async () => {} }), {
    constructor: ToolInputError, message: 'acme refused: provider declined sign-in',
  });
  assert.equal(f.log.includes('sign-in-card'), false);
  assert.equal(f.log.filter(entry => entry === 'provision').length, 1);
});

test('other host: an unclassified OAuth failure propagates by identity before any sign-in card', async () => {
  const f = fixture({ decide: 'approve' });
  const failure = new Error('OAuth transport failed');
  const routeDeps = { ...f.deps, externalMcpOAuth: {
    ...f.deps.externalMcpOAuth!, beginConnect: async () => { throw failure; },
  } };
  await assert.rejects(runAgentPluginConnect({ routeDeps, surfaces: { acme: true }, ctx: f.ctx, pluginId: 'widget-store' }, { emitSurface: async () => {} }),
    (error: unknown) => error === failure);
  assert.equal(f.log.includes('sign-in-card'), false);
});

test('other host: missing emitter refuses before OAuth starts and uses host copy', async () => {
  const f = fixture({ decide: 'approve' });
  await assert.rejects(runAgentPluginConnect({ routeDeps: f.deps, surfaces: { acme: true }, ctx: f.ctx, pluginId: 'widget-store' }), {
    constructor: Error, message: 'acme no emitter',
  });
  assert.equal(f.log.some(entry => entry.startsWith('begin:')), false);
  assert.equal(f.log.includes('sign-in-card'), false);
});

test('other host: cancelling the API destination returns cancellation without starting sign-in', async () => {
  const f = fixture({ decide: 'approve' });
  const routeDeps = { ...f.deps, resolveInstalledPlugin: async () => ({ servers: {} }),
    apiConnections: {
      listConnections: async ({ pluginId }: { pluginId: string }) => { assert.equal(pluginId, 'widget-store'); return ['acme-account']; },
      connect: async () => { assert.fail('a cancelled destination must not connect'); },
    },
  };
  assert.deepEqual(await runAgentPluginConnect({ routeDeps, surfaces: { acme: true }, ctx: f.ctx, pluginId: 'widget-store' }), {
    status: 'not-connected', reason: 'cancelled', next: 'Sign-in was cancelled. Continue without this connection.',
  });
  assert.deepEqual(f.permissions, ['acme.connect']);
  assert.deepEqual(await f.repo.listByWorkspaceId(WORKSPACE_ID), []);
});

test('other host: multiple API declarations refuse before destination choice or sign-in', async () => {
  const f = fixture({ decide: 'approve' });
  const routeDeps = { ...f.deps, resolveInstalledPlugin: async () => ({ servers: {} }),
    apiConnections: {
      listConnections: async () => ['first', 'second'],
      connect: async () => { assert.fail('ambiguous declarations must not connect'); },
    },
  };
  await assert.rejects(runAgentPluginConnect({ routeDeps, surfaces: { acme: true }, ctx: f.ctx, pluginId: 'widget-store' }), {
    constructor: ToolInputError, message: 'acme many api',
  });
  assert.deepEqual(f.permissions, ['acme.connect']);
  assert.deepEqual(f.log, ['activation']);
});

test('other host: a device-code OAuth response uses the unsupported-sign-in message without a card', async () => {
  const f = fixture({ decide: 'approve' });
  const routeDeps = { ...f.deps, externalMcpOAuth: {
    ...f.deps.externalMcpOAuth!,
    beginConnect: async () => ({ kind: 'device_code' as const, userCode: 'ABCD', verificationUri: 'https://idp.test/device',
      verificationUriComplete: null, expiresAt: '2026-09-27T00:10:00.000Z', intervalSeconds: 5 }),
  } };
  await assert.rejects(runAgentPluginConnect({ routeDeps, surfaces: { acme: true }, ctx: f.ctx, pluginId: 'widget-store' }, { emitSurface: async () => {} }), {
    constructor: Error, message: 'acme unsupported device_code',
  });
  assert.equal(f.log.includes('sign-in-card'), false);
});

test('other host: multiple pending OAuth servers use host copy before starting either sign-in', async () => {
  const f = fixture({ decide: 'approve' });
  const routeDeps = { ...f.deps, resolveInstalledPlugin: async () => ({ servers: {
    first: OAUTH_SERVER, second: OAUTH_SERVER,
  } }) };
  await assert.rejects(runAgentPluginConnect({ routeDeps, surfaces: { acme: true }, ctx: f.ctx, pluginId: 'widget-store' }, { emitSurface: async () => {} }), {
    constructor: ToolInputError, message: 'acme many oauth',
  });
  assert.equal(f.log.some(entry => entry.startsWith('begin:')), false);
  assert.equal(f.log.includes('sign-in-card'), false);
  assert.deepEqual((await f.repo.listByWorkspaceId(WORKSPACE_ID)).map(row => row.serverId).sort(), ['first', 'second']);
});

test('other host: approved sign-in defaults become the running connection grants with the confirming principal', async () => {
  const f = fixture({ decide: 'approve' });
  const servers: Record<string, McpServerConfig> = { widget: {
    type: 'streamable-http', url: 'https://mcp.example.com/mcp', authMode: 'oauth',
    defaultTools: { allow: ['inspect', 'create'], write: ['create'], read: ['inspect'] },
  } };
  const routeDeps = { ...f.deps, resolveInstalledPlugin: async () => ({ servers }) };
  assert.equal(await f.repo.findByServerId({ workspaceId: WORKSPACE_ID, serverId: 'widget' }), null);
  assert.deepEqual(await runAgentPluginConnect({ routeDeps, surfaces: { acme: true }, ctx: f.ctx, pluginId: 'widget-store' }, { emitSurface: async () => {} }), {
    status: 'connected',
  });
  const saved = await f.repo.findByServerId({ workspaceId: WORKSPACE_ID, serverId: 'widget' });
  assert.ok(saved);
  assert.equal(saved.enabled, true);
  assert.equal(saved.allowedToolNames, '["inspect","create"]');
  assert.equal(saved.writeAllowedToolNames, '["create"]');
  assert.equal(saved.writeGrantsUpdatedByPrincipalId, 'p1');
  assert.equal(f.log.filter(entry => entry === 'grant').length, 1);
});
