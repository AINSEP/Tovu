import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { PERMANENT_DELETE_TOOLS } from "../../contracts/headless/index.js";
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { nativeToolMetadata } from '../../contracts/core/tool-metadata/index.js';
import { toolSearchKeywords } from '../tool-search-keywords.js';
import { TOOL_APPROVAL_POLICY } from '../../contracts/headless/index.js';
import { SECRET_FORM_CARD_DEFINITIONS } from '../../contracts/headless/index.js';
import { MCP_UI_REDEEMABLE_TOOL_IDS, isMcpUiToolCallPermitted } from '../mcp-ui-tool-calls.js';
import { RENDER_UI_TOOL_ID } from '../render-ui-tool.js';
import { realToolCatalog } from './real-tool-catalog.fixture.js';

/** Phase 16 baseline with reviewed discovery additions, visitor-tool management and phase 7's
 * vendor-neutral native vocabulary. Bundled declarations enrich search separately; exact native
 * strings and callback restrictions remain independently pinned. */
const priorBaseline = JSON.parse(readFileSync(new URL('./fixtures/tool-metadata.baseline.json', import.meta.url), 'utf8')) as {
  keywords: Record<string, string>; queries: Record<string, string[]>; approvals: Record<string, unknown>;
  policyConfirmationIds: string[]; secretForms: Record<string, unknown>; redeemableIds: string[]; exchangeOnlyIds: string[];
};

