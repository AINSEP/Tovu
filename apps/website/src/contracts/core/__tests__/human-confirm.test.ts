import assert from 'node:assert/strict';
import test from 'node:test';
import type { SurfaceEmission, ToolExecutionContext } from '@jini-ai/core';

import { requireHumanConfirm } from '../human-confirm.js';
import { type HumanConfirmOutcome } from '@jini-ai/daemon/surface-exchanges/human-confirm';
import { createSurfaceExchangeStore, DEFAULT_SURFACE_IDLE_TTL_MS } from "@jini-ai/daemon/surface-exchanges";
import { MCP_UI_EXPIRES_AT_META_KEY } from '@jini-ai/protocol/mcp-ui';
import type { UIResource } from "@jini-ai/core/contracts/site/protocol-mcp-ui";
import { createSystemClock } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";


// Author Checklist: replacing the offered-choice guard with `true` must expose a forged
// choice; dropping every choice must reject the positive case. The real exchange runs, and
// no downstream destructive-tool or permission guard can mask the result (F4.4/F6.2).
// Each case owns its exchange, deterministic ID and abort controller; cleanup releases it.
for (const scenario of [
  { name: 'returns an offered choice on Confirm', alternatives: true, params: { decision: 'confirm', choice: 'chat' }, expected: { confirmed: true, choice: 'chat' } },
  { name: 'ignores a forged choice absent from the offered alternatives', alternatives: true, params: { decision: 'confirm', choice: 'always' }, expected: { confirmed: true } },
  { name: 'ignores a forged choice when the card offered no alternatives', alternatives: false, params: { decision: 'confirm', choice: 'chat' }, expected: { confirmed: true } },
  { name: 'a plain Confirm returns no choice even when alternatives exist', alternatives: true, params: { decision: 'confirm' }, expected: { confirmed: true } },
  { name: 'Cancel cannot return an offered affirmative choice', alternatives: true, params: { decision: 'cancel', choice: 'chat' }, expected: { confirmed: false, reason: 'declined' } },
] satisfies readonly { name: string; alternatives: boolean; params: Record<string, unknown>; expected: HumanConfirmOutcome }[]) {
  test(scenario.name, async (t) => {
    const controller = new AbortController();
    t.after(() => controller.abort());
    const emitted: SurfaceEmission[] = [];
    const store = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: { newId: () => 'confirmation-7' }, defaultChannel: "mcp-ui" });
    const ctx = {
      executionId: 'execution-7',
      run: { id: 'run-7' },
      principal: { id: 'operator-7' },
      signal: controller.signal,
    } as ToolExecutionContext;
    const pending = requireHumanConfirm({ ctx, surfaces: { surfaceExchanges: store }, spec: {
      toolId: 'fixture_confirm', errorCode: 'FIXTURE', title: 'Approve this call?',
      details: [{ label: 'Action', value: 'Send the selected message' }], confirmLabel: 'Allow',
      ...(scenario.alternatives ? { alternatives: [{ id: 'allow-chat', label: 'Allow for this chat', choice: 'chat' }] } : {}),
    } }, { emitSurface: async (surface: SurfaceEmission) => { emitted.push(surface); } });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(emitted.length, 1, 'the real dialog must be emitted before answering');
    assert.equal(emitted[0].channel, 'mcp-ui');
    assert.deepEqual(store.deliver({ exchangeId: 'confirmation-7', principalId: 'operator-7', params: scenario.params }, { toolId: 'fixture_confirm' }), { ok: true });
    assert.deepEqual(await pending, scenario.expected);
    assert.equal(store.size(), 0, 'the one-shot dialog must close after the answer');
  });
}

test('the card carries the exchange deadline, so the chat can count it down and close it on time', async (t) => {
  const controller = new AbortController();
  t.after(() => controller.abort());
  const emitted: SurfaceEmission[] = [];
  const store = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: { nowMs: () => 1_000_000 }, idGenerator: { newId: () => 'confirmation-8' }, defaultChannel: "mcp-ui" });
  const ctx = { executionId: 'execution-8', run: { id: 'run-8' }, principal: { id: 'operator-8' }, signal: controller.signal } as ToolExecutionContext;
  const pending = requireHumanConfirm({ ctx, surfaces: { surfaceExchanges: store }, spec: {
    toolId: 'fixture_confirm', errorCode: 'FIXTURE', title: 'Approve this call?', details: [], confirmLabel: 'Allow',
  } }, { emitSurface: async (surface: SurfaceEmission) => { emitted.push(surface); } });
  await new Promise<void>((resolve) => setImmediate(resolve));
  const resource = emitted[0].payload['resource'] as UIResource;
  assert.equal(resource.resource._meta?.[MCP_UI_EXPIRES_AT_META_KEY], 1_000_000 + DEFAULT_SURFACE_IDLE_TTL_MS);
  store.deliver({ exchangeId: 'confirmation-8', principalId: 'operator-8', params: { decision: 'cancel' } }, { toolId: 'fixture_confirm' });
  assert.deepEqual(await pending, { confirmed: false, reason: 'declined' });
});
