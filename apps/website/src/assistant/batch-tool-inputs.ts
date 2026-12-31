import { applyBatchInputs as applyCoreBatchInputs, batchEligibilityFor, defaultBatchableTools, ToolInputError, type ToolRegistration, type BatchableTool, type BatchOptOut } from '@jini-ai/core';
import { THEME_CONTENT_REPLACEMENT_TOOL_IDS } from '../contracts/core/tool-metadata/theme.js';
import { PERMANENT_DELETE_TOOLS } from '../contracts/headless/index.js';

export function supportsCombinedDeletePlan({ toolId }: { toolId: string }, _optional = {}): boolean {
  return toolId !== "trash_empty" && toolId !== "deployment_ops_unset_secret" &&
    toolId !== "sites_delete_trashed_site" && toolId !== "media_delete_provider_credential" && toolId !== "skills_uninstall" &&
    PERMANENT_DELETE_TOOLS.some(tool => tool.id === toolId);
}

/** Cheap row-level writes the assistant repeats by the dozen (owner evidence, 2026-10-22: 145
 *  taxonomy_create_term, 83 redirects_tombstone, 51 taxonomy_assign_terms, 51
 *  seo_set_entry_overrides, 14 theme_trash_file single calls in one chat). */
const ROW_LEVEL_MAX_ITEMS = 100;

/** Per-tool settings over the default `{ toolId }` entry; eligibility is selected below.
 * This list chooses combined plans, raises or lowers caps, or adds item defaults/validation. */
export const BATCH_TOOL_SETTINGS: readonly BatchableTool[] = [
  ...THEME_CONTENT_REPLACEMENT_TOOL_IDS.map(toolId => ({ toolId, mode: 'plan' as const })),
  ...[
    "redirects_create", "redirects_update", "redirects_tombstone",
    "taxonomy_create_term", "taxonomy_rename_term", "taxonomy_assign_terms", "taxonomy_unassign_terms",
    "seo_set_entry_overrides", "theme_trash_file", "trash_item", "content_post_delete", "media_trash_asset",
    "widgets_trash_instance", "comments_trash_comment", "comments_approve_comment", "comments_mark_comment_spam",
  ].map(toolId => ({ toolId, maxItems: ROW_LEVEL_MAX_ITEMS })),
  { toolId: "theme_read_file", maxItems: 20 },
  { toolId: 'plugin_source_read', maxItems: 20 },
  // Bulk local media imports; each item still runs the single-file path one at a time.
  { toolId: "media_import_local_file", maxItems: 50 },
  // 10 pages x 8,000 characters keeps one result near what a single default fetch used to return.
  { toolId: "web_fetch_page", maxItems: 10, itemDefaults: { maxChars: 8_000 }, validateItem: ({ input }) => {
    if (typeof input === "object" && input !== null && "screenshot" in input && input.screenshot === true) {
      throw new ToolInputError({ message: "web_fetch_page: screenshot is unavailable in batch items; use a single render call with screenshot: true." });
    }
  } },
];

const ASKS = "asks a human per call; batched it would ask once per item";
const SINGLETON = "one site-wide setting or action; there is nothing per item to batch";

/** Tools kept single-call, each with its reason; every other read or write takes `items`.
 * Native items fields retain their existing owner. The production-catalog test checks coverage. */
