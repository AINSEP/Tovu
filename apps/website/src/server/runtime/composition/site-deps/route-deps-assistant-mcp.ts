import { observed } from "@jini-ai/core/errors/idioms";
import { createAgentPauseGate, sqlAgentPauseHoldStore } from "../agent-pause-gate.js";
import { observed } from "@jini-ai/core/errors/idioms";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import type { composeAgentPluginBootstrap } from "./agent-plugin-bootstrap.js";
import type { SiteStore } from "../open-site-store.js";
import type { composeStoreBasics } from "./store-basics.js";
import type { composeIdentitySettings } from "./identity-settings.js";
import type { composeSiteKeysMembers } from "./site-keys-members.js";
import type { composeAssistantCredentials } from "./assistant-credentials.js";
import type { composePublishingStoresThemes } from "./publishing-stores-themes.js";
import type { composePreAssembly } from "./pre-assembly.js";
import type { AdminCommandSurfaceDeps } from "#src/assistant/index";
import type { NewsletterRouteDeps } from "../../../inbound/admin-http/routes/newsletter/deps.js";
import type { composeProviderConfig } from "./provider-identity.js";
import type { composeOutboundConnections } from "./outbound-connections.js";
import type { createFormCollectionRegistry } from "@jini-ai/cms/forms";
import { INSTRUCTIONS_NAMESPACE } from "#src/features/settings/index";
import { ASSISTANT_LIVE_CHATS_NAMESPACE, ASSISTANT_ALWAYS_ON_KEY } from "@tovu/contracts/assistant-live-chat-policy";
import { closeAssistantLiveChats } from "../modules/assistant-daemon-client.js";
import { SealedDatabaseDestinationStore } from "#src/features/database-transfer/destination-store-host";
import { SqlAdminExecutionCredentialRepo } from "#src/assistant/execution-credential-repo";
import { SqliteExternalMcpToolApprovalRepo } from "#src/platform/db/sqlite/external-mcp-tool-approval-repo.sqlite";
import { SqlMediaProviderCredentialRepo } from "#src/features/media/media-provider-credential-repo";
import { bundledAgentPluginsDir } from "../site-paths.js";
import { composeAgentPluginPreferences } from "../agent-plugin-service-ports.js";
import { composePluginProviderFaces } from "../agent-plugin-service-ports.js";
import { composeVisitorToolsManagement } from "../visitor-tools-management.js";
import { createApplyConnectDefaults } from "#src/features/agent-plugins/apply-connect-defaults";
import { createExternalMcpOAuthService } from "../../../../features/external-mcp/external-mcp-oauth.js";
import { hostedMcpSignInLink } from "../../../../features/api-connections/browser-binding.js";
import { createSiteConsentStore } from "@jini-ai/cookie-consent/site/revisions.repo";
import { getEffective } from "#src/features/settings/index";
import { isAdminAssistantEnabled } from "../admin-assistant-enabled.js";
import { captureChatBackup } from "../database-transfer-adapters.js";
import { notifyExternalMcpRosterChanged } from "../../../../assistant/external-mcp-roster-change.js";
import { preparePreviewSwitcherWrite } from "#src/features/theme/preview-switcher";
import { publicPageSecurityHeaders } from "#src/features/theme/public-page-security-headers";
import { readBuiltInExternalMcpServerIds } from "@jini-ai/mcp/external/built-in-connections";
import { resolveActiveThemeId } from "@jini-ai/cms/presentation/site/active-theme-id";
import { resolvePublicAssistantAvailability } from "../../../../assistant/index.js";
import { set } from "#src/features/settings/index";
import { compositionSharedOAuth } from "./shared-oauth-commerce.js";

