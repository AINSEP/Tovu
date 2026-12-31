import type { ToolMetadataById } from "@jini-ai/core";
import { toolMetadata as frontendControlMetadata } from "@jini-ai/core/tool-metadata/frontend-control";
import { toolMetadata as fsFilesMetadata } from "@jini-ai/core/tool-metadata/fs-files";

export const emailTemplateRenameMetadata = {
  email_template_rename: {
    search: { keywords: "rename change email template name", queries: ["Rename my welcome email template"] },
    approval: { class: "edit", confirmation: "direct" },
  },
} as const satisfies ToolMetadataById;

export const mediaCaptionsMetadata = {
  media_set_captions: {
    search: { keywords: "video captions subtitles vtt webvtt caption track language add remove", queries: ["Add English captions to my video"] },
    approval: { class: "edit", confirmation: "direct" },
  },
} as const satisfies ToolMetadataById;

export const mediaUsageMetadata = {
  media_where_used: {
    search: { keywords: "media asset references usage where used image posts pages widgets", queries: ["Which pages use this image?"] },
    approval: { class: "read", confirmation: "direct" },
  },
} as const satisfies ToolMetadataById;

export const publishHistoryMetadata = {
  deployment_get_publish_history: {
    search: { keywords: "publish history past publishes deploy history deployments log when was the site last published", queries: ["When did I last publish or deploy?"] },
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
    approval: { class: "edit", confirmation: "direct" },
  },
  sites_set_home: {
    title: "Set the Sites home folder",
    summary: "Changes the folder where new local sites are created.",
    search: { keywords: "set choose sites home folder directory new sites" },
    approval: { class: "edit", confirmation: "direct" },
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
  "admin.prepare_site_owner_setup": {
    search: { keywords: "new site first owner initial startup setup admin password bootstrap create" },
    approval: { class: "edit", confirmation: "direct" },
  },
  "admin.open_user_password_reset": {
    search: { keywords: "reset account password another user open private password form" },
    approval: { class: "edit", confirmation: "direct" },
  },
  "admin.request_policy_permission_removal": {
    search: { keywords: "remove revoke access permission grant custom policy row" },
    approval: { class: "edit", confirmation: "direct" },
  },
  "admin.choose_working_folder": {
    search: { keywords: "open browse select local directory folder picker for chat" },
    approval: { class: "edit", confirmation: "direct" },
  },
  // This host navigates the admin console as well as pages named in the generic capability.
  "page.navigate": {
    ...frontendControlMetadata["page.navigate"],
    search: {
      ...frontendControlMetadata["page.navigate"].search,
      keywords: `${frontendControlMetadata["page.navigate"].search.keywords} show me navigation admin UI`,
    },
  },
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
    search: { keywords: "turn skill on off enable disable installed skill", queries: ["Turn off one of my skills"] },
    approval: { class: "edit", confirmation: "direct" },
  },
  skills_uninstall: {
    title: "Remove an installed skill",
    summary: "Deletes the files of one installed skill.",
    search: { keywords: "uninstall remove delete installed skill", queries: ["Uninstall a skill I added"] },
    approval: { class: "delete", confirmation: "plan" },
    mcpUi: { redeemable: true, exchangeOnly: true },
  },
} as const satisfies ToolMetadataById;

/** The publish screen's "Verify" button. */
export const publishCredentialVerifyMetadata = {
  deployment_verify_publish_credential: {
    search: { keywords: "verify check publishing host accepts saved key", queries: ["Check that my publishing host accepts the saved key."] },
    approval: { class: "edit", confirmation: "direct" },
  },
} as const satisfies ToolMetadataById;

/** The extra-folder setting of the file tools, read only. */
export const fsCustomRootMetadata = {
  fs_read_file: {
    ...fsFilesMetadata.fs_read_file,
    search: {
      ...fsFilesMetadata.fs_read_file.search,
      keywords: `${fsFilesMetadata.fs_read_file.search.keywords} absolute path outside workspace approved root`,
      queries: [...fsFilesMetadata.fs_read_file.search.queries, "Open a text file by its full path on this computer."],
    },
  },
  fs_files_get_custom_root: {
    search: { keywords: "which extra custom folder root setting for file access", queries: ["Which extra folder have I given access to?"] },
    approval: { class: "read", confirmation: "direct" },
  },
} as const satisfies ToolMetadataById;