export const BATCH_OPT_OUT: readonly BatchOptOut[] = [
  // F5: Jini intentionally strips item images from batch JSON; viewers must return visible images.
  ...["media_view_video", "media_view_image", "web_screenshot_page", "assistant_demo_image"]
    .map(toolId => ({ toolId, reason: "returns images the agent must see; batch item JSON strips image blocks" })),
  // Leaves this site or acts on a live host.
  { toolId: "fs_write_files", reason: `already writes an array of files to the picked folder after one approval; ${ASKS}` },
  { toolId: "deployment_ops_deploy", reason: `deploys to a live host; ${ASKS}` },
  { toolId: "deployment_execute_static_publish", reason: `publishes the whole site to a live host; ${ASKS}` },
  { toolId: "deployment_ops_set_secret", reason: `replaces a live secret; ${ASKS}` },
  { toolId: "deployment_trigger_export", reason: "exports the whole site in one call" },
  { toolId: "deployment_set_dockerfile", reason: SINGLETON },
  { toolId: "publish_content_publish", reason: "already takes items and pushes them live in one call" },
  { toolId: "publish_backstop_plan", reason: "already takes a selection to stage in one call" },
  { toolId: "publish_backstop_send", reason: `publishes one reviewed hand-send plan; ${ASKS}` },
  { toolId: "publish_backstop_undo", reason: `undoes one audited hand-send; ${ASKS}` },
  { toolId: "publish_content_execute_pull", reason: `overwrites local content from live; ${ASKS}` },
  { toolId: "source_control_execute_commit", reason: `pushes a commit to a git host; ${ASKS}` },
  { toolId: "newsletter_send_campaign", reason: `emails a whole list; ${ASKS}` },
  { toolId: "newsletter_schedule_campaign", reason: `schedules a list-wide email; ${ASKS}` },
  { toolId: "newsletter_resume_campaign", reason: `resumes a list-wide email; ${ASKS}` },
  { toolId: "newsletter_import_subscriptions", reason: `already takes a list of up to 500 subscribers in one call; ${ASKS}` },
  { toolId: "media_generate_asset", reason: `spends money with the media provider; ${ASKS}` },
  { toolId: "mail_send_test", reason: `sends mail through the provider; ${ASKS}` },
  { toolId: "mail_remove_suppression", reason: `lets mail reach one address again, each with its own recorded reason; ${ASKS}` },
  { toolId: "mail_clear_captured", reason: `deletes every reviewed captured test email of this site; ${ASKS}` },
  { toolId: "site_storage_cleanup", reason: `one site-wide retention pass that removes old copies and expired shares; ${ASKS}` },
  { toolId: "consent_publish_settings", reason: `publishes consent settings live; ${ASKS}` },
  { toolId: "custom_credential_make_request", reason: `an outbound credentialed request whose DELETE ${ASKS}` },
  // Escalations, overwrites and permanent deletes that ask.
  { toolId: "mail_set_provider", reason: SINGLETON },
  { toolId: "comments_set_provider", reason: SINGLETON },
  { toolId: "consent_update_settings", reason: `site-wide consent draft; ${ASKS}` },
  { toolId: "plugins_set_enabled", reason: "toggles a single plugin" },
  { toolId: "agent_plugins_update", reason: `replacing a plugin's code is an escalation that ${ASKS}` },
  { toolId: "visitor_tool_configure", reason: "writes one visitor policy revision" },
  { toolId: "settings_set_value", reason: "writes one setting revision" },
  { toolId: "settings_clear_value", reason: "clears one setting revision" },
  { toolId: "settings_reset", reason: `resets a whole settings group at once; ${ASKS}` },
  { toolId: "observability_clear_trace", reason: `empties the whole local trace; ${ASKS}` },
  { toolId: "database_execute_migrate_forward", reason: `migrates the whole database; ${ASKS}` },
  { toolId: "database_transfer_run", reason: `overwrites the destination database; ${ASKS}` },
  { toolId: "backup_execute_restore", reason: `restores the whole site over current data; ${ASKS}` },
  { toolId: "change_sets_revert", reason: `overwrites current data; ${ASKS}` },
  { toolId: "taxonomy_execute_merge_term", reason: `permanently merges terms; ${ASKS}` },
  { toolId: "plugin_source_delete", reason: `permanently deletes plugin source; ${ASKS}` },
  { toolId: "publish_content_delete_peer", reason: `removes one named peer; ${ASKS}` },
  { toolId: "content_autosave_clear", reason: `discards one recoverable editor draft; ${ASKS}` },
  { toolId: "assistant_clear_execution_credential", reason: `removes the selected saved execution credential; ${ASKS}` },
  { toolId: "assistant_clear_visitor_credential", reason: `removes the visitor assistant credential; ${ASKS}` },
  { toolId: "assistant_chat_delete", reason: `removes one conversation; ${ASKS}` },
  { toolId: "assistant_chats_cleanup", reason: "one approval already binds the entire reviewed cleanup selection" },
  { toolId: "assistant_chats_delete_selected", reason: "one approval already covers the submitted conversation ids" },
  // Batched through ONE combined confirmation plan in `tool-registrations.ts` instead.
  ...PERMANENT_DELETE_TOOLS.filter(tool => supportsCombinedDeletePlan({ toolId: tool.id }))
    .map(tool => ({ toolId: tool.id, reason: "batched through one combined confirmation plan, not per-item asks" })),
  { toolId: "trash_empty", reason: "already empties the whole Trash in one call" },
  { toolId: "deployment_ops_unset_secret", reason: `removes a live secret; ${ASKS}` },
  // Server restart, site switch and whole-site actions.
  { toolId: "sites_update_config", reason: SINGLETON },
  { toolId: "sites_set_home", reason: SINGLETON },
  { toolId: "sites_delete_trashed_site", reason: `pins one Trash entry and its storage at a time; ${ASKS}` },
  { toolId: "media_delete_provider_credential", reason: `pins one saved credential revision at a time; ${ASKS}` },
  { toolId: "skills_uninstall", reason: `removes one skill's files at a time; ${ASKS}` },
  { toolId: "theme_restore_original_release", reason: `restores an entire generated release; ${ASKS}` },
  { toolId: "theme_restore_held_back", reason: "validates one checked theme digest" },
  { toolId: "sites_switch_site", reason: "switches the active site; later calls run on the new site" },
  { toolId: "sites_create_site", reason: "creates and registers a whole site" },
  { toolId: "sites_duplicate_site", reason: "one call already copies a whole site" },
  { toolId: "preview_reload", reason: "reloads the preview server" },
  { toolId: "theme_rescan", reason: "rescans every theme in one call" },
  { toolId: "theme_set_active", reason: "only one theme can be active" },
  { toolId: "theme_duplicate", reason: `optional activation changes the live theme; ${ASKS}` },
  { toolId: "backup_create_restore_point", reason: "one restore point already covers the whole site" },
  { toolId: "site_import_backup", reason: "imports a whole site" },
  { toolId: "site_backup_push", reason: "pushes a whole-site backup plan" },
  { toolId: "site_share_create", reason: "one share already covers the whole site" },
  { toolId: "site_export_static", reason: "one static export already renders the whole site" },
  { toolId: "site_share_revoke", reason: `deletes one export's ZIP and link at a time; ${ASKS}` },
  { toolId: "identity_api_key_revoke", reason: ASKS },
  { toolId: "identity_api_key_create_principal", reason: ASKS },
  { toolId: "identity_policy_add_permission", reason: ASKS },
  { toolId: "assistant_test_saved_provider_connection", reason: ASKS },
  { toolId: "settings_remove_definition", reason: ASKS },
  { toolId: "credential_copy_from_project", reason: "copies every matching credential in one call" },
  { toolId: "forms_pull_submissions", reason: "pulls every form's submissions in one call" },
  { toolId: "publish_content_connect", reason: SINGLETON },
  { toolId: "publish_content_disconnect", reason: SINGLETON },
  { toolId: "publish_content_plan_pull", reason: "plans one whole-site pull" },
  { toolId: "database_transfer_set_destination", reason: SINGLETON },
  { toolId: "comments_update_settings", reason: SINGLETON },
  { toolId: "seo_set_settings", reason: SINGLETON },
  { toolId: "seo_regenerate_sitemap", reason: SINGLETON },
  { toolId: "theme_update_preview_switcher", reason: SINGLETON },
  { toolId: "workspace_update", reason: SINGLETON },
  // Already take an array of targets, or an `items` field of their own.
  { toolId: "menus_create_menu", reason: "its own items field is the menu tree" },
  { toolId: "menus_update_menu_tree", reason: "its own items field is the menu tree" },
  { toolId: "redirects_import", reason: "already takes an array of rules" },
  { toolId: "custom_credential_write_files", reason: "already writes an array of files in one commit" },
  { toolId: "site_collect_page_evidence", reason: "already takes an array of paths" },
  { toolId: "assistant_render_ui", reason: "already renders an array of components as one surface" },
  // Interactive: each call waits for the person or a sign-in.
  { toolId: "assistant_ask_choice", reason: "interactive ask; blocks for the person's answer" },
  { toolId: "external_mcp_reauth_prompt", reason: "interactive notice; blocks until acknowledged" },
  { toolId: "credential_save", reason: "opens a secure credential card for the person" },
  { toolId: "identity_user_create", reason: "opens a dialog where the person types the new password" },
  { toolId: "agent_plugin_connect", reason: "interactive sign-in flow" },
  { toolId: "external_mcp_oauth_connect", reason: "interactive sign-in flow" },
  { toolId: "external_mcp_oauth_poll_device", reason: "polls one pending device sign-in" },
  { toolId: "deployment_ops_wait", reason: "waits on one deploy; a batch would chain long waits" },
];