interface RouteDepsAssistantSettingsRequired {
  agentPluginLayout: ReturnType<typeof composeAgentPluginBootstrap>["agentPluginLayout"];
  kernel: SiteStore["content"];
  workspaceId: string;
  chat: SiteStore["chat"];
  clock: ReturnType<typeof composeStoreBasics>["clock"];
  idGen: ReturnType<typeof composeStoreBasics>["idGen"];
  identity: ReturnType<typeof composeIdentitySettings>["identity"];
  settingsPrincipals: ReturnType<typeof composeIdentitySettings>["settingsPrincipals"];
  presentationRepo: ReturnType<typeof composeIdentitySettings>["presentationRepo"];
  settingsRepo: ReturnType<typeof composeIdentitySettings>["settingsRepo"];
  settingsReady: ReturnType<typeof composeIdentitySettings>["settingsReady"];
  assistantSettingsReady: ReturnType<typeof composeIdentitySettings>["assistantSettingsReady"];
  seoReady: ReturnType<typeof composeIdentitySettings>["seoReady"];
  siteAssistantSecretKeyring: ReturnType<typeof composeSiteKeysMembers>["siteAssistantSecretKeyring"];
  siteAssistantSecretSealer: ReturnType<typeof composeSiteKeysMembers>["siteAssistantSecretSealer"];
  siteAssistantCredentialRepo: ReturnType<typeof composeAssistantCredentials>["siteAssistantCredentialRepo"];
  siteReferenceRepo: ReturnType<typeof composeAssistantCredentials>["siteReferenceRepo"];
  externalMcpServerRepo: ReturnType<typeof composeAssistantCredentials>["externalMcpServerRepo"];
  siteThemes: ReturnType<typeof composePublishingStoresThemes>["siteThemes"];
  seoDeps: ReturnType<typeof composePreAssembly>["seoDeps"];
  sitemapService: ReturnType<typeof composePreAssembly>["sitemapService"];
  agentPluginMcp: ReturnType<typeof composePreAssembly>["agentPluginMcp"];
  routeDeps: () => (NewsletterRouteDeps & AdminCommandSurfaceDeps);
}

interface RouteDepsExternalMcpOAuthRequired {
  resolvedSiteBinding: ReturnType<typeof composeAgentPluginBootstrap>["resolvedSiteBinding"];
  agentPluginLayout: ReturnType<typeof composeAgentPluginBootstrap>["agentPluginLayout"];
  workspaceId: string;
  clock: ReturnType<typeof composeStoreBasics>["clock"];
  identity: ReturnType<typeof composeIdentitySettings>["identity"];
  siteAssistantSecretKeyring: ReturnType<typeof composeSiteKeysMembers>["siteAssistantSecretKeyring"];
  siteAssistantSecretSealer: ReturnType<typeof composeSiteKeysMembers>["siteAssistantSecretSealer"];
  externalMcpServerRepo: ReturnType<typeof composeAssistantCredentials>["externalMcpServerRepo"];
  externalMcpOAuthDevices: ReturnType<typeof composeAssistantCredentials>["externalMcpOAuthDevices"];
  siteReferenceRepo: ReturnType<typeof composeAssistantCredentials>["siteReferenceRepo"];
  projectSiteId: Awaited<ReturnType<typeof composeProviderConfig>>["siteId"];
  projectStore: Awaited<ReturnType<typeof composeProviderConfig>>["projectStore"];
  externalMcpOAuthHttpPorts: ReturnType<typeof composeOutboundConnections>["externalMcpOAuthHttpPorts"];
  derivedPublicOrigin: ReturnType<typeof composeOutboundConnections>["derivedPublicOrigin"];
  agentPluginMcp: ReturnType<typeof composePreAssembly>["agentPluginMcp"];
  routeDeps: () => (NewsletterRouteDeps & AdminCommandSurfaceDeps);
}

interface RouteDepsExecutionPluginsRequired {
  kernel: SiteStore["content"];
  workspaceId: string;
  analyticsSettingsReady: ReturnType<typeof composeIdentitySettings>["analyticsSettingsReady"];
  executionSettingsReady: ReturnType<typeof composeIdentitySettings>["executionSettingsReady"];
  settingsUiTabsReady: ReturnType<typeof composeIdentitySettings>["settingsUiTabsReady"];
  siteTitleReady: ReturnType<typeof composeIdentitySettings>["siteTitleReady"];
  formCollectionProviders: () => ReturnType<typeof createFormCollectionRegistry>;
  siteConsentReady: ReturnType<typeof composePreAssembly>["siteConsentReady"];
  pluginExports: ReturnType<typeof composePreAssembly>["pluginExports"];
}

/** Switching "Always on" off closes the processes already up; a busy one closes after its answer. */
async function closingLiveChatsWhenOff<T>({ input, done }: { input: { namespace: string; key: string; value: unknown; callerPrincipalId: string }; done: Promise<T> }): Promise<T> {
  const result = await done;
  if (input.namespace === ASSISTANT_LIVE_CHATS_NAMESPACE && input.key === ASSISTANT_ALWAYS_ON_KEY && input.value === false) {
    await closeAssistantLiveChats({ principalId: input.callerPrincipalId, body: { everyone: true } });
  }
  return result;
}

