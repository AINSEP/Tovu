import assert from "node:assert/strict";
import test from "node:test";

import { MCP_UI_REDEEMABLE_TOOL_IDS, isMcpUiToolCallPermitted } from "../mcp-ui-tool-calls.js";

test("content_post_delete allows an answer to its parked policy card", () => {
  assert.equal(MCP_UI_REDEEMABLE_TOOL_IDS.has("content_post_delete"), true);
  assert.equal(MCP_UI_REDEEMABLE_TOOL_IDS.has("content_post_delete"), true);
  assert.equal(isMcpUiToolCallPermitted({ toolName: "content_post_delete", answersAnExchange: false }), false, "an untrusted callback cannot start a fresh execution");
  assert.equal(isMcpUiToolCallPermitted({ toolName: "content_post_delete", answersAnExchange: true }), true);
});

test("content_post_search is on the allowlist — the real execution path behind the /search composer capability", () => {
  assert.equal(MCP_UI_REDEEMABLE_TOOL_IDS.has("content_post_search"), true);
  assert.ok(MCP_UI_REDEEMABLE_TOOL_IDS.has("content_post_search"));
});

test("deployment_execute_static_publish allows an answer to its parked policy card", () => {
  assert.equal(MCP_UI_REDEEMABLE_TOOL_IDS.has("deployment_execute_static_publish"), true);
  assert.equal(MCP_UI_REDEEMABLE_TOOL_IDS.has("deployment_execute_static_publish"), true);
  assert.equal(isMcpUiToolCallPermitted({ toolName: "deployment_execute_static_publish", answersAnExchange: false }), false, "an untrusted callback cannot start a fresh execution");
  assert.equal(isMcpUiToolCallPermitted({ toolName: "deployment_execute_static_publish", answersAnExchange: true }), true);
});

test("the two read-only static-publish tools are NOT on the allowlist — neither opens an exchange, so admitting them here would only widen this endpoint's reach for no reason", () => {
  assert.equal(MCP_UI_REDEEMABLE_TOOL_IDS.has("deployment_get_static_publish_capabilities"), false);
  assert.equal(MCP_UI_REDEEMABLE_TOOL_IDS.has("deployment_preview_static_publish"), false);
});

test("credential_save redeems the publish-host card; the retired save id cannot redeem", () => {
  assert.equal(MCP_UI_REDEEMABLE_TOOL_IDS.has("credential_save"), true);
  assert.equal(isMcpUiToolCallPermitted({ toolName: "credential_save", answersAnExchange: false }), false);
  assert.equal(isMcpUiToolCallPermitted({ toolName: "credential_save", answersAnExchange: true }), true);
  assert.equal(MCP_UI_REDEEMABLE_TOOL_IDS.has("deployment_propose_custom_provider_credential"), false);
  assert.equal(isMcpUiToolCallPermitted({ toolName: "deployment_propose_custom_provider_credential", answersAnExchange: true }), false);
});

test("deployment_generate_bucket_hosting_setup is NOT on the allowlist — it is a plain read tool that never opens an exchange (spec §3a)", () => {
  assert.equal(MCP_UI_REDEEMABLE_TOOL_IDS.has("deployment_generate_bucket_hosting_setup"), false);
});

test("SECURITY-CRITICAL: an arbitrary tool id is refused, including ones with their own destructive gate", () => {
  assert.equal(MCP_UI_REDEEMABLE_TOOL_IDS.has("collections_execute_cleanup"), false);
  assert.equal(MCP_UI_REDEEMABLE_TOOL_IDS.has("source_control_execute_push"), false);
  assert.equal(MCP_UI_REDEEMABLE_TOOL_IDS.has(""), false);
  assert.equal(MCP_UI_REDEEMABLE_TOOL_IDS.has("content_post_delete "), false, "no fuzzy/trimmed matching");
});

// Moved here from the former `mcp-ui-tool-calls.demo-enabled.test.ts` when the
// `TOVU_ENABLE_DEMO_TOOLS` gate was removed (2026-08-26). That file existed ONLY because this
// entry's membership was computed once at module-import time from the env var, so proving it
// needed a dynamic import in its own process; with the gate gone there is nothing left to isolate,
// and the coverage belongs in the file that already owns this area. The assertion is inverted from
// what it used to be: membership is now unconditional.
test("assistant_demo_choices is on the allowlist unconditionally — it performs no token redemption because it has nothing to redeem", () => {
  assert.equal(MCP_UI_REDEEMABLE_TOOL_IDS.has("assistant_demo_choices"), true);
  assert.ok(MCP_UI_REDEEMABLE_TOOL_IDS.has("assistant_demo_choices"));
});