/** Resolve default eligibility plus pure list reads, minus opt-outs, retaining per-tool limits.
 * @param required.registrations - The assembled registrations, before batch wrapping.
 * @returns Only tools present in the registration list, without mutating registrations.
 * @example resolveBatchableTools({ registrations });
 * @complexity O(r) time and space for r registrations; no I/O.
 */
export function resolveBatchableTools(
  { registrations }: { registrations: readonly ToolRegistration[] },
  _optional: Record<string, never> = {},
): BatchableTool[] {
  const toolsById = new Map(defaultBatchableTools({ registrations }, { optOut: BATCH_OPT_OUT, settings: BATCH_TOOL_SETTINGS })
    .map(tool => [tool.toolId, tool]));
  const settings = new Map(BATCH_TOOL_SETTINGS.map(tool => [tool.toolId, tool]));
  const optOut = new Set(BATCH_OPT_OUT.map(entry => entry.toolId));
  // Jini's list-read exclusion is a host default, not a safety boundary. Pure optional-selector and
  // list reads take items here too, unless opted out with a reason. Native items stay owned.
  for (const registration of registrations) {
    const toolId = registration.descriptor.id;
    if (registration.descriptor.sideEffects !== "none" || batchEligibilityFor({ registration }, { optOut }) !== "list-read") continue;
    toolsById.set(toolId, settings.get(toolId) ?? { toolId });
  }
  return registrations.flatMap(registration => toolsById.get(registration.descriptor.id) ?? []);
}

/** Apply the shared batch wrapper; batching and per-item normalization belong to Jini.
 * Read batches reuse each scoped, authorized handler. Each merged-card item selects get/list
 * after normalization; either branch retains its original domain permission gate.
 * @param optional.tools - Explicit list replacing the default-on selection (tests, peer reads).
 */
export function applyBatchInputs(
  { registrations }: { registrations: readonly ToolRegistration[] },
  { tools }: { tools?: readonly BatchableTool[] } = {},
): ToolRegistration[] {
  return applyCoreBatchInputs({ registrations }, { tools: tools ?? resolveBatchableTools({ registrations }) });
}
