import { routingDescriptor } from "../../features/forms/notification-routing.js";
import { blockDescriptor } from "../../features/widgets/block-tools.js";
// Before any catalog module: the hosting plugins ship from @jini-ai/agent-plugins (see the fixture).
import "#src/features/agent-plugins/__tests__/fixtures/composed-bundle-env";
import { agentPluginGuidanceRisk } from "@jini-ai/agent-plugins/site/tool-catalog";
import { consentAgentToolCatalog } from '@jini-ai/cookie-consent/site/tool-registrations';
import { createObservabilityAgentToolCatalog } from '@jini-ai/observability/tool-registrations';
import { projectKeysCatalog } from "#src/features/project-keys/host-bindings";
import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { testSiteLayoutContext } from "#src/__tests__/fixtures/site-layout-context";
import { buildRegistrations as buildIdentityPolicyPermissionRegistrations } from "@jini-ai/user-management/identity/permission-list-tool";
import { localAccessAgentToolCatalog } from "../../features/settings/local-access-tools.js";
import { serverLogsAgentToolCatalog } from "@jini-ai/observability/server-logs/agent-tools";
import { createMediaViewVideoCatalog } from "@jini-ai/cms/media/site/view-video-tool";
const mediaVideoCatalog = createMediaViewVideoCatalog({ mediaAssetReadToolId: "content_read.media_asset" });
import { catalog as agentPluginsInstallCatalog } from "../../features/agent-plugins/install-tool.js";
import { createAutomaticPluginRuns, agentPluginGuidanceCatalog } from "../../features/agent-plugins/automatic-agent-plugins.js";
import { buildConfirmedAssistantToolRegistrations } from "./fixtures/confirmed-registrations.js";
import { createContributionRegistry, createToolRegistry, resolveHostReadRefs, type ToolExecutionContext, type ToolRegistration, type AgentToolDefinition as AgentToolDefinition } from "@jini-ai/core";
import type { ToolContributor as OwnedToolContributor, DerivedToolContributor as OwnedDerivedToolContributor } from "#src/assistant/index";
import { postPreviewAgentToolCatalog } from "../../features/post/preview-tool.js";
// Jini builds this entry inside its registration factory, so read it from there with Tovu's host policy.
const identityPolicyPermissionsCatalog: AgentToolDefinition[] = buildIdentityPolicyPermissionRegistrations({
  deps: {} as Parameters<typeof buildIdentityPolicyPermissionRegistrations>[0]["deps"],
  policy: { permission: "role.manage", policyReadToolId: "content_read.identity_policy" },
}).map(({ descriptor }) => ({
  name: descriptor.id, description: descriptor.description!, inputSchema: descriptor.inputSchema as AgentToolDefinition["inputSchema"],
  sideEffects: "none", authorization: { permission: "role.manage" },
}));

import { sitesReadAgentToolCatalog as sitesListCatalog } from "../../features/sites/agent-tools.js";
import { catalog as publishDisconnectCatalog } from "@jini-ai/cms/publish/content/disconnect-tool";
import { catalog as themePagePublishedCatalog } from "../../features/theme/page-publish-tool.js";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import test from "node:test";

import { assertRepairKeywords } from "@jini-ai/core/tool-input-repairs";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createToolExecutor } from "@jini-ai/daemon";

import { adminScreenLinkAgentToolCatalog } from "../admin-screen-link-tool.js";
import { toolGapsAgentToolCatalog } from "../tool-gaps-tool.js";
import { resolveBatchableTools, applyBatchInputs } from "../batch-tool-inputs.js";
import { withPageReadGuidance } from "../content-target-inputs.js";
import { mediaProviderDeleteCatalog, permanentDeleteAgentToolCatalog } from "../../features/permanent-delete/tool-registrations.js";
import { agentPluginConnectDomainCatalog } from "../../features/agent-plugins/tool-registrations.js";
import { databaseTransferAgentToolCatalog } from "../../features/database-transfer/tool-registrations.js";
import { agentPluginSearchToolCatalog } from "@jini-ai/agent-plugins/lifecycle/host-tools";
import { AGENT_PLUGIN_HOST_TOOL_PERMISSIONS, AGENT_PLUGIN_HOST_TOOL_MESSAGES } from "../../features/agent-plugins/host-tool-ports.js";
const agentPluginSearchAgentToolCatalog = agentPluginSearchToolCatalog({ permission: AGENT_PLUGIN_HOST_TOOL_PERMISSIONS.use }, { messages: AGENT_PLUGIN_HOST_TOOL_MESSAGES });
import { buildContentDuplicationAgentToolCatalog } from '@jini-ai/cms/content-duplication/agent-tools';
const contentDuplicationAgentToolCatalog = buildContentDuplicationAgentToolCatalog({ readToolName: 'content_read' });
import { hostPublishContentCatalog } from "../../features/publish-content/tool-registrations.js";
import { trashToolEntityTypes } from "../../features/trash/tool-kinds.js";
import { withPanelVersion } from "../../contracts/core/panel-version.js";
import { trashThemeAgentToolCatalog } from "../../features/theme/trash-theme-tool.js";
import { getTrashItemAgentToolCatalog } from "../../features/trash/trash-item-tool.js";
import { getHostFsFilesAgentToolCatalog } from "../../features/fs-files/tool-registrations.js";
import { createExternalMcpOperationsToolCatalog } from '@jini-ai/mcp/external/operations-tools';
import { externalMcpAgentToolCatalog, EXTERNAL_MCP_HOST_COPY } from "../../features/external-mcp/external-mcp-host-copy.js";
import { askAgentPluginChoice, askChoiceAgentToolCatalog } from "../ask-choice-tool.js";
import { componentCatalogAgentToolCatalog } from "../component-catalog-tool.js";
import { settingsDefinitionAgentToolCatalog } from "../../server/runtime/composition/settings-definition-tools.js";
import { demoA2uiAgentToolCatalog } from "../demo-a2ui-tool.js";
import { demoChoicesAgentToolCatalog } from "../demo-choices-tool.js";
import { demoImageAgentToolCatalog } from "../demo-image-tool.js";
import { externalMcpReauthAgentToolCatalog } from "../external-mcp-reauth-tool.js";
import { renderUiAgentToolCatalog } from "../render-ui-tool.js";
import { commentsAgentToolCatalog } from "@jini-ai/cms/comments";
import { contentTypesAgentToolCatalog } from "@jini-ai/cms/content-types";
import { customCredentialsAgentToolCatalog } from "../../features/custom-credentials/agent-tools.js";
import { credentialSaveCatalog } from "../../features/custom-credentials/credential-save-tool.js";
import { providerStatusAgentToolCatalog } from "../../features/plugin-runtime/provider-status-tool.js";
import { catalog as credentialCopyCatalog } from "../../features/custom-credentials/credential-copy-tool.js";
import { catalog as siteGuideCatalog } from "../../server/runtime/composition/site-guide-tools.js";
import { catalog as agentPauseCatalog } from "../../server/runtime/composition/agent-pause-tools.js";
import { policyGrantDescription } from "../../features/identity/tool-registrations.js";
import { apiKeyToolCatalog } from "../../server/runtime/composition/api-key-tools.js";
import { policyPermissionAgentToolCatalog } from "../../server/runtime/composition/policy-permission-tools.js";
import { assistantProviderSettingsCatalog } from "../../server/runtime/composition/assistant-provider-settings-tools.js";
import { chatConversationCatalog } from "../../server/runtime/composition/chat-conversation-tools.js";
import { chatBulkCatalog } from "../../server/runtime/composition/chat-bulk-tools.js";
import { postAutosaveCatalog } from "../../server/runtime/composition/post-autosave-tools.js";
import { namedPublishPeerCatalog } from "../../server/runtime/composition/named-publish-peer-tools.js";
import { publishBackstopCatalog } from "../../server/runtime/composition/publish-backstop-tools.js";
import { themeOriginalReleaseCatalog } from "../../features/theme/restore-original-release-tool.js";
import { adminStatusCatalog } from "../../server/runtime/composition/admin-status-tools.js";
import { assistantDaemonRestartCatalog, externalMcpGrantsCatalog, SERVER_LOGS_STATUS_SUFFIX } from "../../server/runtime/composition/admin-operations.js";
import { siteUpdateCatalog } from "../../features/site-update/tools.js";
import { storageAgentToolCatalog } from "../../features/storage/agent-tools.js";
import { convertVideoToolDefinition } from "@jini-ai/cms/media";
import { mediaUsageCatalog } from "../../features/media/tool-registrations.js";
import { mediaCaptionsCatalog } from "../../features/media/captions-tool.js";
import { withLargeUploadRouting } from "@jini-ai/cms/media/site/large-upload-routing";
import { LARGE_UPLOAD_ROUTING } from "../../features/media/large-upload-routing-copy.js";
import { withMediaDescriptionGuidance } from "../media-description-guidance.js";
import { assistantHistoryToolCatalog } from "@jini-ai/chat/store/runtime";
import { getDatabaseAgentToolCatalog } from "../../features/database/agent-tools.js";
import { emailTemplatesAgentToolCatalog } from "../../features/email-templates/tool-registrations.js";
import { domainDnsAgentToolCatalog } from "@jini-ai/devops/dns/site/tools";
import { dnsChangeAgentToolCatalog } from "@jini-ai/devops/dns/site/dns-tools";
import { mailDnsAgentToolCatalog } from "@jini-ai/devops/dns/site/mail-dns-tools";
import { getDeployOpsAgentToolCatalog } from "../../features/deployments/deploy-ops/agent-tools.js";
import { deploymentsAgentToolCatalog } from "@jini-ai/devops/deploy/site/agent-tools";
import { staticPublishAgentToolCatalog } from "../../features/deployments/publish-agent-tools.js";
import { publishHistoryCatalog } from "../../features/deployments/publish-history-read.js";
import { entriesAgentToolCatalog } from "@jini-ai/cms/entries";
import { pagesAgentToolCatalog } from "#src/features/pages/tool-host";
import { pluginAgentToolCatalog, pluginsInstallCatalog, pluginSourceAgentToolCatalog } from "../../features/plugin-runtime/plugin-host-copy.js";
import { catalog as skillsInstallCatalog } from "@jini-ai/agentic/skills/site/install-tool";
import { skillsManageCatalog } from "../../features/skills/manage-tools.js";
import { fsCustomRootCatalog } from "../../features/fs-files/custom-root-tool.js";
import { pluginPreviewCatalog } from "../../features/plugin-runtime/preview-tool.js";
import { publishCredentialVerifyCatalog } from "../../features/deployments/publish-credential-verify-tool.js";
import { themeSaveOriginalCatalog } from "../../features/theme/save-original-tool.js";
import { postAgentToolCatalog } from "#src/features/post/post-catalog-host";
import { recoveryAgentToolCatalog } from "../../features/recovery/tool-copy.js";
import { getSettingsAgentToolCatalog } from "@jini-ai/core/settings";
import { settingsResetCatalog } from "../../features/settings/reset-tool.js";
import { uiLocalesAgentToolCatalog } from "@jini-ai/cms/settings/site/ui-locales-tool";
import { siteInspectionAgentToolCatalog } from "#src/features/site-inspection/catalog-host";
import { sitesAgentToolCatalog } from "../../features/sites/index.js";
import { sitesAdminCatalog } from "../../features/sites/agent-tools.js";
import { siteBackupAgentToolCatalog } from "../../features/site-backup/tool-registrations.js";
import { sourceControlAgentToolCatalog } from "../../features/source-control/tool-registrations.js";
import { siteEvidenceAgentToolCatalog } from "@jini-ai/observability/web-evidence/agent-tools";
import { webAgentToolCatalog } from "../../features/web/agent-tools.js";
import { webScreenshotAgentToolCatalog } from "../../features/web-screenshot/catalog-host.js";
import { taxonomyAgentToolCatalog } from "../../features/taxonomy/tool-registrations.js";
import { getWorkspaceAgentToolCatalog } from "@jini-ai/cms/workspace";
import { formsAgentToolCatalog } from "@jini-ai/cms/forms";
import { identityAgentToolCatalog } from "@jini-ai/user-management/server";
import { USER_CREATE_DESCRIPTION_SUFFIX, withoutPassword } from "@jini-ai/user-management/identity/tool-registrations";
import { eventDirectoryTool } from "../../features/webhooks/event-directory.js";
import { getWebhooksAgentToolCatalog } from "@jini-ai/integrations/webhooks/tools";
import { getThemesAgentToolCatalog } from "../../features/theme/agent-tools.js";
import { heldBackCatalog } from "../../features/theme/tool-registrations.js";
import { setActiveThemeAgentToolCatalog } from "../../features/theme/set-active-theme-tool.js";
import { previewSwitcherAgentToolCatalog } from "../../features/theme/preview-switcher-tools.js";
import { duplicateThemeAgentToolCatalog } from "../../features/theme/duplicate-theme-tool.js";
import { importThemeFileAgentToolCatalog } from "../../features/theme/import-theme-file-tool.js";
import { buildFilesCopyAgentToolCatalog } from '@jini-ai/cms/asset-transfer/copy-tool';
import { ASSET_SOURCE_SCHEMA } from '#src/features/asset-transfer/asset-sources';
import { FS_FILES_READ_PERMISSION } from '@jini-ai/cms/fs-files/agent-tools';
const filesCopyAgentToolCatalog = buildFilesCopyAgentToolCatalog({ sourceSchema: ASSET_SOURCE_SCHEMA, fsReadPermission: FS_FILES_READ_PERMISSION });
import { buildImageTransformAgentToolCatalog } from '@jini-ai/cms/media/site-transform/tool';
const imageTransformAgentToolCatalog = buildImageTransformAgentToolCatalog({ sourceSchema: ASSET_SOURCE_SCHEMA, fsReadPermission: FS_FILES_READ_PERMISSION });
import { getChangeSetsAgentToolCatalog } from "../../features/change-sets/tool-registrations.js";
import { mediaAgentToolCatalog } from "@jini-ai/cms/media";
import { buildMediaGenerationAgentToolCatalog } from "@jini-ai/cms/media/site-generation/agent-tools";
import { IMAGE_MODEL_IDS, imageModelIdsFrom } from "@jini-ai/integrations/media-providers/catalog";
// The published model enum is derived from the deps' live provider registry (`toAssistantRegistryDeps`
// composes the host registry, which carries provider-plugin models such as xAI's), else the built-in
// projection — the same rule `buildMediaGenerationRegistrations` applies.
function fixtureImageModelIds(): readonly string[] {
  const registry = toAssistantRegistryDeps({ routeDeps: fakeRouteDeps() }).mediaProviderRegistry;
  return registry === undefined ? IMAGE_MODEL_IDS : imageModelIdsFrom({ catalog: registry });
}
const mediaGenerationAgentToolCatalog = () => buildMediaGenerationAgentToolCatalog({ imageModelIds: fixtureImageModelIds(), mediaAssetReadToolId: "content_read.media_asset" });
import { mediaProvidersAgentToolCatalog } from "@jini-ai/cms/media/site-generation/providers-tools";
import { mediaImportAgentToolCatalog } from "../../features/media-import/tool-registrations.js";
import { buildMediaViewImageCatalog } from "../../features/media/tool-registrations.js";
import { contentStatsAgentToolCatalog } from "@jini-ai/cms/posts/content-stats-tool";
import { mailStatusAgentToolCatalog } from "@jini-ai/user-management/mail/status/agent-tools";
import { mailProviderAgentToolCatalog } from "@jini-ai/user-management/mail/status/provider-agent-tools";
import { withSiteTitleFacts } from "../../features/settings/site-title-read-tools.js";
import { withVisitorAssistantSettings } from "../../features/settings/visitor-assistant-settings-tools.js";
import { describeVisitorTool } from "@jini-ai/cms/settings/site/visitor-tools-registrations";
import { VISITOR_TOOLS_TOOL_HOST_POLICY } from "../../features/settings/visitor-tools-agent-tools.js";
import { mailDeliveryAgentToolCatalog } from "@jini-ai/user-management/mail/status/delivery-agent-tools";
import { analyticsAgentToolCatalog } from "@jini-ai/analytics/site/agent-tools";
import { stalePagesCatalog } from "#src/features/seo/tool-registrations";
import { membersAgentToolCatalog } from "@jini-ai/user-management/members/agent-tools";
import { menusAgentToolCatalog } from "@jini-ai/cms/navigation";
import { newsletterAgentToolCatalog } from "@jini-ai/user-management/newsletter/agent-tools";
import { newsletterDeliveryAgentToolCatalog } from "@jini-ai/user-management/newsletter/delivery/tool-registrations";
import { newsletterImportCatalog } from "../../features/newsletter/import-tool.js";
import { getRedirectsAgentToolCatalog } from "@jini-ai/cms/redirects";
import { buildTrashAgentToolCatalog } from "@jini-ai/cms/trash";
import { trashListDescription } from "../../features/trash/tool-registrations.js";
import { getSeoAgentToolCatalog } from "@jini-ai/cms/seo";
import { catalog as searchAgentToolCatalog } from "@jini-ai/search/tools";
import { catalog as commerceStatusCatalog, commerceCatalogToolCatalog } from "@jini-ai/commerce/tools";
import { commerceResolutionToolCatalog } from "@jini-ai/commerce/payments/tools";
import { widgetsAgentToolCatalog } from "@jini-ai/cms/widgets";
import type { ContentTypeRecord } from "@jini-ai/cms/content-types";
import { createRouteDeps } from "../../server/runtime/composition/app.js";
import { buildToolCatalogQuery } from "../tool-catalog-query.js";
import { assertRiskMetadataIsWirable } from "./fixtures/risk-metadata.js";
import { type RegistryDepsWithoutLimiter, toAssistantRegistryDeps } from "#src/assistant/__tests__/fixtures/registry-deps";

