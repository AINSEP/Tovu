import { eventDirectoryMetadata, apiKeyToolMetadata, policyPermissionMetadata, operationsMetadata, publishHistoryMetadata, emailTemplateRenameMetadata, mediaProviderDeleteMetadata, mediaUsageMetadata, pageVerbMetadata, sitesAdminMetadata, staticOptionsMetadata, mediaCaptionsMetadata, skillsManageMetadata, pluginPreviewMetadata, themeSaveOriginalMetadata, themeOriginalReleaseMetadata, fsCustomRootMetadata, publishCredentialVerifyMetadata, settingsResetMetadata, newsletterImportMetadata, adminStatusMetadata, assistantProviderSettingsMetadata, publishBackstopMetadata, namedPublishPeerMetadata, chatConversationMetadata, chatBulkMetadata, settingsDefinitionMetadata } from "./admin-parity.js";
import { stalePagesMetadata } from "./stale-pages.js";
import { adminLiveContentMetadata } from "./admin-live-content.js";
import { toolMetadata as commerce } from '@jini-ai/core/tool-metadata/commerce';
import { toolMetadata as consent } from '@jini-ai/core/tool-metadata/consent';
import { projectToolMetadata, type AgentToolDefinition } from '@jini-ai/core';
import type { ToolApprovalPolicy } from '@jini-ai/core/contracts/site/tool-metadata-approval-policy';

