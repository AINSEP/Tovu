import assert from 'node:assert/strict';
import test from 'node:test';
import type { SurfaceEmission, ToolExecutionContext, ToolRegistration } from '@jini-ai/core';
import { askOnce, createSurfaceExchangeStore, SURFACE_EXCHANGE_ID_PARAM } from '@jini-ai/daemon/surface-exchanges';
import { createTimeoutScheduler } from '@jini-ai/daemon/scheduler';
import { buildConfirmationSurface } from '@jini-ai/ui/mcp-ui/surfaces';
import { withConfirmingSurface } from './fixtures/confirmed-registrations.js';
import { executeRegisteredTool } from './fixtures/execute-registered-tool.js';

const allow: ToolRegistration['policy'] = { authorize: () => 'allow' };

function context(_required: Record<string, never>, _optional = {}): ToolExecutionContext {
  return { executionId: 'fixture-execution', principal: { id: 'fixture-owner' }, run: { id: 'fixture-run' },
    input: { documentId: 'draft-23' }, signal: new AbortController().signal };
}

/** A real renderer and exchange store keep the fixture's parser and delivery binding honest. */
function fixture(_required: Record<string, never>, _optional = {}) {
  let nextId = 0;
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}),
    clock: { nowMs: () => Date.parse('2026-11-01T00:00:00.000Z') },
    idGenerator: { newId: () => `fixture-exchange-${++nextId}` }, defaultChannel: 'mcp-ui' });
  const registration: ToolRegistration = {
    descriptor: { id: 'fixture_confirm' }, policy: allow,
    handler: async (ctx, optional = {}) => {
      assert.ok(optional.emitSurface, 'the fixture must supply a surface channel');
      const exchange = surfaceExchanges.open({ binding: { toolId: 'fixture_confirm', principalId: ctx.principal.id }, emit: optional.emitSurface });
      const resource = buildConfirmationSurface({ uri: 'ui://tovu/fixture-confirm', title: 'Confirm fixture change',
        details: [{ label: 'Document', value: 'draft-23' }],
        confirm: { label: 'Confirm', toolName: 'fixture_confirm', params: { [SURFACE_EXCHANGE_ID_PARAM]: exchange.id, decision: 'confirm' } },
        app: { appName: 'fixture-confirm', appVersion: '1' }, expiresAtMs: exchange.expiresAtMs() });
      return askOnce({ exchange, emission: { channel: 'mcp-ui', payload: { resource } } });
    },
  };
  return { surfaceExchanges, registration };
}

test('withConfirmingSurface answers a real card as the calling principal without an outer emitter', { timeout: 10_000 }, async () => {
  const { registration, surfaceExchanges } = fixture({});
  const confirmed = withConfirmingSurface({ registration, surfaces: { surfaceExchanges } });
  const result = await executeRegisteredTool({ registration: confirmed, input: { documentId: 'draft-23' } }, { principalId: 'fixture-owner' });
  assert.equal(result.status, 'completed');
  assert.deepEqual(result.output, { status: 'received', params: { decision: 'confirm' } });
  assert.equal(surfaceExchanges.size(), 0);
  assert.equal(confirmed.descriptor, registration.descriptor);
  assert.equal(confirmed.policy, registration.policy);
});

test('withConfirmingSurface awaits forwarding the card before delivering confirmation', { timeout: 10_000 }, async () => {
  const { registration, surfaceExchanges } = fixture({});
  const confirmed = withConfirmingSurface({ registration, surfaces: { surfaceExchanges } });
  let entered!: () => void;
  const forwarded = new Promise<void>(resolve => { entered = resolve; });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const emissions: SurfaceEmission[] = [];
  let settled = false;
  const pending = confirmed.handler(context({}), { emitSurface: async emission => {
    emissions.push(emission);
    entered();
    await held;
  } }).then(result => { settled = true; return result; });
  try {
    await forwarded;
    // Drain ready work while the transport is held, so omitting its await cannot pass by timing.
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(surfaceExchanges.size(), 1);
    assert.equal(settled, false);
    assert.equal(emissions.length, 1);
    assert.equal(emissions[0]!.channel, 'mcp-ui');
    const payload = emissions[0]!.payload as { resource: { resource: { text: string } } };
    assert.match(payload.resource.resource.text, /Confirm fixture change/);
    assert.match(payload.resource.resource.text, /draft-23/);
  } finally {
    release();
    await pending;
  }
  assert.deepEqual(await pending, { status: 'received', params: { decision: 'confirm' } });
  assert.equal(surfaceExchanges.size(), 0);
});

test('withConfirmingSurface propagates an emitter failure and closes the unanswered exchange', async () => {
  const { registration, surfaceExchanges } = fixture({});
  const confirmed = withConfirmingSurface({ registration, surfaces: { surfaceExchanges } });
  const failure = new Error('fixture transport disconnected');
  await assert.rejects(confirmed.handler(context({}), { emitSurface: async () => { throw failure; } }), (error: unknown) => error === failure);
  assert.equal(surfaceExchanges.size(), 0);
});

test('withConfirmingSurface preserves handler inputs, output and options when no card is drawn', async () => {
  const { surfaceExchanges } = fixture({});
  const ctx = context({});
  const approvalStates: unknown[] = [];
  const registration: ToolRegistration = {
    descriptor: { id: 'fixture_read' }, policy: allow,
    handler: async (received, optional = {}) => {
      assert.equal(received, ctx);
      optional.onApprovalStateChange?.({ pending: false });
      return { documentId: 'draft-23', value: 'unchanged' };
    },
  };
  const confirmed = withConfirmingSurface({ registration, surfaces: { surfaceExchanges } });
  const result = await confirmed.handler(ctx, { onApprovalStateChange: state => { approvalStates.push(state); } });
  assert.deepEqual(result, { documentId: 'draft-23', value: 'unchanged' });
  assert.deepEqual(approvalStates, [{ pending: false }]);
  assert.equal(surfaceExchanges.size(), 0);
});
