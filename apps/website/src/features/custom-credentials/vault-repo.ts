import type { VaultRepoPort } from "@jini-ai/core/contracts/vault";
import type { SiteGrantedVault } from "@jini-ai/core/contracts/site/project-key-attachments";
import type { CustomCredentialCategoryId } from "@jini-ai/core/contracts/site/core-custom-credential-categories";
import { CredentialSetVaultRepo } from "@jini-ai/integrations/credentialed-http/sets";
import { tovuCredentialSetVaultPolicy as policy } from "./tovu-credential-sets.js";
import type { CustomCredentialProjectScope, CustomCredentialSetRepoPort } from "./types.js";

/**
 * @file Tovu's custom-credential vault repository: the historical exports, bound to Tovu's owner
 * (`tovu`), metadata parser, label order and `VaultError` (`./tovu-credential-sets.ts`). The
 * repository logic lives in the host-wired `@jini-ai/integrations/credentialed-http/sets` repository.
 */

/** Fixed owner/provider scope keeps custom labels unique across the workspace in both adapters.
 * A site-granted reader's indexed `findByLabel` (same vault object) is used for label lookups.
 */
export class CustomCredentialVaultRepo extends CredentialSetVaultRepo<CustomCredentialCategoryId> implements CustomCredentialSetRepoPort {
  /** @param optional.project The project store this site's rows fall back to (`types.ts`). */
  constructor({ vault }: { vault: VaultRepoPort }, optional: { project?: CustomCredentialProjectScope } = {}) {
    const reader = vault as SiteGrantedVault;
    const findByLabel = reader.findByLabel?.bind(reader);
    super({ vault, policy }, { ...(optional.project ? { project: optional.project } : {}),
      ...(findByLabel ? { findRowByLabel: input => findByLabel(input) } : {}) });
  }
}