export function routeDepsAssistantSettings(required: RouteDepsAssistantSettingsRequired, _optional = {}): Pick<NewsletterRouteDeps & AdminCommandSurfaceDeps, "presentationRepo" | "settingsRepo" | "getEffective" | "set" | "instructionsNamespace" | "seoReady" | "seoDeps" | "sitemapService" | "settingsReady" | "assistantSettingsReady" | "visitorToolsManagement" | "adminAssistantEnabled" | "agentPauseGate" | "siteAssistantCredentialRepo" | "siteAssistantSecretSealer" | "siteAssistantSecretKeyring" | "databaseTransferChatSnapshot" | "databaseTransferDestinationStore" | "adminExecutionCredentialRepo" | "mediaProviderCredentialRepo" | "externalMcpServerRepo" | "bundledSourceRoot" | "mcp" | "preferences" | "providerFaces" | "notifyRosterChanged" | "builtInExternalMcpServerIds" | "externalMcpToolApprovalRepo"> {
  const { agentPluginLayout, kernel, workspaceId, chat, clock, idGen, identity, settingsPrincipals, presentationRepo, settingsRepo, settingsReady, assistantSettingsReady, seoReady, siteAssistantSecretKeyring, siteAssistantSecretSealer, siteAssistantCredentialRepo, externalMcpServerRepo, siteReferenceRepo, siteThemes, seoDeps, sitemapService, agentPluginMcp, routeDeps } = required;
  // See `routes/types.ts`'s `adminAssistantEnabled` field doc — read once here, mirroring
  // `apps/website/src/server/runtime/composition/app.ts`'s `createRouteDeps()`.
  const adminAssistantEnabled = isAdminAssistantEnabled();
  // The resume hold lives in the content store so it outlives the restart that flips the switch.
  const agentPauseGate = createAgentPauseGate({ store: sqlAgentPauseHoldStore({ kernel: kernel as KyselyKernel<unknown> }), workspaceId,
    assistantEnabled: () => adminAssistantEnabled, clock });
  // Boot IS the switch-off transition (the env var is read once per process), so the hold is recorded
  // here, in the readiness every route awaits, not lazily by whichever worker happens to tick first.
  const assistantReadyWithHold = assistantSettingsReady.then(async (ready) => { await agentPauseGate.recordSwitchState(); return ready; });
  // A failed settings registration rejects this new leaf before any route awaits it: observed at once
  // so the failure is not an unhandled rejection; every consumer still receives the rejection.
  observed({ promise: assistantReadyWithHold });
  return {
    presentationRepo,
    settingsRepo,
    getEffective,
    set: (required, optional) => closingLiveChatsWhenOff({ input: required.input, done: set(required, {
      ...optional,
      preparePreviewSwitcherWrite: async write => preparePreviewSwitcherWrite({ write, themes: siteThemes, workspaceId: workspaceId, activeThemeId: await resolveActiveThemeId({ presentationRepo, workspaceId: workspaceId }) }),
      canEnablePublicAssistant: async ({ workspaceId }) => (await resolvePublicAssistantAvailability({
        repo: siteAssistantCredentialRepo, sealer: siteAssistantSecretSealer, workspaceId,
      })).ready,
    }) }),
    instructionsNamespace: INSTRUCTIONS_NAMESPACE,
    seoReady,
    seoDeps,
    sitemapService,
    settingsReady,
    assistantSettingsReady: assistantReadyWithHold,
    visitorToolsManagement: composeVisitorToolsManagement({ workspaceId, ready: assistantSettingsReady,
      settings: { repo: settingsRepo, clock, ids: idGen, authorize: identity.authorize, principals: settingsPrincipals } }),
    adminAssistantEnabled,
    agentPauseGate,
    siteAssistantCredentialRepo,
    siteAssistantSecretSealer,
    siteAssistantSecretKeyring,
    // Transfer uses this composition's exact chat store, including any TOVU_CHAT_DB override.
    // Online backup includes WAL writes; copying the database file alone would silently omit them.
    databaseTransferChatSnapshot: () => captureChatBackup({ source: chat }),
    databaseTransferDestinationStore: new SealedDatabaseDestinationStore({ repo: siteReferenceRepo, sealer: siteAssistantSecretSealer, keyring: siteAssistantSecretKeyring }),
    // The ADMIN's own BYOK credential store — reuses the SAME sealer/keyring instances just above
    // (see `routes/types.ts`'s `adminExecutionCredentialRepo` doc for why one shared sealing
    // capability is correct here rather than a third `EnvOrFileKeyring` instance).
    adminExecutionCredentialRepo: new SqlAdminExecutionCredentialRepo(kernel),
    // Same shared sealer/keyring again — one sealing capability across all three credential tables.
    mediaProviderCredentialRepo: new SqlMediaProviderCredentialRepo({ kernel, idGen }),
    externalMcpServerRepo,
    bundledSourceRoot: bundledAgentPluginsDir(),
    mcp: agentPluginMcp,
    preferences: composeAgentPluginPreferences({ settings: { repo: settingsRepo, clock, ids: idGen, authorize: identity.authorize, principals: settingsPrincipals }, read: getEffective, write: (required, optional) => routeDeps().set(required, optional) }),
    providerFaces: composePluginProviderFaces({ workspaceRoot: () => agentPluginLayout.forWorkspace({ workspaceId }).root }),
    notifyRosterChanged: notifyExternalMcpRosterChanged,
    builtInExternalMcpServerIds: readBuiltInExternalMcpServerIds({ env: process.env }),
    externalMcpToolApprovalRepo: new SqliteExternalMcpToolApprovalRepo({ store: kernel }),
  };
}

