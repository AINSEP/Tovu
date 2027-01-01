import { buildAgentPluginAccessTokenFormWithPorts } from "@jini-ai/agent-plugins/connect";
import { agentPluginCardHost } from "#src/features/agent-plugins/card-host-bindings";
import { tovuAccessTokenFormMessages } from "#src/features/agent-plugins/connect-card-ui";
import { buildAgentPluginAccessTokenOutcomeWithPorts } from "@jini-ai/agent-plugins/connect";
import { sealExternalMcpVaultPayload } from "@jini-ai/mcp/federation/hosted";
/**
 * @file Behavior golden for every tool, card and approval path the portable-fin plan moves into Jini
 * (P1b). Written before any move, from unmoved code: each later batch must keep this green.
 * `tool-metadata.baseline.json` pins metadata projections only; this pins the emitted text, schemas,
 * rendered cards, approval outcomes and the cost counters, so it stays a second, separate check.
 *
 * Sources: static tools from `realToolCatalog()`; `agent_plugin_<id>` and its memory tools from the
 * real installer + registrar (supporting-files fixture plugin); `p_<plugin>__<tool>` from the real
 * executable-tool registrar and approval owner (acme-office fixture). Never regenerate except when the
 * plan's resync rule says so: `MOVED_TOOLS_GOLDEN_WRITE=1` rewrites `fixtures/moved-tools.golden.json`.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { SURFACE_DISMISSED_PARAM, type ToolExecutionContext } from '@jini-ai/core';
import { createToolExecutor } from '@jini-ai/daemon';
import { createSurfaceExchangeStore } from '@jini-ai/daemon/surface-exchanges';
import { createSystemClock } from '@jini-ai/platform/system';
import { createTimeoutScheduler } from '@jini-ai/daemon/scheduler';
import { buildFormSurface } from '@jini-ai/ui/mcp-ui/surfaces';
import type { SecretCardForm } from '@jini-ai/core/contracts/cards';
import { nativeToolMetadata } from '../../contracts/core/tool-metadata/index.js';
import { TOOL_APPROVAL_POLICY, EXTENSION_TOOL_APPROVAL_POLICY } from '../../contracts/headless/index.js';
import { applyPluginCredentialCard, buildPluginCredentialForm } from '../../contracts/core/plugin-credential-card.js';
import { type PluginCredentialCard } from '@jini-ai/core/contracts/credentials';
import { buildAgentPluginConnectCard } from '../../features/agent-plugins/connect-card-ui.js';
import { chooseApiConnectionDestination } from '../../features/agent-plugins/connect-destination.js';
import { APPROVAL_FAMILY_BY_EFFECT } from '@jini-ai/agent-plugins/connect/executable';
import { bootFixture, startConfirmingCall } from '../../features/agent-plugins/executable-tools/__tests__/fixtures.js';
import { installSupportingFilesFixture } from '../../features/agent-plugins/__tests__/fixtures/supporting-files.js';
import { InMemoryExternalMcpServerRepo } from '../../features/external-mcp/external-mcp-store.memory.js';
import { listExternalMcpServerViews } from '../../features/external-mcp/external-mcp-store.js';
import { externalMcpVaultPorts } from '../../features/external-mcp/external-mcp-vault.js';
import { InMemoryKeyring } from '../../features/webhooks/keyring.env.js';
import { AesGcmSecretSealer } from '@jini-ai/platform/secrets';
import { createAgentPluginStateStore } from '../../features/api-connections/plugin-state.js';
import { realToolCatalog } from './real-tool-catalog.fixture.js';

const GOLDEN_URL = new URL('./fixtures/moved-tools.golden.json', import.meta.url);
const STATIC_IDS = ['search_agent_plugin_local', 'agent_plugin_write_note', 'provider_status', 'credential_save', 'agent_plugin_connect'];
// site_share_revoke stopped taking a batch: each call deletes one export behind its own delete card.
const SHARE_REVOKE_UNBATCHED_BYTE_DELTA = -1121;
// Exact wire cost for each reviewed addition, including its separator in the full catalog.
// Confirmed deletions publish their own schemas so each request keeps its existing approval.
const EVENT_QUERY_BYTES = 258;
const ADDED_COMMAND_BYTES = {
  analytics_list_stale_pages: 1248,
  integrations_list_events: EVENT_QUERY_BYTES + 929, // shared batch description and items schema
  assistant_chat_fork: 1655,
  theme_plan_bundle: 1829,
  system_ensure_site_key: 1286,
  system_preview_site_key_reset: 1236,
  plugins_get_preview_status: 1397,
  theme_restore_original_release: 391,
  publish_backstop_status: 1149,
  publish_backstop_get_run: 1405,
  publish_backstop_plan: 791,
  publish_backstop_send: 700,
  publish_backstop_undo: 336,
  deployment_list_publish_destinations: 1246,
  assistant_set_execution_provider_settings: 1379,
  assistant_set_visitor_provider_settings: 1314,
  publish_content_rename_peer: 1556,
  publish_content_delete_peer: 395,
  content_autosave_read: 1404,
  content_autosave_write: 2150,
  content_autosave_clear: 340,
  assistant_detect_execution_agents: 1210,
  assistant_test_execution_agent: 1533,
  assistant_clear_execution_credential: 466,
  assistant_clear_visitor_credential: 246,
  assistant_chat_create: 1233,
  assistant_chat_update: 1458,
  assistant_chat_delete: 306,
  assistant_chats_cleanup_preview: 1433,
  assistant_chats_cleanup: 346,
  assistant_chats_delete_selected: 390,
  publish_content_create_peer: 1844,
  publish_content_rotate_peer_key: 1823,
  assistant_list_saved_provider_models: 1632,
  settings_write_definition: 2470,
  assistant_test_saved_provider_connection: 298, // tests the saved endpoint after approval
  identity_api_key_list: 1165, // discovers only key metadata
  identity_api_key_revoke: 290, // discloses the key and requires approval
  identity_api_key_create_principal: 341, // creates a grantless account after approval
  identity_policy_add_permission: 768, // discloses one policy grant and requires approval
  settings_remove_definition: 394, // names the definition and waits for approval
};
// A clean install at the upgrade's starting revision emits 135 more bytes than the original
// receipt with the same 375 commands. The reviewed consent copy adds 19 bytes to each page
// writer, and the held-back theme restore description adds another 16 bytes.
// In 0.7.64 the confirmed-send descriptions add 278 bytes for member sign-in links,
// 148 for newsletter confirmation resends and 248 for newsletter test sends.
// The prior catalog on main also exceeds its receipt by 987 bytes after accounting for the shared card copy.
const EXISTING_CATALOG_BYTE_DELTA = 135 + 19 + 19 + 16 + 278 + 148 + 248 + 987;
// The theme duplication schema now names the lookup command for a missing source identifier.
const THEME_SOURCE_LOOKUP_BYTE_DELTA = 34;
// The admin screen link tool now searches panels: its description and schema add the query input.
const ADMIN_SCREEN_SEARCH_BYTE_DELTA = 155;
// The site key status description no longer says a key cannot be created from chat.
const SITE_KEY_STATUS_BYTE_DELTA = -7;
// Existing commands whose description or schema now says something new, by command.
const REWORDED_COMMAND_BYTE_DELTAS = {
  credential_save: 513, // expose the CLI key card and target
  assistant_get_key_status: 193, // search CLI providers and list saved keys
  deployment_preview_static_publish: 407,
  taxonomy_rename_term: -392,
  theme_set_active: 559,
  "content_read.content_post": 128,
  forms_create_definition: 906, // optional notification routes
  forms_update_definition: 906,
  widgets_create_instance: 304, // save reusable HTML
  widgets_insert_embed: 100, // separate a placement
  assistant_admin_screen_link: 26, // also finds panels by field label
  identity_policy_create: 26, // points signed-in chat to the approval tool
  pages_write_html: 552, // rich text conversion and keeping media embeds
  pages_write_region: 263, // keeping media embeds
  content_post_update: -245 + 231, // requires expectedVersion
  publish_content_publish: 260, // choosing all, some or excluded items
  site_export_static: 110, // report progress while polling
  sites_duplicate_site: 3, // names staging and test copies
  theme_copy_file: 7, // says it makes a spare copy
  sites_update_config: 86, // names what the settings change
  sites_stop_site: 42, // says it stops serving, and where the name comes from
};

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
type Descriptor = { id: string; description?: string; inputSchema?: unknown; sideEffects?: unknown; readOnly?: unknown; timeoutMs?: unknown; metadata?: unknown };
type Resource = { resource: { uri: string; mimeType: string; text: string } };

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const tool = (d: Descriptor) => ({ description: d.description, inputSchema: d.inputSchema, sideEffects: d.sideEffects ?? null, readOnly: d.readOnly ?? null,
  timeoutMs: d.timeoutMs ?? null, metadata: d.metadata ?? null, toolApprovalPolicy: TOOL_APPROVAL_POLICY[d.id] ?? null, nativeMetadata: nativeToolMetadata.byId[d.id] ?? null });
/** Visible markup without the engine's shared script and style; the hash still pins every byte. */
const card = ({ resource }: Resource) => {
  const text = resource.text.replace(UUID, '<uuid>');
  return { uri: resource.uri.replace(UUID, '<uuid>'), mimeType: resource.mimeType, sha256: sha256(text),
    markup: text.replace(/<script[^>]*>[\s\S]*?<\/script>/g, '').replace(/<style[^>]*>[\s\S]*?<\/style>/g, '').replace(/\n\s*\n/g, '\n').trim() };
};
/** How secret-card renders a form (`renderForm` in the engine's secret card), at a fixed exchange id. */
const secretForm = (form: SecretCardForm, toolId: string) => {
  const exchange = { __exchangeId: 'exchange-1' };
  const surface = buildFormSurface({ ...form, uri: `ui://golden/${toolId}`, toolName: toolId, baseParams: exchange,
    cancel: { label: form.cancelLabel ?? 'Cancel', toolName: toolId, params: { ...exchange, [SURFACE_DISMISSED_PARAM]: true } } } as never);
  return { spec: form, rendered: card(surface as unknown as Resource) };
};
const outcome = (result: Record<string, unknown>) => { const { executionId: _id, ...rest } = result; return JSON.parse(JSON.stringify(rest).replace(UUID, '<uuid>')); };
const ACME_CARD: PluginCredentialCard = { pluginId: 'acme-office', providerId: 'acme', label: 'Acme Office', category: 'api', baseUrl: 'https://api.acme.test',
  title: 'Connect Acme Office', intro: 'Acme Office needs a key.', helpUrl: 'https://acme.test/keys', keyHint: 'Use a read-write key.', usedFor: ['Reading tables'],
  fields: [{ name: 'region', label: 'Region', required: true }] };

