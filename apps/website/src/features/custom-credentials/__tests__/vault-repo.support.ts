import type { VaultRepoPort } from "@jini-ai/core/contracts/vault";
import type { CustomCredentialCategoryId } from "@jini-ai/core/contracts/site/core-custom-credential-categories";
import { credentialSetVaultRecord, credentialSetVaultScope } from "@jini-ai/integrations/credentialed-http/sets";
import { tovuCredentialSetVaultPolicy as policy } from "../tovu-credential-sets.js";
import type { CustomCredentialSetRecord } from "../types.js";

type VaultPutRecord = Parameters<VaultRepoPort["put"]>[0]["record"];

export function customVaultScope({ workspaceId, id, kind = "vendor" }: { workspaceId: string; id?: string; kind?: "vendor" | "custom" }, _options = {}) {
  return credentialSetVaultScope({ workspaceId, kind, ownerKey: policy.ownerKey, ...(id === undefined ? {} : { id }) });
}

/** Username belongs exclusively to metadata after normalization; no sealed fallback can resurrect
 * an explicit clear. The private envelope/revision never becomes a public summary field.
 */
export function customVaultRecord({ row, expectedRevision }: { row: VaultPutRecord; expectedRevision?: number | null }, _options = {}): CustomCredentialSetRecord {
  return credentialSetVaultRecord<CustomCredentialCategoryId>({ row, policy, ...(expectedRevision === undefined ? {} : { expectedRevision }) });
}

