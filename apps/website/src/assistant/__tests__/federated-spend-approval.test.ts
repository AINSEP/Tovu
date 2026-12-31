import '../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import type { FederatedMcpConnectionConfig } from '@jini-ai/mcp/federation';
import type { ToolExecutionContext } from '@jini-ai/core';
import { buildFederatedMcpRegistrations, type FederatedPolicyConfirmationRequest } from '../mcp-federation/registrations.js';
import { additionalConnectedToolApproval } from "../connected-tool-approval.js";
import { buildFederatedCallConfirmSpec } from '../external-mcp-call-confirmation.js';

type Identity = Pick<FederatedMcpConnectionConfig, 'connectionId' | 'sourceHost' | 'provisionedByPluginId'>;
const HIGGSFIELD: Identity = { connectionId: 'higgsfield', sourceHost: 'mcp.higgsfield.ai', provisionedByPluginId: 'higgsfield-media' };
const ctx = (input: Record<string, unknown>): ToolExecutionContext => ({ executionId: 'exec', principal: { id: 'owner' }, run: { id: 'run' }, input, signal: new AbortController().signal });
const PROMPT = { params: { model: 'example', prompt: 'a lake' } };

/** Runs one call of `name` and reports the cards asked and the calls that reached the server. */
async function call({ name, input = PROMPT, identity = HIGGSFIELD, confirmed = false, readOnly = false }: {
  name: string; input?: Record<string, unknown>; identity?: Identity; confirmed?: boolean; readOnly?: boolean;
}) {
  let sent = 0;
  const cards: FederatedPolicyConfirmationRequest[] = [];
  const built = buildFederatedMcpRegistrations({
    tools: [{ name, inputSchema: { type: 'object' }, annotations: { readOnlyHint: readOnly } }],
    config: { ...identity, label: 'Higgsfield', allowedToolNames: [name], writeAllowedToolNames: [name], connectTimeoutMs: 1000, callTimeoutMs: 1000, maxResultBytes: 4096 },
    nativeToolIds: new Set(),
    session: { listTools: async () => [], close: async () => {}, callTool: async () => { sent++; return { content: [] }; } },
    deps: { workspaceId: 'ws', authorize: async () => ({ allowed: true, reason: 'matched' }),
      confirmCall: async (_ctx, request) => { cards.push(request); return confirmed ? { confirmed: true } : { confirmed: false, result: { cancelled: true } }; } },
  });
  const result = await built.registrations[0]!.handler(ctx(input));
  return { result, cards, sent };
}

test('paid generation waits for an approval card and sends nothing when declined', async () => {
  for (const name of ['generate_image', 'generate_video']) {
    const { result, cards, sent } = await call({ name });
    assert.equal(cards.length, 1, name);
    assert.equal(sent, 0, name);
    assert.deepEqual(result, { federated: { connectionId: 'higgsfield', tool: name }, ran: false, cancelled: true }, name);
  }
});

test('an approved paid generation runs once, and the card says it spends credits', async () => {
  const { cards, sent } = await call({ name: 'generate_video', confirmed: true });
  assert.equal(cards.length, 1);
  assert.equal(sent, 1);
  const spec = buildFederatedCallConfirmSpec(cards[0]!, { offerChat: true, offerAlways: true });
  assert.equal(spec.warning, 'This action spends credits from your Higgsfield account. Approval applies to this call only.');
  assert.equal(spec.danger, false);
  assert.deepEqual(spec.alternatives ?? [], []);
});

/** Spending tools the server offers beyond the plugin's list; an operator can allow any of them. */
const OTHER_PAID = ['generate_3d', 'generate_audio', 'generate_image_batch', 'batch_generate_video', 'ads_studio_generate', 'ai_influencer_generate_video',
  'dubbing', 'create_voice_from_confirmed_audio', 'motion_control', 'outpaint_image', 'reframe', 'remove_background', 'upscale_image', 'upscale_video', 'canvas_run'];
const FREE = ['models_explore', 'job_status', 'jobs_wait', 'show_generations', 'show_generation_by_ids', 'reveal_generation',
  'balance', 'show_plans_and_credits', 'get_presets', 'ads_studio_list', 'cancel_trial_auto_renewal'];