import { installFirstPartyToolContributors } from "../../server/runtime/composition/tool-catalog-manifest.js";
import { createRetiredReadToolIdRewriter, RETIRED_READ_TOOL_TO_CARD } from "../content-read-tool.js";
import { contentReadVocabulary } from "#src/contracts/core/tool-metadata/content-read";
import { publishedCatalogDescriptor } from "./fixtures/published-catalog-descriptor.js";
import { createCommandSurface } from '@jini-ai/mcp';
import { buildBaseSystemOverlay } from '../../server/inbound/assistant/assistant-system-overlay.js';
import { readFileSync } from 'node:fs';
import { join as joinPath } from 'node:path';
import { bundledAgentPluginsDir } from '#src/platform/site-dir/product-root';

const contributions = {
  contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedToolContributor }) => contribution.domain }),
  derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedDerivedToolContributor }) => contribution.domain }),
};

// Explicit contributor installation: see ../tool-contribution-registry.ts.
contributions.contributors.clear({});
installFirstPartyToolContributors({ contributions });
// Roots supply the run-bound handler separately; its risk declaration participates in these checks.
contributions.contributors.register({ contribution: { domain: 'agent-plugin-guidance', build: () => [], risk: agentPluginGuidanceRisk } });

/**
 * @file The model-facing contract half of `tool-registrations.ts` — companion to
 * `tool-registrations.authorization.test.ts`, which covers the ADR-021 half.
 *
 * Three things are pinned here:
 * 1. every wired tool publishes an `inputSchema`, and a rejected call returns it so the model can
 *    self-correct in one turn rather than guessing the shape;
 * 2. risk metadata is cross-checked, not trusted as declared — a catalog entry cannot downgrade its
 *    own `sideEffects`, and an unclassified tool is refused rather than assumed safe;
 * 3. no tool whose `actorClassRule` demands human confirmation can be wired while Tovu has no
 *    confirmation transport — the guard that keeps `requiresConfirmation` being unset safe.
 */

const WORKSPACE_ID = "ws-tools";
const PRINCIPAL_ID = "principal-under-test";

/** A `RouteDeps` stand-in carrying only the fields `contentTypesDeps()` reads. Permissive by design — authorization is the sibling file's subject. */
function fakeRouteDeps(existing?: ContentTypeRecord) {
  const deps = testSiteLayoutContext({
    workspaceId: WORKSPACE_ID,
    clock: { nowMs() { return Date.parse(this.nowIso()); }, nowIso: () => "2026-07-29T00:00:00.000Z" },
    idGen: { newId: () => "id-1" },
    authorize: async () => ({ allowed: true, reason: "matched" }),
    contentTypeRepo: {
      save: async () => {},
      appendRevision: async () => {},
      findByKey: async () => existing ?? null,
      listByWorkspace: async () => (existing ? [existing] : []),
      transaction: async <T>({ fn }: { fn: () => Promise<T> }) => fn(),
    },
    contentTypeIndexProvisioner: {
      provisionIndexesForNewContentType: async () => {},
      applyFieldIndexTransitions: async () => {},
      tearDownAllIndexesForContentType: async () => {},
    },
    outbox: { enqueue: async () => {} },
    // Catalog construction binds the SEO host port; these cases never execute SEO.
    seoDeps: { dispatch: async () => { throw new Error("SEO is outside this fixture"); } },
  });
  return deps as unknown as RegistryDepsWithoutLimiter;
}

