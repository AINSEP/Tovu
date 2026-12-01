import assert from 'node:assert/strict';
import test from 'node:test';
import { AesGcmSecretSealer } from '@jini-ai/platform/secrets';
import { InMemoryKeyring } from '@jini-ai/platform/secrets/testing';
import { InMemoryVaultRepo } from '@jini-ai/platform/secrets/credential-sets';
import { InMemoryCustomCredentialSetRepo } from '../../custom-credentials/index.js';
import { bindApiConnectionHost } from '../host-bindings.js';

test('the shared factory refuses an unconfigured host before invoking connection or service ports', () => {
  const keyring = new InMemoryKeyring({ hkdfSalt: 'unconfigured-shared-host' });
  const binding = bindApiConnectionHost({ required: {
    workspaceId: 'workspace-local', clock: { nowMs: () => 1234 },
    vaultRepo: new InMemoryVaultRepo({}), customCredentialRepo: new InMemoryCustomCredentialSetRepo(),
    keyring, sealer: new AesGcmSecretSealer({ keyring }),
    loadContributions: async () => assert.fail('factory must not load contributions'),
    oauthHttp: {
      guard: { assertSafeUrl: ({ raw }) => new URL(raw) },
      fetchFn: async () => assert.fail('factory must not perform OAuth HTTP'),
    },
    pluginHttp: { fetch: async () => assert.fail('factory must not perform plugin HTTP') },
    runtime: 'desktop', env: {}, publicOrigin: () => undefined,
  }, optional: {} });

  assert.throws(() => binding.required.createSharedConnections({
    workspaceId: 'workspace-local',
    listConnections: async () => assert.fail('unconfigured factory must not list connections'),
    requestedScopes: async () => assert.fail('unconfigured factory must not resolve scopes'),
    createService: () => assert.fail('unconfigured factory must not create a service'),
  }), { name: 'Error', message: 'Shared API connections have no host configuration' });
});
