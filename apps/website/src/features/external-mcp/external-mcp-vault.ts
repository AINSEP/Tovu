import { InMemoryVaultRepo, SecretsVaultService } from "@jini-ai/platform/secrets/credential-sets";
import { VaultError } from "@jini-ai/core/contracts/vault";
import { createTovuVaultKinds } from "../../platform/secrets/vault-kinds.js";
import type { HostedMcpVaultPorts } from "@jini-ai/mcp/federation/hosted";

// The envelope module moved to `@jini-ai/mcp/federation/hosted` (EXTRACT-S5 H1b, source blob 5d77eda7).
// This path binds Tovu's real vault service, memory repo, VaultError and vault kinds ONCE and keeps the
// host ports. Store and repository callers use the same hosted module instance.
export const externalMcpVaultPorts: HostedMcpVaultPorts = {
  vault: { createService: (deps) => new SecretsVaultService(deps), createMemoryRepo: () => new InMemoryVaultRepo({}) },
  vaultErrors: { create: ({ code }) => new VaultError({ code }) },
  metaParsers: ({ validateMeta }) => createTovuVaultKinds({ policy: {
    validateMeta, legacyPublishCredential: () => undefined, tokenField: () => undefined,
  } }).metaParsers,
};