function executionContext(input: Record<string, unknown>): ToolExecutionContext {
  return { executionId: "exec-1", principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, input, signal: new AbortController().signal };
}

function registrationsById(existing?: ContentTypeRecord): Map<string, ToolRegistration> {
  const routeDeps = fakeRouteDeps(existing);
  // Both production roots add this run-scoped registration after the static contributions.
  const guidance = createAutomaticPluginRuns({ askAgentPluginChoice, deps: createRouteDeps(), surfaces: { surfaceExchanges: createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }) } });
  return new Map([...buildConfirmedAssistantToolRegistrations({ routeDeps: toAssistantRegistryDeps({ routeDeps }), options: { contributions } }), guidance.loadRegistration].map((r) => [r.descriptor.id, r]));
}

function checkedToolGuidance(tool: { id: string; inputSchema?: unknown; description?: string }) {
  const schema = tool.inputSchema as { properties?: Record<string, { description?: string }> } | undefined;
  const fields = schema?.properties ?? {};
  const guidance = [tool.description, ...Object.values(fields).map(field => field.description)].join('\n');
  // Explicit argument/parameter references are inputs; return-shape names are not.
  for (const match of guidance.matchAll(/(?:argument|parameter)\s+[`"'](\w+)[`"']|[`"'](\w+)[`"']\s+(?:argument|parameter)/g)) {
    assert.ok(Object.hasOwn(fields, match[1] ?? match[2]!), `${tool.id}: ${match[0]}`);
  }
  return guidance;
}

test('every tool description and explicit prompt call names only declared input arguments', () => {
  const descriptors = [...registrationsById().values()].map(tool => tool.descriptor).concat(createCommandSurface({ commands: [], dispatch: () => undefined }).providerTools);
  const byId = new Map(descriptors.map(tool => [tool.id, tool]));
  const playbook = readFileSync(joinPath(bundledAgentPluginsDir({}, { env: {} }), 'how-tovu-works', 'skills', 'how-tovu-works', 'SKILL.md'), 'utf8');
  const prompts = [buildBaseSystemOverlay({ bashProhibitionEnabled: false }), buildBaseSystemOverlay({ bashProhibitionEnabled: true }), buildBaseSystemOverlay({ bashProhibitionEnabled: false }, { nativeToolAccess: true }), playbook];
  for (const tool of descriptors) prompts.push(checkedToolGuidance(tool));
  // Check JSON call examples in descriptions AND the injected system guidance against the target,
  // rather than the tool that happens to mention it. Prose without a call is checked above.
  for (const text of prompts) for (const match of text.matchAll(/\b([a-z][a-z_0-9.]*)\(\s*(\{[^{}]*\})\s*\)/g)) {
    const target = byId.get(match[1]!);
    if (!target) continue; // Native/external tools have their own schemas outside this catalog.
    let args: Record<string, unknown>;
    try { args = JSON.parse(match[2]!); } catch { continue; } // Non-JSON illustrations are prose.
    const schema = target.inputSchema as { properties?: object; additionalProperties?: boolean };
    if (schema.additionalProperties !== false) continue;
    for (const key of Object.keys(args)) assert.ok(Object.hasOwn(schema.properties ?? {}, key), `${target.id}: example advertises ${key}`);
  }
});

/** The one registration under test, asserted present so no call site needs a non-null assertion. */
function wiredRegistration(toolId: string, existing?: ContentTypeRecord): ToolRegistration {
  const found = registrationsById(existing).get(toolId);
  assert.ok(found, `expected '${toolId}' to be wired`);
  return found;
}

/**
 * Every wired domain's declared catalog, keyed independently of the assembled registrations.
 * Cross-checking registered domain keys catches a missing catalog entry before per-tool assertions
 * silently omit it. Contributors are enumerable; private DOMAIN_SLICES-only domains and derived
 * post-processing tools require a hand-maintained fallback.
 * Catalog-local AgentToolDefinition types have differing required fields (for example inputSchema
 * and actorClassRule), so structural casts adapt them to this map's common catalog type.
 */
const CATALOGS_BY_DOMAIN: Record<string, readonly AgentToolDefinition[]> = {
  observability: createObservabilityAgentToolCatalog({}),
  "project-keys": projectKeysCatalog,
  "local-access": localAccessAgentToolCatalog,
  consent: consentAgentToolCatalog,
  "settings-definitions": settingsDefinitionAgentToolCatalog,
  "tool-gaps": toolGapsAgentToolCatalog,
  "content-stats": contentStatsAgentToolCatalog as unknown as AgentToolDefinition[],
  analytics: analyticsAgentToolCatalog as unknown as AgentToolDefinition[],
  "stale-pages": stalePagesCatalog,
  commerce: [...commerceStatusCatalog, ...commerceCatalogToolCatalog, ...commerceResolutionToolCatalog] as unknown as AgentToolDefinition[],
  "system-mail": mailStatusAgentToolCatalog as unknown as AgentToolDefinition[],
  "system-mail-providers": mailProviderAgentToolCatalog as unknown as AgentToolDefinition[],
  // The package writes the list and configure descriptions over this catalog: the same real helper.
  "visitor-tools": VISITOR_TOOLS_TOOL_HOST_POLICY.catalog.map((tool) => describeVisitorTool({ tool, metadata: VISITOR_TOOLS_TOOL_HOST_POLICY.toolMetadata })),
  "system-mail-delivery": mailDeliveryAgentToolCatalog as unknown as AgentToolDefinition[],
  "post-preview": postPreviewAgentToolCatalog,
  "identity-policy-list-permissions": identityPolicyPermissionsCatalog as unknown as AgentToolDefinition[],
  "sites-list": sitesListCatalog as unknown as AgentToolDefinition[],
  "publish-content-disconnect": publishDisconnectCatalog as unknown as AgentToolDefinition[],
  "theme-set-page-published": themePagePublishedCatalog as unknown as AgentToolDefinition[],

  "permanent-delete": permanentDeleteAgentToolCatalog,
  "media-usage": mediaUsageCatalog,
  "media-captions": mediaCaptionsCatalog,
  "sites-admin": sitesAdminCatalog,
  "theme-held-back": heldBackCatalog,
  "media-provider-delete": mediaProviderDeleteCatalog,
  "domain-dns": [...domainDnsAgentToolCatalog, ...dnsChangeAgentToolCatalog, ...mailDnsAgentToolCatalog] as unknown as AgentToolDefinition[],
  "email-templates": emailTemplatesAgentToolCatalog,
  "content-types": contentTypesAgentToolCatalog,
  forms: formsAgentToolCatalog,
  identity: identityAgentToolCatalog,
  "api-key-access": apiKeyToolCatalog,
  "policy-permissions": policyPermissionAgentToolCatalog,
  comments: commentsAgentToolCatalog,
  members: membersAgentToolCatalog,
  // The host's own subscriber import replaces the package's entry of the same name.
  newsletter: newsletterAgentToolCatalog.filter((tool) => tool.name !== "newsletter_import_subscriptions"),
  "newsletter-delivery": newsletterDeliveryAgentToolCatalog,
  "newsletter-import": newsletterImportCatalog as unknown as AgentToolDefinition[],
  // `media_convert_video` is Jini-owned and wired whenever the host injects a transcoder (the manifest does).
  media: [...mediaAgentToolCatalog, convertVideoToolDefinition],
  widgets: widgetsAgentToolCatalog,
  menus: menusAgentToolCatalog,
  database: getDatabaseAgentToolCatalog() as unknown as AgentToolDefinition[],
  recovery: recoveryAgentToolCatalog as unknown as AgentToolDefinition[],
  plugins: pluginAgentToolCatalog as unknown as AgentToolDefinition[],
  "plugins-install": pluginsInstallCatalog,
  'plugin-source': pluginSourceAgentToolCatalog,
  "skills-install": skillsInstallCatalog,
  "skills-manage": skillsManageCatalog as unknown as AgentToolDefinition[],
  "fs-custom-root": fsCustomRootCatalog as unknown as AgentToolDefinition[],
  "plugin-preview": pluginPreviewCatalog as unknown as AgentToolDefinition[],
  "publish-credential-verify": publishCredentialVerifyCatalog as unknown as AgentToolDefinition[],
  "theme-save-original": themeSaveOriginalCatalog as unknown as AgentToolDefinition[],
  "theme-original-release": [...themeOriginalReleaseCatalog],
  workspace: getWorkspaceAgentToolCatalog() as unknown as AgentToolDefinition[],
  // The package still lists `settings_reset` as never wired, with no inputSchema. Tovu wires its own,
  // so the host entry goes first: `catalogEntry` takes the first match.
  settings: [...settingsResetCatalog, ...getSettingsAgentToolCatalog()] as unknown as AgentToolDefinition[],
  "settings-ui-locales": uiLocalesAgentToolCatalog as unknown as AgentToolDefinition[],
  entries: entriesAgentToolCatalog as unknown as AgentToolDefinition[],
  taxonomy: taxonomyAgentToolCatalog as unknown as AgentToolDefinition[],
  search: searchAgentToolCatalog,
  seo: getSeoAgentToolCatalog() as unknown as AgentToolDefinition[],
  redirects: getRedirectsAgentToolCatalog() as unknown as AgentToolDefinition[],
  "integration-events": [eventDirectoryTool],
  integrations: getWebhooksAgentToolCatalog() as unknown as AgentToolDefinition[],
  post: postAgentToolCatalog as unknown as AgentToolDefinition[],
  themes: getThemesAgentToolCatalog() as unknown as AgentToolDefinition[],
  "theme-set-active": setActiveThemeAgentToolCatalog as unknown as AgentToolDefinition[],
  "theme-preview-switcher": previewSwitcherAgentToolCatalog as unknown as AgentToolDefinition[],
  "theme-duplicate": duplicateThemeAgentToolCatalog as unknown as AgentToolDefinition[],
  "theme-import-file": importThemeFileAgentToolCatalog as unknown as AgentToolDefinition[],
  "files-copy": filesCopyAgentToolCatalog as unknown as AgentToolDefinition[],
  "image-transform": imageTransformAgentToolCatalog as unknown as AgentToolDefinition[],
  "change-sets": getChangeSetsAgentToolCatalog(),
  "deploy-ops": getDeployOpsAgentToolCatalog() as unknown as AgentToolDefinition[],
  deployments: [...deploymentsAgentToolCatalog, ...publishHistoryCatalog] as unknown as AgentToolDefinition[],
  pages: pagesAgentToolCatalog as unknown as AgentToolDefinition[],
  "static-publish": staticPublishAgentToolCatalog as unknown as AgentToolDefinition[],
  "source-control": sourceControlAgentToolCatalog as unknown as AgentToolDefinition[],
  "site-evidence": siteEvidenceAgentToolCatalog as unknown as AgentToolDefinition[],
  "site-inspection": siteInspectionAgentToolCatalog as unknown as AgentToolDefinition[],
  web: webAgentToolCatalog as unknown as AgentToolDefinition[],
  "web-screenshot": webScreenshotAgentToolCatalog as unknown as AgentToolDefinition[],
  sites: sitesAgentToolCatalog as unknown as AgentToolDefinition[],
  "site-backup": siteBackupAgentToolCatalog as unknown as AgentToolDefinition[],
  "custom-credentials": customCredentialsAgentToolCatalog as unknown as AgentToolDefinition[],
  "credential-save": credentialSaveCatalog as unknown as AgentToolDefinition[],
  "credential-copy": credentialCopyCatalog,
  "provider-status": providerStatusAgentToolCatalog,
  "site-guide": [...siteGuideCatalog.values()] as unknown as AgentToolDefinition[],
  // 9ab2fbb4f (H4): `resume_agent_work`, the owner-approved release of the agent-pause hold.
  "agent-pause": [...agentPauseCatalog.values()] as unknown as AgentToolDefinition[],
  "admin-status": [...adminStatusCatalog.values()] as unknown as AgentToolDefinition[],
  "assistant-provider-settings": [...assistantProviderSettingsCatalog],
  "assistant-conversation-settings": [...chatConversationCatalog],
  "assistant-chat-cleanup": [...chatBulkCatalog],
  "post-autosave": [...postAutosaveCatalog.values()],
  "publish-peer-management": [...namedPublishPeerCatalog.values()],
  "publish-backstop": [...publishBackstopCatalog],
  // bf3cea774 (bt2-todos): site-update tools (the runtime is host-composed; the catalog is fixed).
  "site-update": siteUpdateCatalog,
  // eae21fbc5 (ST-15c): `site_storage_report`/`site_storage_cleanup` over the serving storage port.
  "system-storage": storageAgentToolCatalog as unknown as AgentToolDefinition[],
  "assistant-history": [...assistantHistoryToolCatalog.values()],
  "media-generation": mediaGenerationAgentToolCatalog() as unknown as AgentToolDefinition[],
  "media-providers": mediaProvidersAgentToolCatalog as unknown as AgentToolDefinition[],
  "media-import": mediaImportAgentToolCatalog as unknown as AgentToolDefinition[],
  // admin-operations.ts adds the supervised-daemon restart beside Jini's log reader.
  "system-server-logs": [...serverLogsAgentToolCatalog as unknown as AgentToolDefinition[], ...assistantDaemonRestartCatalog],
  "external-mcp-grants": externalMcpGrantsCatalog,
  "media-video-view": mediaVideoCatalog as unknown as AgentToolDefinition[],
  "agent-plugins-install": agentPluginsInstallCatalog as unknown as AgentToolDefinition[],
  "agent-plugin-guidance": agentPluginGuidanceCatalog,
  "media-view": buildMediaViewImageCatalog({ mediaAssetReadToolId: "content_read.media_asset", mediaMetadataWriteToolId: "media_update_metadata" }) as unknown as AgentToolDefinition[],
  // The 8 `DOMAIN_SLICES`-only domains — disclosed hand-maintained fallback, see this const's own
  // doc above for why they cannot derive the same way.
  "demo-choices": demoChoicesAgentToolCatalog as unknown as AgentToolDefinition[],
  "demo-a2ui": demoA2uiAgentToolCatalog as unknown as AgentToolDefinition[],
  "demo-image": demoImageAgentToolCatalog as unknown as AgentToolDefinition[],
  "render-ui": renderUiAgentToolCatalog as unknown as AgentToolDefinition[],
  "component-catalog": componentCatalogAgentToolCatalog as unknown as AgentToolDefinition[],
  "ask-choice": askChoiceAgentToolCatalog as unknown as AgentToolDefinition[],
  "external-mcp-reauth": externalMcpReauthAgentToolCatalog as unknown as AgentToolDefinition[],
  // Read-only screen-link policy: see admin-screen-link-tool.ts.
  "admin-screen-link": adminScreenLinkAgentToolCatalog as unknown as AgentToolDefinition[],
  // Static search is a separate catalog contribution from dynamically installed plugin tools.
  "agent-plugin-search": agentPluginSearchAgentToolCatalog as unknown as AgentToolDefinition[],
  "agent-plugin-connect": agentPluginConnectDomainCatalog as unknown as AgentToolDefinition[],
  "database-transfer": databaseTransferAgentToolCatalog as unknown as AgentToolDefinition[],
  "content-duplication": contentDuplicationAgentToolCatalog as unknown as AgentToolDefinition[],
  // external-mcp differs from the single re-auth notice in external-mcp-reauth.
  "external-mcp": externalMcpAgentToolCatalog as unknown as AgentToolDefinition[],
  "external-mcp-operations": createExternalMcpOperationsToolCatalog({ copy: EXTERNAL_MCP_HOST_COPY }) as unknown as AgentToolDefinition[],
  "fs-files": getHostFsFilesAgentToolCatalog() as unknown as AgentToolDefinition[],
  "publish-content": hostPublishContentCatalog as unknown as AgentToolDefinition[],
  // Permanent deletes have their own confirmed-call contributor; trash owns list/restore.
  // The catalog enum must match the fixture's reachable kinds: fakeRouteDeps has no registry,
  // so trashToolEntityTypes(undefined) supplies the bespoke kinds instead of registry kinds.
  trash: buildTrashAgentToolCatalog({ kinds: trashToolEntityTypes(undefined) }) as unknown as AgentToolDefinition[],
  // This derived tool reuses built handlers, so contributor/DOMAIN_SLICES enumeration cannot
  // discover it. Keep this fallback separate from trash's list/restore catalog.
  "trash-item": getTrashItemAgentToolCatalog() as unknown as AgentToolDefinition[],
  "theme-trash": trashThemeAgentToolCatalog as unknown as AgentToolDefinition[],
};

