/** Fixture bindings for Jini operations using the production host ports. */
import { createEnvPublishCredentialSource as envWithPorts, createDbPublishCredentialSource as dbWithPorts,
  type DbPublishCredentialSourceDeps as JiniDbDeps } from '@jini-ai/devops/deploy/site/static-publish/credentials';
import { describeCredential, hasDefaultForPublish, resolveDefaultForPublish, resolveForPublish } from '../../publish-credentials/store.js';

type DbPublishCredentialSourceDeps = Pick<JiniDbDeps, 'repo' | 'sealer' | 'loadDeployTargets'>;

export function createEnvPublishCredentialSource(required: Omit<Parameters<typeof envWithPorts>[0], 'env'>,
  { env = process.env }: { env?: NodeJS.ProcessEnv } = {}) {
  return envWithPorts({ ...required, env });
}

export function createDbPublishCredentialSource(deps: DbPublishCredentialSourceDeps, _optional = {}) {
  return dbWithPorts({ get repo() { return deps.repo; }, get sealer() { return deps.sealer; }, get loadDeployTargets() { return deps.loadDeployTargets; },
    describeCredential, hasDefaultForPublish, resolveForPublish, resolveDefaultForPublish });
}