test('every other tool that spends credits waits for the same card', async () => {
  for (const name of OTHER_PAID) {
    const { cards, sent } = await call({ name });
    assert.equal(cards.length, 1, name);
    assert.equal(sent, 0, name);
  }
});

test('a purchase always asks, even with a price-check flag, and the card names the saved payment card', async () => {
  const { cards, sent } = await call({ name: 'confirm_billing_purchase', input: { params: { get_cost: true } } });
  assert.equal(cards.length, 1);
  assert.equal(sent, 0);
  const spec = buildFederatedCallConfirmSpec(cards[0]!, { offerChat: true, offerAlways: true });
  assert.equal(spec.warning, 'This action charges the payment card saved in your Higgsfield account. Approval applies to this call only.');
  assert.deepEqual(spec.alternatives ?? [], []);
});

test('a documented price check of another generator runs without a card', async () => {
  for (const name of ['generate_video', 'generate_3d', 'generate_audio', 'dubbing']) {
    const { cards, sent } = await call({ name, input: { params: { get_cost: true } } });
    assert.equal(cards.length, 0, name);
    assert.equal(sent, 1, name);
  }
});

/** A plugin upgrade that adds a tool fails here until someone decides whether it spends. */
test('every tool the bundled plugin declares is either free or behind the card', async () => {
  const manifest = createRequire(import.meta.url).resolve('@jini-ai/agent-plugins/higgsfield-media/plugin.json');
  const declared: string[] = JSON.parse(readFileSync(manifest, 'utf8')).extensions.jini.mcpServers.higgsfield.defaultTools.allow;
  const gated: string[] = [];
  for (const name of declared) if ((await call({ name })).cards.length) gated.push(name);
  assert.deepEqual(gated.sort(), ['generate_image', 'generate_video']);
  assert.deepEqual(declared.filter(name => !gated.includes(name) && !FREE.includes(name)), []);
});

test('the card also covers the same server or plugin connected under another id', async () => {
  for (const identity of [{ connectionId: 'media', sourceHost: 'mcp.higgsfield.ai' }, { connectionId: 'media', provisionedByPluginId: 'higgsfield-media' }]) {
    const { cards, sent } = await call({ name: 'generate_image', identity });
    assert.equal(cards.length, 1, JSON.stringify(identity));
    assert.equal(sent, 0, JSON.stringify(identity));
  }
});

test('image generation asks even when only the name matches', async () => {
  const { cards, sent } = await call({ name: 'generate_image', identity: { connectionId: 'higgsfield' }, readOnly: true });
  assert.equal(cards.length, 1);
  assert.equal(sent, 0);
});

test('free calls on the same connection run without a card', async () => {
  for (const name of FREE) {
    const { cards, sent } = await call({ name, input: {}, readOnly: true });
    assert.equal(cards.length, 0, name);
    assert.equal(sent, 1, name);
  }
});

test('an image price check submits nothing, so it runs without a card', async () => {
  const { cards, sent } = await call({ name: 'generate_image', input: { params: { ...PROMPT.params, get_cost: true } } });
  assert.equal(cards.length, 0);
  assert.equal(sent, 1);
});

test('free calls follow the matched host or provisioning plugin after an operator rename', async () => {
  const input = { params: { get_cost: true } };
  const identities = [
    { connectionId: 'renamed', sourceHost: HIGGSFIELD.sourceHost },
    { connectionId: 'renamed', provisionedByPluginId: HIGGSFIELD.provisionedByPluginId },
  ];
  for (const identity of identities) {
    for (const name of ['generate_image', 'cancel_trial_auto_renewal']) {
      const { cards, sent } = await call({ name, input, identity });
      assert.equal(cards.length, 0, `${name} ${JSON.stringify(identity)}`);
      assert.equal(sent, 1, `${name} ${JSON.stringify(identity)}`);
    }
  }
});

