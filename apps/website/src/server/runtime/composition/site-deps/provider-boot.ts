import { normalizeSiteVaultAtBoot as normalizeVault } from "../vault-boot.js";
import { composeAssistantCredentials } from "./assistant-credentials.js";
import { composeProviderConfigSource } from "./provider-config.js";
import { providerPluginBoot, composeProviderConfig, siteIdentityFor } from "./provider-identity.js";
import { createTelemetryConsent } from "../telemetry-consent.js";
import { createVaultProviderConfigSource } from "../provider-config-source.js";
import { createAgentPluginStateStore } from "#src/features/api-connections/plugin-state";
import { createApiConnectionVault } from "#src/features/api-connections/vault-store-binding";
import { SqlSecretsVaultRepo, type SecretsVaultDatabase } from "@jini-ai/db/secrets-vault";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import type { CreateSiteRouteDepsOverrides } from "./overrides.js";
import type { composeAgentPluginBootstrap } from "./agent-plugin-bootstrap.js";

/** Inputs are already resolved by the storage/services phases; no deferred root getters are read here. */
type SiteProviderBootRequired = Parameters<typeof composeAssistantCredentials>[0] & {
  overrides: Partial<CreateSiteRouteDepsOverrides>;
  runtimeMode: Parameters<typeof composeProviderConfig>[0]["runtimeMode"];
  onStoreClose: Parameters<typeof composeProviderConfig>[0]["onStoreClose"];
  resolvedSiteBinding: Parameters<typeof composeProviderConfig>[0]["binding"];
  siteDirForKeyring: string | undefined;
  pluginRuntime: Parameters<typeof composeProviderConfigSource>[0]["pluginRuntime"];
  settingsRepo: Parameters<typeof createTelemetryConsent>[0]["settingsRepo"];
  agentPluginLifecycle: Pick<ReturnType<typeof composeAgentPluginBootstrap>["agentPluginLifecycle"], "loadPluginContributions">;
};

type SiteProviderBootOptional = {
  normalizeSiteVaultAtBoot?: (required: Omit<Parameters<typeof normalizeVault>[0], "kernel"> & Pick<SiteProviderBootRequired, "kernel">,
    optional: NonNullable<Parameters<typeof normalizeVault>[1]>) => Promise<unknown>;
};

/**
 * Site credential consumers start only after the vault fence, then provider boot finishes before
 * lifecycle wiring. The root retains store ownership and releases it on any rejection from here.
 * @complexity O(vault rows + provider catalog); delegates storage, crypto and provider work.
 */
export async function composeSiteProviderBoot(required: SiteProviderBootRequired,
  { normalizeSiteVaultAtBoot = normalizeVault }: SiteProviderBootOptional = {},
) {
  const { kernel, workspaceId, clock, siteDirForKeyring, siteAssistantSecretKeyring, siteAssistantSecretSealer,
    agentPluginLifecycle, overrides, runtimeMode, onStoreClose, resolvedSiteBinding, pluginRuntime, settingsRepo } = required;
  // 0012 retains legacy AAD until this fenced pass; no credential consumer may start first.
  // Safe alongside the settings-ledger chain: SqlSettingsRepo.transaction delegates to this SAME
  // kernel. Jini packages/db/src/kernel/kernel-core.ts takes an exclusive TurnLock through the awaited body;
  // Jini packages/db/src/kernel/sqlite/driver.ts commits only after it resolves. The lock, not the sync driver alone,
  // serializes BEGIN/COMMIT and prevents unrelated settings writes joining the vault transaction.
  await normalizeSiteVaultAtBoot({ kernel, workspaceId, siteDir: siteDirForKeyring, clock }, {
    keyring: siteAssistantSecretKeyring, sealer: siteAssistantSecretSealer,
    loadContributions: agentPluginLifecycle.loadPluginContributions,
  });
  const { siteAssistantCredentialRepo, externalMcpServerRepo, externalMcpOAuthDevices, siteReferenceRepo, projectKeyReferences } = composeAssistantCredentials({ kernel, workspaceId, clock, siteAssistantSecretSealer, siteAssistantSecretKeyring });
  const { providerConfigSource: savedProviderConfig, projectId, projectVault, projectStore, siteId: projectSiteId } = await composeProviderConfig({ overrides, runtimeMode, onStoreClose, binding: resolvedSiteBinding, references: projectKeyReferences,
    site: createVaultProviderConfigSource({ workspaceId, scope: "site", state: createAgentPluginStateStore({ workspaceId,
      vault: createApiConnectionVault({ repo: new SqlSecretsVaultRepo({ kernel: kernel as unknown as KyselyKernel<SecretsVaultDatabase> }), keyring: siteAssistantSecretKeyring, sealer: siteAssistantSecretSealer, clock, workspaceId }) }) }) });
  const { providerConfigSource, customCredentialSetRepo } = composeProviderConfigSource({ savedProviderConfig, pluginRuntime, projectVault, kernel, projectStore });
  const providerPlugins = await providerPluginBoot({ overrides })({
    ...siteProviderBootArgs({ overrides, runtime: pluginRuntime, config: providerConfigSource, workspaceId, binding: resolvedSiteBinding, runtimeMode, projectId, settingsRepo }),
  });
  return { siteAssistantCredentialRepo, externalMcpServerRepo, externalMcpOAuthDevices, siteReferenceRepo,
    projectKeyReferences, projectVault, projectStore, projectSiteId, providerConfigSource, customCredentialSetRepo, providerPlugins };
}

/** Bind this site's provider runtime, identity and telemetry consent before booting providers. */
function siteProviderBootArgs({ overrides, runtime, config, workspaceId, binding, runtimeMode, projectId, settingsRepo }: Parameters<typeof siteIdentityFor>[0] &
  Pick<Parameters<ReturnType<typeof providerPluginBoot>>[0], "runtime" | "config"> & {
    overrides: Partial<CreateSiteRouteDepsOverrides>;
    settingsRepo: Parameters<typeof createTelemetryConsent>[0]["settingsRepo"];
  }, _optional = {}): Parameters<ReturnType<typeof providerPluginBoot>>[0] {
  return {
    processRole: overrides.storeRole === 'client' ? 'daemon' : 'server',
    runtime,
    config,
    serviceName: "tovu",
    site: siteIdentityFor({ workspaceId, binding, runtimeMode, projectId }),
    ...createTelemetryConsent({ settingsRepo, workspaceId }),
  };
}