/** Flattened view of {@link CATALOGS_BY_DOMAIN} for the per-tool-id lookups below — every catalog
 * whose entries `buildAssistantToolRegistrations` wires, in one array. */
const WIRED_CATALOGS: AgentToolDefinition[] = Object.values(CATALOGS_BY_DOMAIN).flat();

test("CATALOGS_BY_DOMAIN has an entry for every domain the tool-contribution registry actually has installed — not just the domains this file remembered to add", () => {
  const registeredDomains = contributions.contributors.list({}).map((contributor) => contributor.domain);
  assert.ok(registeredDomains.length > 0, "installFirstPartyToolContributors() must have run (see this file's top-level call) before this check means anything");

  for (const domain of registeredDomains) {
    assert.ok(
      domain in CATALOGS_BY_DOMAIN,
      `'${domain}' is registered in the tool-contribution registry (installFirstPartyToolContributors wired it) but CATALOGS_BY_DOMAIN has no entry for it — add that domain's own *AgentToolCatalog import here. This is the exact drift 'media_generate_asset' hit: a domain wired in production with no catalog entry in this test file.`,
    );
  }
});

function catalogEntry(toolId: string): AgentToolDefinition {
  const entry = WIRED_CATALOGS.find((tool) => tool.name === toolId);
  assert.ok(entry, `no wired catalog has an entry for '${toolId}'`);
  // Registrations publish the entry with its `{{read:<entity>}}` references resolved by the host's vocabulary.
  return resolveHostReadRefs({ value: entry }, { hostReads: contentReadVocabulary });
}

/**
 * Every `content_read.<resource>` id the Tier-1 read collapse (`content-read-tool.ts`,
 * `deriveContentReadRegistrations`) produces, derived from {@link RETIRED_READ_TOOL_TO_CARD}'s own
 * values rather than a hand-copied prefix check.
 *
 * These ids are excluded from the three generic per-tool loops below (`catalogEntry()` cannot
 * resolve them, and never should):
 * 1. a merged (get+list) card's published `inputSchema`/`description` is `unionInputSchema()`'s
 *    union / a concatenation of its member(s)' own already-published values (`content-read-
 *    tool.ts`'s `cardDescription`/`unionInputSchema`) — not a literal `AgentToolDefinition`. No
 *    domain catalog declares an entry named `content_read.*`; there is nothing for `catalogEntry()`
 *    to find.
 * 2. `assertRiskMetadataIsWirable`'s risk cross-check cannot apply either, and not only because
 *    `catalogEntry()` has nothing to hand it: `deriveContentReadRegistrations` runs in
 *    `buildAssistantToolRegistrations` AFTER every member's own risk was already cross-checked
 *    under its ORIGINAL id, as part of that domain's normal `buildDomainRegistrations` wiring
 *    (confirmed: `backup_list_restore_points` is checked there, before the collapse ever sees it).
 *    Re-running the same gate under the card's relabeled id would look up a key
 *    `derivedRiskByToolId()` never contributes an entry for — always "no entry in
 *    DERIVED_RISK_BY_TOOL_ID", regardless of what `catalogEntry()` returns — not real drift.
 * 3. same reasoning for `actorClassRule`: CONTENT_READ_CARDS are exclusively read-only
 *    (`content-read-tool.ts` hardcodes `derivedRisk.set(id, "none")` for every card), so no member
 *    ever carries a confirmation-requiring rule in the first place; the property this guards is
 *    already true by construction here, not something worth re-deriving from a nonexistent entry.
 *
 * `collections_content_type_list`'s own carve-out in `tool-registrations.authorization.test.ts` is
 * the identical reasoning, one domain earlier (that file's header explains it in full).
 */
const DERIVED_CONTENT_READ_IDS: ReadonlySet<string> = new Set(RETIRED_READ_TOOL_TO_CARD.values());

/**
 * `identity_user_create` is the one wired tool whose published schema/description are NOT its
 * catalog entry's, on purpose: Jini's catalog still describes a model-
 * suppliable `password`, but Tovu's human-confirm gate (`features/identity/tool-registrations.ts`'s
 * `buildGatedIdentityRegistrations`) strips it from what the model sees and appends
 * `USER_CREATE_DESCRIPTION_SUFFIX` — the human types the password into a dialog instead, so it never
 * enters model context or the chat transcript. The catalog entry stays the general Jini-level
 * contract (other `@jini-ai/cms` consumers may not have this dialog), so this is a deliberate,
 * single-tool divergence, not the "domain wired, catalog entry forgotten" drift the rest of this file
 * guards against — see the dedicated test right after the generic loop below, which asserts the
 * published shape against a REAL derivation of the catalog entry (via the exported
 * `withoutPassword`/`USER_CREATE_DESCRIPTION_SUFFIX`) rather than skipping the check outright.
 */