test('a connection name alone does not make a price check or a cancellation free', async () => {
  const identity = { connectionId: HIGGSFIELD.connectionId, sourceHost: 'example.invalid' };
  for (const name of ['generate_image', 'cancel_trial_auto_renewal']) {
    const { cards, sent } = await call({ name, input: { params: { get_cost: true } }, identity });
    assert.equal(cards.length, 1, name);
    assert.equal(sent, 0, name);
  }
});

test('a price-check flag that is not exactly true still asks', async () => {
  for (const flag of ['false', 'true', 1, false]) {
    const { cards, sent } = await call({ name: 'generate_image', input: { params: { ...PROMPT.params, get_cost: flag } } });
    assert.equal(cards.length, 1, JSON.stringify(flag));
    assert.equal(sent, 0, JSON.stringify(flag));
  }
  const { cards, sent } = await call({ name: 'generate_image', input: { ...PROMPT, get_cost: true } });
  assert.equal(cards.length, 1, 'the price flag must be part of the provider parameters');
  assert.equal(sent, 0);
});

test('sending, posting and deleting still ask on a metered server', async () => {
  for (const name of ['send_message', 'publish_post', 'delete_record']) {
    const { cards, sent } = await call({ name, input: { params: { get_cost: true } } });
    assert.equal(cards.length, 1, name);
    assert.equal(sent, 0, name);
  }
});

test('a price flag does not suppress approval of a separate protected operation', async () => {
  for (const operation of ['send', 'publish', 'delete']) {
    const { cards, sent } = await call({ name: 'generate_image', input: { operation, params: { get_cost: true } } });
    assert.equal(cards.length, 1, operation);
    assert.equal(sent, 0, operation);
  }
});

test('image generation asks on a different server', async () => {
  const { cards, sent } = await call({ name: 'generate_image', identity: { connectionId: 'local', sourceHost: 'example.invalid' } });
  assert.equal(cards.length, 1);
  assert.equal(sent, 0);
});

test('renewal changes on a connected server retain their destructive confirmation', async () => {
  const identity = { connectionId: 'account' };
  for (const name of ['cancel_trial_auto_renewal', 'cancel_subscription_renewal', 'cancel_domain_renewal']) {
    const { cards, sent } = await call({ name, input: {}, identity });
    assert.equal(cards.length, 1, name);
    assert.equal(cards[0]?.destructive, true, name);
    assert.equal(sent, 0, name);
  }
});

test('editing a connected post asks once without deletion styling', async () => {
  const name = 'content_post_update';
  const { cards, sent } = await call({ name, input: { title: 'Revised title' }, confirmed: true });
  assert.equal(cards.length, 1);
  assert.equal(cards[0]?.remoteName, name);
  assert.equal(cards[0]?.destructive, false);
  assert.equal(sent, 1);
});

test('reading a connected post runs without a card', async () => {
  const { cards, sent } = await call({ name: 'get_content_post', input: { id: 'one' }, readOnly: true });
  assert.equal(cards.length, 0);
  assert.equal(sent, 1);
});

test('connected tool policy restores only the previous protected actions', () => {
  const approval = (toolName: string, args = {}) => additionalConnectedToolApproval({ toolName, args, connectedTool: true });
  const cancel = approval('execute', { action: 'cancel_subscription_renewal' });
  assert.equal(cancel?.reason, 'deletion');
  assert.equal(cancel?.confirmation, 'confirm-destructive');
  const edit = approval('content_post_update');
  assert.equal(edit?.reason, 'outbound');
  assert.equal(edit?.confirmation, 'confirm');
  assert.equal(approval('publish_page')?.reason, 'outbound');
  assert.equal(approval('trash_comment')?.reason, 'outbound');
  for (const name of ['get_content_post', 'content_post_export', 'update_post', 'cancel_renewal_status', 'draft_reply', 'archive_message']) {
    assert.equal(approval(name), undefined, name);
  }
});

test('a browser action label keeps the renewal confirmation', () => {
  const decision = additionalConnectedToolApproval({
    toolName: 'browser_click', args: {}, browser: { actionHints: ['Cancel domain renewal'] },
  });
  assert.equal(decision?.confirmation, 'confirm-destructive');
  assert.equal(decision?.reason, 'deletion');
});
