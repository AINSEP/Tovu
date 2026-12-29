import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import type { composeEventsOrigin } from "./events-origin.js";
import type { composeAgentPluginBootstrap } from "./agent-plugin-bootstrap.js";
import type { SiteStore } from "../open-site-store.js";
import type { composeSiteKeysMembers } from "./site-keys-members.js";
import type { composeProviderConfigSource } from "./provider-config.js";
import type { composeStoreBasics } from "./store-basics.js";
import type { composeProviderConfig } from "./provider-identity.js";
import type { composeIdentitySettings } from "./identity-settings.js";
import type { composeAssistantCredentials } from "./assistant-credentials.js";
import type { composeContentRepos } from "./content-repos.js";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import type { SecretsVaultDatabase } from "@jini-ai/db/secrets-vault";
import { SqlSecretsVaultRepo } from "@jini-ai/db/secrets-vault";
import { composeAgentPluginConnections } from "../agent-plugin-connections.js";
import { createApiConnectionVault } from "#src/features/api-connections/vault-store-binding";
import { createSiteOAuthBindings } from "#src/features/project-keys/host-bindings";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { SELECTED_AGENT_PLUGIN_PACKAGES } from "#src/features/agent-plugins/bundled-catalog";
import { bundledPublicConfigNames } from "#src/features/agent-plugins/admin-surfaces/public-config";
import { composeOutboundHttp } from "../outbound-http.js";
import { sharedApiConnectionOptions } from "../agent-plugin-connections.js";
import { siteListenerOriginValue } from "../../boot/site-listener-origin.js";

interface ComposeOutboundConnectionsRequired {
  devCapabilityScheme: ReturnType<typeof composeEventsOrigin>["devCapabilityScheme"];
  workspaceId: string;
  agentPluginLifecycle: ReturnType<typeof composeAgentPluginBootstrap>["agentPluginLifecycle"];
  kernel: SiteStore["content"];
  siteAssistantSecretKeyring: ReturnType<typeof composeSiteKeysMembers>["siteAssistantSecretKeyring"];
  siteAssistantSecretSealer: ReturnType<typeof composeSiteKeysMembers>["siteAssistantSecretSealer"];
  customCredentialSetRepo: ReturnType<typeof composeProviderConfigSource>["customCredentialSetRepo"];
  clock: ReturnType<typeof composeStoreBasics>["clock"];
  projectStore: Awaited<ReturnType<typeof composeProviderConfig>>["projectStore"];
  projectSiteId: Awaited<ReturnType<typeof composeProviderConfig>>["siteId"];
  resolvedSiteBinding: ReturnType<typeof composeAgentPluginBootstrap>["resolvedSiteBinding"];
  identity: ReturnType<typeof composeIdentitySettings>["identity"];
  siteReferenceRepo: ReturnType<typeof composeAssistantCredentials>["siteReferenceRepo"];
  settingsRepo: ReturnType<typeof composeIdentitySettings>["settingsRepo"];
  idGen: ReturnType<typeof composeStoreBasics>["idGen"];
  settingsPrincipals: ReturnType<typeof composeIdentitySettings>["settingsPrincipals"];
  formDefinitionRepo: ReturnType<typeof composeContentRepos>["formDefinitionRepo"];
}

export function composeOutboundConnections(required: ComposeOutboundConnectionsRequired, _optional = {}) {
  const { devCapabilityScheme, workspaceId, agentPluginLifecycle, kernel, siteAssistantSecretKeyring, siteAssistantSecretSealer, customCredentialSetRepo, clock, projectStore, projectSiteId, resolvedSiteBinding, identity, siteReferenceRepo, settingsRepo, idGen, settingsPrincipals, formDefinitionRepo } = required;

  const { externalMcpOAuthHttpPorts, guardedOutboundHttpClient } = composeOutboundHttp();
  // Reuse the resolved scheme because TLS discovery reads the certificate and key from disk.
  const derivedPublicOrigin = siteListenerOriginValue({ env: process.env, fallbackScheme: () => devCapabilityScheme });

  // Plugin API connections, executable plugin-tool ports and admin-surface handlers share one
  // connection port and one sealed vault (kind `api-connection`, migration 0020).
  const agentPluginConnections = composeAgentPluginConnections({
    workspaceId, loadContributions: agentPluginLifecycle.loadPluginContributions,
    vaultRepo: new SqlSecretsVaultRepo({ kernel: kernel as unknown as KyselyKernel<SecretsVaultDatabase> }),
    keyring: siteAssistantSecretKeyring, sealer: siteAssistantSecretSealer, customCredentialRepo: customCredentialSetRepo, clock, http: guardedOutboundHttpClient,
    env: process.env, derivedPublicOrigin, publicConfigNames: readBundledPublicConfigNames(),
  }, {
    shared: sharedApiConnectionOptions({ projectStore, siteId: projectSiteId, siteName: resolvedSiteBinding.name, ownerPrincipalId: identity.ownerPrincipalId,
      bindings: createSiteOAuthBindings({ workspaceId, repo: siteReferenceRepo,
        vault: createApiConnectionVault({ repo: siteReferenceRepo, keyring: siteAssistantSecretKeyring, sealer: siteAssistantSecretSealer, clock, workspaceId }) }) }),
    // A plugin's destination screen saves its own adapter's form-delivery bindings (an admin action).
    deliveryBindings: { settings: { repo: settingsRepo, clock, ids: idGen, authorize: identity.authorize, principals: settingsPrincipals }, forms: formDefinitionRepo, newBindingId: () => idGen.newId() },
  });
  return { guardedOutboundHttpClient, externalMcpOAuthHttpPorts, derivedPublicOrigin, agentPluginConnections };
}

/** The selected bundled plugins' own `publicConfig` declarations, read from their shipped admin-surface manifests (never an installed plugin's). */
function readBundledPublicConfigNames(): readonly string[] {
  const resolveFrom = createRequire(import.meta.url);
  return bundledPublicConfigNames({
    pluginIds: [...SELECTED_AGENT_PLUGIN_PACKAGES.keys()],
    readManifest: ({ pluginId }) => {
      try { return JSON.parse(readFileSync(resolveFrom.resolve(`${SELECTED_AGENT_PLUGIN_PACKAGES.get(pluginId)}/jini-admin-surfaces.json`), "utf8")); }
      catch (error) {
        // A plugin can omit this optional surface manifest.
        if ((error as NodeJS.ErrnoException).code !== "MODULE_NOT_FOUND") {
          console.debug("Could not read a bundled plugin's admin surfaces", describeErrorForLog({ err: error }));
        }
        return null;
      }
    },
  });
}