const CATALOG_SCHEMA_OVERRIDE_IDS: ReadonlySet<string> = new Set(["identity_user_create", "system_read_server_logs"]);

type PanelVersionToolId = Parameters<typeof withPanelVersion>[0]["toolId"];
const PANEL_VERSION_TOOL_IDS: readonly PanelVersionToolId[] = ["forms_set_definition_status", "menus_assign_location", "trash_item"];
const isPanelVersionTool = (id: string): id is PanelVersionToolId => (PANEL_VERSION_TOOL_IDS as readonly string[]).includes(id);

// ---------------------------------------------------------------------------
// 1. Published contracts
// ---------------------------------------------------------------------------

/** The two published fields as they go over the wire: Jini batch metadata uses Symbols (87a7e2e39). */
function wireContract({ description, inputSchema }: ToolRegistration["descriptor"]) {
  return { description, inputSchema: JSON.parse(JSON.stringify(inputSchema)) as unknown };
}

test("every wired registration publishes the inputSchema from its catalog entry — the descriptor no longer carries only {id, description}", () => {
  const registrations = registrationsById();
  const settingsDeps = toAssistantRegistryDeps({ routeDeps: fakeRouteDeps() });
  // Retired read tool ids in the catalog's prose point at their content_read cards, using the same
  // rewrite the collapse applies. Trash also supplies its own display-kind guidance.
  const rewrite = createRetiredReadToolIdRewriter({ retiredIds: new Set([...RETIRED_READ_TOOL_TO_CARD.keys()].filter((retired) => !registrations.has(retired))) });
  // Name every entry without a schema first: comparing one fails as `"undefined" is not valid JSON`, with no tool id.
  const compared = [...registrations.keys()].filter((id) => !DERIVED_CONTENT_READ_IDS.has(id) && !CATALOG_SCHEMA_OVERRIDE_IDS.has(id));
  assert.deepEqual(compared.filter((id) => !catalogEntry(id).inputSchema), [], "these tools' catalog entries declare no inputSchema");
  assert.deepEqual([...registrations.keys()].filter((id) => !registrations.get(id)!.descriptor.inputSchema), [], "these tools publish no inputSchema");
  // Gathered for every tool and compared once after the loop, so one run names every mismatch.
  const published: Record<string, ReturnType<typeof wireContract>> = {};
  const fromCatalog: Record<string, ReturnType<typeof wireContract>> = {};
  for (const [id, registration] of registrations) {
    if (DERIVED_CONTENT_READ_IDS.has(id)) continue; // union schema / concatenated description — see DERIVED_CONTENT_READ_IDS's own doc
    if (CATALOG_SCHEMA_OVERRIDE_IDS.has(id)) continue; // deliberate divergence, asserted honestly in the dedicated test below — see CATALOG_SCHEMA_OVERRIDE_IDS's own doc
    const entry = catalogEntry(id);
    const description = id === "trash_list_items" ? trashListDescription({ description: entry.description }) : entry.description;
    const expectedDescription = id === "identity_policy_create" ? policyGrantDescription({ description }) : description;
    const declared = blockDescriptor(routingDescriptor({ ...registration.descriptor, description: expectedDescription, inputSchema: entry.inputSchema }));
    // Three tools also accept the version the open panel showed: the same real helper their builds use.
    const catalogDescriptor = isPanelVersionTool(id) ? withPanelVersion({ toolId: id, build: () => [{ ...registration, descriptor: declared }] })[0]!.descriptor : declared;
    // A batchable tool publishes its catalog contract plus `items` — asserted against the REAL
    // derivation (`applyBatchInputs`, including combined approval plans), in the order the assembly applies it (batch, then rewrite).
    // load_agent_plugin is run-scoped: both roots append it after the assembly's batch pass.
    // d2a385c79 (A212): the media build appends the large-upload routing sentence to `media_upload_asset`
    // before the batch pass — the same real helper, applied in the same order.
    // The settings build adds the site-title notes first and the visitor assistant's keys second: the same
    // two real helpers, in the order features/settings/tool-registrations.ts applies them.
    const titled = withSiteTitleFacts({ registration: { ...registration, descriptor: catalogDescriptor }, deps: settingsDeps });
    const settings = withVisitorAssistantSettings({ registration: titled, deps: settingsDeps });
    const routed = withLargeUploadRouting({ registration: settings, routingText: LARGE_UPLOAD_ROUTING });
    const documented = withMediaDescriptionGuidance({ registration: routed });
    const [batchable] = id === "load_agent_plugin" ? [] : resolveBatchableTools({ registrations: [documented] });
    const [expectedRegistration] = applyBatchInputs({ registrations: [documented] }, { tools: batchable ? [batchable] : [] });
    published[id] = wireContract(registration.descriptor);
    // The content-target adapter runs last in the assembly and adds the follow-up id note to page reads.
    fromCatalog[id] = wireContract(withPageReadGuidance({ registration: rewrite(expectedRegistration!) }).descriptor);
  }
  const mismatched = Object.keys(published).filter((id) => !isDeepStrictEqual(published[id], fromCatalog[id]));
  const onlyMismatched = (contracts: typeof published) => Object.fromEntries(mismatched.map((id) => [id, contracts[id]]));
  assert.deepEqual(onlyMismatched(published), onlyMismatched(fromCatalog),
    `published description or schema must be the catalog entry's, not a second copy: ${mismatched.join(", ")}`);
});

test("every content_read card preserves member inputs through published properties or canonical selector aliases", async () => {
  const cards = registrationsById();
  const members = new Map(buildConfirmedAssistantToolRegistrations({ routeDeps: toAssistantRegistryDeps({ routeDeps: fakeRouteDeps() }), options: { includeContentReadCollapse: false, contributions } })
    .map((registration) => [registration.descriptor.id, registration]));
  for (const [memberId, cardId] of RETIRED_READ_TOOL_TO_CARD) {
    const member = members.get(memberId);
    const card = cards.get(cardId);
    assert.ok(member, `${memberId} must exist before the collapse`);
    assert.ok(card, `${cardId} must exist after the collapse`);
    const memberSchema = member.descriptor.inputSchema as { properties: Record<string, unknown> };
    const cardSchema = card.descriptor.inputSchema as { properties: Record<string, unknown> };
    for (const property of Object.keys(memberSchema.properties)) {
      if (Object.hasOwn(cardSchema.properties, property)) continue;
      // N2 publishes only `id`; the declared ingress normalizer must keep each legacy selector reachable.
      assert.ok(Object.hasOwn(cardSchema.properties, "id"), `${cardId} dropped ${memberId}'s '${property}' input without a canonical id`);
      assert.ok(card.normalizeInput, `${cardId} must declare an ingress alias for ${memberId}'s '${property}' input`);
      const selector = "contract-selector";
      const normalized = await card.normalizeInput({ input: { [property]: selector } }, {});
      assert.deepEqual(normalized.input, { id: selector }, `${cardId} dropped ${memberId}'s '${property}' input instead of mapping it to id`);
    }
  }
});

test("identity_user_create's published schema/description are a real derivation of its catalog entry, not an accidental mismatch — password stripped, dialog suffix appended", () => {
  const registration = wiredRegistration("identity_user_create");
  const catalog = catalogEntry("identity_user_create");

  assert.deepEqual(registration.descriptor.inputSchema, withoutPassword({ schema: catalog.inputSchema }), "identity_user_create's published schema must be Jini's catalog schema run through withoutPassword(), not a second, hand-copied shape that could silently drift from it");
  assert.equal(registration.descriptor.description, `${catalog.description}${USER_CREATE_DESCRIPTION_SUFFIX}`);
});

test("system_read_server_logs publishes Jini's entry plus the includeStatus flag the restart tool reads", () => {
  const registration = wiredRegistration("system_read_server_logs");
  const catalog = catalogEntry("system_read_server_logs");
  const schema = catalog.inputSchema as { properties: Record<string, unknown> };
  // Tovu adds the flag before the assembly's batch pass, so derive the batch wrapper from the extended entry.
  const expected = publishedCatalogDescriptor({ registration, entry: {
    description: `${catalog.description}${SERVER_LOGS_STATUS_SUFFIX}`,
    inputSchema: { ...schema, properties: { ...schema.properties, includeStatus: { type: "boolean" } } },
  } });
  assert.deepEqual(registration.descriptor.inputSchema, expected.inputSchema);
  assert.equal(registration.descriptor.description, expected.description);
});

test("observability_run_self_test publishes the local error-saving check", () => {
  const registration = wiredRegistration("observability_run_self_test");
  const expected = publishedCatalogDescriptor({ registration, entry: catalogEntry("observability_run_self_test") });
  const published = registration.descriptor.description;
  assert.equal(published, expected.description);
  assert.match(published ?? "", /left out of error lists, counts, alerts and export/);
  assert.match(published ?? "", /caller lacks admin system\.write permission/);
});

test("the only executor confirmation flags belong to reversible member actions and require a delegate", () => {
  const flagged = [...registrationsById()].filter(([, { descriptor }]) => descriptor.requiresConfirmation !== undefined);
  assert.deepEqual(flagged.map(([id]) => id).sort(), ["members_delete", "members_disable", "members_enable"]);
  for (const [id, { descriptor }] of flagged) {
    assert.equal(descriptor.requiresConfirmation, true, id);
    assert.equal(descriptor.confirmationNeedsDelegate, true, id);
  }
});

test("a rejected 'fields' payload returns the tool's own schema plus an explicit non-retryable instruction, so the model can correct in one turn", async () => {
  const registration = registrationsById().get("collections_content_type_define");
  assert.ok(registration);

  const error = await registration.handler(executionContext({ key: "recipe", label: "Recipe", fields: [{ name: "a", kind: "text", required: "yes", queryable: false }] })).then(
    () => null,
    (e: unknown) => e as Error,
  );

  assert.ok(error, "a non-boolean 'required' must reject");
  assert.match(error.message, /fields\[0\]\.required must be a boolean, received a string/);
  assert.match(error.message, /will not resolve on retry without an input change/);
  assert.match(error.message, /"additionalProperties":false/, "the published schema must travel with the failure");
  assert.match(error.message, /"queryable"/, "the schema in the message must actually describe the field that failed");
});

test("the schema-bearing rejection happens for the update-fields tool too, naming that tool's own schema", async () => {
  const registration = registrationsById(existingRecipe()).get("collections_content_type_update_fields");
  assert.ok(registration);

  const error = await registration.handler(executionContext({ key: "recipe", fields: [null], expectedVersion: 1 })).then(
    () => null,
    (e: unknown) => e as Error,
  );

  assert.ok(error);
  assert.match(error.message, /fields\[0\] must be an object, received null/);
  assert.match(error.message, /"expectedVersion"/, "update_fields' schema includes expectedVersion, so its message must differ from define's");
});