import { createAgentPluginsToolMetadata } from '@jini-ai/core/tool-metadata/agent-plugins';
import { toolMetadata as analytics } from '@jini-ai/core/tool-metadata/analytics';
import { toolMetadata as assistant } from '@jini-ai/chat/core/assistant-tool-metadata';
import { toolMetadata as assistant_tool_access } from './assistant-tool-access.js';
import { toolMetadata as native_delete } from './native-delete.js';
import { toolMetadata as change_sets } from '@jini-ai/core/tool-metadata/change-sets';
import { toolMetadata as comments } from '@jini-ai/core/tool-metadata/comments';
import { COMMENT_MODERATION_TOOL, commentsAgentToolCatalog } from '@jini-ai/cms/comments';
import { contentTypesAgentToolCatalog } from '@jini-ai/cms/content-types';
import { entriesAgentToolCatalog } from '@jini-ai/cms/entries';
import { taxonomyAgentToolCatalog } from '@jini-ai/cms/taxonomy';
import { toolMetadata as content_duplication } from '@jini-ai/core/tool-metadata/content-duplication';
import { toolMetadata as content_read } from './content-read.js';
import { toolMetadata as content_types } from '@jini-ai/core/tool-metadata/content-types';
import { toolMetadata as custom_credentials } from '@jini-ai/core/tool-metadata/custom-credentials';
import { toolMetadata as database } from '@jini-ai/core/tool-metadata/database';
import { toolMetadata as database_transfer } from '@jini-ai/core/tool-metadata/database-transfer';
import { createDeployOpsToolMetadata } from '@jini-ai/core/tool-metadata/deploy-ops';
import { toolMetadata as deployments } from '@jini-ai/core/tool-metadata/deployments';
import { toolMetadata as jiniDomainDns } from '@jini-ai/core/tool-metadata/domain-dns';
import { toolMetadata as external_mcp } from '@jini-ai/core/tool-metadata/external-mcp';
import { toolMetadata as entries } from '@jini-ai/core/tool-metadata/entries';
import { toolMetadata as forms } from '@jini-ai/core/tool-metadata/forms';
import { toolMetadata as frontend_control } from '@jini-ai/core/tool-metadata/frontend-control';
import { toolMetadata as fs_files } from '@jini-ai/core/tool-metadata/fs-files';
import { toolMetadata as identity } from '@jini-ai/core/tool-metadata/identity';
import { toolMetadata as files_copy } from '@jini-ai/core/tool-metadata/files-copy';
import { toolMetadata as image_transform } from '@jini-ai/core/tool-metadata/image-transform';
import { toolMetadata as email_templates } from '@jini-ai/core/tool-metadata/email-templates';
import { toolMetadata as mail_status } from '@jini-ai/core/tool-metadata/mail-status';
import { toolMetadata as media } from '@jini-ai/core/tool-metadata/media';
import { toolMetadata as media_generation } from '@jini-ai/core/tool-metadata/media-generation';
import { toolMetadata as media_video_conversion } from "@jini-ai/core/tool-metadata/media-video-conversion";
import { toolMetadata as media_import } from '@jini-ai/core/tool-metadata/media-import';
import { toolMetadata as members } from '@jini-ai/core/tool-metadata/members';
import { toolMetadata as navigation } from '@jini-ai/core/tool-metadata/navigation';
import { toolMetadata as newsletter } from '@jini-ai/core/tool-metadata/newsletter';
import { toolMetadata as pages } from '@jini-ai/core/tool-metadata/pages';
import { toolMetadata as permanent_delete } from '@jini-ai/core/tool-metadata/permanent-delete';
import { createPluginRuntimeToolMetadata } from '@jini-ai/core/tool-metadata/plugin-runtime';
import { toolMetadata as jiniPost } from '@jini-ai/core/tool-metadata/post';
import { toolMetadata as publish_content } from '@jini-ai/cms/publish/content/tool-metadata';
import { toolMetadata as recovery } from '@jini-ai/core/tool-metadata/recovery';
import { toolMetadata as redirects } from '@jini-ai/core/tool-metadata/redirects';
import { toolMetadata as localAccess } from "./local-access.js";
import { toolMetadata as routines } from "@jini-ai/core/tool-metadata/routines";
import { toolMetadata as search } from '@jini-ai/core/tool-metadata/search';
import { toolMetadata as seo } from '@jini-ai/core/tool-metadata/seo';
import { toolMetadata as server_logs } from './server-logs.js';
import { toolMetadata as observability } from '@jini-ai/core/tool-metadata/observability';
import { toolMetadata as settings } from '@jini-ai/core/tool-metadata/settings';
import { toolMetadata as visitor_tools } from '@jini-ai/core/tool-metadata/visitor-tools';
import { createSiteBackupToolMetadata } from '@jini-ai/core/tool-metadata/site-backup';
import { toolMetadata as site_evidence } from '@jini-ai/core/tool-metadata/site-evidence';
import { createSiteGuideToolMetadata } from '@jini-ai/core/tool-metadata/site-guide';
import { toolMetadata as agent_pause } from './agent-pause.js';
import { toolMetadata as site_inspection } from '@jini-ai/core/tool-metadata/site-inspection';
import { toolMetadata as site_update } from './site-update.js';
import { toolMetadata as storage } from './storage.js';
import { toolMetadata as sites } from '@jini-ai/core/tool-metadata/sites';
import { toolMetadata as jiniSkills } from '@jini-ai/core/tool-metadata/skills';
import { toolMetadata as source_control } from '@jini-ai/core/tool-metadata/source-control';
import { toolMetadata as taxonomy } from '@jini-ai/cms/taxonomy/site/tool-metadata';
import { toolMetadata as theme } from './theme.js';
import { toolMetadata as trash } from '@jini-ai/core/tool-metadata/trash';
import { toolMetadata as web } from '@jini-ai/core/tool-metadata/web';
import { toolMetadata as web_screenshot } from '@jini-ai/core/tool-metadata/web-screenshot';
import { toolMetadata as webhooks } from '@jini-ai/core/tool-metadata/webhooks';
import { toolMetadata as widgets } from '@jini-ai/core/tool-metadata/widgets';
import { toolMetadata as workspace } from '@jini-ai/core/tool-metadata/workspace';

/** deploy-ops and site-backup search queries name this product (its site-key env var and its portable
 * archive), so the host binds that vocabulary here; their registration files import these bindings. */
export const deployOpsToolMetadata = createDeployOpsToolMetadata({ siteKeyEnvName: 'TOVU_SITE_KEY' });
export const siteBackupToolMetadata = createSiteBackupToolMetadata({ archiveLabel: 'Tovu ZIP' });
/** agent-plugins, plugin-runtime and site-guide search copy names this product (its bundled theme plugin id,
 * its plugin package term and its name), so the host binds that vocabulary here too. */
export const agentPluginsToolMetadata = createAgentPluginsToolMetadata({ bundledThemePluginId: 'tovu-theme' });
export const pluginRuntimeToolMetadata = createPluginRuntimeToolMetadata({ pluginKeyword: 'tovu-plugin' });
export const siteGuideToolMetadata = createSiteGuideToolMetadata({ productName: 'Tovu' });
/** The host credential card accepts email API credentials alongside its other provider kinds. */
export const customCredentialToolMetadata = {
  ...custom_credentials,
  credential_save: {
    ...custom_credentials.credential_save,
    search: {
      ...custom_credentials.credential_save.search,
      keywords: `${custom_credentials.credential_save.search.keywords} email API mail delivery provider key`,
    },
  },
};

