import { assertCredentialFreeField } from '../../../contracts/core/credential-token.js';
import { CredentialInputError, CREDENTIAL_MESSAGES, normalizeCredentialToken } from '@jini-ai/platform/secrets/credential-token';
import { ProjectKeyCreateConflictError } from '#src/contracts/core/credential-store';
import { parseTovuStoreMeta } from '#src/platform/secrets/vault-kinds';
import { matchingCredentialProviderIds, selectCredentialForProvider, normalizeCredentialWorksFor } from '@jini-ai/platform/secrets/credential-sets';
import { credentialCreateTarget, credentialScopes } from '@jini-ai/integrations/vendor-credentials/project-scope';
import { listPublishCredentials as listWithPorts, describeCredential as describeWithPorts,
  createPublishCredential as createWithPorts, updatePublishCredential as updateWithPorts,
  invalidatePublishCredentialCompatibility as invalidateWithPorts,
  type PublishCredentialReadDeps as JiniReadDeps, type PublishCredentialWriteDeps as JiniWriteDeps,
  type CreatePublishCredentialInput, type UpdatePublishCredentialInput } from '@jini-ai/devops/deploy/site/publish-credentials/store';
import { hasDefaultForPublish as hasDefaultWithPorts, resolveForPublish as resolveWithPorts,
  resolveDefaultForPublish as defaultWithPorts } from '@jini-ai/devops/deploy/site/publish-credentials/store-resolution';

export type PublishCredentialReadDeps = Pick<JiniReadDeps, 'repo' | 'sealer' | 'loadDeployTargets'>;
// Why: Jini 0.7.5 made `sealer` optional for reads (describe/list never decrypt) but kept it required
// wherever a secret is sealed or opened, so writes and resolution take it from the required side.
type RequiredSealer = Pick<JiniWriteDeps, 'sealer'>;
export type PublishCredentialWriteDeps = PublishCredentialReadDeps & RequiredSealer & Pick<JiniWriteDeps, 'keyring' | 'clock' | 'idGen' | 'allowSharedKeyReplacement'>;

export const credentialStorePorts = {
  ownerKey: 'tovu', projectWorkspaceId: 'project', storageMessage: CREDENTIAL_MESSAGES.storage,
  CredentialInputError, ProjectKeyCreateConflictError, normalizeCredentialToken, assertCredentialFreeField,
  normalizeCredentialWorksFor, matchingCredentialProviderIds, selectCredentialForProvider, credentialScopes, credentialCreateTarget,
  parseStoreMeta: parseTovuStoreMeta,
};

export function listPublishCredentials(deps: PublishCredentialReadDeps, input: Parameters<typeof listWithPorts>[1]) {
  return listWithPorts({ ...deps, ...credentialStorePorts }, input);
}
export function describeCredential(deps: PublishCredentialReadDeps, input: Parameters<typeof describeWithPorts>[1]) {
  return describeWithPorts({ ...deps, ...credentialStorePorts }, input);
}
export function createPublishCredential(deps: PublishCredentialWriteDeps, input: CreatePublishCredentialInput) {
  return createWithPorts({ ...deps, ...credentialStorePorts }, input);
}
export function updatePublishCredential(deps: PublishCredentialWriteDeps, input: UpdatePublishCredentialInput) {
  return updateWithPorts({ ...deps, ...credentialStorePorts }, input);
}
export function hasDefaultForPublish(deps: PublishCredentialReadDeps, input: Parameters<typeof hasDefaultWithPorts>[1]) {
  return hasDefaultWithPorts({ ...deps, ...credentialStorePorts }, input);
}
export function resolveForPublish(deps: PublishCredentialReadDeps & RequiredSealer, input: Parameters<typeof resolveWithPorts>[1]) {
  return resolveWithPorts({ ...deps, ...credentialStorePorts }, input);
}
export function resolveDefaultForPublish(deps: PublishCredentialReadDeps & RequiredSealer, input: Parameters<typeof defaultWithPorts>[1]) {
  return defaultWithPorts({ ...deps, ...credentialStorePorts }, input);
}
export function invalidatePublishCredentialCompatibility(required: Omit<Parameters<typeof invalidateWithPorts>[0], 'deps'>, _optional = {}) {
  return invalidateWithPorts({ ...required, deps: { matchingCredentialProviderIds } });
}