test("no rejection message echoes the offending value — a fields payload can carry operator content", async () => {
  const registration = registrationsById().get("collections_content_type_define");
  assert.ok(registration);
  const secret = "s3cret-operator-content";

  const error = await registration.handler(executionContext({ key: "recipe", label: "Recipe", fields: [{ name: "a", kind: "text", required: secret, queryable: false }] })).then(
    () => null,
    (e: unknown) => e as Error,
  );

  assert.ok(error);
  assert.equal(error.message.includes(secret), false, `message leaked the value: ${error.message}`);
});

// ---------------------------------------------------------------------------
// 2. Output projection
// ---------------------------------------------------------------------------

function existingRecipe(status: ContentTypeRecord["status"] = "active"): ContentTypeRecord {
  return {
    workspaceId: WORKSPACE_ID,
    key: "recipe",
    label: "Recipe",
    fields: [{ name: "title", kind: "text", required: true, queryable: false }],
    status,
    version: 1,
    tombstonedAt: null,
  };
}

test("a tool result is an explicit model-facing view: workspaceId is dropped, version is kept for the next call's expectedVersion", async () => {
  const registration = registrationsById().get("collections_content_type_define");
  assert.ok(registration);

  const output = (await registration.handler(
    executionContext({ key: "recipe", label: "Recipe", fields: [{ name: "title", kind: "text", required: true, queryable: false }] }),
  )) as { contentType: Record<string, unknown> };

  assert.deepEqual(Object.keys(output.contentType).sort(), ["fields", "key", "label", "status", "version"]);
  assert.equal("workspaceId" in output.contentType, false, "the agent is already scoped to one workspace it cannot change — echoing the id spends attention for nothing");
  assert.equal(output.contentType.version, 1);
});

test("tombstonedAt appears only when set, so an active type's payload carries no always-null key", async () => {
  const active = (await wiredRegistration("collections_content_type_deprecate", existingRecipe()).handler(executionContext({ key: "recipe", expectedVersion: 1 }))) as {
    contentType: Record<string, unknown>;
  };
  assert.equal("tombstonedAt" in active.contentType, false);

  const tombstoned = (await wiredRegistration("collections_content_type_tombstone", existingRecipe("deprecated")).handler(
    executionContext({ key: "recipe", expectedVersion: 1 }),
  )) as { contentType: Record<string, unknown> };
  assert.equal(typeof tombstoned.contentType.tombstonedAt, "string");
  assert.equal(tombstoned.contentType.status, "tombstone");
});

test("content_read.collection_content_type returns every content type as the same model-facing view, regardless of status", async () => {
  const registration = wiredRegistration("content_read.collection_content_type", existingRecipe("deprecated"));

  const output = (await registration.handler(executionContext({}))) as { contentTypes: Array<Record<string, unknown>> };

  assert.equal(output.contentTypes.length, 1);
  assert.deepEqual(Object.keys(output.contentTypes[0]).sort(), ["fields", "key", "label", "status", "version"]);
  assert.equal(output.contentTypes[0].status, "deprecated");
  assert.equal("workspaceId" in output.contentTypes[0], false, "same drop as every other content-type view — the agent cannot change its own workspace");
});

test("content_read.collection_content_type returns an empty list rather than an error when the workspace has none", async () => {
  const registration = wiredRegistration("content_read.collection_content_type");
  const output = (await registration.handler(executionContext({}))) as { contentTypes: unknown[] };
  assert.deepEqual(output.contentTypes, []);
});

test("the returned fields array is a copy — a tool caller cannot mutate domain state through it", async () => {
  const record = existingRecipe();
  const output = (await wiredRegistration("collections_content_type_deprecate", record).handler(executionContext({ key: "recipe", expectedVersion: 1 }))) as {
    contentType: { fields: unknown[] };
  };

  output.contentType.fields.push({ name: "injected", kind: "text", required: false, queryable: false });
  assert.equal(record.fields.length, 1, "pushing onto the returned view must not reach the record the domain still holds");
});

// ---------------------------------------------------------------------------
// 3. Risk metadata is cross-checked, not trusted (finding 3a)
// ---------------------------------------------------------------------------

/** The gated-mutation execute tools wired through `humanConfirmedToolHandler` . */
const HUMAN_CONFIRMED_TOOL_IDS: readonly string[] = [
  "backup_execute_restore", "database_execute_migrate_forward", "taxonomy_execute_merge_term",
  "publish_content_execute_pull",
];

test("the real catalog and this layer's independent classification agree for every wired tool", () => {
  for (const id of registrationsById().keys()) {
    if (DERIVED_CONTENT_READ_IDS.has(id)) continue; // already cross-checked pre-collapse, under its original id — see DERIVED_CONTENT_READ_IDS's own doc
    // The human-confirmed tools pass only with their handler — the build itself checked that.
    if (HUMAN_CONFIRMED_TOOL_IDS.includes(id)) continue;
    assert.doesNotThrow(() => assertRiskMetadataIsWirable({ toolId: id, catalogEntry: catalogEntry(id) }, { contributions: contributions }));
  }
});

test("a catalog entry cannot downgrade its own risk — declaring sideEffects:'none' for a mutating handler fails the build", () => {
  assert.throws(
    () => assertRiskMetadataIsWirable({ toolId: "collections_content_type_tombstone", catalogEntry: { ...catalogEntry("collections_content_type_tombstone"), sideEffects: "none" } }, { contributions: contributions }),
    /declares sideEffects 'none' but this layer derives 'mutates-durable-state'/,
  );
});

test("an unclassified tool id is refused rather than assumed safe — the conservative default is 'refuse'", () => {
  assert.throws(
    () => assertRiskMetadataIsWirable({ toolId: "collections_future_tool", catalogEntry: { ...catalogEntry("collections_content_type_define"), name: "collections_future_tool" } }, { contributions: contributions }),
    /has no entry in DERIVED_RISK_BY_TOOL_ID/,
  );
});

test("the mismatch check is symmetric — an over-declared risk fails too, so the two sources must genuinely agree", () => {
  assert.throws(
    () => assertRiskMetadataIsWirable({ toolId: "collections_content_type_define", catalogEntry: { ...catalogEntry("collections_content_type_define"), sideEffects: "mints-token" } }, { contributions: contributions }),
    /declares sideEffects 'mints-token' but this layer derives 'mutates-durable-state'/,
  );
});

// ---------------------------------------------------------------------------
// 4. Human-confirmer guard (humanConfirmedHandler contract)
// ---------------------------------------------------------------------------

test("a tool declaring confirmer-must-equal-own-delegatedBy cannot be wired with a plain handler", () => {
  assert.throws(
    () => assertRiskMetadataIsWirable({ toolId: "collections_content_type_tombstone", catalogEntry: { ...catalogEntry("collections_content_type_tombstone"), actorClassRule: "confirmer-must-equal-own-delegatedBy" } }, { contributions: contributions }),
    {
      message:
        "tool-registrations: 'collections_content_type_tombstone' declares actorClassRule 'confirmer-must-equal-own-delegatedBy', which needs a human confirmer — " +
        "build its handler with humanConfirmedHandler so a human answers through the host's confirmation transport (see ACTOR_CLASS_RULES_REQUIRING_CONFIRMATION_TRANSPORT)",
    },
  );
});

test("only the reviewed human-confirmed tools carry a confirmation-requiring actor-class rule", () => {
  const carrying: string[] = [];
  for (const id of registrationsById().keys()) {
    if (DERIVED_CONTENT_READ_IDS.has(id)) continue; // read-only by construction — see DERIVED_CONTENT_READ_IDS's own doc
    if (catalogEntry(id).actorClassRule === "confirmer-must-equal-own-delegatedBy") carrying.push(id);
  }
  assert.deepEqual(carrying.sort(), [...HUMAN_CONFIRMED_TOOL_IDS].sort());
});

test("collections_execute_cleanup — the one catalog entry that DOES carry the rule — is still not wired", () => {
  const wired = [...registrationsById().keys()];

  assert.equal(catalogEntry("collections_execute_cleanup").actorClassRule, "confirmer-must-equal-own-delegatedBy");
  assert.equal(wired.includes("collections_execute_cleanup"), false, "wiring it would fail assertRiskMetadataIsWirable — this test records that it is not wired in the first place");
});

test("an actorClassRule that does NOT require confirmation is wirable — the guard is specific, not a blanket ban on actor-class rules", () => {
  assert.doesNotThrow(() => assertRiskMetadataIsWirable({ toolId: "collections_content_type_define", catalogEntry: { ...catalogEntry("collections_content_type_define"), actorClassRule: "user-only" } }, { contributions: contributions }));
  assert.doesNotThrow(() => assertRiskMetadataIsWirable({ toolId: "collections_content_type_define", catalogEntry: { ...catalogEntry("collections_content_type_define"), actorClassRule: "none" } }, { contributions: contributions }));
});

// ---------------------------------------------------------------------------
// 5. static-publish reachability — the ASSEMBLED surface, not the source catalog (A3)
// ---------------------------------------------------------------------------

/**
 * `registrationsById()` above (and every other assertion in this file) resolves catalog entries
 * against {@link WIRED_CATALOGS} — an array built directly from each domain's own
 * `*AgentToolCatalog` export. That is the DECLARED side. It is deliberately NOT what the tests below
 * check: `staticPublishAgentToolCatalog` used to carry `deployment_execute_static_publish` as a
 * catalog entry for months while `DOMAIN_SLICES` left it unwired (see this file's own git history
 * and `publish-agent-tools.ts`'s header) — so "present in the catalog array" was true even when the
 * tool could not actually be called by anything. These tests instead build the REAL production
 * objects: a `ToolRegistry` via `createToolRegistry()` + `.register()` (the exact two calls
 * `agent-daemon-server.ts:282-288` and `admin-command-surface.ts:279-282` make — both real composition
 * roots, not test doubles), a real `ToolExecutor` via `createToolExecutor({registry})` (no
 * `delegate`, matching production), and the real `buildToolCatalogQuery(registry)` that backs
 * `search_tools`/`describe_tool` for both the spawned-CLI and BYOK paths. Presence is asserted
 * against THOSE, plus one tool is actually executed end to end — not merely listed.
 */
async function buildRealAssembledSurface() {
  const routeDeps = createRouteDeps();
  await routeDeps.identityReady;
  const registry = createToolRegistry({});
  for (const registration of buildConfirmedAssistantToolRegistrations({ routeDeps: toAssistantRegistryDeps({ routeDeps }), options: { contributions } })) {
    registry.register(registration);
  }
  registry.register(createAutomaticPluginRuns({ askAgentPluginChoice, deps: routeDeps, surfaces: { surfaceExchanges: createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }) } }).loadRegistration);
  const toolExecutor = createToolExecutor({ registry });
  const catalog = buildToolCatalogQuery(registry);
  return { routeDeps, registry, toolExecutor, catalog };
}