async function tools() {
  const { registry } = await realToolCatalog();
  const listed = registry.list({}) as Descriptor[];
  const out: Record<string, unknown> = {};
  for (const id of STATIC_IDS) out[id] = tool(listed.find(d => d.id === id) ?? { id });
  const plugin = await installSupportingFilesFixture({});
  try { for (const d of plugin.registry.list({}) as Descriptor[]) out[d.id] = tool(d); } finally { await plugin.cleanup(); }
  const exec = await bootFixture();
  for (const d of exec.registry.list({}) as Descriptor[]) out[d.id] = tool(d);
  const entries = listed.map(({ id, description, inputSchema }) => ({ id, description, inputSchema }));
  const event = entries.find(entry => entry.id === "integrations_list_events");
  assert.ok(event?.description, "the event directory retains its single-query contract");
  const schema = event.inputSchema as { properties: Record<string, unknown> };
  const { items, ...properties } = schema.properties;
  assert.ok(items, "event queries also support the shared batch input");
  const single = { ...event, description: event.description.split(" Batch:")[0], inputSchema: { ...schema, properties } };
  assert.equal(Buffer.byteLength(JSON.stringify(single)) + 1, EVENT_QUERY_BYTES, "single event query wire cost");
  const catalogBytes = Buffer.byteLength(JSON.stringify(entries));
  const added = entries.filter(entry => Object.hasOwn(ADDED_COMMAND_BYTES, entry.id));
  const addedBytes = Object.fromEntries(added.map(entry => [entry.id, Buffer.byteLength(JSON.stringify(entry)) + 1]));
  assert.deepEqual(addedBytes, ADDED_COMMAND_BYTES, 'exact wire contribution of every reviewed addition');
  const denied = await createToolExecutor({ registry }).execute({ toolId: 'provider_status', principal: { id: 'nobody' }, run: { id: 'run' }, input: {} }, {});
  return { tools: out, catalog: { names: listed.length, bytes: catalogBytes }, staticDenied: outcome(denied as never) };
}

