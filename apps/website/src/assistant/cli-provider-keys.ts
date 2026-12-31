import { createProviderEnvResolver } from "@jini-ai/agent-runtime/provider-env";
import { ToolInputError } from "@jini-ai/core";
import type { CliProviderKeySaveDeps } from "@jini-ai/agent-plugins/connect";
import { createTovuStoreVault } from "#src/platform/secrets/vault-kinds";
import { assistantVaultRepo } from "./assistant-vault.js";
import { executionProviderRowId, executionVaultContext } from "./execution-credential-selection.js";
import type { AdminExecutionCredentialRepoPort } from "./execution-credential-store.js";

type VaultDeps = Parameters<typeof createTovuStoreVault>[0];
type Deps = {
  workspaceId: string;
  adminExecutionCredentialRepo?: AdminExecutionCredentialRepoPort;
  siteAssistantSecretKeyring: VaultDeps["keyring"];
  siteAssistantSecretSealer: VaultDeps["sealer"];
  clock: VaultDeps["clock"];
};

// The vault indexes personal providers across owners. Namespace the provider as well as
// the owner so neither API-mode selection nor its default row can claim a CLI field.
function cliVault(deps: Deps, { principalId, agentId }: { principalId: string; agentId: string }) {
  if (!deps.adminExecutionCredentialRepo) throw new ToolInputError({ message: "Assistant credentials are unavailable." });
  const repo = assistantVaultRepo({ repo: deps.adminExecutionCredentialRepo });
  const ownerKey = `cli-provider-key/${agentId}`;
  const context = { ...executionVaultContext({ workspaceId: deps.workspaceId, principalId }), ownerKey };
  const provider = (name: string) => `${ownerKey}/${name}`;
  const vault = createTovuStoreVault({ repo: { vault: repo }, context, kind: "personal-execution", cliAgentId: agentId,
    sealer: deps.siteAssistantSecretSealer, keyring: deps.siteAssistantSecretKeyring, clock: deps.clock,
    storageError: () => new Error("Could not access the saved CLI key."),
    newId: () => { throw new Error("Missing CLI credential identity."); },
  });
  return { repo, context, vault, provider };
}

export function cliKeyWriter(deps: Deps): CliProviderKeySaveDeps["save"] {
  return async ({ principalId, agentId, envName, value }) => {
    const { repo, context, provider, vault } = cliVault(deps, { principalId, agentId });
    const providerId = provider(envName);
    const [existing] = await repo.list({ ...context, provider: providerId });
    await vault.put({ ...context, id: existing?.id ?? executionProviderRowId({ principalId, providerId }),
      provider: providerId, label: envName, expectedRevision: existing?.revision ?? null,
      isDefault: false, meta: {}, payload: { apiKey: value } });
  };
}

/** Resolve at the site, where the vault lives. Only values selected by the runtime cross to the daemon. */
export async function cliCredentialEnv(deps: Deps, { principalId, agentId }: { principalId: string; agentId: string }) {
  const resolver = createProviderEnvResolver({ cliProviderKeys: {}, baseEnv: {}, loginShell: null }, {
    savedKeys: async ({ agentId, names }, { signal }) => {
      const { repo, context, provider, vault } = cliVault(deps, { principalId, agentId });
      const selected = new Map(names.map(name => [provider(name), name]));
      const env: Record<string, string> = {};
      for (const row of await repo.list(context)) {
        const name = row.provider && selected.get(row.provider);
        if (!name || !row.sealed) continue;
        signal.throwIfAborted();
        const entry = await vault.get({ ...context, id: row.id }, { provider: provider(name) });
        if (typeof entry?.payload?.apiKey !== "string") throw new Error("Saved CLI key unavailable.");
        env[name] = entry.payload.apiKey;
      }
      return env;
    },
  });
  return (await resolver.credentialEnv({ agentId }, { strict: true })).env;
}
