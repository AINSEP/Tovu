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
const baseline = JSON.parse(readFileSync(new URL('./fixtures/tool-metadata.baseline.json', import.meta.url), 'utf8')) as {
  keywords: Record<string, string>; queries: Record<string, string[]>; approvals: Record<string, unknown>;
  policyConfirmationIds: string[]; secretForms: Record<string, unknown>; redeemableIds: string[]; exchangeOnlyIds: string[];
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
