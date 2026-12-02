import assert from 'node:assert/strict';
import test from 'node:test';
import { ToolInputError, type SurfaceEmission, type ToolExecutionContext, type ToolRegistration } from '@jini-ai/core';
import { executeRegisteredTool, invokeRegisteredTool } from './fixtures/execute-registered-tool.js';

function context({ signal = new AbortController().signal }: { signal?: AbortSignal }, _optional = {}): ToolExecutionContext {
  return { executionId: 'fixture-execution', principal: { id: 'fixture-owner' }, run: { id: 'fixture-run' },
    input: { documentId: 'draft-23' }, signal };
}

test('executeRegisteredTool supplies the default caller and forwards the actual surface emission', async () => {
  const emission: SurfaceEmission = { channel: 'mcp-ui', payload: { documentId: 'draft-23' } };
  const emitted: SurfaceEmission[] = [];
  const authorized: unknown[] = [];
  const registration: ToolRegistration = {
    descriptor: { id: 'fixture_read' },
    policy: { authorize: request => { authorized.push(request); return 'allow'; } },
    handler: async (ctx, optional = {}) => {
      await optional.emitSurface?.(emission);
      return { principal: ctx.principal, run: ctx.run, input: ctx.input };
    },
  };
  const result = await executeRegisteredTool({ registration, input: { documentId: 'draft-23' } }, {
    emitSurface: async surface => { emitted.push(surface); },
  });
  assert.equal(result.status, 'completed');
  assert.deepEqual(result.output, { principal: { id: 'caller' }, run: { id: 'normalization-run' }, input: { documentId: 'draft-23' } });
  assert.deepEqual(authorized, [{ principal: { id: 'caller' }, run: { id: 'normalization-run' },
    tool: registration.descriptor, input: { documentId: 'draft-23' } }]);
  assert.deepEqual(emitted, [emission]);
  assert.equal(emitted[0], emission);
});

test('executeRegisteredTool preserves an explicit principal and an absent surface channel', async () => {
  const registration: ToolRegistration = {
    descriptor: { id: 'fixture_headless' }, policy: { authorize: () => 'allow' },
    handler: async (ctx, optional = {}) => ({ principalId: ctx.principal.id, hasSurface: optional.emitSurface !== undefined }),
  };
  const result = await executeRegisteredTool({ registration, input: {} }, { principalId: 'other-owner' });
  assert.equal(result.status, 'completed');
  assert.deepEqual(result.output, { principalId: 'other-owner', hasSurface: false });
});

test('invokeRegisteredTool confirms a descriptor-gated call and returns its handler output', { timeout: 10_000 }, async () => {
  const registration: ToolRegistration = {
    descriptor: { id: 'fixture_confirmed', requiresConfirmation: true }, policy: { authorize: () => 'allow' },
    handler: async ctx => ({ principal: ctx.principal, run: ctx.run, input: ctx.input }),
  };
  assert.deepEqual(await invokeRegisteredTool(registration, context({})), {
    principal: { id: 'fixture-owner' }, run: { id: 'fixture-run' }, input: { documentId: 'draft-23' },
  });
});

test('invokeRegisteredTool preserves the validation error type and actionable message', async () => {
  const registration: ToolRegistration = {
    descriptor: { id: 'fixture_invalid' }, policy: { authorize: () => 'allow' },
    handler: async () => { throw new ToolInputError({ message: 'documentId draft-23 is not writable' }); },
  };
  await assert.rejects(invokeRegisteredTool(registration, context({})), (error: unknown) => {
    assert.ok(error instanceof ToolInputError);
    assert.equal(error.name, 'ToolInputError');
    assert.equal(error.message, 'documentId draft-23 is not writable');
    return true;
  });
});

test('invokeRegisteredTool preserves an internal failure message without relabelling it as validation', async () => {
  const registration: ToolRegistration = {
    descriptor: { id: 'fixture_failed' }, policy: { authorize: () => 'allow' },
    handler: async () => { throw new Error('document storage unavailable'); },
  };
  await assert.rejects(invokeRegisteredTool(registration, context({})), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error instanceof ToolInputError, false);
    assert.equal(error.name, 'Error');
    assert.equal(error.message, 'document storage unavailable');
    return true;
  });
});

test('invokeRegisteredTool reports the denied status when there is no error message and never calls the handler', async () => {
  let handled = 0;
  const registration: ToolRegistration = {
    descriptor: { id: 'fixture_denied' }, policy: { authorize: () => 'deny' },
    handler: async () => { handled++; return { saved: true }; },
  };
  await assert.rejects(invokeRegisteredTool(registration, context({})), { name: 'Error', message: 'denied' });
  assert.equal(handled, 0);
});

for (const [kind, failure] of [['internal', new Error('')], ['validation', new ToolInputError({ message: '' })]] as const) {
  test(`invokeRegisteredTool preserves an empty ${kind} error message instead of replacing it with the status`, async () => {
    const registration: ToolRegistration = {
      descriptor: { id: 'fixture_empty_error' }, policy: { authorize: () => 'allow' },
      handler: async () => { throw failure; },
    };
    await assert.rejects(invokeRegisteredTool(registration, context({})), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error instanceof ToolInputError, kind === 'validation');
      assert.equal(error.name, kind === 'validation' ? 'ToolInputError' : 'Error');
      assert.equal(error.message, '');
      return true;
    });
  });
}

test('invokeRegisteredTool maps a pre-aborted call to AbortError before authorization or execution', async () => {
  const controller = new AbortController();
  controller.abort();
  const calls: string[] = [];
  const registration: ToolRegistration = {
    descriptor: { id: 'fixture_cancelled' },
    policy: { authorize: () => { calls.push('authorize'); return 'allow'; } },
    handler: async () => { calls.push('handler'); return { saved: true }; },
  };
  await assert.rejects(invokeRegisteredTool(registration, context({ signal: controller.signal })), (error: unknown) => {
    assert.ok(error instanceof DOMException);
    assert.equal(error.name, 'AbortError');
    assert.equal(error.message, 'cancelled');
    return true;
  });
  assert.deepEqual(calls, []);
});

test('invokeRegisteredTool keeps a late handler success cancelled after the caller aborts', { timeout: 10_000 }, async () => {
  const controller = new AbortController();
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const registration: ToolRegistration = {
    descriptor: { id: 'fixture_late_result' }, policy: { authorize: () => 'allow' },
    handler: async ctx => { entered(); await held; return { aborted: ctx.signal.aborted, saved: true }; },
  };
  const pending = invokeRegisteredTool(registration, context({ signal: controller.signal }));
  const rejected = assert.rejects(pending, { name: 'AbortError', message: 'cancelled' });
  try {
    await started;
    controller.abort();
  } finally {
    release();
  }
  await rejected;
});
