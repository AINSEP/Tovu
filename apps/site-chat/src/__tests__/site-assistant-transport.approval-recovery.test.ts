import assert from 'node:assert/strict';
import test from 'node:test';
import type { ToolConfirmationDirective } from '@jini-ai/core/contracts/site/client-directives';
import { createSiteAssistantTransport } from '../site-assistant-transport';

const challengeId = 'a'.repeat(22);
const frame = (event: object) => `data: ${JSON.stringify(event)}\n\n`;

function fixture({ failFirst = false, refuseFirst = false, holdResume = false }: {
  failFirst?: boolean; refuseFirst?: boolean; holdResume?: boolean;
} = {}, _optional = {}) {
  const requests: Array<{ threadId: string; runId: string; resume?: unknown }> = [];
  const cards: Array<ToolConfirmationDirective | null> = [];
  const errors: string[] = [];
  let completed = 0;
  let show!: () => void;
  const visible = new Promise<void>(resolve => { show = resolve; });
  let held!: ReadableStreamDefaultController<Uint8Array>;
  const transport = createSiteAssistantTransport({}, {
    onToolConfirmation: ({ directive }) => { cards.push(directive); if (directive) show(); },
    fetch: async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as typeof requests[number];
      requests.push(body);
      if (requests.length === 1) return new Response(
        frame({ type: 'RUN_STARTED', threadId: body.threadId, runId: body.runId })
        + frame({ type: 'RUN_FINISHED', threadId: body.threadId, runId: body.runId,
          outcome: { type: 'interrupt', interrupts: [{ id: challengeId, reason: 'confirmation', message: 'Open page: Docs' }] } }));
      if (failFirst && requests.length === 2) throw new TypeError('approval connection closed');
      if (refuseFirst && requests.length === 2) return Response.json({ error: 'This approval has expired. Send your message again.' }, { status: 400 });
      if (JSON.stringify(body.resume).includes('cancelled')) return new Response(null, { status: 204 });
      if (holdResume) return new Response(new ReadableStream<Uint8Array>({ start: controller => {
        held = controller;
        controller.enqueue(new TextEncoder().encode(frame({ type: 'RUN_STARTED', threadId: body.threadId, runId: body.runId })));
      } }));
      return new Response(frame({ type: 'RUN_STARTED', threadId: body.threadId, runId: body.runId })
        + frame({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Opened docs.' })
        + frame({ type: 'RUN_FINISHED', threadId: body.threadId, runId: body.runId, result: { reason: 'stop' } }));
    },
  });
  const start = async () => {
    await transport.startRun({ history: [{ id: 'u1', role: 'user', content: 'open docs' }], signal: new AbortController().signal }, {
      onEvent: () => {}, onError: error => errors.push(error.message), onDone: () => { completed++; },
    });
    await visible;
    await new Promise<void>(resolve => setImmediate(resolve));
  };
  const finishResume = () => { held.enqueue(new TextEncoder().encode(
    frame({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Opened docs.' })
    + frame({ type: 'RUN_FINISHED', threadId: requests.at(-1)!.threadId, runId: requests.at(-1)!.runId, result: { reason: 'stop' } })));
    held.close(); };
  return { transport, requests, cards, errors, completed: () => completed, start, finishResume };
}

test('the approval deadline ends the logical turn at 60 seconds instead of waiting for the 90-second idle timeout', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture();
  await f.start();
  t.mock.timers.tick(59_999);
  assert.equal(f.completed(), 0);
  assert.ok(f.cards.at(-1));
  t.mock.timers.tick(1);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(f.completed(), 1, 'card expiry must also release the busy turn');
  assert.equal(f.cards.at(-1), null);
  assert.equal(f.errors.length, 1);
  assert.deepEqual(f.requests[1]?.resume, [{ interruptId: challengeId, status: 'cancelled' }]);
  assert.equal(await f.transport.answerApproval({ challengeId, allow: true }), false);
  assert.equal(f.requests.length, 2, 'a late click cannot post another answer');
});

test('a failed resume connection keeps the live approval for one explicit retry without extending its deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture({ failFirst: true });
  await f.start();
  t.mock.timers.tick(30_000);
  const decision = { challengeId, allow: true };
  assert.deepEqual(await Promise.all([f.transport.answerApproval(decision), f.transport.answerApproval(decision)]), [false, false]);
  assert.equal(f.requests.length, 2, 'parallel clicks share the failed request');
  assert.equal(f.completed(), 0, 'a pre-response connection failure leaves the held turn live');
  assert.deepEqual(f.errors, [], 'the card reports the send failure');
  assert.ok(f.cards.at(-1));
  t.mock.timers.tick(29_999);
  assert.equal(f.completed(), 0);
  t.mock.timers.tick(1);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(f.completed(), 1, 'failed I/O does not buy another minute of approval time');
  assert.deepEqual(f.requests[2]?.resume, [{ interruptId: challengeId, status: 'cancelled' }]);
});

test('an explicit retry after a failed resume connection continues and completes the same turn once', async () => {
  const f = fixture({ failFirst: true });
  await f.start();
  const decision = { challengeId, allow: true };
  assert.equal(await f.transport.answerApproval(decision), false);
  assert.equal(await f.transport.answerApproval(decision), true);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(f.requests.length, 3);
  assert.deepEqual(f.requests[1]?.resume, f.requests[2]?.resume);
  assert.equal(f.requests[0]?.threadId, f.requests[2]?.threadId);
  assert.equal(f.completed(), 1);
  assert.deepEqual(f.errors, []);
  assert.equal(f.cards.at(-1), null);
});

test('an accepted resume releases the card deadline while its stream retains the 90-second idle budget', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture({ holdResume: true });
  await f.start();
  t.mock.timers.tick(30_000);
  assert.equal(await f.transport.answerApproval({ challengeId, allow: true }), true);
  await new Promise<void>(resolve => setImmediate(resolve));
  t.mock.timers.tick(60_000);
  assert.equal(f.completed(), 0, 'a streaming answer outlives the former card deadline');
  assert.deepEqual(f.errors, []);
  f.finishResume();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(f.completed(), 1);
  assert.deepEqual(f.errors, []);
});