/** Owner policy: classify the action rather than the input's write-shaped fields.
 * ONE reviewed declaration per owning domain. Reversible actions run directly: read, edit (which
 * includes publishing or unpublishing on this site) and trash (restorable from the Trash).
 * Only what cannot be undone from here asks — see {@link approvalClassAsks}.
 * `publish` means the action leaves this site: the live site, a deploy, a git host, an email.
 * Plan entries describe domain facts through Jini; human forms stay on their secret-card engine.
 * New native registrations fail closed until their owner declares an action policy. */
type HostToolApprovalRule = 'agent-plugin-write' | 'http-method' | 'page-control' | 'export-commit' | 'plugin-enable' | 'execution-setting' | 'theme-activation';
/** The core contract leaves `rule` open to any host; this app's catalog and evaluator use its own six rule names. */
export type HostToolApprovalPolicy = ToolApprovalPolicy<HostToolApprovalRule>;

const postUpdate = jiniPost.content_post_update;
/** Tovu's Pages vocabulary helps distinguish CMS status edits from theme and collection actions. */
export const postUpdateSearch = {
  ...postUpdate.search,
  queries: [
    ...postUpdate.search.queries,
    "Temporarily unpublish an existing page and return it to draft in Pages.",
    "Unpublish a live CMS page and keep it offline for now.",
    "Take a published page offline until its edits are ready.",
  ],
} as const;

const fsReadFile = fs_files.fs_read_file;
/** Tovu's fs_read_file also reads by absolute path outside the site roots (site-file-request.ts);
 * Jini's vocabulary covers only picked folders, so the host names its own absolute-path reads. */
const fsReadFileSearch = {
  keywords: `${fsReadFile.search.keywords} absolute path outside site root home folder skill SKILL.md notes`,
  queries: [
    ...fsReadFile.search.queries,
    "Read a file by absolute path outside the site root.",
    "Open a skill file from my home folder.",
    "Show me a text file somewhere on my Mac.",
  ],
} as const;

const serverLogs = server_logs.system_read_server_logs;
/** Tovu's server-logs tool also reports module health, telemetry export and daemon restart readiness
 * (`includeStatus`, admin-operations.ts). Its description names that after the structured sections,
 * which search does not index, so the host states the same words as search vocabulary. */
const serverLogsSearch = {
  keywords: `${serverLogs.search.keywords} module health modules telemetry export status supervised daemon restart readiness`,
} as const;

/** Callback identifier for an already parked markup review. It is never registered as a callable tool. */
export const MARKUP_REVIEW_RESPONSE_ID = 'markup_review_response';

function reversibleCmsAction({ id, catalog }: { id: string; catalog: readonly AgentToolDefinition[] }, _optional = {}) {
  const definition = catalog.find(tool => tool.name === id);
  return { ...definition?.metadata, approval: { class: 'edit', confirmation: 'direct' } as const };
}

/**
 * One projection pass over domain-owned registration contracts, never handler-derived risk.
 * Shared placement lets the session callback gate read these facts without importing handlers
 * or creating feature dependency cycles. Side effects and derived risk retain their independent
 * owners; these declarations do not reclassify either.
 */
const pluginSetEnabled = pluginRuntimeToolMetadata.plugins_set_enabled;
/** Jini 0.7.57's catalog ranks settings and per-feature update tools above the plugin switch and the
 * publish status check, so the host adds the everyday phrasing for those two. */
const pluginSetEnabledSearch = {
  ...pluginSetEnabled.search,
  queries: [...pluginSetEnabled.search.queries, "Disable the comments plugin."],
} as const;
const publishStatus = publish_content.publish_content_status;
const publishStatusSearch = {
  ...publishStatus.search,
  queries: [...publishStatus.search.queries, "Why is my site not updating after I publish?"],
} as const;
const commentsSettings = comments.comments_update_settings;
// The host advertises DNS actions it can perform with the bound adapters.
const { dns_replace_nameservers: _registrarChange, ...domainDns } = jiniDomainDns;

const DIRECT_SETTING_CHANGE = { class: 'edit', confirmation: 'direct' } as const;
const listTrash = trash.trash_list_items;

/** Extra phrasing from the portable catalog helps search without changing the site's reviewed
 * tool metadata. Keep the full query lists here for the index, in the package's original order. */
export const nativeToolIndexQueries: Readonly<Record<string, readonly string[]>> = {
  comments_update_settings: commentsSettings.search.queries,
  plugins_set_enabled: pluginSetEnabledSearch.queries,
  publish_content_status: publishStatusSearch.queries,
};