test("deployment_execute_static_publish and deployment_get_static_publish_capabilities are present in the REAL ToolRegistry built the same way agent-daemon-server.ts builds it — not merely in the source catalog array", async () => {
  const { registry } = await buildRealAssembledSurface();

  // `registry.has()` reflects `.register()` having actually been called for this id — unreachable
  // if `DOMAIN_SLICES` did not include `static-publish`, or if `buildStaticPublishRegistrations`
  // left either id out of its returned `ToolRegistration[]` (both real ways this could regress).
  assert.equal(registry.has({ toolId: "deployment_execute_static_publish" }), true);
  assert.equal(registry.has({ toolId: "deployment_get_static_publish_capabilities" }), true);
  assert.equal(registry.has({ toolId: "deployment_preview_static_publish" }), true);
});

test("both tools are discoverable through the real search_tools/describe_tool catalog — the actual channel a model uses to find a tool id before calling it", async () => {
  const { catalog } = await buildRealAssembledSurface();

  // `describe()` is an exact id lookup against `buildToolCatalogQuery`'s FTS5 seed
  // (`registry.list({})` — see that function's own doc), not a fuzzy `.search()` match that could
  // pass by coincidentally matching an unrelated tool's description.
  const execute = catalog.describe({ id: "deployment_execute_static_publish" });
  const capabilities = catalog.describe({ id: "deployment_get_static_publish_capabilities" });
  assert.ok(execute, "deployment_execute_static_publish must be describable — search_tools/describe_tool is how a spawned CLI or a BYOK turn actually finds a tool id");
  assert.ok(capabilities, "deployment_get_static_publish_capabilities must be describable for the same reason");
  assert.match(execute!.description, /Publishes a fresh static export/);

  const hits = catalog.search({ query: "publish the site to a host" }, { limit: 25 });
  assert.ok(hits.some((hit) => hit.id === "deployment_execute_static_publish"), `expected deployment_execute_static_publish among search hits: ${JSON.stringify(hits.map((h) => h.id))}`);
});

test("deployment_get_static_publish_capabilities actually executes through the REAL ToolExecutor and returns real per-provider data — presence in the registry is not the same as being callable", async () => {
  const { routeDeps, toolExecutor } = await buildRealAssembledSurface();
  // A bare/unknown principal id is genuinely refused by `createRouteDeps()`'s real `authorize()`
  // ("principal_disabled") — confirmed while writing this test. That is ADR-021's authorization
  // layer doing its job, a different concern from what this test certifies, so this uses the same
  // seeded owner principal `tool-dispatch/forms.dispatch.test.ts` uses for its own real-executor
  // canary rather than working around the denial.
  const ownerPrincipal = { id: await routeDeps.ownerPrincipalId };

  const result = await toolExecutor.execute({ principal: ownerPrincipal, run: { id: "run-1" }, toolId: "deployment_get_static_publish_capabilities", input: {} });

  assert.equal(result.status, "completed", `expected a real completed execution, got: ${JSON.stringify(result)}`);
  const output = result.output as { executionMode: string; providers: Array<{ providerId: string }> };
  assert.equal(output.providers.length, 6, "all six static-publish providers must be reported");
  assert.deepEqual(
    output.providers.map((p) => p.providerId).sort(),
    ["cloudflare-pages", "cloudflare-workers", "github-pages", "netlify", "s3-compatible", "vercel"],
  );
});

// ---------------------------------------------------------------------------
// 6. component-catalog reachability — BYOK's ONLY path to search_components/describe_component
// ---------------------------------------------------------------------------

/**
 * The bug this pins: `search_components`/`describe_component` were real `@jini-ai/mcp` top-level
 * tools for the spawned-CLI path (`componentCatalogRoutes` in `agent-daemon-server.ts`), but
 * `admin-command-surface.ts` publishes the four standard meta-tools and resolves every other tool by an id through
 * `execute_delegated_tool` against the SAME `ToolRegistry` `buildRealAssembledSurface()` builds
 * below. Before `component-catalog-tool.ts` existed, neither id was registered there, so a BYOK turn
 * had no path to the interactive-component catalog at all — confirmed in production
 * `agent_tool_attempts` (`phase='unknown-tool'`) for exactly these two ids, plus two guessed variants
 * (`assistant_search_components`/`assistant_describe_component`) from a model that had correctly
 * learned "look this up like any other tool" but found no registry entry under either name.
 */
test("search_components and describe_component are present in the REAL ToolRegistry, built the same way agent-daemon-server.ts and admin-command-surface.ts both build it", async () => {
  const { registry } = await buildRealAssembledSurface();

  assert.equal(registry.has({ toolId: "search_components" }), true);
  assert.equal(registry.has({ toolId: "describe_component" }), true);
});

test("both are discoverable through the real search_tools/describe_tool catalog — the ONLY channel a BYOK turn has to reach them", async () => {
  const { catalog } = await buildRealAssembledSurface();

  const search = catalog.describe({ id: "search_components" });
  const describe = catalog.describe({ id: "describe_component" });
  assert.ok(search, "search_components must be describable via describe_tool");
  assert.ok(describe, "describe_component must be describable via describe_tool");
  // Jini authors this tool; its description names what the catalog holds and how to use a hit.
  assert.match(search!.description, /^Find charts, tables, and controls available for an interactive display\./);
  assert.match(search!.description, /Pass a candidate id to describe_component for its settings\./);

  const hits = catalog.search({ query: "find a UI component to render a chart" }, { limit: 25 });
  assert.ok(
    hits.some((hit) => hit.id === "search_components"),
    `expected search_components among search hits: ${JSON.stringify(hits.map((h) => h.id))}`,
  );
});

test("search_components actually executes through the REAL ToolExecutor and returns real manifest hits — the same gate execute_delegated_tool routes through", async () => {
  const { routeDeps, toolExecutor } = await buildRealAssembledSurface();
  const ownerPrincipal = { id: await routeDeps.ownerPrincipalId };

  const result = await toolExecutor.execute({ principal: ownerPrincipal, run: { id: "run-1" }, toolId: "search_components", input: { query: "button" } });

  assert.equal(result.status, "completed", `expected a real completed execution, got: ${JSON.stringify(result)}`);
  assert.ok(Array.isArray(result.output), "search_components must return an array of hits");
  const button = result.output.find((hit: { id: string }) => hit.id === "shadcn.button");
  assert.ok(button, "the real button manifest must be returned, not an empty array");
  assert.equal(button.provider, "shadcn");
  assert.deepEqual(button.capabilities, ["button", "action"]);
  assert.equal(button.score, 1);
});

test("describe_component executes through the REAL ToolExecutor and returns a known button's manifest", async () => {
  const { routeDeps, toolExecutor } = await buildRealAssembledSurface();
  const ownerPrincipal = { id: await routeDeps.ownerPrincipalId };
  const result = await toolExecutor.execute({ principal: ownerPrincipal, run: { id: "run-1" }, toolId: "describe_component", input: { id: "shadcn.button" } });

  assert.equal(result.status, "completed", JSON.stringify(result));
  const output = result.output as { id: string; provider: string; capabilities: string[]; propsSchema: { type: string; required: string[]; properties: Record<string, unknown> } };
  assert.equal(output.id, "shadcn.button");
  assert.equal(output.provider, "shadcn");
  assert.deepEqual(output.capabilities, ["button", "action"]);
  assert.equal(output.propsSchema.type, "object");
  assert.ok(output.propsSchema.required.includes("label"));
  assert.deepEqual(output.propsSchema.properties.label, { type: "string" });
});

test("describe_component actually executes and rejects an unknown id with a plain, non-crashing error — presence in the registry is not the same as being callable", async () => {
  const { routeDeps, toolExecutor } = await buildRealAssembledSurface();
  const ownerPrincipal = { id: await routeDeps.ownerPrincipalId };

  const result = await toolExecutor.execute({ principal: ownerPrincipal, run: { id: "run-1" }, toolId: "describe_component", input: { id: "nonexistent.component" } });

  assert.equal(result.status, "failed", `expected a real failed execution for an unknown id, got: ${JSON.stringify(result)}`);
  assert.match(result.error ?? "", /nonexistent\.component.*was not found/);
});

// ---------------------------------------------------------------------------
// 7. admin-screen-link wiring (2026-09-03) — the general "take the human to the right admin
//    screen" fallback actually reaches buildAssistantToolRegistrations, not just its own catalog
// ---------------------------------------------------------------------------

test("assistant_admin_screen_link is wired into the real assistant tool registry, read-only, with no confirmation requirement", () => {
  const registration = wiredRegistration("assistant_admin_screen_link");

  assert.equal(registration.descriptor.readOnly, true, "a fallback that only points at a screen must be read-only");
  assert.equal(registration.descriptor.requiresConfirmation, undefined);
  assert.deepEqual(registration.descriptor.inputSchema, publishedCatalogDescriptor({ registration, entry: adminScreenLinkAgentToolCatalog[0]! }).inputSchema);
});

// ---------------------------------------------------------------------------
// 8. plugins_uninstall's Agent Plugin family wiring — present in the REAL ToolRegistry, not merely
//    compiling. Retargeted (S4, 2026-09-24) from the deleted standalone `agent_plugins_uninstall`;
//    the branch now lives in `@jini-ai/agent-plugins/site/uninstall-tool`, reached through
//    `plugins_uninstall` with `family: "agent-plugin"`. See `uninstall.ts`'s file header for the
//    domain function this wires.
// ---------------------------------------------------------------------------

test("plugins_uninstall is present in the REAL ToolRegistry built the same way agent-daemon-server.ts builds it, and the deleted agent_plugins_uninstall id is not", async () => {
  const { registry } = await buildRealAssembledSurface();

  // `registry.has()` reflects `.register()` having actually been called for this id.
  assert.equal(registry.has({ toolId: "plugins_uninstall" }), true);
  assert.equal(registry.has({ toolId: "agent_plugins_uninstall" }), false);

  const registration = wiredRegistration("plugins_uninstall");
  assert.equal(registration.descriptor.readOnly, false, "a delete must never be reported read-only");
});

