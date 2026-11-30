/** Current owners for the frozen parity transcript; archived roots keep their historical modules. */
import { createHash } from "node:crypto";
import { MEDIA_PROVIDERS } from "@jini-ai/integrations/media-providers/catalog";
import { CREDENTIAL_MESSAGES, CredentialInputError, normalizeCredentialToken } from "@jini-ai/platform/secrets/credential-token";
import { assertCredentialFreeField } from "#src/contracts/core/credential-token";
import { createTovuStoreVault, parseTovuStoreMeta } from "#src/platform/secrets/vault-kinds";

export const MEDIA_CREDENTIAL_POLICY = { ownerKey: "tovu", legacyIds: { grok: ["xai-grok-imagine"] },
  parseMeta: ({ meta }: { meta: unknown }) => parseTovuStoreMeta({ kind: "media-provider", meta }) as { baseUrl: string | null; model: string | null } };

// The same product policy the live provider routes inject; the transcript never substitutes a store.
export const MEDIA_CREDENTIAL_BINDINGS = {
  vaultPolicy: MEDIA_CREDENTIAL_POLICY,
  credentialPolicy: { assertCredentialFreeField, normalizeCredentialToken },
  builtInProviderIds: new Set(MEDIA_PROVIDERS.map(provider => provider.id)),
  credentialInputMessage: ({ error }: { error: unknown }) => error instanceof CredentialInputError ? error.message : undefined,
  storageMessage: CREDENTIAL_MESSAGES.storage,
  sha256Hex: ({ text }: { text: string }) => createHash("sha256").update(text).digest("hex"),
  createVault: (required: Omit<Parameters<typeof createTovuStoreVault>[0], "kind">) => createTovuStoreVault({ ...required, kind: "media-provider" }),
};

export async function loadCurrentParityModules(_required = {}, _optional = {}) {
  return {
    current: true,
    site: await import("#src/assistant/site-credential-store"),
    exec: await import("#src/assistant/execution-credential-store"),
    media: await import("@jini-ai/cms/media/site/provider-credential-store"),
    custom: await import("#src/features/custom-credentials/store"),
    peers: await import("@jini-ai/cms/publish/content/peer-registry"),
    destination: await import("#src/features/database-transfer/destination-store-host"),
    destinationRepo: await import("#src/features/database-transfer/destination-repo"),
    source: { ...await import("@jini-ai/devops/source-control/site/store"), ...await import("#src/features/source-control/store") },
    publish: await import("#src/features/deployments/publish-credentials/store"),
    mcp: { ...await import("@jini-ai/mcp/federation/hosted"), ...await import("#src/features/external-mcp/external-mcp-store") },
    siteRepo: await import("#src/assistant/site-credential-repo"),
    execRepo: await import("#src/assistant/execution-credential-repo"),
    mediaRepo: await import("#src/features/media/media-provider-credential-repo"),
    customRepo: await import("#src/features/custom-credentials/custom-credential-repo"),
    vendorRepo: await import("#src/features/vendor-credentials/vendor-credential-repo"),
    sourceRepo: await import("#src/features/source-control/source-control-credential-repo"),
    peerRepo: await import("#src/features/publish-content/publish-content-peer-repo"),
    mcpRepo: await import("@jini-ai/mcp/federation/hosted/external-mcp-repo"),
    userPurge: await import("@jini-ai/user-management/identity/sql/kernel-user-purge"),
    tableCatalog: await import("#src/features/database-transfer/table-catalog"),
    snapshotSource: await import("@jini-ai/db/transfer"),
    exclusions: await import("#src/features/database-transfer/exclusions"),
    keyDependent: await import("#src/platform/db/key-dependent-data"),
  };
}