test("assistant_ask_choice is on the allowlist — it holds up the same held-open-exchange shape content_post_delete does, not assistant_demo_choices's carve-out", () => {
  assert.equal(MCP_UI_REDEEMABLE_TOOL_IDS.has("assistant_ask_choice"), true);
  assert.ok(MCP_UI_REDEEMABLE_TOOL_IDS.has("assistant_ask_choice"));
});

// S4 (2026-09-24): the standalone `agent_plugins_uninstall` tool this allowlist used to carry a
// separate entry for (2026-09-14) was deleted — its Agent Plugin branch now redeems through this SAME
// `plugins_uninstall` entry, covering BOTH plugin families with the one id.
test("plugins_uninstall is on the allowlist — it parks on the human's confirm/cancel click the same way media_trash_asset does, for either plugin family (2026-09-16)", () => {
  assert.equal(MCP_UI_REDEEMABLE_TOOL_IDS.has("plugins_uninstall"), true);
  assert.ok(MCP_UI_REDEEMABLE_TOOL_IDS.has("plugins_uninstall"));
});

test("agent_plugins_update can answer its parked policy card but cannot start from a surface callback", () => {
  assert.equal(MCP_UI_REDEEMABLE_TOOL_IDS.has("agent_plugins_update"), true);
  assert.equal(isMcpUiToolCallPermitted({ toolName: "agent_plugins_update", answersAnExchange: false }), false);
  assert.equal(isMcpUiToolCallPermitted({ toolName: "agent_plugins_update", answersAnExchange: true }), true);
});

test("custom_credential_make_request is on the allowlist — its DELETE method holds up the same held-open-exchange shape content_post_delete does (2026-08-31)", () => {
  assert.equal(MCP_UI_REDEEMABLE_TOOL_IDS.has("custom_credential_make_request"), true);
  assert.ok(MCP_UI_REDEEMABLE_TOOL_IDS.has("custom_credential_make_request"));
});

test("custom_credential_create is on the allowlist — it holds up the same held-open-exchange shape custom_credential_set_token does (2026-09-03)", () => {
  assert.equal(MCP_UI_REDEEMABLE_TOOL_IDS.has("credential_save"), true);
  assert.ok(MCP_UI_REDEEMABLE_TOOL_IDS.has("credential_save"));
});

test("external_mcp_reauth_prompt is on the allowlist — it holds up the same held-open-exchange shape content_post_delete does (2026-09-02)", () => {
  assert.equal(MCP_UI_REDEEMABLE_TOOL_IDS.has("external_mcp_reauth_prompt"), true);
  assert.ok(MCP_UI_REDEEMABLE_TOOL_IDS.has("external_mcp_reauth_prompt"));
});

// 2026-09-08 — `external_mcp_save` (`features/external-mcp/tool-registrations.ts`) holds up the SAME
// held-open-exchange shape `content_post_delete`/`media_trash_asset` do: its handler opens a
// `SurfaceExchangeStore` exchange and parks on the human's "Add server"/Cancel click before writing
// anything. Found missing by a live product test (ADS-memory/reports/
// 2026-09-08-dock-recovery-product-test.md): the assistant's own proposed connection-recovery flow
// rendered the form correctly, then every submission 403'd with TOOL_NOT_ALLOWLISTED — the exact
// gap `media_trash_asset` shipped with for one commit, this time on the tool the report calls "the
// one path available through the audited tools".
test("external_mcp_save is on the allowlist — it holds up the same held-open-exchange shape content_post_delete does (2026-09-08 dock-recovery product test)", () => {
  assert.equal(MCP_UI_REDEEMABLE_TOOL_IDS.has("external_mcp_save"), true);
  assert.ok(MCP_UI_REDEEMABLE_TOOL_IDS.has("external_mcp_save"));
});

test("credential_copy_from_project and plugin_source_delete only answer their parked cards — a surface callback cannot start either", () => {
  for (const id of ["credential_copy_from_project", "plugin_source_delete"]) {
    assert.equal(MCP_UI_REDEEMABLE_TOOL_IDS.has(id), true);
    assert.equal(isMcpUiToolCallPermitted({ toolName: id, answersAnExchange: false }), false, `${id}: an untrusted callback cannot start a fresh execution`);
    assert.equal(isMcpUiToolCallPermitted({ toolName: id, answersAnExchange: true }), true);
  }
});

