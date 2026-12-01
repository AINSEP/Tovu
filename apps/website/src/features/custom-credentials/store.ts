import type { CreateCredentialSetInput, UpdateCredentialSetInput, CredentialSetInventoryDeps,
  CredentialSetReadDeps, CredentialSetWriteDeps, CredentialSetResolveDeps } from "@jini-ai/integrations/credentialed-http/sets";
import type { UUID } from "@jini-ai/core/primitives";
import { createCredentialSet, deleteCredentialSet, describeCredentialSet, describeCredentialSetByLabel, listCredentialSetInventory,
  listCredentialSets, resolveCredentialSetByLabel, updateCredentialSet } from "@jini-ai/integrations/credentialed-http/sets";
import { tovuCredentialSetHost as host } from "./tovu-credential-sets.js";
import type { CustomCredentialSummary, CustomProviderConnectionInput } from "./types.js";
import type { CustomCredentialCategoryId } from "@jini-ai/core/contracts/site/core-custom-credential-categories";

/**
 * @file Tovu's custom-credential store: the historical exports, bound to Tovu's host inputs
 * (`./tovu-credential-sets.ts`). Validation and CRUD live in the host-wired `@jini-ai/integrations/credentialed-http/sets` store; public
 * summaries contain saved origins, usernames and safe hints only, and label selection and origin
 * checks never open unrelated credentials. The error classes are the same objects as `@jini-ai/integrations/credentialed-http/sets`.
 */

export { CustomCredentialValidationError, CustomCredentialDuplicateLabelError, CustomCredentialConcurrentModificationError,
  CustomCredentialSecretStoreUnconfiguredError, CustomCredentialNotFoundError } from "@jini-ai/integrations/credentialed-http/sets";

/** Presence inventory never needs a sealer or write ports. */
type CustomCredentialInventoryDeps = CredentialSetInventoryDeps<CustomCredentialCategoryId>;

export type CustomCredentialReadDeps = CredentialSetReadDeps<CustomCredentialCategoryId>;

/** The read model for ONE credential set; never opens an envelope. See `describeCredentialSet`. */
export function describeCredential(deps: CustomCredentialReadDeps, input: { workspaceId: UUID; id: UUID }): Promise<CustomCredentialSummary | null> {
  return describeCredentialSet({ host, deps, input });
}

/** Non-decrypting label lookup. See `describeCredentialSetByLabel`. */
export function describeCredentialByLabel(deps: CustomCredentialReadDeps, input: { workspaceId: UUID; label: string }): Promise<CustomCredentialSummary | null> {
  return describeCredentialSetByLabel({ host, deps, input });
}

/** The effective credential sets this workspace uses; never decrypts. See `listCredentialSets`. */
export function listCustomCredentials(deps: CustomCredentialInventoryDeps, input: { workspaceId: UUID }): Promise<CustomCredentialSummary[]> {
  return listCredentialSets({ host, deps, input });
}

/** Admin inventory (unattached project keys, same-label site overrides); safe summaries only.
 * @example await listCustomCredentialInventory({ deps, workspaceId });
 */
export function listCustomCredentialInventory({ deps, workspaceId }: {
  deps: CustomCredentialInventoryDeps; workspaceId: UUID;
}, _optional = {}): Promise<CustomCredentialSummary[]> {
  return listCredentialSetInventory({ host, deps, workspaceId });
}

export type CustomCredentialWriteDeps = CredentialSetWriteDeps<CustomCredentialCategoryId>;

export type CreateCustomCredentialInput = CreateCredentialSetInput;

/** Validates, seals, and inserts a new credential set. See `createCredentialSet`. */
export function createCustomCredential(deps: CustomCredentialWriteDeps, input: CreateCustomCredentialInput): Promise<CustomCredentialSummary> {
  return createCredentialSet({ host, deps, input });
}

export type UpdateCustomCredentialInput = UpdateCredentialSetInput;

/** Partial update with CAS. See `updateCredentialSet`. */
export function updateCustomCredential(deps: CustomCredentialWriteDeps, input: UpdateCustomCredentialInput): Promise<CustomCredentialSummary> {
  return updateCredentialSet({ host, deps, input });
}

/** Idempotent delete. See `deleteCredentialSet`. */
export function deleteCustomCredential(deps: CustomCredentialReadDeps, input: { workspaceId: UUID; id: UUID }): Promise<void> {
  return deleteCredentialSet({ host, deps, input });
}

export type CustomCredentialResolveDeps = CredentialSetResolveDeps<CustomCredentialCategoryId>;

/** Select by saved label without opening, then open only that row. See `resolveCredentialSetByLabel`. */
export function resolveCustomCredentialByLabel(
  deps: CustomCredentialResolveDeps,
  input: { workspaceId: UUID; label: string }
): Promise<{ id: UUID; category: CustomCredentialCategoryId; baseUrl: string; additionalHosts: readonly string[]; connection: CustomProviderConnectionInput } | null> {
  return resolveCredentialSetByLabel({ host, deps, input });
}
