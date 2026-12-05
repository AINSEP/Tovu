import type { ToolMetadataById } from "@jini-ai/core";

export const emailTemplateRenameMetadata = {
  email_template_rename: {
    search: { keywords: "rename change email template name", queries: ["Rename my welcome email template"] },
    prerequisiteRead: "email_template_get",
    approval: { class: "edit", confirmation: "direct" },
  },
} as const satisfies ToolMetadataById;

export const mediaUsageMetadata = {
  media_where_used: {
    search: { keywords: "media asset references usage where used image posts pages widgets", queries: ["Which pages use this image?"] },
    prerequisiteRead: "content_read.media_asset",
    approval: { class: "read", confirmation: "direct" },
  },
} as const satisfies ToolMetadataById;

export const staticOptionsMetadata = {
  site_export_static_options: {
    search: { keywords: "static export theme options active available themes", queries: ["Which themes can I export as static HTML?"] },
    approval: { class: "read", confirmation: "direct" },
  },
} as const satisfies ToolMetadataById;

export const sitesAdminMetadata = {
  sites_get_config: {
    search: { keywords: "get read sites config settings home roots database placement" },
    approval: { class: "read", confirmation: "direct" },
  },
  sites_update_config: {
    search: { keywords: "change update sites settings config roots databases" },
    prerequisiteRead: "sites_get_config",
    approval: { class: "escalation", confirmation: "plan" },
    mcpUi: { redeemable: true, exchangeOnly: true },
  },
  sites_set_home: {
    search: { keywords: "set choose sites home folder directory new sites" },
    prerequisiteRead: "sites_get_config",
    approval: { class: "escalation", confirmation: "plan" },
    mcpUi: { redeemable: true, exchangeOnly: true },
  },
  sites_start_site: {
    search: { keywords: "start run boot local site supervisor" },
    prerequisiteRead: "sites_list", approval: { class: "edit", confirmation: "direct" },
  },
  sites_stop_site: {
    search: { keywords: "stop shut down local site supervisor" },
    prerequisiteRead: "sites_list", approval: { class: "edit", confirmation: "direct" },
  },
  sites_trash_site: {
    search: { keywords: "trash move remove local site recoverable folder" },
    prerequisiteRead: "sites_list", approval: { class: "trash", confirmation: "direct" },
  },
  sites_restore_site: {
    search: { keywords: "restore recover local site from trash" },
    prerequisiteRead: "sites_list", approval: { class: "edit", confirmation: "direct" },
  },
  sites_delete_trashed_site: {
    search: { keywords: "purge permanently delete trashed local site folder database" },
    prerequisiteRead: "sites_list", approval: { class: "delete", confirmation: "plan" },
    mcpUi: { redeemable: true, exchangeOnly: true },
  },
} as const satisfies ToolMetadataById;

export const mediaProviderDeleteMetadata = {
  media_delete_provider_credential: {
    search: { keywords: "remove delete media generation provider credential API key" },
    prerequisiteRead: "media_list_providers",
    approval: { class: "delete", confirmation: "plan" },
    mcpUi: { redeemable: true, exchangeOnly: true },
  },
} as const satisfies ToolMetadataById;
