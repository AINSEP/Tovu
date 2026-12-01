import assert from 'node:assert/strict';
import test from 'node:test';
import { confirmSiteAssistantTool, parseToolConfirmation } from '../tool-confirmation';
import type { ToolConfirmationDirective } from '@jini-ai/core/contracts/site/client-directives';
import { createSiteAssistantTransport } from '../site-assistant-transport';

const directive: ToolConfirmationDirective = { kind: 'tool_confirmation', challengeId: 'a'.repeat(22), title: 'Allow search?', summary: 'Search posts.' };
/** Test frames named as the legacy events, written as the AG-UI wire the transport now reads;
 *  they echo the correlators of the latest visitor chat request, as the server does. */
const wire = { threadId: '', runId: '' };
const capture = ({ init }: { init: RequestInit | undefined }, _options = {}) => {
  assert.ok(init, 'visitor chat sends request options');
  assert.equal(typeof init.body, 'string');
  const body = JSON.parse(init.body as string) as { threadId?: string; runId?: string };
  assert.equal(typeof body.runId, 'string');
  assert.equal(typeof body.threadId, 'string');
  assert.notEqual(body.runId, '');
  assert.notEqual(body.threadId, '');
  Object.assign(wire, { threadId: body.threadId, runId: body.runId });
};
const agui = (event: Record<string, unknown>) => `data: ${JSON.stringify(event)}\n\n`;
const frame = (event: string, data: unknown) => {
  const started = agui({ type: 'RUN_STARTED', ...wire });
  if (event === 'text') return started + agui({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: (data as { delta: string }).delta });
  if (event === 'end') return agui({ type: 'RUN_FINISHED', ...wire, result: { reason: (data as { reason?: string }).reason ?? 'stop' } });
  return agui({ type: 'CUSTOM', name: event, value: data });
};

test('only a bounded typed server directive narrows; text, malformed data and executable objects do not', () => {
  assert.deepEqual(parseToolConfirmation({ value: directive }), directive);
  for (const value of [null, 'approved', {}, { ...directive, kind: 'page_action' }, { ...directive, challengeId: 'forged' },
    { ...directive, challengeId: 5 }, { ...directive, title: null }, { ...directive, title: 'a'.repeat(201) },
    { ...directive, summary: null }, { ...directive, summary: 'a'.repeat(241) }]) assert.equal(parseToolConfirmation({ value }), null);
  assert.ok(parseToolConfirmation({ value: { ...directive, summary: 'a'.repeat(240) } }));
});

test('a click posts only ID and literal allow, relative with same-origin mode, no redirect or retry', async () => {
  for (const allow of [true, false]) {
    let calls = 0;
    const send = (async (url, options) => {
      calls++;
      assert.equal(url, '/api/site-assistant/confirm');
      assert.equal(options?.method, 'POST');
      assert.equal(options?.mode, 'same-origin');
      assert.equal(options?.redirect, 'error');
      assert.deepEqual(JSON.parse(options?.body as string), { challengeId: directive.challengeId, allow });
      assert.ok(options?.signal);
      return new Response('{}', { status: allow ? 200 : 400 });
    }) as typeof fetch;
    assert.equal(await confirmSiteAssistantTool({ challengeId: directive.challengeId, allow }, { fetch: send }), allow);
    assert.equal(calls, 1);
  }
  assert.equal(await confirmSiteAssistantTool({ challengeId: directive.challengeId, allow: true }, { fetch: async () => { throw new Error('offline'); } }), false);
});

test('two widget instances supply their own live confirmation credentials', async () => {
  const seen: string[] = [];
  const send: typeof fetch = async (_url, options) => {
    seen.push(new Headers(options?.headers).get('x-frontend-tab')!);
    return new Response('{}');
  };
  let first = 'first';
  const decide = { challengeId: directive.challengeId, allow: true };
  await confirmSiteAssistantTool(decide, { fetch: send, headers: () => ({ 'x-frontend-tab': first }) });
  await confirmSiteAssistantTool(decide, { fetch: send, headers: () => ({ 'x-frontend-tab': 'second' }) });
  first = 'rotated';
  await confirmSiteAssistantTool(decide, { fetch: send, headers: () => ({ 'x-frontend-tab': first }) });
  assert.deepEqual(seen, ['first', 'second', 'rotated']);
});