export const nativeToolMetadata = projectToolMetadata<HostToolApprovalPolicy>({ domains: [
  { domain: 'agent-plugins', tools: agentPluginsToolMetadata },
  { domain: 'analytics', tools: analytics },
  { domain: 'stale-pages', tools: stalePagesMetadata },
  { domain: 'assistant', tools: assistant },
  { domain: 'change-sets', tools: change_sets },
  { domain: 'comments', tools: {
    ...comments,
    comments_set_provider: {
      ...comments.comments_set_provider,
      approval: DIRECT_SETTING_CHANGE,
      mcpUi: { redeemable: false, exchangeOnly: false },
    },
    comments_update_settings: { ...commentsSettings, search: {
      ...commentsSettings.search,
      queries: commentsSettings.search.queries.filter(query => query !== "Turn off comments on the site."),
    } },
    [COMMENT_MODERATION_TOOL]: reversibleCmsAction({ id: COMMENT_MODERATION_TOOL, catalog: commentsAgentToolCatalog }),
  } },
  { domain: 'commerce', tools: commerce },
  { domain: 'consent', tools: {
    ...consent,
    consent_update_settings: { ...consent.consent_update_settings, approval: DIRECT_SETTING_CHANGE },
  } },
  { domain: 'content-duplication', tools: content_duplication },
  { domain: 'content-read', tools: content_read },
  { domain: 'content-types', tools: {
    ...content_types,
    collection_type_set_availability: reversibleCmsAction({ id: 'collection_type_set_availability', catalog: contentTypesAgentToolCatalog }),
  } },
  { domain: 'custom-credentials', tools: customCredentialToolMetadata },
  { domain: 'database', tools: database },
  { domain: 'database-transfer', tools: database_transfer },
  { domain: 'deploy-ops', tools: deployOpsToolMetadata },
  { domain: 'deployments', tools: { ...deployments, ...publishCredentialVerifyMetadata, ...publishHistoryMetadata } },
  { domain: 'domain-dns', tools: domainDns },
  { domain: 'email-templates', tools: { ...email_templates, ...emailTemplateRenameMetadata } },
  { domain: 'external-mcp', tools: external_mcp },
  { domain: 'entries', tools: {
    ...entries,
    collection_entry_set_visibility: reversibleCmsAction({ id: 'collection_entry_set_visibility', catalog: entriesAgentToolCatalog }),
  } },
  { domain: 'forms', tools: forms },
  { domain: 'frontend-control', tools: { ...frontend_control, ...pageVerbMetadata, ...adminLiveContentMetadata } },
  { domain: 'fs-files', tools: { ...fs_files, ...fsCustomRootMetadata, fs_read_file: { ...fsReadFile, search: fsReadFileSearch } } },
  { domain: 'identity', tools: identity },
  { domain: 'api-key-access', tools: apiKeyToolMetadata },
  { domain: 'policy-permissions', tools: policyPermissionMetadata },
  { domain: 'settings-definitions', tools: settingsDefinitionMetadata },
  { domain: 'files-copy', tools: files_copy },
  { domain: 'image-transform', tools: image_transform },
  { domain: 'mail-status', tools: {
    ...mail_status,
    mail_set_provider: { ...mail_status.mail_set_provider, approval: DIRECT_SETTING_CHANGE, mcpUi: { redeemable: false, exchangeOnly: false } },
  } },
  { domain: 'media', tools: { ...media, ...mediaUsageMetadata, ...mediaCaptionsMetadata } },
  { domain: 'media-generation', tools: {
    // It spends money, and this site cards that as 'publish'. Jini's 'edit' would leave only its
    // executor gate, which draws no card here, so the call would wait until it timed out.
    media_generate_asset: { ...media_generation.media_generate_asset, approval: { class: 'publish', confirmation: 'policy' } },
    media_list_providers: media_generation.media_list_providers,
  } },
  { domain: 'media-import', tools: media_import },
  { domain: 'media-video-conversion', tools: media_video_conversion },
  { domain: 'members', tools: { ...members,
    // Member removal inherits the Trash policy. The member can be restored.
    // These reversible access changes retain the site’s direct policy.
    members_disable: { ...members.members_disable, approval: DIRECT_SETTING_CHANGE },
    members_enable: { ...members.members_enable, approval: DIRECT_SETTING_CHANGE },
  } },
  { domain: 'navigation', tools: navigation },
  { domain: 'newsletter', tools: { ...newsletter, ...newsletterImportMetadata } },
  { domain: 'pages', tools: pages },
  { domain: 'permanent-delete', tools: { ...permanent_delete, ...mediaProviderDeleteMetadata } },
  { domain: 'plugin-runtime', tools: { ...pluginRuntimeToolMetadata, ...pluginPreviewMetadata,
    plugins_set_enabled: { ...pluginSetEnabled, search: {
      ...pluginSetEnabledSearch, queries: pluginSetEnabledSearch.queries.filter(query => query !== "Turn off the comments plugin."),
    } } } },
  { domain: 'post', tools: { ...jiniPost, content_post_update: { ...postUpdate, search: postUpdateSearch } } },
  { domain: 'publish-peer-management', tools: namedPublishPeerMetadata },
  { domain: 'publish-content', tools: { ...publish_content, publish_content_status: { ...publishStatus, search: {
    ...publishStatusSearch, queries: publishStatusSearch.queries.filter(query => query !== "Why isn't my site updating when I publish?"),
  } } } },
  { domain: 'recovery', tools: recovery },
  { domain: 'redirects', tools: redirects },
  { domain: 'local-access', tools: localAccess },
  { domain: 'routines', tools: routines },
  { domain: 'search', tools: search },
  { domain: 'seo', tools: seo },
  { domain: 'server-logs', tools: { ...server_logs, system_read_server_logs: { ...serverLogs, search: serverLogsSearch } } },
  { domain: "admin-operations", tools: operationsMetadata },
  { domain: "admin-status", tools: adminStatusMetadata },
  { domain: "assistant-provider-settings", tools: assistantProviderSettingsMetadata },
  { domain: "assistant-conversation-settings", tools: chatConversationMetadata },
  { domain: "assistant-chat-cleanup", tools: chatBulkMetadata },
  { domain: "publish-backstop", tools: publishBackstopMetadata },
  { domain: 'observability', tools: observability },
  { domain: 'settings', tools: { ...settings, ...settingsResetMetadata } },
  { domain: 'visitor-tools', tools: {
    ...visitor_tools,
    visitor_tool_configure: { ...visitor_tools.visitor_tool_configure, approval: DIRECT_SETTING_CHANGE, mcpUi: { redeemable: false } },
  } },
  { domain: 'site-backup', tools: { ...siteBackupToolMetadata, ...staticOptionsMetadata,
    // It deletes the export's ZIP and link. Jini's 'plan' draws no card here, so this site's delete card asks.
    site_share_revoke: { ...siteBackupToolMetadata.site_share_revoke, approval: { class: 'delete', confirmation: 'policy' } },
  } },
  { domain: 'site-evidence', tools: site_evidence },
  { domain: 'site-guide', tools: siteGuideToolMetadata },
  { domain: 'agent-pause', tools: agent_pause },
  { domain: 'assistant-tool-access', tools: assistant_tool_access },
  { domain: 'native-delete', tools: native_delete },
  { domain: 'site-inspection', tools: site_inspection },
  { domain: 'site-update', tools: site_update },
  { domain: 'sites', tools: { ...sites, ...sitesAdminMetadata } },
  { domain: 'skills', tools: { skills_install: jiniSkills.skills_install, ...skillsManageMetadata } },
  { domain: 'source-control', tools: source_control },
  { domain: 'system-storage', tools: storage },
  { domain: 'taxonomy', tools: {
    ...taxonomy,
    taxonomy_set_term_assignments: reversibleCmsAction({ id: 'taxonomy_set_term_assignments', catalog: taxonomyAgentToolCatalog }),
  } },
  { domain: 'theme', tools: { ...theme, ...themeSaveOriginalMetadata, ...themeOriginalReleaseMetadata } },
  { domain: 'trash', tools: { ...trash, trash_list_items: { ...listTrash, search: {
    ...listTrash.search, keywords: listTrash.search.keywords.replace("what's", "whats what's"),
    queries: [...listTrash.search.queries, 'Whats in the trash?'],
  } } } },
  { domain: 'web', tools: web },
  { domain: 'web-screenshot', tools: web_screenshot },
  { domain: 'integration-events', tools: eventDirectoryMetadata },
  { domain: 'webhooks', tools: webhooks },
  { domain: 'widgets', tools: widgets },
  { domain: 'workspace', tools: workspace },
] });

export { publishCredentialVerifyMetadata };

export { fsCustomRootMetadata };

export { themeSaveOriginalMetadata };

export { pluginPreviewMetadata };