async function cards() {
  const surfaces = { surfaceExchanges: createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: { newId: () => 'exchange-1' }, defaultChannel: 'mcp-ui' }) };
  let emitted: Resource | undefined;
  const ctx = { principal: { id: 'owner' }, run: { id: 'run' }, input: {}, signal: new AbortController().signal } as unknown as ToolExecutionContext;
  const chosen = chooseApiConnectionDestination({ surfaces, ctx, pluginDisplayName: 'Acme Office', available: true }, {
    emitSurface: async (emission) => { emitted ??= (emission.payload as { resource: Resource }).resource; } });
  while (!emitted) await new Promise(resolve => setImmediate(resolve));
  surfaces.surfaceExchanges.deliver({ exchangeId: 'exchange-1', principalId: 'owner', params: { [SURFACE_DISMISSED_PARAM]: true } }, { toolId: 'agent_plugin_connect' });
  const base = { pluginId: 'acme-office', pluginDisplayName: 'Acme Office' };
  const credentials = { apply: applyPluginCredentialCard };
  return {
    connect: { card: card(emitted), dismissedResult: await chosen },
    signInWaiting: card(buildAgentPluginConnectCard({ ...base, state: 'waiting', signInUrl: 'https://acme.test/sign-in', exchangeId: 'exchange-1' }) as unknown as Resource),
    signInWaitingWithCredentialCard: card(buildAgentPluginConnectCard({ ...base, state: 'waiting', signInUrl: 'https://acme.test/sign-in', credentialCard: ACME_CARD }) as unknown as Resource),
    signInConnected: card(buildAgentPluginConnectCard({ ...base, state: 'connected' }) as unknown as Resource),
    signInSkipped: card(buildAgentPluginConnectCard({ ...base, state: 'skipped' }) as unknown as Resource),
    credential: secretForm(buildPluginCredentialForm({ card: ACME_CARD }), 'credential_save'),
    accessToken: secretForm(buildAgentPluginAccessTokenFormWithPorts({ spec: { credentials, pluginDisplayName: 'Acme Office', helpUrl: 'https://acme.test/tokens' }, app: agentPluginCardHost.token.formApp, messages: tovuAccessTokenFormMessages }), 'credential_save'),
    accessTokenWithCredentialCard: secretForm(buildAgentPluginAccessTokenFormWithPorts({ spec: { credentials, pluginDisplayName: 'Acme Office', helpUrl: 'https://acme.test/tokens', credentialCard: ACME_CARD }, app: agentPluginCardHost.token.formApp, messages: tovuAccessTokenFormMessages }), 'credential_save'),
    accessTokenOutcome: buildAgentPluginAccessTokenOutcomeWithPorts({ spec: { pluginDisplayName: 'Acme Office', state: 'success', title: 'Acme Office connected', message: 'The token was saved.' }, app: agentPluginCardHost.token.outcomeApp }),
  };
}

