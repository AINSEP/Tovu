/**
 * @file Public surface for the `custom-credentials` feature (structural mirror of
 * `features/source-control/index.ts`).
 */
export { allowedOriginsFor, type CustomCredentialProjectScope, type CustomCredentialScope, type CustomCredentialSetRecord, type CustomCredentialSetRepoPort, type CustomCredentialSummary, type CustomProviderConnectionInput } from "./types.js";

export {
  createCustomCredential,
  CustomCredentialDuplicateLabelError,
  CustomCredentialConcurrentModificationError,
  CustomCredentialNotFoundError,
  CustomCredentialSecretStoreUnconfiguredError,
  CustomCredentialValidationError,
  deleteCustomCredential,
  describeCredential,
  describeCredentialByLabel,
  listCustomCredentials,
  listCustomCredentialInventory,
  resolveCustomCredentialByLabel,
  updateCustomCredential,
  type CreateCustomCredentialInput,
  type CustomCredentialReadDeps,
  type CustomCredentialResolveDeps,
  type CustomCredentialWriteDeps,
  type UpdateCustomCredentialInput,
} from "./store.js";

export { InMemoryCustomCredentialSetRepo } from "./repo.memory.js";

export { validateRepositoryTarget } from "./repository-target.js";

export {
  ConsoleCredentialedRequestAuditLog,
  makeCredentialedRequest,
  resolveRequestTarget,
  verifyCustomCredential,
  type CredentialedRequestAuditPort,
  type CredentialedRequestDeps,
} from "./credentialed-request.js";
export {
  CredentialedRequestTransportError,
  CredentialedRequestValidationError,
  type CredentialedRequestAuditEntry,
  type CredentialedRequestExecutedResult,
  type CustomCredentialVerificationResult,
} from "@jini-ai/integrations/credentialed-http";