/** Explore's "Save as original" button. */
export const themeSaveOriginalMetadata = {
  theme_save_original: {
    search: { keywords: "save store keep theme files as its original baseline for reset", queries: ["Save this theme as its original."] },
    approval: { class: "edit", confirmation: "direct" },
  },
} as const satisfies ToolMetadataById;

/** A plugin's "Preview" on a draft; nothing is saved. */
export const pluginPreviewMetadata = {
  plugins_get_preview_status: {
    search: { keywords: "plugin draft analysis preview enabled status", queries: ["Is the content analysis plugin ready to preview drafts?"] },
    approval: { class: "read", confirmation: "direct" },
  },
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
    search: { keywords: "setting settings reset all defaults wipe everything bulk namespace", queries: ["Reset all the language settings to their defaults."] },
    approval: { class: "escalation", confirmation: "plan" },
    mcpUi: { redeemable: true, exchangeOnly: true },
  },
} as const satisfies ToolMetadataById;

/** The admin's subscriber import (`POST .../subscriptions/import`). */
export const newsletterImportMetadata = {
  newsletter_import_subscriptions: {
    title: "Import newsletter subscribers",
    summary: "Adds many existing members to a subscriber list at once; each is emailed a confirmation link.",
    search: { keywords: "import bulk many subscribers members newsletter batch", queries: ["Import all of these members as newsletter subscribers."] },
    approval: { class: "escalation", confirmation: "plan" },
    mcpUi: { redeemable: true, exchangeOnly: true },
  },
} as const satisfies ToolMetadataById;

/** Status the Deployment, Secrets, AI settings and Publishing screens show. */
export const adminStatusMetadata = {
  system_get_deployment_overview: {
    search: { keywords: "runtime mode production default password environment variables database storage paths", queries: ["Are we in production mode?"] },
    approval: { class: "read", confirmation: "direct" },
  },
  system_get_site_key_status: {
    search: { keywords: "site key encryption key source file environment healthy missing mismatch status", queries: ["Is my site key healthy, and where does it come from?"] },
    approval: { class: "read", confirmation: "direct" },
  },
  system_ensure_site_key: {
    search: { keywords: "initialize setup generate site key encryption", queries: ["Can you set up the encryption key for this site?"] },
    approval: { class: "edit", confirmation: "direct" },
  },
  system_preview_site_key_reset: {
    search: { keywords: "preview site key reset start fresh impact credentials signing", queries: ["What would I lose if I reset the site key?"] },
    approval: { class: "read", confirmation: "direct" },
  },
  assistant_get_key_status: {
    search: { keywords: "assistant own ai key visitor chat model status", queries: ["Does the visitor chat have its AI key?"] },
    approval: { class: "read", confirmation: "direct" },
  },
  deployment_list_publish_destinations: {
    search: { keywords: "previous publish destination deployment history picker", queries: ["Where have I published this site before?"] },
    approval: { class: "read", confirmation: "direct" },
  },
  publish_content_list_peers: {
    search: { keywords: "destinations peers saved sites connected targets", queries: ["Which other sites are connected as destinations?"] },
    approval: { class: "read", confirmation: "direct" },
  },
  assistant_detect_execution_agents: {
    search: { keywords: "detect rescan execution agents installed local CLI models", queries: ["Which execution agents are installed?"] },
    approval: { class: "read", confirmation: "direct" },
  },
  assistant_test_execution_agent: {
    search: { keywords: "test local execution agent CLI installed authenticated model", queries: ["Is my local agent ready to use?"] },
    approval: { class: "read", confirmation: "direct" },
  },
  assistant_list_saved_provider_models: {
    search: { keywords: "load available model names provider catalog saved execution visitor API key", queries: ["What models are available through the provider I configured for the visitor chat?"] },
    approval: { class: "read", confirmation: "direct" },
  },
  assistant_get_subagents_status: {
    search: { keywords: "subagents agent behavior delegate prefer subagents permission status", queries: ["Are subagents enabled?"] },
    approval: { class: "read", confirmation: "direct" },
  },
} as const satisfies ToolMetadataById;

export const settingsDefinitionMetadata = {
  settings_remove_definition: {
    title: "Permanently remove a setting definition",
    summary: "Permanently removes one of this site's own setting definitions, so its saved values stop applying.",
    search: { keywords: "remove permanently delete tombstone site custom setting definition saved values", queries: ["Permanently remove the banner setting definition."] },
    approval: { class: "delete", confirmation: "plan" },
    mcpUi: { redeemable: true, exchangeOnly: true },
  },
  settings_write_definition: {
    search: { keywords: "create define setting schema rename retype deprecate custom workspace configuration field", queries: ["Can you add a site preference with a default and a workspace scope?"] },
    approval: { class: "edit", confirmation: "direct" },
  },
} as const satisfies ToolMetadataById;

