import type { ToolMetadataById } from "@jini-ai/core";

export const emailTemplateRenameMetadata = {
  email_template_rename: {
    search: { keywords: "rename change email template name", queries: ["Rename my welcome email template"] },
    approval: { class: "edit", confirmation: "direct" },
  },
} as const satisfies ToolMetadataById;

export const mediaUsageMetadata = {
  media_where_used: {
    search: { keywords: "media asset references usage where used image posts pages widgets", queries: ["Which pages use this image?"] },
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
    title: "Update Sites settings",
    summary: "Changes local site discovery roots, the Sites home, or database placement.",
    search: { keywords: "change update sites settings config roots databases" },
    approval: { class: "escalation", confirmation: "plan" },
    mcpUi: { redeemable: true, exchangeOnly: true },
  },
  sites_set_home: {
    title: "Set the Sites home folder",
    summary: "Changes the folder where new local sites are created.",
    search: { keywords: "set choose sites home folder directory new sites" },
    approval: { class: "escalation", confirmation: "plan" },
    mcpUi: { redeemable: true, exchangeOnly: true },
  },
  sites_start_site: {
    search: { keywords: "start run boot local site supervisor" },
    approval: { class: "edit", confirmation: "direct" },
  },
  sites_stop_site: {
    search: { keywords: "stop shut down local site supervisor" },
    approval: { class: "edit", confirmation: "direct" },
  },
  sites_trash_site: {
    search: { keywords: "trash move remove local site recoverable folder" },
    approval: { class: "trash", confirmation: "direct" },
  },
  sites_restore_site: {
    search: { keywords: "restore recover local site from trash" },
    approval: { class: "edit", confirmation: "direct" },
  },
  sites_delete_trashed_site: {
    title: "Permanently delete a trashed site",
    summary: "Permanently removes the selected site from Trash, including its folder and unshared databases.",
    search: { keywords: "purge permanently delete trashed local site folder database" },
    approval: { class: "delete", confirmation: "plan" },
    mcpUi: { redeemable: true, exchangeOnly: true },
  },
} as const satisfies ToolMetadataById;

export const mediaProviderDeleteMetadata = {
  media_delete_provider_credential: {
    title: "Delete a saved media provider credential",
    summary: "Removes the credential saved on this site for the selected media provider.",
    search: { keywords: "remove delete media generation provider credential API key" },
    approval: { class: "delete", confirmation: "plan" },
    mcpUi: { redeemable: true, exchangeOnly: true },
  },
} as const satisfies ToolMetadataById;

/** Page verbs Jini 0.7.11 added to `PAGE_CAPABILITIES` without core metadata (BUG-1, 2026-12-10).
 * scroll and wait_for only move or watch the view, like page.scroll_to; go_back and press_key act
 * like page.navigate; upload_file only sets a file input, like page.fill — the form's own submit
 * is the write. page.batch (from @jini-ai/daemon) only runs those page steps in order, and each step
 * keeps its own approval. NEEDS-JINI: move these into `@jini-ai/core/tool-metadata/frontend-control`. */
export const pageVerbMetadata = {
  "page.scroll": { approval: { class: "read", confirmation: "direct" } },
  "page.wait_for": { approval: { class: "read", confirmation: "direct" } },
  "page.go_back": { approval: { class: "edit", confirmation: "direct" } },
  "page.press_key": { approval: { class: "edit", confirmation: "direct" } },
  "page.upload_file": { approval: { class: "edit", confirmation: "direct" } },
  "page.batch": { approval: { class: "edit", confirmation: "direct" } },
} as const satisfies ToolMetadataById;

export const operationsMetadata = {
  external_mcp_list_grants: {
    search: { keywords: "external MCP OAuth connections standing approvals Always allow permissions" },
    approval: { class: "read", confirmation: "direct" },
  },
  external_mcp_revoke: {
    search: { keywords: "external MCP disconnect OAuth revoke Always allow tool approval" },
    approval: { class: "edit", confirmation: "direct" },
  },
  system_restart_assistant_daemon: {
    search: { keywords: "restart supervised assistant daemon process recovery" },
    approval: { class: "edit", confirmation: "direct" },
  },
} as const satisfies ToolMetadataById;

