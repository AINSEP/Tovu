/** Fixture bindings for Jini operations using the production host ports. */
import { publishHostsForCredential as hostsWithPorts } from '@jini-ai/devops/deploy/site/publish-credentials/store';
import { matchingCredentialProviderIds } from '@jini-ai/platform/secrets/credential-sets';

export function publishHostsForCredential(required: Omit<Parameters<typeof hostsWithPorts>[0], 'deps'>, _optional = {}) {
  return hostsWithPorts({ ...required, deps: { matchingCredentialProviderIds } });
}