test("custom_credential_write_files runs normally and cannot be executed by a surface callback", () => {
  assert.equal(MCP_UI_REDEEMABLE_TOOL_IDS.has("custom_credential_write_files"), false);
  assert.equal(MCP_UI_REDEEMABLE_TOOL_IDS.has("custom_credential_write_files"), false);
});

// ---------------------------------------------------------------------------
// The closed-set property
// ---------------------------------------------------------------------------
//
// The exact expected set below makes every callback admission change a deliberate review.

/**
 * Exactly what this endpoint will forward to. Adding an entry must be a deliberate edit HERE too.
 *
 * This list was stale from the moment the 2026-09-08 delete-confirmation family
 * (`comments_trash_comment`/`widgets_trash_instance`/`theme_trash_file`/`redirects_tombstone`/
 * `webhooks_delete_subscription`/`media_trash_asset`) landed in `MCP_UI_REDEEMABLE_TOOL_IDS` without
 * a matching edit here — this closed-set test was RED against the real production allowlist before
 * this comment was written (six entries under-counted), an instance of the exact "fix lands in one
 * arm, leaves the sibling assertion behind" defect class `external_mcp_save`'s own gap belongs to.
 * Brought current in the same pass that adds `external_mcp_save`, rather than left red for an
 * unrelated-looking reason.
 */
// Each reply can only resolve a confirmation already parked for that one action.
const ADMIN_PARITY_CONFIRMATION_IDS = [
  // Access changes, permanent setting removal and the paid provider test: each asks on every call.
  "identity_api_key_revoke", "identity_api_key_create_principal", "identity_policy_add_permission",
  "settings_remove_definition", "assistant_test_saved_provider_connection",
  "publish_backstop_send", "publish_backstop_undo", "theme_restore_original_release",
  "assistant_chat_delete",
  "assistant_chats_cleanup",
  "assistant_chats_delete_selected",
  "assistant_clear_execution_credential",
  "assistant_clear_visitor_credential",
  "content_autosave_clear",
  "publish_content_delete_peer",
] as const;