async function approvals() {
  const input = { connectionRef: 'conn-1', table: 'leads', values: ['a'] };
  const fixture = await bootFixture();
  const run = (toolId: string, principal = 'owner') => fixture.executor.execute({ toolId, principal: { id: principal }, run: { id: 'run' }, input }, {
    emitSurface: async () => { throw new Error(`${toolId} must not prompt`); } });
  const read = await run('p_acme_office__read_rows');
  // Appending is an ordinary edit. Publishing keeps the approval path this golden is meant to pin.
  const append = await run('p_acme_office__append_rows');
  assert.equal(append.status, 'completed');
  const write = await startConfirmingCall(fixture, 'p_acme_office__publish_rows', input);
  assert.ok(write.html, 'publication opens the approval card before it calls the provider');
  write.answer('cancel');
  const writeCancelled = await write.pending;
  assert.equal(fixture.calls.length, 2, 'declining publication leaves only the read and append calls');
  const confirmed = await startConfirmingCall(fixture, 'p_acme_office__publish_rows', input);
  assert.ok(confirmed.html, 'publication still asks after the first card is declined');
  confirmed.answer('confirm');
  const writeConfirmed = await confirmed.pending;
  assert.equal(fixture.calls.length, 3, 'confirming publication calls the provider once');
  // Plugin tools look up no permission per tool: sign-in (enforced by the routes) is the only requirement, so a
  // principal the evaluator would refuse still reads, and publication stops at its confirmation card.
  const ungrantedFixture = await bootFixture({ authorize: async () => ({ allowed: false, reason: 'golden-denied' }) });
  const ungranted = async (toolId: string) => outcome(await ungrantedFixture.executor.execute({ toolId, principal: { id: 'stranger' }, run: { id: 'run' }, input }, {
    emitSurface: async () => { throw new Error(`${toolId} raised its confirmation card`); } }) as never);
  return {
    familyByEffect: APPROVAL_FAMILY_BY_EFFECT,
    families: Object.fromEntries(Object.values(APPROVAL_FAMILY_BY_EFFECT).concat(['installed-guidance', 'plugin-memory-read', 'plugin-memory-write'] as never)
      .map(family => [family, EXTENSION_TOOL_APPROVAL_POLICY[family as keyof typeof EXTENSION_TOOL_APPROVAL_POLICY]])),
    read: { prompted: false, result: outcome(read as never) }, append: { prompted: false, result: outcome(append as never) },
    write: { prompted: Boolean(write.html), rows: write.rows, card: card({ resource: { uri: 'ui://approval', mimeType: 'text/html', text: write.html } }),
      cancelled: outcome(writeCancelled as never), confirmed: outcome(writeConfirmed as never), pluginCalls: fixture.calls.length },
    ungrantedPrincipal: { read: await ungranted('p_acme_office__read_rows'), write: await ungranted('p_acme_office__publish_rows'), pluginCalls: ungrantedFixture.calls.length },
  };
}

