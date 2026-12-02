import type { CredentialSetConnectionInput, CredentialSetProjectScope, CredentialSetRecord, CredentialSetRepoPort,
  CredentialSetScope, CredentialSetSummary } from "@jini-ai/core/contracts/credentials";

/**
 * @file Custom API credential contracts over the unified vendor vault kind. Display labels name
 * credentials; explicit worksFor IDs declare compatibility independently of allowed API origins.
 * Jini owns sealing, persistence, defaults and copying; these DTOs preserve the custom permission
 * boundary and origin restrictions used by authenticated requests. The shapes are the neutral
 * credential-set contracts in `@jini-ai/core/contracts/credentials`, specialized to Tovu's category
 * ids; the historical names stay exported here so every existing import keeps working.
 */

import type { CustomCredentialCategoryId } from "@jini-ai/core/contracts/site/core-custom-credential-categories";

/** Caller input: only the token is sealed; username is plaintext vault metadata. */
export type CustomProviderConnectionInput = CredentialSetConnectionInput;

/** Jini vault record specialized to Tovu categories. Private CAS context never serializes;
 * additionalHosts are normalized origins and a missing username stays absent. */
export type CustomCredentialSetRecord = CredentialSetRecord<CustomCredentialCategoryId>;

/** Metadata-only read model: no token, ciphertext or private CAS context.
 * Scope appears only with a project store; an absent username is omitted. */
export type CustomCredentialSummary = CredentialSetSummary<CustomCredentialCategoryId>;

/** This site's own vault, or the project store every site of the project shares (`project.db`). */
export type CustomCredentialScope = CredentialSetScope;

/** Project vault attached by composition with its own keyring/sealer. Site rows override granted
 * project rows; replaceRepo rechecks grants and inventoryRepo exposes only owner metadata. */
export type CustomCredentialProjectScope = CredentialSetProjectScope<CustomCredentialCategoryId>;

/** Every origin this credential's token may legitimately be sent to — `baseUrl`'s own origin plus
 *  `additionalHosts`, deduped. This IS the per-credential host allowlist
 *  `features/custom-credentials/credentialed-request.ts` checks a request's resolved URL origin
 *  against; derived from the credential's own saved state, never from tool input.
 *
 * @complexity O(n) in `additionalHosts.length`. */
export function allowedOriginsFor(record: { readonly baseUrl: string; readonly additionalHosts: readonly string[] }): readonly string[] {
  return [...new Set([new URL(record.baseUrl).origin, ...record.additionalHosts])];
}

/** Workspace-scoped Jini persistence: indexed label reads retain authorization, writes preserve CAS,
 * and deleting a missing row is idempotent. Project fallback is attached only by composition. */
export type CustomCredentialSetRepoPort = CredentialSetRepoPort<CustomCredentialCategoryId>;
