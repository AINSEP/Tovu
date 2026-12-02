import { bindSourceControlCredentialStore, type BoundSourceControlCredentialWriteDeps } from "@jini-ai/devops/source-control/site/credential-bindings";
import { CREDENTIAL_MESSAGES, CredentialInputError, normalizeCredentialToken } from "@jini-ai/platform/secrets/credential-token";
import { credentialScopes, credentialCreateTarget } from "@jini-ai/integrations/vendor-credentials/project-scope";
import { abortGuardedCredentialRepo } from "@jini-ai/integrations/vendor-credentials/abort-guarded-repo";
import { ProjectKeyCreateConflictError } from '#src/contracts/core/credential-store';
import { assertCredentialFreeField } from '../../contracts/core/credential-token.js';
import { buildSourceControlProvider } from "./provider-registry.js";

export const SOURCE_CONTROL_CREDENTIAL_DEPS = { CREDENTIAL_MESSAGES, CredentialInputError, normalizeCredentialToken, credentialScopes, credentialCreateTarget, abortGuardedCredentialRepo };

export const sourceControlCredentialWritePolicy = {
  deps: SOURCE_CONTROL_CREDENTIAL_DEPS,
  assertCredentialFreeField,
  buildSourceControlProvider,
  isProjectKeyCreateConflictError: (error: unknown): error is ProjectKeyCreateConflictError => error instanceof ProjectKeyCreateConflictError,
};

export type SourceControlCredentialWriteDeps = BoundSourceControlCredentialWriteDeps;

export const SOURCE_CONTROL_CREDENTIAL_WRITE_HOST = sourceControlCredentialWritePolicy;

export const { createSourceControlCredential, updateSourceControlCredential } = bindSourceControlCredentialStore({ host: SOURCE_CONTROL_CREDENTIAL_WRITE_HOST }, {});
