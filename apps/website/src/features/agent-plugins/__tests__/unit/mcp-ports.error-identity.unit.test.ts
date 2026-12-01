import assert from 'node:assert/strict';
import test from 'node:test';
import { ToolInputError } from '@jini-ai/core';
import { ExternalMcpValidationError, externalMcpAccessSnapshot, externalMcpAdmissionRevision, readExternalMcpToolGrants, validateExternalMcpToolNames } from '@jini-ai/mcp/federation/hosted';
import { resolveExternalMcpOAuthStatus, externalMcpRecordHasStaticAccessToken } from '@jini-ai/mcp/federation/hosted';
import { validatedAgentPluginToolGrant } from '../../enable-access.js';

test('a passed tool-name validator and classifier retain canonical error identity through the compatibility entry', () => {
  const refusal = new ExternalMcpValidationError('owner validation refusal', 'allowedToolNames');
  let thrown: unknown = refusal;
  const seen: unknown[] = [];
  const ports = {
    projections: { accessSnapshot: externalMcpAccessSnapshot, admissionRevision: externalMcpAdmissionRevision,
      readToolGrants: readExternalMcpToolGrants, validateToolNames: (_input: Parameters<typeof validateExternalMcpToolNames>[0]): string[] => { throw thrown; },
      oauthStatus: resolveExternalMcpOAuthStatus, hasStaticAccessToken: externalMcpRecordHasStaticAccessToken },
    classifyError: ({ error }: { error: unknown }) => { seen.push(error); return error === refusal ? 'validation' as const : 'other' as const; },
  };
  assert.throws(() => validatedAgentPluginToolGrant({ current: { enabled: false, allow: [], write: [] }, declared: { allow: ['read'], write: [] } }, { ports }), error => {
    assert.ok(error instanceof ToolInputError);
    assert.equal(error.message, "The plugin's combined tool grant cannot be saved: owner validation refusal. Review its tool selection with external_mcp_save before enabling it.");
    return true;
  });
  assert.deepEqual(seen, [refusal]);
  const unexpected = new Error('unexpected validator failure');
  thrown = unexpected;
  assert.throws(() => validatedAgentPluginToolGrant({ current: { enabled: false, allow: [], write: [] }, declared: { allow: ['read'], write: [] } }, { ports }), error => error === unexpected);
  assert.deepEqual(seen, [refusal, unexpected], 'unknown failures retain identity instead of becoming input refusals');
});