export const chatBulkMetadata = {
  assistant_chats_cleanup_preview: {
    search: { keywords: "preview find old conversations chat cleanup", queries: ["Which chat histories can be cleaned up?"] },
    approval: { class: "read", confirmation: "direct" },
  },
  assistant_chats_cleanup: {
    title: "Clean up older conversations",
    summary: "Deletes reviewed conversations that still qualify at the chosen cutoff.",
    search: { keywords: "delete clean remove old chats before cutoff conversations", queries: ["Clean up old conversations."] },
    approval: { class: "delete", confirmation: "plan" },
    mcpUi: { redeemable: true, exchangeOnly: true },
  },
  assistant_chats_delete_selected: {
    title: "Delete selected conversations",
    summary: "Deletes the selected conversations that are eligible for removal.",
    search: { keywords: "delete selected chosen saved conversations chat history", queries: ["Delete these selected conversations."] },
    approval: { class: "delete", confirmation: "plan" },
    mcpUi: { redeemable: true, exchangeOnly: true },
  },
} as const satisfies ToolMetadataById;

export const eventDirectoryMetadata = {
  integrations_list_events: {
    search: { keywords: "events plugin hooks webhook topics payload sender", queries: ["Which events can plugins and webhooks receive?"] },
    approval: { class: "read", confirmation: "direct" },
  },
} as const satisfies ToolMetadataById;

export const chatConversationMetadata = {
  assistant_chat_create: {
    search: { keywords: "create new saved conversation chat", queries: ["Start a new saved conversation."] },
    approval: { class: "edit", confirmation: "direct" },
  },
  assistant_chat_fork: {
    search: { keywords: "fork branch split saved chat conversation from message", queries: ["Fork my conversation from this message."] },
    approval: { class: "edit", confirmation: "direct" },
  },
  assistant_chat_update: {
    search: { keywords: "rename title pin unpin saved chat conversation", queries: ["Pin this conversation."] },
    approval: { class: "edit", confirmation: "direct" },
  },
  assistant_chat_delete: {
    title: "Delete saved conversation",
    summary: "Deletes this saved conversation and its messages.",
    search: { keywords: "delete remove saved conversation messages history", queries: ["Delete this saved conversation."] },
    approval: { class: "delete", confirmation: "plan" },
    mcpUi: { redeemable: true, exchangeOnly: true },
  },
} as const satisfies ToolMetadataById;

export const namedPublishPeerMetadata = {
  publish_content_create_peer: {
    search: { keywords: "add named destination peer manual setup staging content publishing", queries: ["Set up another site as a destination for my content."] },
    approval: { class: "edit", confirmation: "direct", input: "human-form" },
  },
  publish_content_rotate_peer_key: {
    search: { keywords: "rotate replace publishing peer API credential staging destination move change destination address remote workspace",
      queries: ["I have a new API key for the staging destination.", "Point my current publishing peer at the new staging address."] },
    approval: { class: "edit", confirmation: "direct", input: "human-form" },
  },
  publish_content_rename_peer: {
    search: { keywords: "rename named publishing peer destination label", queries: ["Rename my staging peer."] },
    approval: { class: "edit", confirmation: "direct" },
  },
  publish_content_delete_peer: {
    title: "Remove publishing peer",
    summary: "Removes this saved publishing destination from the site.",
    search: { keywords: "remove delete forget named publishing peer destination", queries: ["Remove the old staging peer."] },
    approval: { class: "delete", confirmation: "plan" },
    mcpUi: { redeemable: true, exchangeOnly: true },
  },
} as const satisfies ToolMetadataById;

