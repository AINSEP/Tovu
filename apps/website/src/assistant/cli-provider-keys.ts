import { createProviderEnvResolver } from "@jini-ai/agent-runtime/provider-env";
import { AGENT_DEFS } from "@jini-ai/agent-runtime";
import { listProviderKeys, providerKeyFields, isProviderKeySaved } from "@jini-ai/core/provider-keys";
import { z } from "zod/v3";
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

type Scope = { principalId: string; agentId: string };
type InventoryDeps = Pick<Deps, "workspaceId" | "adminExecutionCredentialRepo">;
function cliRows(deps: InventoryDeps, { principalId, agentId }: Scope) {
  if (!deps.adminExecutionCredentialRepo) throw new ToolInputError({ message: "Assistant credentials are unavailable." });
  const repo = assistantVaultRepo({ repo: deps.adminExecutionCredentialRepo });
  const binding = `cli-provider-key/${agentId}`;
  const context = { ...executionVaultContext({ workspaceId: deps.workspaceId, principalId }), binding };
  // SQL indexes providers per principal and admits lowercase IDs. Keep the original engine
  // name as the label and authenticate the CLI binding as part of the sealed envelope.
  const provider = (name: string) => `cli_${agentId}_${name.toLowerCase()}`;
  const list = async () => (await repo.list(context)).filter(row => row.binding === binding);
  return { repo, context, provider, list };
}

function cliVault(deps: Deps, { principalId, agentId }: Scope) {
  const { repo, context, provider, list } = cliRows(deps, { principalId, agentId });
  const vault = createTovuStoreVault({ repo: { vault: repo }, context, kind: "personal-execution",
    sealer: deps.siteAssistantSecretSealer, keyring: deps.siteAssistantSecretKeyring, clock: deps.clock,
    storageError: () => new Error("Could not access the saved CLI key."),
  });
  return { list, context, vault, provider };
}

export function cliKeyWriter(deps: Deps): CliProviderKeySaveDeps["save"] {
  return async ({ principalId, agentId, envName, value }) => {
    const { list, context, provider, vault } = cliVault(deps, { principalId, agentId });
    const providerId = provider(envName);
    const existing = (await list()).find(row => row.provider === providerId);
    await vault.put({ ...context, id: existing?.id ?? executionProviderRowId({ principalId, providerId }),
      provider: providerId, label: envName, expectedRevision: existing?.revision ?? null,
      isDefault: false, meta: {}, payload: { apiKey: value } });
  };
}

/** Resolve at the site, where the vault lives. Only values selected by the runtime cross to the daemon. */
export async function cliCredentialEnv(deps: Deps, { principalId, agentId }: { principalId: string; agentId: string }) {
  const resolver = createProviderEnvResolver({ cliProviderKeys: {}, baseEnv: {}, loginShell: null }, {
    savedKeys: async ({ agentId, names }, { signal }) => {
      const { list, context, provider, vault } = cliVault(deps, { principalId, agentId });
      const selected = new Map(names.map(name => [provider(name), name]));
      const env: Record<string, string> = {};
      for (const row of await list()) {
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

const picker = z.object({ agentId: z.string(), query: z.string().optional(), offset: z.number().int().nonnegative().optional() }).strict();
const removal = z.object({ agentId: z.string(), providerId: z.string() }).strict();

function providerTable(agentId: string) {
  const cli = AGENT_DEFS.find(def => def.id === agentId);
  if (!cli?.providerKeys?.length) throw new ToolInputError({ message: "This CLI has no provider key card." });
  return { name: cli.name, providers: cli.providerKeys };
}

export async function cliKeyStatus(deps: InventoryDeps, principalId: string, input: unknown) {
  const parsed = picker.safeParse(input);
  if (!parsed.success) throw new ToolInputError({ message: "Pass an agentId and optionally a provider query and offset." });
  const { agentId, query, offset } = parsed.data;
  const { providers } = providerTable(agentId);
  const { list, provider } = cliRows(deps, { principalId, agentId });
  const present = new Set((await list()).filter(row => row.sealed).map(row => row.provider));
  const fields = providers.flatMap(item => providerKeyFields({ provider: item }));
  const savedNames = new Set(fields.map(field => field.envName).filter(name => present.has(provider(name))));
  const savedProviderIds = providers.filter(provider => isProviderKeySaved({ provider, savedNames })).map(item => item.providerId);
  return { agentId, savedProviderIds, ...listProviderKeys({ providers, savedNames }, { query, offset }) };
}

/** Capture revisions before the approval so a concurrent replacement cannot be deleted. */
export async function prepareCliRemoval(deps: InventoryDeps, principalId: string, input: unknown) {
  const parsed = removal.safeParse(input);
  if (!parsed.success) throw new ToolInputError({ message: "Choose a CLI and a provider to remove." });
  const { agentId, providerId } = parsed.data;
  const { name, providers } = providerTable(agentId);
  const selected = providers.find(item => item.providerId === providerId);
  if (!selected) throw new ToolInputError({ message: "Unknown provider for this CLI." });
  const { repo, context, provider, list } = cliRows(deps, { principalId, agentId });
  const ids = new Set(providerKeyFields({ provider: selected }).map(field => provider(field.envName)));
  const rows = (await list()).filter(row => row.provider && ids.has(row.provider) && row.sealed);
  if (!rows.length) return null;
  const affected = providers.filter(item => providerKeyFields({ provider: item }).some(field =>
    rows.some(row => row.provider === provider(field.envName))));
  return { name, providers: affected.map(item => item.label).join(", "), remove: async () => {
    if (!repo.applyBatch) throw new ToolInputError({ message: "CLI key removal is unavailable." });
    await repo.applyBatch({ ops: rows.map(row => ({ delete: { workspaceId: context.workspaceId, id: row.id, expectedRevision: row.revision } })) });
  } };
}
