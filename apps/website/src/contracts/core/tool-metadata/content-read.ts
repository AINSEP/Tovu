import type { HostReadVocabulary, ToolMetadataById } from '@jini-ai/core';
import type { ToolApprovalPolicy } from '@jini-ai/core/contracts/site/tool-metadata-approval-policy';

/** One card's real, statically-known permission plus which of its (at most two) member tools it
 *  dispatches to. `idProperty` names the GET member's own id parameter — NOT uniformly `"id"` (e.g.
 *  members use `"memberId"`, widgets use `"widgetInstanceId"`/`"regionKey"`) — read directly off
 *  each source domain's own `agent-tools.ts` inputSchema, never assumed. */
export interface ContentReadCard {
  readonly resource: string;
  readonly approval: ToolApprovalPolicy<never>;
  readonly approvalOrder?: number;
  readonly permission: string;
  readonly orPermission?: string;
  /** `selectorNote` says which listed value is the selector, for a list whose rows also carry another
   *  id that reads like one. */
  readonly get?: { readonly toolId: string; readonly idProperty?: string; readonly selectorNote?: string };
  readonly list?: { readonly toolId: string };
  /** Read-one through the list member (see this file's header). Only for a list that returns the
   *  whole set; a list that reports `truncated: true` makes a miss inconclusive, and says so. */
  readonly listLookup?: ListLookup;
}

/** Where the id lives in a list result. `idProperty` is the source selector (and legacy ingress alias), named the way
 *  the resource's own write tools address it (`themeId`, `formId`, `label`, ...). Each source is one
 *  array in the list result and the path to an item's id inside it (most are `["id"]`; taxonomy rows
 *  are `{ taxonomy, terms }`; plugins_list carries two families with different id fields). */
export interface ListLookup {
  readonly idProperty: string;
  readonly sources: readonly { readonly itemsKey: string; readonly idPath: readonly string[] }[];
  /** Declared list-level context to retain when narrowing to one row; counts stay list-only. */
  readonly contextKeys?: readonly string[];
}

/** The common case: one array whose items carry the id at `idField`. */
function lookupIn({ idProperty, itemsKey }: { idProperty: string; itemsKey: string }, { idField = "id" }: { idField?: string } = {}): ListLookup {
  return { idProperty, sources: [{ itemsKey, idPath: [idField] }] };
}

const DIRECT_READ = { class: 'read', confirmation: 'direct' } as const;

/**
 * The shipped cards, with an explicit approval reviewed alongside each route. Permission strings are copied verbatim from each source tool's own
 * `authorization.permission` (two, `external_mcp_list`/`theme_list`, resolve a source-file constant
 * — `EXTERNAL_MCP_MANAGE_PERMISSION` = `"admin.integrations.manage"`,
 * `THEME_READ_PERMISSION` = `"theme.set"` — copied here as the literal value those constants hold).
 */