const EXPECTED_ALLOWLIST = [
  // Site update: the apply card is the only way an update lands (its exchange-only click is redeemed on that card).
  "site_update_apply",
  "sites_delete_trashed_site",
  "media_delete_provider_credential",
  // Consent writes now use the same principal-bound policy exchange as other publish cards.
  "consent_publish_settings",
  // Mail provider switch and the operator's own test send (email provider contract v1, 2026-10-21).
  // The test send still asks after provider selection became direct.
  "mail_send_test",
  // Suppression removal (email phase 5): owner-only, a fresh plan card every time.
  "mail_remove_suppression",
  // Clear all captured test emails (bt2-todos G7-7/848): owner-only, a fresh count card every time.
  "mail_clear_captured",
  // Storage cleanup (P11 ST-15c): owner-only, a fresh measured card for every live pass.
  "site_storage_cleanup",
  // Provider switching previously used the same principal-bound plan confirmation as mail provider changes.
  // Selection now writes directly, so this exchange list tracks actions that still open cards.
  // Owner-approved policy cards and the host-secret form, each principal-bound and parked.
  "change_sets_revert",
  "collections_content_type_tombstone",
  "comments_trash_comment",
  "content_post_delete",
  "deployment_execute_static_publish",
  "deployment_ops_deploy",
  "deployment_ops_set_secret",
  "deployment_ops_unset_secret",
  "media_trash_asset",
  "page.click",
  "page.drag",
  "publish_content_publish",
  "redirects_tombstone",
  "source_control_execute_commit",
  // Demo 2026-11-02: switching the live site's theme is a `publish`-class policy card.
  "theme_set_active",
  "theme_trash",
  "theme_trash_file",
  // Reversible theme replacements run directly; duplication retains its activation policy card.
  "theme_duplicate",
  "trash_item",
  "widgets_trash_instance",

  "credential_save",
  // 9b20083b6 — owner-only (installation owner + system.write + local host), re-admitted per step;
  // source/keys/Overwrite are chosen only in its parked card. Exchange-only (`mcpUi.exchangeOnly`).
  "credential_copy_from_project",
  // 0f7305e84 — `confirmation: 'plan'` delete card (approvalToolHandler, digest-pinned); draft files only.
  "plugin_source_delete",
  // b6c11b876 / 157b55145 — `confirmation: 'plan'` restart card (approvalToolHandler); exchange-only,
  // so this endpoint only answers the parked card and never starts a restart itself.
  "site_restart",
  "site_share_revoke",
  // e7b836bd5 — `confirmation: 'policy'`, class `trash` (restorable, no card opens). Policy ids are
  // exchange-only, so with no parked exchange this endpoint can never run it.
  "members_delete",

  "members_request_magic_link",
  "newsletter_resend_confirmation",
  "newsletter_send_test",
  "newsletter_send_campaign",
  "newsletter_schedule_campaign",
  "newsletter_resume_campaign",
  "trash_empty",
  "trash_purge_item",
  "media_purge_asset",
  "comments_purge_comment",
  "identity_user_delete",
  "external_mcp_delete",
  "custom_credential_delete",
  "deployment_delete_provider_credential",
  "source_control_delete_credential",
  "settings_set_value",
  "settings_clear_value",
  // 2026-09-27 (S-G1, 1ec285153) — the generic Agent Plugin Connect card; see the allowlist's own entry.
  "agent_plugin_connect",
  // Explicit updates park on the principal-bound policy confirmation card.
  "agent_plugins_update",

  // 2026-10-04 (852d711e6, Layout B) — the confirmed plugin-note save (`requireHumanConfirm`).
  "assistant_ask_choice",
  "markup_review_response",
  "assistant_demo_choices",
  "assistant_tool_failure_recovery",
  "assistant_tool_access",
  "content_post_search",

  "custom_credential_make_request",


  "external_mcp_reauth_prompt",
  "external_mcp_save",
  "backup_execute_restore",
  "database_execute_migrate_forward",
  "identity_policy_delete",
  "identity_role_delete",
  "identity_user_create",
  "plugins_uninstall",
  // `plugins_install` / `skills_install` were here 2026-10-05 behind a confirm card, then dropped the
  // same day (owner: only permanent deletes confirm). They open no exchange, so they must stay OFF.
  // 2026-09-27 — database transfer: the Copy/Cancel card and the private destination-address form
  // (`features/database-transfer`).
  "database_transfer_run",
  "database_transfer_set_destination",
  "taxonomy_execute_merge_term",
  "publish_content_execute_pull",
  "webhooks_delete_subscription",
  // 2026-10-21 — site search: the reindex and provider-switch cards (`server/runtime/composition/site-search-tools.ts`).
  "search_reindex",
  "search_set_provider",
  // de2fa37fe / 66c5fa625: exact file batches park on principal-bound policy cards.
  "fs_write_files",
  "files_copy",
  "image_transform",
  // ae1691994: a plan card records a verified payment outcome. Exchange-only: a click answers the parked call.
  "commerce_resolve_unknown",
  // 064d6145f (P3-T4.T): deleting a routine opens its own card inside the handler; creating, pausing
  // and resuming run directly. Exchange-only, and while ROUTINES_RELEASE_ENABLED=false no routine tool
  // is registered, so no routine card can be parked — proven at the route by
  // mcp-ui-tool-calls-route.test.ts ("routine writers on the dark surface") and at composition by
  // create-app-routine-wiring.test.ts.
  "routine_delete",
  // The confirmation cards the chat gained with their tools: a plan card per call (subscriber import, settings group
  // reset, skill removal) and Jini's own plan approval for emptying the local trace. All four are exchange-only:
  // the next test pins that none can run from a fresh callback.
  "newsletter_create_subscription",
  "newsletter_import_subscriptions",
  "settings_reset",
  "skills_uninstall",
  "observability_clear_trace",
  ...ADMIN_PARITY_CONFIRMATION_IDS,
  // Jini's card before the CLI deletes files on this computer (`agent-daemon-cli-approvals.ts`).
  "native__delete",
  // Image generation spends money, so its card asks before the provider is called.
  "media_generate_asset",
];

test("SECURITY-CRITICAL: the allowlist is exactly this set — widening it cannot happen silently", () => {
  assert.deepEqual([...MCP_UI_REDEEMABLE_TOOL_IDS].sort(), [...EXPECTED_ALLOWLIST].sort());
});

test("the confirmation cards added with their tools can only answer a parked exchange, never run a fresh callback", () => {
  for (const id of ["newsletter_import_subscriptions", "settings_reset", "skills_uninstall", "observability_clear_trace", "media_generate_asset", ...ADMIN_PARITY_CONFIRMATION_IDS]) {
    assert.equal(isMcpUiToolCallPermitted({ toolName: id, answersAnExchange: true }), true, id);
    assert.equal(isMcpUiToolCallPermitted({ toolName: id, answersAnExchange: false }), false, id);
  }
});