test("plugins_uninstall's Agent Plugin family is discoverable through the real search_tools/describe_tool catalog", async () => {
  const { catalog } = await buildRealAssembledSurface();

  const described = catalog.describe({ id: "plugins_uninstall" });
  assert.ok(described, "plugins_uninstall must be describable — search_tools/describe_tool is how a spawned CLI or a BYOK turn actually finds a tool id");
  // The model must still be told the Agent Plugin side has no Trash and that a human confirms first.
  assert.match(described!.description, /permanently removes a workspace 'agent-plugin'/);
  assert.match(described!.description, /For 'agent-plugin', permanently deletes the package and activation record from this workspace with no Trash inside Tovu\./);
  assert.match(described!.description, /Always opens a human confirmation dialog first and removes nothing unless confirmed\./);

  const hits = catalog.search({ query: "uninstall an agent plugin" }, { limit: 25 });
  assert.ok(hits.some((hit) => hit.id === "plugins_uninstall"), `expected plugins_uninstall among search hits: ${JSON.stringify(hits.map((h) => h.id))}`);
});

test("plugins_uninstall (family agent-plugin) actually executes through the REAL ToolExecutor and rejects an unknown pluginId as a validation failure, not a crash", async () => {
  const { routeDeps, toolExecutor } = await buildRealAssembledSurface();
  const ownerPrincipal = { id: await routeDeps.ownerPrincipalId };

  const result = await toolExecutor.execute({ principal: ownerPrincipal, run: { id: "run-1" }, toolId: "plugins_uninstall", input: { family: "agent-plugin", pluginId: "definitely-not-installed" } });

  assert.equal(result.status, "failed", `expected a real failed execution for an unknown id, got: ${JSON.stringify(result)}`);
  assert.match(result.error ?? "", /not installed/);
});

// t09 — pull tools reach the assembled registry; staging is a durable write.
test("publish pull tools are wired with honest risk and the human-confirmed execute contract", async () => {
  const { registry } = await buildRealAssembledSurface();
  for (const id of ["publish_content_plan_pull", "publish_content_execute_pull"]) {
    assert.equal(registry.has({ toolId: id }), true, `${id} must reach the real registry`);
    assert.equal(wiredRegistration(id).descriptor.readOnly, false);
  }
  assert.equal(catalogEntry("publish_content_execute_pull").actorClassRule, "confirmer-must-equal-own-delegatedBy");
});

test('root-added load_agent_plugin is discoverable and publishes the shared domain approval contract', async () => {
  const { registry, catalog } = await buildRealAssembledSurface();
  assert.equal(registry.has({ toolId: 'load_agent_plugin' }), true);
  const described = catalog.describe({ id: 'load_agent_plugin' });
  assert.ok(described);
  assert.deepEqual(described.inputSchema, agentPluginGuidanceCatalog[0]!.inputSchema);
  assert.equal(described.description, agentPluginGuidanceCatalog[0]!.description);
  assert.deepEqual(wiredRegistration('load_agent_plugin').descriptor.metadata?.approval, { class: 'read', confirmation: 'direct' });
});

// ---------------------------------------------------------------------------
// Declared repairs: every page, size and wait control states whether an out-of-range number is repaired
// ---------------------------------------------------------------------------

/** Names whose bound is a page, size or wait control: a caller's out-of-range value is a near miss, never a different target. */
const BOUNDED_CONTROL_NAMES: ReadonlySet<string> = new Set(["limit", "offset", "pageSize", "maxResults", "width", "height", "waitMs", "timeoutMs"]);

interface BoundedControl { readonly path: string; readonly property: Record<string, unknown> }

/** Every integer property with a `maximum` and a control name, to the same depth `assertRepairKeywords` walks; arrays contribute their item properties. */
function boundedControls({ schema, prefix = "", depth = 0 }: { schema: unknown; prefix?: string; depth?: number }): BoundedControl[] {
  const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
  if (!record(schema) || depth > 6) return [];
  const properties = record(schema.properties) ? schema.properties : {};
  return Object.entries(properties).flatMap(([name, property]) => {
    if (!record(property)) return [];
    const path = `${prefix}${name}`;
    const own = property.type === "integer" && property.maximum !== undefined && BOUNDED_CONTROL_NAMES.has(name) ? [{ path, property }] : [];
    const nested = property.type === "array" ? property.items : property;
    return [...own, ...boundedControls({ schema: nested, prefix: property.type === "array" ? `${path}[]` + "." : `${path}.`, depth: depth + 1 })];
  });
}

/**
 * Controls whose schema is owned by a Jini package (`@jini-ai/cms` media, `@jini-ai/db`, `@jini-ai/agent-plugins`,
 * `@jini-ai/chat`), so Tovu cannot classify them: each is a page-size `limit` that the Jini owner declares
 * `clamp: true` in a later Jini release. The list only shrinks: an entry whose control IS declared fails the
 * second assertion, so the day the Jini release lands this list must lose that line.
 */
const JINI_OWNED_UNDECLARED: ReadonlySet<string> = new Set([
  "library_list.limit", "content_read.media_asset.limit", "database_query_timeline.limit",
  "search_agent_plugin_local.limit", "assistant_chats_list.limit", "assistant_chat_read.limit",
  // @jini-ai/observability 0.7.4x added custom viewport sizes without a clamp declaration.
  "web_screenshot_page.width", "web_screenshot_page.height",
]);

test("every bounded page, size and wait control declares clamp true or false, and every declared clamp is usable", () => {
  const undeclared: string[] = [];
  for (const [id, registration] of registrationsById()) {
    const schema = registration.descriptor.inputSchema;
    assertRepairKeywords({ inputSchema: schema });
    for (const { path, property } of boundedControls({ schema })) {
      if (typeof property.clamp !== "boolean") undeclared.push(`${id}.${path}`);
    }
  }
  const owned = undeclared.filter((control) => JINI_OWNED_UNDECLARED.has(control));
  assert.deepEqual(undeclared.filter((control) => !JINI_OWNED_UNDECLARED.has(control)), [], `declare clamp: true (a page, size or wait control) or clamp: false (it selects, addresses, prices or authorizes) on each:\n${undeclared.join("\n")}`);
  assert.deepEqual(owned.sort(), [...JINI_OWNED_UNDECLARED].sort(), "a Jini-owned control is declared now: remove it from JINI_OWNED_UNDECLARED");
});

// ---------------------------------------------------------------------------
// Declared repairs: an `obtainFrom` points at a read tool that exists, and the theme id says where theme ids come from
// ---------------------------------------------------------------------------

/** Every `obtainFrom` declared in a schema, with its property path, to the depth `assertRepairKeywords` walks. */
function obtainFromDeclarations({ schema, prefix = "", depth = 0 }: { schema: unknown; prefix?: string; depth?: number }): { path: string; toolId: unknown }[] {
  const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
  if (!record(schema) || depth > 6) return [];
  const properties = record(schema.properties) ? schema.properties : {};
  return Object.entries(properties).flatMap(([name, property]) => {
    if (!record(property)) return [];
    const own = Object.hasOwn(property, "obtainFrom") ? [{ path: `${prefix}${name}`, toolId: property.obtainFrom }] : [];
    return [...own, ...obtainFromDeclarations({ schema: property, prefix: `${prefix}${name}.`, depth: depth + 1 })];
  });
}

test("every obtainFrom names a registered read-only tool, so a caller is never pointed at a tool it cannot call or one that writes", () => {
  const registrations = registrationsById();
  const wrong: string[] = [];
  for (const [id, registration] of registrations) {
    for (const { path, toolId } of obtainFromDeclarations({ schema: registration.descriptor.inputSchema })) {
      const lister = typeof toolId === "string" ? registrations.get(toolId) : undefined;
      if (lister === undefined || lister.descriptor.readOnly !== true) wrong.push(`${id}.${path} -> ${String(toolId)}`);
    }
  }
  assert.deepEqual(wrong, []);
});

/** The theme file tools share one `themeId` property; `theme_set_active` and the content-read card have their own. */
const SHARED_THEME_ID_TOOLS = [
  "theme_list_files", "theme_read_file", "theme_write_file", "theme_edit_file", "theme_reset_file", "theme_rename_file",
  "theme_copy_file", "theme_trash_file", "theme_restore_trashed_file",
] as const;

test("every theme file tool says content_read.theme is where theme ids come from (theme_list is a retired id)", () => {
  const registrations = registrationsById();
  for (const id of SHARED_THEME_ID_TOOLS) {
    const registration = registrations.get(id);
    assert.ok(registration, `${id} is registered`);
    const declared = obtainFromDeclarations({ schema: registration.descriptor.inputSchema }).filter(({ path }) => path === "themeId");
    assert.deepEqual(declared, [{ path: "themeId", toolId: "content_read.theme" }], id);
  }
});

/** Routing rules that moved out of the system overlay live on the tool a model already reads
 *  when it reaches for that tool (overlay-playbook plan, step 4). */
test("the Tovu-owned tools carry the routing rules the overlay used to hold", () => {
  const description = (id: string) => {
    const entry = WIRED_CATALOGS.find(({ name }) => name === id);
    assert.ok(entry, `${id} is wired`);
    return entry.description;
  };
  for (const id of ["custom_credential_verify", "custom_credential_make_request"]) {
    const text = description(id);
    assert.match(text, /authDiagnostic/, id);
    assert.match(text, /Bearer-token APIs do not need a username/, id);
    assert.match(text, /never infer Basic/, id);
    assert.match(text, /then retry once/, id);
  }
  assert.match(description("custom_credential_make_request"), /instead of a raw shell command/);
  assert.match(description("custom_credential_make_request"), /Every call is audited/);
  const reauth = externalMcpReauthAgentToolCatalog[0]!;
  assert.match(reauth.description, /authorization expired or was revoked/);
  assert.match(reauth.description, /retry the ORIGINAL failed call exactly once/);
  assert.match(JSON.stringify(reauth.inputSchema), /between 'mcp__' and the following '__'/);
  const ask = description("assistant_ask_choice");
  assert.match(ask, /Do not describe the options in prose/);
  assert.match(ask, /Ask only when two reasonable readings/);
  assert.match(ask, /Do not use it to reconfirm ordinary writes/);
  const listFiles = WIRED_CATALOGS.find(({ name }) => name === "fs_list_files");
  assert.ok(listFiles, "fs_list_files is wired");
  assert.match(JSON.stringify(listFiles.inputSchema), /chat composer's folder button/);
  for (const id of ["theme_write_file", "theme_edit_file"]) {
    const text = description(id);
    assert.match(text, /\{src, consent:\[category\]\}/, id);
    assert.match(text, /window\.jiniConsent\.allows/, id);
    assert.match(text, /does not disable the old tag/, id);
  }
});

test("policy creation directs signed-in chat to request approval for each new grant", () => {
  const published = wiredRegistration("identity_policy_create").descriptor.description;
  assert.match(published ?? "", /identity_policy_add_permission in signed-in admin chat to request approval for each grant/, "the tool describes the actual grant workflow");
});