export const CONTENT_READ_CARDS: readonly ContentReadCard[] = [
  { resource: "backup_restore_point", approval: DIRECT_READ, permission: "backup.read", list: { toolId: "backup_list_restore_points" }, listLookup: lookupIn({ idProperty: "restorePointId", itemsKey: "items" }) },
  { resource: "collection_content_type", approval: DIRECT_READ, permission: "admin.collections.read", list: { toolId: "collections_content_type_list" }, listLookup: lookupIn({ idProperty: "key", itemsKey: "contentTypes" }, { idField: "key" }) },
  { resource: "collection_entry", approval: DIRECT_READ, permission: "admin.collections.read", list: { toolId: "collections_entry_list" }, listLookup: lookupIn({ idProperty: "id", itemsKey: "items" }) },
  { resource: "comment", approval: DIRECT_READ, approvalOrder: 0, permission: "comments.read", get: { toolId: "comments_get_comment", idProperty: "commentId" } },
  { resource: "comment_moderation_queue", approval: DIRECT_READ, permission: "comments.read", list: { toolId: "comments_list_moderation_queue" } },
  { resource: "content_post", approval: DIRECT_READ, permission: "content.read", get: { toolId: "content_post_get", idProperty: "id" }, list: { toolId: "content_post_list" } },
  { resource: "custom_credential", approval: DIRECT_READ, permission: "custom-credentials.read", list: { toolId: "custom_credential_list" }, listLookup: lookupIn({ idProperty: "label", itemsKey: "credentials" }, { idField: "label" }) },
  { resource: "database_pending_migration", approval: DIRECT_READ, permission: "database.read", list: { toolId: "database_list_pending_migrations" } },
  { resource: "database_restore_point", approval: DIRECT_READ, permission: "database.read", list: { toolId: "database_list_restore_points" }, listLookup: lookupIn({ idProperty: "restorePointId", itemsKey: "items" }) },
  { resource: "external_mcp", approval: DIRECT_READ, permission: "admin.integrations.manage", list: { toolId: "external_mcp_list" }, listLookup: lookupIn({ idProperty: "id", itemsKey: "servers" }, { idField: "serverId" }) },
  { resource: "form_definition", approval: DIRECT_READ, permission: "admin.forms.manage", list: { toolId: "forms_list_definitions" }, listLookup: lookupIn({ idProperty: "formId", itemsKey: "definitions" }) },
  { resource: "identity_policy", approval: DIRECT_READ, permission: "role.manage", list: { toolId: "identity_policy_list" }, listLookup: lookupIn({ idProperty: "policyId", itemsKey: "policies" }) },
  { resource: "identity_role", approval: DIRECT_READ, permission: "role.manage", list: { toolId: "identity_role_list" }, listLookup: lookupIn({ idProperty: "roleId", itemsKey: "roles" }) },
  {
    resource: "identity_user",
    approval: DIRECT_READ,
    permission: "user.manage",
    orPermission: "member.manage",
    list: { toolId: "identity_user_list" },
    // identity_user_list caps at 200 and reports `truncated`; a miss past the cap says so.
    listLookup: lookupIn({ idProperty: "principalId", itemsKey: "users" }, { idField: "principalId" }),
  },
  // MOVE: media_list_assets returns the complete workspace media set, including trashed assets.
  { resource: "media_asset", approval: DIRECT_READ, permission: "media.read", list: { toolId: "media_list_assets" }, listLookup: lookupIn({ idProperty: "mediaId", itemsKey: "media" }) },
  { resource: "member", approval: DIRECT_READ, permission: "member.manage", get: { toolId: "members_get_by_id", idProperty: "memberId" }, list: { toolId: "members_list" } },
  { resource: "menu", approval: DIRECT_READ, permission: "admin.menus.read", get: { toolId: "menus_get_menu", idProperty: "menuId" }, list: { toolId: "menus_list_menus" } },
  {
    resource: "newsletter_campaign",
    approval: DIRECT_READ,
    permission: "admin.newsletter.read",
    get: { toolId: "newsletter_get_campaign", idProperty: "campaignId" },
    list: { toolId: "newsletter_list_campaigns" },
  },
  // See this file's header for the ruling on this card's key (the disclosed `resourceKeyOf` misfire).
  { resource: "newsletter_list", approval: DIRECT_READ, permission: "admin.newsletter.read", list: { toolId: "newsletter_list_lists" }, listLookup: lookupIn({ idProperty: "listId", itemsKey: "lists" }) },
  {
    resource: "plugin",
    approval: DIRECT_READ,
    permission: "admin.plugins.read",
    list: { toolId: "plugins_list" },
    // Both families in one list: site plugins by `id`, Agent Plugins by `pluginId`.
    listLookup: { idProperty: "pluginId", sources: [{ itemsKey: "plugins", idPath: ["id"] }, { itemsKey: "agentPlugins", idPath: ["pluginId"] }] },
  },
  { resource: "redirect", approval: DIRECT_READ, permission: "admin.redirects.manage", get: { toolId: "redirects_get", idProperty: "id" }, list: { toolId: "redirects_list" } },
  // Get-only, single member: `seo_get_entry_meta` has no `_list` counterpart in Tier 1 (per-entry
  // SEO meta is not a collection with its own listing tool), so this card always calls `get` — its
  // own inputSchema already requires `entryId`, so no get/list dispatch wrapper is needed or used.
  // The shared card adapter still translates canonical `id` to that source selector.
  { resource: "seo_entry_meta", approval: DIRECT_READ, permission: "admin.seo.manage", get: { toolId: "seo_get_entry_meta", idProperty: "entryId" } },
  { resource: "setting_definition", approval: DIRECT_READ, permission: "settings.read.definitions", list: { toolId: "settings_list_definitions" } },
  { resource: "site", approval: DIRECT_READ, approvalOrder: 2, permission: "system.read", get: { toolId: "sites_get_site", idProperty: "name" }, list: { toolId: "sites_list" } },
  { resource: "term", approval: DIRECT_READ, approvalOrder: 1, permission: "admin.taxonomy.manage", get: { toolId: "taxonomy_get_term", idProperty: "termId" } },
  { resource: "taxonomy", approval: DIRECT_READ, permission: "admin.taxonomy.manage", list: { toolId: "taxonomy_list" }, listLookup: { idProperty: "taxonomyId", sources: [{ itemsKey: "items", idPath: ["taxonomy", "id"] }] } },
  { resource: "theme", approval: DIRECT_READ, permission: "theme.set", list: { toolId: "theme_list" }, listLookup: { ...lookupIn({ idProperty: "themeId", itemsKey: "themes" }), contextKeys: ["activeThemeId"] } },
  { resource: "theme_page_publication", approval: DIRECT_READ, approvalOrder: 3, permission: "theme.set", list: { toolId: "theme_list_page_publications" }, listLookup: lookupIn({ idProperty: "page", itemsKey: "pages" }, { idField: "page" }) },
  { resource: "webhook_subscription", approval: DIRECT_READ, permission: "admin.integrations.manage", list: { toolId: "webhooks_list_subscriptions" }, listLookup: lookupIn({ idProperty: "subscriptionId", itemsKey: "subscriptions" }) },
  {
    resource: "widget_instance",
    approval: DIRECT_READ,
    permission: "widgets.read",
    get: { toolId: "widgets_get_instance", idProperty: "widgetInstanceId" },
    list: { toolId: "widgets_list_instances" },
  },
  { resource: "widget_region", approval: DIRECT_READ, permission: "widgets.read", get: { toolId: "widgets_get_region", idProperty: "regionKey", selectorNote: "Pass the listed regionKey, not areaEntryId or any other UUID." }, list: { toolId: "widgets_list_regions" } },
  // v1 has exactly one addressable workspace; the host list calls the same read owner and
  // the host get adapter accepts only that workspaceId. No other database rows are disclosed.
  { resource: "workspace", approval: DIRECT_READ, permission: "workspace.manage", get: { toolId: "workspace_get", idProperty: "workspaceId" }, list: { toolId: "workspace_list" } },
];

/**
 * How Tovu's model-facing CMS tool text names the read of an entity: the `content_read.<resource>`
 * card of `assistant/content-read-tool.ts`. `@jini-ai/cms` words its redirect, taxonomy and widget
 * refusals and field help through this port because the engine may not name a host tool id; the
 * text a model sees stays byte-identical to what the cms domains wrote before the port existed
 * (pinned by the tool-contract golden files and the term-card test).
 */
export const contentReadVocabulary: HostReadVocabulary = {
  readRef: ({ entity }) => `content_read.${entity}`,
};

// Approval projection historically lists four reviewed cards before the registration order.
export const toolMetadata = Object.fromEntries(
  [...CONTENT_READ_CARDS].sort((a, b) => (a.approvalOrder ?? 4) - (b.approvalOrder ?? 4)).map(card => [
    contentReadVocabulary.readRef({ entity: card.resource }), { approval: card.approval },
  ]),
) satisfies ToolMetadataById<ToolApprovalPolicy>;