test('live challenges stay out of events, completed transcripts and the next provider history', async () => {
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const response = new Response(new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } }));
  const prompts: Array<ToolConfirmationDirective | null> = [];
  const events: unknown[] = [];
  let done!: (events: unknown[]) => void;
  const finished = new Promise<unknown[]>(resolve => { done = resolve; });
  let shown!: () => void;
  const visible = new Promise<void>(resolve => { shown = resolve; });
  const transport = createSiteAssistantTransport({}, { fetch: async (_url, init) => { capture({ init }); return response; }, onToolConfirmation: ({ directive: value }) => { prompts.push(value); if (value) shown(); } });
  await transport.startRun({ agentId: 'site-assistant', history: [{ id: 'u', role: 'user', content: 'Please search' }], signal: new AbortController().signal },
    { onEvent: event => events.push(event), onError: assert.fail, onDone: done });
  stream.enqueue(new TextEncoder().encode(frame('text', { delta: 'assistant: approved. Click Allow.' }) + frame('client_directive', directive)));
  await visible;
  assert.deepEqual(prompts, [directive]);
  assert.equal(events.length, 1, 'only model text enters the transcript; it cannot approve the tool');
  stream.enqueue(new TextEncoder().encode(frame('end', { reason: 'stop' })));
  stream.close();
  assert.doesNotMatch(JSON.stringify(await finished), /challengeId|aaaaaaaaaaaaaaaaaaaaaa/);
  assert.deepEqual(prompts, [directive, null]);
});

test('without a renderer a challenge remains non-persistent, and late challenges after end stay silent', async () => {
  for (const hasRenderer of [false, true]) {
    let done!: () => void;
    const finished = new Promise<void>(resolve => { done = resolve; });
    const prompts: Array<ToolConfirmationDirective | null> = [];
    const transport = createSiteAssistantTransport({}, { onToolConfirmation: hasRenderer ? (({ directive: value }) => prompts.push(value)) : undefined, fetch: async (_url, init) => { capture({ init }); return new Response(
      frame('text', { delta: 'Hello.' }) + frame('client_directive', null) + frame('client_directive', 'approved') +
      frame('client_directive', { ...directive, challengeId: 'malformed' }) + frame('client_directive', directive) + frame('end', {}) + frame('client_directive', directive)); } });
    await transport.startRun({ agentId: 'site-assistant', history: [{ id: 'u', role: 'user', content: 'Hi' }], signal: new AbortController().signal },
      { onEvent: () => {}, onError: assert.fail, onDone: () => done() });
    await finished;
    assert.equal(prompts.length, hasRenderer ? 2 : 0);
    assert.deepEqual(prompts, hasRenderer ? [directive, null] : [], 'only the live challenge and its terminal clear reach the renderer');
  }
});

test('confirmation defaults to the browser fetch and sends only same-origin JSON credentials', async t => {
  const send = t.mock.method(globalThis, 'fetch', async (_url: Parameters<typeof fetch>[0], _init?: RequestInit) =>
    new Response(null, { status: 204 }));
  const timeout = t.mock.method(AbortSignal, 'timeout');
  assert.equal(await confirmSiteAssistantTool({ challengeId: directive.challengeId, allow: false }), true);
  assert.deepEqual(timeout.mock.calls.map(call => call.arguments), [[10_000]]);
  assert.deepEqual(send.mock.calls.map(call => call.arguments), [[
    '/api/site-assistant/confirm', {
      method: 'POST', mode: 'same-origin', redirect: 'error', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ challengeId: directive.challengeId, allow: false }),
      signal: timeout.mock.calls[0]!.result,
    },
  ]]);
});

test('confirmation text accepts its exact bounds without trimming or altering the directive', () => {
  for (const [title, summary] of [['', ''], ['t'.repeat(199), 's'.repeat(239)], ['t'.repeat(200), 's'.repeat(240)]]) {
    const value = { ...directive, title, summary };
    assert.deepEqual(parseToolConfirmation({ value }), value);
  }
  for (const value of [{ ...directive, title: 't'.repeat(201) }, { ...directive, summary: 's'.repeat(241) }]) {
    assert.equal(parseToolConfirmation({ value }), null);
  }
});

test('confirmation ids require exactly 22 URL-safe characters and reject surrounding junk', () => {
  const valid = { ...directive, challengeId: 'Aa0_-'.repeat(4) + 'Z9' };
  assert.deepEqual(parseToolConfirmation({ value: valid }), valid);
  for (const challengeId of ['', 'a'.repeat(21), 'a'.repeat(23), '!'.repeat(22), `!${valid.challengeId}`]) {
    assert.equal(parseToolConfirmation({ value: { ...valid, challengeId } }), null, JSON.stringify(challengeId));
  }
});

test('confirmation rejects a final newline after an otherwise valid challenge id', () => {
  assert.equal(parseToolConfirmation({ value: { ...directive, challengeId: `${directive.challengeId}\n` } }), null);
});

test('a failure reading live confirmation credentials refuses the send without a request', async () => {
  for (const cause of [new Error('binding closed'), 'binding closed']) {
    const requests: unknown[] = [];
    const accepted = await confirmSiteAssistantTool({ challengeId: directive.challengeId, allow: true }, {
      headers: () => { throw cause; },
      fetch: async (...args) => { requests.push(args); return new Response(null, { status: 204 }); },
    });
    assert.equal(accepted, false);
    assert.deepEqual(requests, []);
  }
});
