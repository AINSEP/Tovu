import assert from 'node:assert/strict';
import test from 'node:test';
import { ToolInputError } from '@jini-ai/core';
import { ExternalMcpSecretStoreUnconfiguredError, ExternalMcpValidationError, externalMcpAccessSnapshot, externalMcpAdmissionRevision, readExternalMcpToolGrants, validateExternalMcpToolNames } from '@jini-ai/mcp/federation/hosted';
import { resolveExternalMcpOAuthStatus, externalMcpRecordHasStaticAccessToken } from '@jini-ai/mcp/federation/hosted';
import { validatedAgentPluginToolGrant } from '../../enable-access.js';
import { mcpTestPort } from '../fixtures/connection-service-ports.js';
import { InMemoryExternalMcpServerRepo } from '../../../external-mcp/external-mcp-store.memory.js';
import { InMemoryKeyring } from '../../../webhooks/keyring.env.js';
import { AesGcmSecretSealer } from '@jini-ai/platform/secrets';

test('a passed tool-name validator and classifier retain canonical error identity through the compatibility entry', () => {
  const refusal = new ExternalMcpValidationError('owner validation refusal', 'allowedToolNames');
  const seen: unknown[] = [];
  const ports = {
    projections: { accessSnapshot: externalMcpAccessSnapshot, admissionRevision: externalMcpAdmissionRevision,
      readToolGrants: readExternalMcpToolGrants, validateToolNames: (_input: Parameters<typeof validateExternalMcpToolNames>[0]): string[] => { throw refusal; },
      oauthStatus: resolveExternalMcpOAuthStatus, hasStaticAccessToken: externalMcpRecordHasStaticAccessToken },
    classifyError: ({ error }: { error: unknown }) => { seen.push(error); return error === refusal ? 'validation' as const : 'other' as const; },
  };
  assert.throws(() => validatedAgentPluginToolGrant({ current: { enabled: false, allow: [], write: [] }, declared: { allow: ['read'], write: [] } }, { ports }), error => error instanceof ToolInputError && error.message === "The plugin's combined tool grant cannot be saved: owner validation refusal. Review its tool selection with external_mcp_save before enabling it.");
  assert.deepEqual(seen, [refusal]);
});

test('fixture MCP classification preserves validation and missing-secret identities and rejects lookalikes', () => {
  const keyring = new InMemoryKeyring();
  const port = mcpTestPort({ repo: new InMemoryExternalMcpServerRepo(), keyring,
    sealer: new AesGcmSecretSealer({ keyring }), clock: { nowMs: () => 0 } });
  const cases: Array<{ error: unknown; kind: 'validation' | 'unconfigured' | 'other' }> = [
    { error: new ExternalMcpValidationError('invalid server URL', 'url'), kind: 'validation' },
    { error: new ExternalMcpSecretStoreUnconfiguredError('missing site key'), kind: 'unconfigured' },
    { error: new Error('transport failed'), kind: 'other' },
    { error: { name: 'ExternalMcpValidationError', message: 'lookalike' }, kind: 'other' },
    { error: 'plain failure', kind: 'other' }, { error: null, kind: 'other' },
  ];
  for (const { error, kind } of cases) assert.equal(port.classifyError!({ error }), kind);
});
