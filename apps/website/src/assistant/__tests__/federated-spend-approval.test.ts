import '../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import type { FederatedMcpConnectionConfig } from '@jini-ai/mcp/federation';
import type { ToolExecutionContext } from '@jini-ai/core';
import { buildFederatedMcpRegistrations, type FederatedPolicyConfirmationRequest } from '../mcp-federation/registrations.js';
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
    assert.deepEqual(result, { cancelled: true }, name);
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

test('the card also covers the same server or plugin connected under another id', async () => {
  for (const identity of [{ connectionId: 'media', sourceHost: 'mcp.higgsfield.ai' }, { connectionId: 'media', provisionedByPluginId: 'higgsfield-media' }]) {
    const { cards, sent } = await call({ name: 'generate_image', identity });
    assert.equal(cards.length, 1, JSON.stringify(identity));
    assert.equal(sent, 0, JSON.stringify(identity));
  }
});

test('free calls on the same connection run without a card', async () => {
  for (const name of ['models_explore', 'job_status', 'jobs_wait', 'show_generations', 'show_generation_by_ids', 'balance']) {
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

test('a price-check flag that is not exactly true still asks', async () => {
  const { cards, sent } = await call({ name: 'generate_image', input: { params: { ...PROMPT.params, get_cost: 'false' } } });
  assert.equal(cards.length, 1);
  assert.equal(sent, 0);
});

test('a tool of the same name on another server gets no new card', async () => {
  const { cards, sent } = await call({ name: 'generate_image', identity: { connectionId: 'local', sourceHost: 'example.invalid' } });
  assert.equal(cards.length, 0);
  assert.equal(sent, 1);
});