// Pin the new admin parity projections alongside the existing fixture, which still checks every old key.
const addedAdminProjections = [
  ['analytics_list_stale_pages', 'stale pages outdated content recent views',
    'Which popular pages need updating?', { class: 'read', confirmation: 'direct' }],
  // Access changes require a fresh operator approval from signed-in chat.
  ['identity_api_key_revoke', 'revoke disable invalidate API key access token',
    'Revoke the API key for the old integration.', { class: 'escalation', confirmation: 'plan' }],
  ['identity_api_key_create_principal', 'create prepare API key machine account service principal access token',
    'Create an API-key account for the build service.', { class: 'escalation', confirmation: 'plan' }],
  ['identity_policy_add_permission', 'add grant permission custom policy scope access right',
    'Give the editorial policy permission to read posts.', { class: 'escalation', confirmation: 'plan' }],
  // Permanent removal disables the setting and every saved value for it.
  ['settings_remove_definition', 'remove permanently delete tombstone site custom setting definition saved values',
    'Permanently remove the banner setting definition.', { class: 'delete', confirmation: 'plan' }],
  // Testing a saved connection sends a request that can incur provider charges.
  ['assistant_test_saved_provider_connection', 'test check verify AI provider connection connectivity saved credential endpoint model',
    'Test my saved AI provider connection.', { class: 'publish', confirmation: 'plan' }],
  ['system_ensure_site_key', 'initialize setup generate site key encryption',
    'Can you set up the encryption key for this site?', { class: 'edit', confirmation: 'direct' }],
  ['system_preview_site_key_reset', 'preview site key reset start fresh impact credentials signing',
    'What would I lose if I reset the site key?', { class: 'read', confirmation: 'direct' }],
  ['plugins_get_preview_status', 'plugin draft analysis preview enabled status',
    'Is the content analysis plugin ready to preview drafts?', { class: 'read', confirmation: 'direct' }],
  ['deployment_list_publish_destinations', 'previous publish destination deployment history picker',
    'Where have I published this site before?', { class: 'read', confirmation: 'direct' }],
  ['assistant_set_execution_provider_settings', 'set choose assistant provider model my execution BYOK',
    'Use a different model for my assistant.', { class: 'edit', confirmation: 'direct' }],
  ['assistant_set_visitor_provider_settings', 'set choose visitor public chat assistant provider model',
    "Change the model for my site's visitor assistant.", { class: 'edit', confirmation: 'direct' }],
  ['publish_backstop_status', 'manual hand send backstop availability',
    'Can I send content by hand?', { class: 'read', confirmation: 'direct' }],
  ['publish_backstop_get_run', 'manual hand send backstop history details',
    'What did this hand-send change?', { class: 'read', confirmation: 'direct' }],
  ['publish_backstop_plan', 'stage plan manual hand send backstop files rows',
    'Check what this hand-send would change.', { class: 'edit', confirmation: 'direct' }],
  ['publish_backstop_send', 'publish manually send staged backstop items',
    'Publish the staged hand-send.', { class: 'publish', confirmation: 'plan' }],
  ['publish_backstop_undo', 'undo rollback restore manual hand send backstop',
    'Undo this hand-send.', { class: 'delete', confirmation: 'plan' }],
  ['theme_restore_original_release', 'theme restore reset original compiled generated release files',
    'Restore the original generated files of this built theme.', { class: 'restore-over-existing', confirmation: 'plan' }],
  ['assistant_detect_execution_agents', 'detect rescan execution agents installed local CLI models',
    'Which execution agents are installed?', { class: 'read', confirmation: 'direct' }],
  ['assistant_test_execution_agent', 'test local execution agent CLI installed authenticated model',
    'Is my local agent ready to use?', { class: 'read', confirmation: 'direct' }],
  ['content_autosave_read', 'read post page editor parked draft autosave recovery',
    'Is there a recovered draft for this post?', { class: 'read', confirmation: 'direct' }],
  ['content_autosave_write', 'park write editor unsaved draft autosave recovery',
    'Park this draft so I can recover it later.', { class: 'edit', confirmation: 'direct' }],
  ['content_autosave_clear', 'discard clear delete recovered editor autosave',
    'Discard the recovered draft for this post.', { class: 'delete', confirmation: 'plan' }],
  ['assistant_clear_execution_credential', 'remove clear delete my saved assistant execution credential key',
    'Remove the saved key for my assistant.', { class: 'delete', confirmation: 'plan' }],
  ['assistant_clear_visitor_credential', 'remove clear saved visitor chat assistant credential key',
    'Remove the key for visitor chat.', { class: 'delete', confirmation: 'plan' }],
  ['assistant_chats_cleanup_preview', 'preview find old conversations chat cleanup',
    'Which chat histories can be cleaned up?', { class: 'read', confirmation: 'direct' }],
  ['assistant_chats_cleanup', 'delete clean remove old chats before cutoff conversations',
    'Clean up old conversations.', { class: 'delete', confirmation: 'plan' }],
  ['assistant_chats_delete_selected', 'delete selected chosen saved conversations chat history',
    'Delete these selected conversations.', { class: 'delete', confirmation: 'plan' }],
  ['assistant_chat_create', 'create new saved conversation chat',
    'Start a new saved conversation.', { class: 'edit', confirmation: 'direct' }],
  ['integrations_list_events', 'events plugin hooks webhook topics payload sender',
    'Which events can plugins and webhooks receive?', { class: 'read', confirmation: 'direct' }],
  ['assistant_chat_fork', 'fork branch split saved chat conversation from message',
    'Fork my conversation from this message.', { class: 'edit', confirmation: 'direct' }],
  ['assistant_chat_update', 'rename title pin unpin saved chat conversation',
    'Pin this conversation.', { class: 'edit', confirmation: 'direct' }],
  ['assistant_chat_delete', 'delete remove saved conversation messages history',
    'Delete this saved conversation.', { class: 'delete', confirmation: 'plan' }],
  ['publish_content_rename_peer', 'rename named publishing peer destination label',
    'Rename my staging peer.', { class: 'edit', confirmation: 'direct' }],
  ['publish_content_delete_peer', 'remove delete forget named publishing peer destination',
    'Remove the old staging peer.', { class: 'delete', confirmation: 'plan' }],
] as const;