export function routeDepsExternalMcpOAuth(required: RouteDepsExternalMcpOAuthRequired, _optional = {}): Pick<NewsletterRouteDeps & AdminCommandSurfaceDeps, "externalMcpOAuth" | "externalMcpOAuthDevices" | "derivedPublicOrigin" | "passkeyOrigin"> {
  const { resolvedSiteBinding, agentPluginLayout, workspaceId, clock, identity, siteAssistantSecretKeyring, siteAssistantSecretSealer, externalMcpServerRepo, externalMcpOAuthDevices, siteReferenceRepo, projectSiteId, projectStore, externalMcpOAuthHttpPorts, derivedPublicOrigin, agentPluginMcp, routeDeps } = required;
  return {
    /**
     * ADR-058 sealing again, one more consumer: the OAuth subsystem for `authMode: "oauth"`
     * external MCP connections. Built HERE rather than inside `modules/external-mcp.ts` because its
     * device begin/poll must use the same durable store. Redirect state carries its own encrypted
     * verifier and binding between the daemon and the callback, using this root's site key.
     * See `routes/types.ts`'s `externalMcpOAuthDevices` doc for the shared store's lifetime.
     */
    externalMcpOAuth: createExternalMcpOAuthService({ signInLink: hostedMcpSignInLink,
      httpPorts: externalMcpOAuthHttpPorts,
      workspaceId,
      repo: externalMcpServerRepo,
      sealer: siteAssistantSecretSealer,
      keyring: siteAssistantSecretKeyring,
      clock,
      devices: externalMcpOAuthDevices,
      ...compositionSharedOAuth({ resolvedSiteBinding, workspaceId, clock, identity, siteAssistantSecretKeyring, siteAssistantSecretSealer, siteReferenceRepo, projectSiteId, projectStore }),
      onConnected: createApplyConnectDefaults({ agentPluginLayout, workspaceId, repo: externalMcpServerRepo, applyAccess: input => routeDeps().mcp.applyAccess(input), clock, notifyRosterChanged: notifyExternalMcpRosterChanged, projections: agentPluginMcp.projections, classifyError: agentPluginMcp.classifyError }),
    }),
    externalMcpOAuthDevices,
    // See `routes/types.ts`'s `derivedPublicOrigin` doc; computed above with the plugin connection seams.
    derivedPublicOrigin,
    passkeyOrigin: process.env.TOVU_PUBLIC_URL,
  };
}

export function routeDepsExecutionPlugins(required: RouteDepsExecutionPluginsRequired, _optional = {}): Pick<NewsletterRouteDeps & AdminCommandSurfaceDeps, "executionSettingsReady" | "settingsUiTabsReady" | "analyticsSettingsReady" | "siteTitleReady" | "siteConsentReady" | "consentStore" | "publicPageSecurityHeaders" | "pluginExportHosts"> {
  const { kernel, workspaceId, analyticsSettingsReady, executionSettingsReady, settingsUiTabsReady, siteTitleReady, formCollectionProviders, siteConsentReady, pluginExports } = required;
  return {
    // Same shared sealer/keyring once more — see the note above the BYOK repo.
    executionSettingsReady,
    settingsUiTabsReady,
    analyticsSettingsReady,
    siteTitleReady,
    siteConsentReady,
    consentStore: createSiteConsentStore({ tables: { revisions: "site_consent_revisions", heads: "site_consent_heads" }, kernel, workspaceId }),
    publicPageSecurityHeaders: () => publicPageSecurityHeaders({ formCollectionProviders: () => formCollectionProviders() }),
    pluginExportHosts: () => pluginExports.declaredHosts({ workspaceId }),
  };
}