/** §10 counters that can be driven at baseline without a seeded principal or live provider. */
async function counters() {
  const opens = { calls: 0, bytes: 0 };
  const keyring = new InMemoryKeyring();
  const real = new AesGcmSecretSealer({ keyring });
  const sealer = { seal: real.seal.bind(real), open: async (input: Parameters<typeof real.open>[0], optional?: Parameters<typeof real.open>[1]) => {
    opens.calls += 1; opens.bytes += Buffer.byteLength(input.sealed.ciphertext); return real.open(input, optional); } };
  const repo = new InMemoryExternalMcpServerRepo();
  const identity = { workspaceId: 'ws-1', serverId: 'both' };
  const sealedEnv = await sealExternalMcpVaultPayload({ deps: { ...externalMcpVaultPorts, sealer: real, keyring }, identity, kind: 'mcp-env', payload: { TOKEN: 'golden-env-value' } });
  const sealedOAuth = await sealExternalMcpVaultPayload({ deps: { ...externalMcpVaultPorts, sealer: real, keyring }, identity, kind: 'mcp-auth', payload: { staticAccessToken: 'golden-access-value' } });
  const blank = { label: null, provisionedByPluginId: null, transport: 'stdio', authMode: 'none', enabled: true, command: 'node', url: null, args: null, allowedToolNames: null,
    writeAllowedToolNames: null, writeGrantsUpdatedByPrincipalId: null, writeGrantsUpdatedAt: null, envNames: null, sealedEnv: null, oauthProviderId: null, oauthGrant: null,
    oauthClientId: null, oauthEndpointsJson: null, oauthScopesJson: null, oauthStatus: null, oauthExpiresAt: null, oauthTokenEnvName: null, oauthRefreshLeaseUntil: null,
    sealedOAuth: null, aadVersion: 1, oauthAadVersion: 1, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
  await repo.upsert({ ...blank, workspaceId: 'ws-1', serverId: 'both', envNames: '["TOKEN"]', sealedEnv, sealedOAuth, oauthStatus: 'connected' } as never);
  await repo.upsert({ ...blank, workspaceId: 'ws-1', serverId: 'none' } as never);
  const views = await listExternalMcpServerViews({ deps: { repo, sealer } as never, workspaceId: 'ws-1' as never });
  const vault = { lists: 0, rows: 0, bytes: 0, puts: 0 };
  const rows = [{ id: 'other-row', revision: 1 }, { id: 'another-row', revision: 2 }, { id: 'third-row', revision: 3 }];
  const store = createAgentPluginStateStore({ workspaceId: 'ws-1', vault: {
    list: async () => { vault.lists += 1; vault.rows += rows.length; vault.bytes += Buffer.byteLength(JSON.stringify(rows)); return rows; },
    put: async () => { vault.puts += 1; } } as never });
  await store.forPlugin({ workspaceId: 'ws-1', pluginId: 'acme-office' }).set({ key: 'mode', value: 'on' });
  return { mcpList: { rows: views.length, sealerOpens: opens.calls, sealerOpenBytes: opens.bytes },
    pluginStateWrite: { vaultListCalls: vault.lists, vaultListRows: vault.rows, vaultListBytes: vault.bytes, vaultPuts: vault.puts } };
}

test('moved tools, cards, approvals and counters match the golden recorded before any move', async () => {
  const json = `${JSON.stringify({ ...(await tools()), cards: await cards(), approvals: await approvals(), counters: await counters() }, null, 2)}\n`;
  // Compared as serialized JSON: symbol-keyed batch markers on schemas are not emitted to a model.
  const actual = JSON.parse(json) as Record<string, unknown>;
  const writing = process.env.MOVED_TOOLS_GOLDEN_WRITE === '1';
  if (writing) writeFileSync(GOLDEN_URL, json);
  const golden = JSON.parse(readFileSync(GOLDEN_URL, 'utf8'));
  const addedBytes = Object.values(ADDED_COMMAND_BYTES);
  const catalog = {
    names: 375 + addedBytes.length,
    bytes: 1_060_659 + EXISTING_CATALOG_BYTE_DELTA + THEME_SOURCE_LOOKUP_BYTE_DELTA + ADMIN_SCREEN_SEARCH_BYTE_DELTA + SITE_KEY_STATUS_BYTE_DELTA + SHARE_REVOKE_UNBATCHED_BYTE_DELTA + addedBytes.reduce((sum, bytes) => sum + bytes, 0)
      + Object.values(REWORDED_COMMAND_BYTE_DELTAS).reduce((sum, bytes) => sum + bytes, 0),
  };
  assert.deepEqual(golden.catalog, catalog, "generated catalog must reconcile with the original receipt and reviewed additions");
  const expected = { ...golden, catalog };
  for (const section of Object.keys(expected)) assert.deepEqual(actual[section], expected[section], section);
  assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort());
});