// Chat actions and tools that carry any number of example requests, including none.
const addedChatProjections = [
  // The key lookup exposes only metadata to the signed-in operator.
  ["identity_api_key_list", "list find lookup API access token keys prefix label status",
    ["Show the site API keys."], { class: 'read', confirmation: 'direct' }],
  ["admin.prepare_site_owner_setup", "new site first owner initial startup setup admin password bootstrap create",
    [], { class: 'edit', confirmation: 'direct' }],
  ["admin.open_user_password_reset", "reset account password another user open private password form",
    [], { class: 'edit', confirmation: 'direct' }],
  ["admin.request_policy_permission_removal", "remove revoke access permission grant custom policy row",
    [], { class: 'edit', confirmation: 'direct' }],
  ["admin.choose_working_folder", "open browse select local directory folder picker for chat",
    [], { class: 'edit', confirmation: 'direct' }],
  ["settings_write_definition", "create define setting schema rename retype deprecate custom workspace configuration field",
    ["Can you add a site preference with a default and a workspace scope?"], { class: 'edit', confirmation: 'direct' }],
  ["publish_content_create_peer", "add named destination peer manual setup staging content publishing",
    ["Set up another site as a destination for my content."], { class: 'edit', confirmation: 'direct', input: 'human-form' }],
  ["publish_content_rotate_peer_key", "rotate replace publishing peer API credential staging destination move change destination address remote workspace",
    ["I have a new API key for the staging destination.", "Point my current publishing peer at the new staging address."], { class: 'edit', confirmation: 'direct', input: 'human-form' }],
  ["assistant_list_saved_provider_models", "load available model names provider catalog saved execution visitor API key",
    ["What models are available through the provider I configured for the visitor chat?"], { class: 'read', confirmation: 'direct' }],
] as const;

// Now asks on the host card: subscribing sends mail (engine 0.7.65), and revoking an export deletes its ZIP and link.
const addedCardPolicies = {
  newsletter_create_subscription: { class: 'publish', confirmation: 'policy' },
  site_share_revoke: { class: 'delete', confirmation: 'policy' },
} as const;

// Confirmations can only answer an existing exchange. Staging does not open one.
const addedExchangeIds = addedAdminProjections
  .filter(([, , , approval]) => approval.confirmation === 'plan')
  .map(([id]) => id);
const baseline = {
  ...priorBaseline,
  keywords: { ...priorBaseline.keywords, ...Object.fromEntries([...addedAdminProjections, ...addedChatProjections].map(([id, words]) => [id, words])) },
  queries: { ...priorBaseline.queries, ...Object.fromEntries(addedAdminProjections.map(([id, , query]) => [id, [query]])),
    ...Object.fromEntries(addedChatProjections.filter(([, , queries]) => queries.length > 0).map(([id, , queries]) => [id, [...queries]])) },
  approvals: { ...priorBaseline.approvals, ...Object.fromEntries([...addedAdminProjections, ...addedChatProjections].map(([id, , , approval]) => [id, approval])), ...addedCardPolicies },
  policyConfirmationIds: [...priorBaseline.policyConfirmationIds, ...addedExchangeIds, ...Object.keys(addedCardPolicies)],
  redeemableIds: [...priorBaseline.redeemableIds, ...addedExchangeIds, ...Object.keys(addedCardPolicies)],
  exchangeOnlyIds: [...priorBaseline.exchangeOnlyIds, ...addedExchangeIds, ...Object.keys(addedCardPolicies)],
};

// Consent policy cards and the opt-in theme preview switcher extend the reviewed metadata inventory.
test('projected search, approval and callback metadata exactly matches the reviewed baseline', () => {
  assert.deepEqual(nativeToolMetadata.keywords, baseline.keywords);
  for (const [id, words] of Object.entries(baseline.keywords)) assert.ok(toolSearchKeywords({})[id]?.startsWith(words), id);
  assert.deepEqual(nativeToolMetadata.queries, baseline.queries);
  assert.deepEqual(TOOL_APPROVAL_POLICY, baseline.approvals);
  assert.deepEqual(SECRET_FORM_CARD_DEFINITIONS, baseline.secretForms);
  assert.deepEqual([...nativeToolMetadata.policyConfirmationIds].sort(), [...baseline.policyConfirmationIds].sort());
  assert.deepEqual([...nativeToolMetadata.secretFormIds].sort(), Object.keys(baseline.secretForms).sort());
  assert.deepEqual([...MCP_UI_REDEEMABLE_TOOL_IDS].sort(), [...baseline.redeemableIds].sort());
  assert.deepEqual([...nativeToolMetadata.exchangeOnlyIds].sort(), [...baseline.exchangeOnlyIds].sort());
  assert.equal(nativeToolMetadata.byId.credential_save?.approval?.input, 'human-form');
  assert.deepEqual(nativeToolMetadata.byId.plugins_set_enabled?.approval, { class: 'edit', confirmation: 'direct' });
});