test("the CLI's delete card can only be answered, never run from a fresh callback", () => {
  assert.equal(isMcpUiToolCallPermitted({ toolName: "native__delete", answersAnExchange: true }), true);
  assert.equal(isMcpUiToolCallPermitted({ toolName: "native__delete", answersAnExchange: false }), false);
});

test('revoking a saved-key grant opens no exchange and cannot execute from a card callback', () => {
  assert.equal(isMcpUiToolCallPermitted({ toolName: 'project_key_use', answersAnExchange: true }), false);
  assert.equal(isMcpUiToolCallPermitted({ toolName: 'project_key_use', answersAnExchange: false }), false);
});

test("file-batch callbacks can only answer parked exchanges, never start fresh writes", () => {
  for (const id of ["fs_write_files", "files_copy", "image_transform", "theme_duplicate"]) {
    assert.equal(MCP_UI_REDEEMABLE_TOOL_IDS.has(id), true);
    assert.equal(isMcpUiToolCallPermitted({ toolName: id, answersAnExchange: false }), false, id);
    assert.equal(isMcpUiToolCallPermitted({ toolName: id, answersAnExchange: true }), true, id);
  }
});

test("a verified payment outcome can only answer its parked card, never run from a fresh callback", () => {
  assert.equal(isMcpUiToolCallPermitted({ toolName: "commerce_resolve_unknown", answersAnExchange: false }), false);
  assert.equal(isMcpUiToolCallPermitted({ toolName: "commerce_resolve_unknown", answersAnExchange: true }), true);
});

test("security: only an exact plugin-tool id shape may answer a parked exchange; look-alikes are refused", () => {
  assert.equal(isMcpUiToolCallPermitted({ toolName: "p_acme_office__append_rows", answersAnExchange: true }), true);
  for (const id of ["xp_acme__append", "p_acme__append/../x", "p_Acme__append", "p_acme__", "p_acme_append", "content_p_acme__x"]) {
    assert.equal(isMcpUiToolCallPermitted({ toolName: id, answersAnExchange: true }), false, id);
  }
});

test("direct theme replacements cannot execute through surface callbacks", () => {
  for (const id of ["theme_write_file", "theme_reset_file", "theme_edit_file", "theme_import_file_from_url", "theme_import_local_file"]) {
    assert.equal(MCP_UI_REDEEMABLE_TOOL_IDS.has(id), false, id);
    assert.equal(isMcpUiToolCallPermitted({ toolName: id, answersAnExchange: false }), false, id);
    assert.equal(isMcpUiToolCallPermitted({ toolName: id, answersAnExchange: true }), false, id);
  }
});

test("markup review can only receive a click for a parked exchange", () => {
  const toolName = "markup_review_response";
  assert.equal(isMcpUiToolCallPermitted({ toolName, answersAnExchange: false }), false);
  assert.equal(isMcpUiToolCallPermitted({ toolName, answersAnExchange: true }), true);
  assert.equal(isMcpUiToolCallPermitted({ toolName, answersAnExchange: true }, { typedAnswer: true }), false);
  for (const writer of ["pages_write_html", "pages_write_region", "pages_move_region"]) {
    assert.equal(isMcpUiToolCallPermitted({ toolName: writer, answersAnExchange: false }), false, writer);
    assert.equal(isMcpUiToolCallPermitted({ toolName: writer, answersAnExchange: true }), false, writer);
  }
});

// L11 Stryker: PLUGIN_TOOL_ID's anchors, quantifiers and character class each survived mutation.
test("security: the plugin-tool id table pins anchors, quantifiers and the character class", () => {
  for (const id of ["p_a__b", "p_a1__b2", "p_acme_office__append_rows", "p_0__9", "p_a___b"]) {
    assert.equal(isMcpUiToolCallPermitted({ toolName: id, answersAnExchange: true }), true, id);
    assert.equal(isMcpUiToolCallPermitted({ toolName: id, answersAnExchange: false }), false, `${id} never starts a fresh execution`);
  }
  for (const id of ["", "p_", "p___", "p__b", "p_a__", "p_a__b\n", "p_a__b ", " p_a__b", "p_a__B", "P_a__b", "p_a-b__c", "p_a__b-c",
    "p_a.b__c", "pa__b", "p_a_b", "xp_a__b", "p_a__b/x"]) {
    assert.equal(isMcpUiToolCallPermitted({ toolName: id, answersAnExchange: true }), false, JSON.stringify(id));
  }
});