test('an HTTP-refused resume ends the turn and cannot become an explicit retry', async () => {
  const f = fixture({ refuseFirst: true });
  await f.start();
  assert.equal(await f.transport.answerApproval({ challengeId, allow: true }), false);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(f.completed(), 1);
  assert.equal(f.errors.length, 1);
  assert.equal(f.cards.at(-1), null);
  assert.equal(await f.transport.answerApproval({ challengeId, allow: true }), false);
  assert.equal(f.requests.length, 2);
});

for (const failure of ['network', 'body-cancel']) {
  test(`Stop settles a parked approval once even when its cancellation fails at ${failure}`, { timeout: 3_000 }, async () => {
    const requests: Array<{ url: unknown; init: RequestInit | undefined; body: Record<string, unknown> }> = [];
    const cards: Array<ToolConfirmationDirective | null> = [], errors: string[] = [];
    const events: unknown[] = [];
    let completed = 0, cancelledBodies = 0;
    let show!: () => void;
    const visible = new Promise<void>(resolve => { show = resolve; });
    const transport = createSiteAssistantTransport({}, {
      onToolConfirmation: ({ directive }) => { cards.push(directive); if (directive) show(); },
      fetch: async (url, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        requests.push({ url, init, body });
        if (requests.length === 1) return new Response(
          frame({ type: 'RUN_STARTED', threadId: body.threadId, runId: body.runId })
          + frame({ type: 'RUN_FINISHED', threadId: body.threadId, runId: body.runId,
            outcome: { type: 'interrupt', interrupts: [{ id: challengeId, reason: 'confirmation', message: 'Open page: Docs' }] } }));
        if (failure === 'network') throw new TypeError('cancellation connection closed');
        return new Response(new ReadableStream<Uint8Array>({ cancel: () => {
          cancelledBodies++;
          return Promise.reject(new Error('cancellation body closed'));
        } }));
      },
    });
    const { runId } = await transport.startRun({ history: [{ id: 'u-stop', role: 'user', content: 'open docs' }], signal: new AbortController().signal }, {
      onEvent: event => events.push(event),
      onError: error => errors.push(error.message), onDone: () => { completed++; },
    });
    await visible;
    await transport.stopRun(runId);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(completed, 1);
    assert.deepEqual(errors, []);
    assert.deepEqual(events, []);
    assert.deepEqual(cards, [{ kind: 'tool_confirmation', challengeId, title: 'Open page', summary: 'Docs' }, null]);
    assert.equal(requests.length, 2);
    assert.deepEqual(requests.map(request => request.url), ['/api/site-assistant/chat', '/api/site-assistant/chat']);
    const { init, body } = requests[1]!;
    assert.deepEqual(body, { threadId: requests[0]!.body.threadId, runId: body.runId, parentRunId: requests[0]!.body.runId,
      state: null, messages: [], tools: [], context: [], resume: [{ interruptId: challengeId, status: 'cancelled' }] });
    assert.notEqual(body.runId, body.parentRunId);
    assert.deepEqual(init, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream; agui=1' },
      credentials: 'same-origin', mode: 'same-origin', redirect: 'error', keepalive: true, body: JSON.stringify(body) });
    assert.equal(cancelledBodies, failure === 'network' ? 0 : 1);
    assert.equal(await transport.answerApproval({ challengeId, allow: true }), false);
    await transport.stopRun(runId);
    assert.equal(requests.length, 2);
    assert.equal(completed, 1);
  });
}