export const assistantProviderSettingsMetadata = {
  assistant_test_saved_provider_connection: {
    title: "Test the saved AI provider connection",
    summary: 'Sends a test request to your saved AI provider using your saved credential.',
    search: { keywords: "test check verify AI provider connection connectivity saved credential endpoint model", queries: ["Test my saved AI provider connection."] },
    approval: { class: "publish", confirmation: "plan" },
    mcpUi: { redeemable: true, exchangeOnly: true },
  },
  assistant_clear_execution_credential: {
    title: "Remove saved assistant key",
    summary: "Removes the saved execution key for the selected provider from your assistant settings.",
    search: { keywords: "remove clear delete my saved assistant execution credential key", queries: ["Remove the saved key for my assistant."] },
    approval: { class: "delete", confirmation: "plan" },
    mcpUi: { redeemable: true, exchangeOnly: true },
  },
  assistant_clear_visitor_credential: {
    title: "Remove visitor assistant key",
    summary: "Removes the site’s saved key for visitor chat.",
    search: { keywords: "remove clear saved visitor chat assistant credential key", queries: ["Remove the key for visitor chat."] },
    approval: { class: "delete", confirmation: "plan" },
    mcpUi: { redeemable: true, exchangeOnly: true },
  },
  assistant_set_execution_provider_settings: {
    search: { keywords: "set choose assistant provider model my execution BYOK", queries: ["Use a different model for my assistant."] },
    approval: { class: "edit", confirmation: "direct" },
  },
  assistant_set_visitor_provider_settings: {
    search: { keywords: "set choose visitor public chat assistant provider model", queries: ["Change the model for my site's visitor assistant."] },
    approval: { class: "edit", confirmation: "direct" },
  },
} as const satisfies ToolMetadataById;

export const publishBackstopMetadata = {
  publish_backstop_status: {
    search: { keywords: "manual hand send backstop availability", queries: ["Can I send content by hand?"] },
    approval: { class: "read", confirmation: "direct" },
  },
  publish_backstop_get_run: {
    search: { keywords: "manual hand send backstop history details", queries: ["What did this hand-send change?"] },
    approval: { class: "read", confirmation: "direct" },
  },
  publish_backstop_plan: {
    title: "Stage items for a publishing check",
    summary: "Transfers the selected files or rows to the destination for review before publishing.",
    search: { keywords: "stage plan manual hand send backstop files rows", queries: ["Check what this hand-send would change."] },
    approval: { class: "edit", confirmation: "direct" },
  },
  publish_backstop_send: {
    title: "Publish a manual send",
    summary: "Applies the staged files or rows to the destination site.",
    search: { keywords: "publish manually send staged backstop items", queries: ["Publish the staged hand-send."] },
    approval: { class: "publish", confirmation: "plan" },
    mcpUi: { redeemable: true, exchangeOnly: true },
  },
  publish_backstop_undo: {
    title: "Undo a manual send",
    summary: "Reverses the send on this site and leaves any items that changed afterward in place.",
    search: { keywords: "undo rollback restore manual hand send backstop", queries: ["Undo this hand-send."] },
    approval: { class: "delete", confirmation: "plan" },
    mcpUi: { redeemable: true, exchangeOnly: true },
  },
} as const satisfies ToolMetadataById;

export const themeOriginalReleaseMetadata = {
  theme_restore_original_release: {
    title: "Restore the original generated theme files",
    summary: "Replaces the generated files with their stored originals and removes generated files added since then.",
    search: { keywords: "theme restore reset original compiled generated release files", queries: ["Restore the original generated files of this built theme."] },
    approval: { class: "restore-over-existing", confirmation: "plan" },
    mcpUi: { redeemable: true, exchangeOnly: true },
  },
} as const satisfies ToolMetadataById;

export const apiKeyToolMetadata = {
  identity_api_key_list: {
    search: { keywords: "list find lookup API access token keys prefix label status", queries: ["Show the site API keys."] },
    approval: { class: "read", confirmation: "direct" },
  },
  identity_api_key_revoke: {
    title: 'Revoke API key',
    summary: 'Revokes one API key, so services using it immediately lose access.',
    search: { keywords: "revoke disable invalidate API key access token", queries: ["Revoke the API key for the old integration."] },
    approval: { class: "escalation", confirmation: "plan" },
    mcpUi: { redeemable: true, exchangeOnly: true },
  },
  identity_api_key_create_principal: {
    title: 'Create API-key account',
    summary: 'Creates a machine account with no permissions, ready to be issued a key.',
    search: { keywords: "create prepare API key machine account service principal access token", queries: ["Create an API-key account for the build service."] },
    approval: { class: "escalation", confirmation: "plan" },
    mcpUi: { redeemable: true, exchangeOnly: true },
  },
} as const satisfies ToolMetadataById;

export const policyPermissionMetadata = {
  identity_policy_add_permission: {
    title: 'Add permission to policy',
    summary: 'Adds one permission to a custom access policy and to everyone who uses it.',
    search: { keywords: "add grant permission custom policy scope access right", queries: ["Give the editorial policy permission to read posts."] },
    approval: { class: "escalation", confirmation: "plan" },
    mcpUi: { redeemable: true, exchangeOnly: true },
  },
} as const satisfies ToolMetadataById;