/** The Skills screen's list, on/off switch and Remove button. */
export const skillsManageMetadata = {
  skills_list: {
    search: { keywords: "list show installed skills enabled disabled", queries: ["Which skills are installed?"] },
    approval: { class: "read", confirmation: "direct" },
  },
  skills_set_enabled: {
    search: { keywords: "turn skill on off enable disable installed skill", queries: ["Turn off the incident response skill"] },
    approval: { class: "edit", confirmation: "direct" },
  },
  skills_uninstall: {
    title: "Remove an installed skill",
    summary: "Deletes the files of one installed skill.",
    search: { keywords: "uninstall remove delete installed skill", queries: ["Uninstall the incident response skill"] },
    approval: { class: "delete", confirmation: "plan" },
    mcpUi: { redeemable: true, exchangeOnly: true },
  },
} as const satisfies ToolMetadataById;

/** The publish screen's "Verify" button. */
export const publishCredentialVerifyMetadata = {
  deployment_verify_publish_credential: {
    search: { keywords: "verify check test saved publish key credential still works with host", queries: ["Is my saved publishing key still working?"] },
    approval: { class: "edit", confirmation: "direct" },
  },
} as const satisfies ToolMetadataById;

/** The extra-folder setting of the file tools, read only. */
export const fsCustomRootMetadata = {
  fs_files_get_custom_root: {
    search: { keywords: "which extra custom folder root on this computer is open to file access", queries: ["Which folder on my computer can you read?"] },
    approval: { class: "read", confirmation: "direct" },
  },
} as const satisfies ToolMetadataById;

/** Explore's "Save as original" button. */
export const themeSaveOriginalMetadata = {
  theme_save_original: {
    search: { keywords: "save store keep current theme files as its original baseline for reset", queries: ["Save this theme as its original."] },
    approval: { class: "edit", confirmation: "direct" },
  },
} as const satisfies ToolMetadataById;

/** A plugin's "Preview" on a draft; nothing is saved. */
export const pluginPreviewMetadata = {
  plugins_preview_before_save: {
    search: { keywords: "preview what a plugin would add to a draft before saving", queries: ["What would that plugin add to this draft?"] },
    approval: { class: "read", confirmation: "direct" },
  },
} as const satisfies ToolMetadataById;

/** The admin's namespace reset (`POST /settings/reset`). */
export const settingsResetMetadata = {
  settings_reset: {
    title: "Reset a group of settings",
    summary: "Removes the saved values in one settings group, so each goes back to its inherited or default value.",
    search: { keywords: "setting settings reset all defaults wipe clear everything bulk namespace", queries: ["Reset all the language settings to their defaults."] },
    approval: { class: "escalation", confirmation: "plan" },
    mcpUi: { redeemable: true, exchangeOnly: true },
  },
} as const satisfies ToolMetadataById;

/** The admin's subscriber import (`POST .../subscriptions/import`). */
export const newsletterImportMetadata = {
  newsletter_import_subscriptions: {
    title: "Import newsletter subscribers",
    summary: "Adds many existing members to a subscriber list at once; each is emailed a confirmation link.",
    search: { keywords: "import bulk add many subscribers members mailing list newsletter batch upload signups", queries: ["Add all of these members to the newsletter list at once."] },
    approval: { class: "escalation", confirmation: "plan" },
    mcpUi: { redeemable: true, exchangeOnly: true },
  },
} as const satisfies ToolMetadataById;

/** Status the Deployment, Secrets, AI settings and Publishing screens show. */
export const adminStatusMetadata = {
  system_get_deployment_overview: {
    search: { keywords: "deployment overview runtime mode production local default password environment variables database uploads path", queries: ["How is this site deployed right now?"] },
    approval: { class: "read", confirmation: "direct" },
  },
  system_get_site_key_status: {
    search: { keywords: "site key encryption key source file environment healthy missing mismatch status", queries: ["Is my site key healthy, and where does it come from?"] },
    approval: { class: "read", confirmation: "direct" },
  },
  assistant_get_key_status: {
    search: { keywords: "assistant ai api key saved configured visitor chat provider model status", queries: ["Is there an API key saved for the visitor chat?"] },
    approval: { class: "read", confirmation: "direct" },
  },
  publish_content_list_peers: {
    search: { keywords: "publish destinations peers saved sites connected list targets", queries: ["Which sites can I publish to, and which is connected?"] },
    approval: { class: "read", confirmation: "direct" },
  },
  assistant_get_subagents_status: {
    search: { keywords: "subagents on off agent behavior delegate prefer subagents permission status", queries: ["Are subagents turned on?"] },
    approval: { class: "read", confirmation: "direct" },
  },
} as const satisfies ToolMetadataById;