test('every baseline ID retains its exchange and fresh-callback refusal rules', () => {
  for (const id of Object.keys(nativeToolMetadata.byId)) {
    const admitted = baseline.redeemableIds.includes(id);
    assert.equal(isMcpUiToolCallPermitted({ toolName: id, answersAnExchange: true }), admitted, `${id} answering an exchange`);
    assert.equal(isMcpUiToolCallPermitted({ toolName: id, answersAnExchange: false }), admitted && !baseline.exchangeOnlyIds.includes(id), `${id} executing a fresh callback`);
  }
  assert.equal(isMcpUiToolCallPermitted({ toolName: 'unknown_tool', answersAnExchange: true }), false);
  assert.equal(isMcpUiToolCallPermitted({ toolName: 'mcp__remote__delete', answersAnExchange: false }), false);
  assert.equal(isMcpUiToolCallPermitted({ toolName: 'mcp__remote__delete', answersAnExchange: true }), true);
});

test('the production domain registrations carry their projected action policy', async () => {
  const { registry } = await realToolCatalog();
  // These four registrations name themselves; no other may gain a field the projection lacks.
  const registeredOnly = new Map<string, object>([
    [RENDER_UI_TOOL_ID, { title: "Show a visual in chat" }],
    ["search_agent_plugin_local", { title: "Find installed plugins" }],
    ["provider_status", { title: "Check provider setup" }],
    ["agent_plugin_write_note", { title: "Save a project note", search: {
      keywords: "save note remember project preference guidance instruction plugin workspace",
      queries: [
        "Remember that this project uses metric units.",
        "Save my packaging preference as a project note.",
        "Add this instruction to the installed plugin’s project notes.",
      ],
    } }],
  ]);
  for (const descriptor of registry.list({})) {
    assert.ok(descriptor.metadata?.approval, `${descriptor.id} must carry its owning registration's policy`);
    assert.deepEqual(descriptor.metadata, { ...nativeToolMetadata.byId[descriptor.id], ...registeredOnly.get(descriptor.id) }, descriptor.id);
  }
});

test("permanent-delete baseline pins all 15 opt-in ids and the two forbidden operations", () => {
  const policy = JSON.parse(readFileSync(new URL("./fixtures/tool-metadata.baseline.json", import.meta.url), "utf8")).chatPermanentDeletes;
  assert.deepEqual(policy, { defaultEnabled: false, allowedToolIds: PERMANENT_DELETE_TOOLS.map(tool => tool.id), alwaysForbiddenToolIds: ["workspace_delete", "collections_execute_cleanup"] });
  for (const tool of PERMANENT_DELETE_TOOLS) {
    assert.equal(nativeToolMetadata.byId[tool.id]?.approval?.confirmation, "plan");
    assert.equal(isMcpUiToolCallPermitted({ toolName: tool.id, answersAnExchange: false }), false, `${tool.id} must not execute as a fresh callback`);
  }
});

test("admin operations are discoverable in the production catalog", async () => {
  const { catalog } = await realToolCatalog();
  for (const [query, id] of [
    ["module health telemetry export", "system_read_server_logs"],
    ["restart supervised daemon", "system_restart_assistant_daemon"],
    ["list MCP standing approvals", "external_mcp_list_grants"],
    ["revoke Always allow", "external_mcp_revoke"],
  ] as const) {
    const ids = catalog.search({ query }, { limit: 3 }).map(hit => hit.id);
    assert.ok(ids.includes(id), query + " returned " + ids.join(", "));
  }
});
