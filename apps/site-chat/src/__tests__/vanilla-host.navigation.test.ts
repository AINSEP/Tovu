import assert from 'node:assert/strict';
import test from 'node:test';
import type { JSDOM } from 'jsdom';
import type { AgentEvent } from '@jini-ai/core/contracts/site/chat-core';
import type { PersistedSiteAssistantState } from '../session-store';
import { installDom } from './react-dom-harness';
import { createSiteVanillaArgs } from '../vanilla-host';

const frame = ({ event }: { event: Record<string, unknown> }) => `data: ${JSON.stringify(event)}\n\n`;
const PAGE = `<div id="tovu-site-assistant-root"></div>
  <script id="tovu-visitor-publication" type="application/json">{"revision":"reviewed","elements":[]}</script>
  <main data-visitor-page-root data-agent-publication="reviewed"></main>`;

function pageNetwork({ requests, responded, streams }: {
  requests: Array<{ url: string; body: Record<string, unknown> }>; responded: () => void; streams: AbortSignal[];
}): typeof fetch {
  return async (url, init) => {
    const endpoint = String(url);
    if (endpoint === '/api/site-assistant/frontend-sessions/credentials') return Response.json({ tabCredential: 'tab' });
    if (endpoint.includes('/frontend-sessions/') && endpoint.includes('/stream?')) {
      assert.equal(init?.signal instanceof AbortSignal, true);
      streams.push(init!.signal!);
      return attachedStream({ signal: init!.signal! });
    }
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    requests.push({ url: endpoint, body });
    if (endpoint === '/api/site-assistant/frontend-sessions/s1/begin') return Response.json({ begun: true });
    if (endpoint === '/api/site-assistant/frontend-sessions/s1/responses') {
      assert.deepEqual(body, { invocationId: 'navigate-once', ok: true, output: { path: '/about' } });
      responded();
      return Response.json({ settled: true });
    }
    assert.equal(endpoint, '/api/site-assistant/chat');
    const action = { runId: 'logical-run', invocationId: 'navigate-once', capabilityId: 'page.navigate', input: {
      page: 'about', __visitorPage: { revision: 'reviewed', approved: true, path: '/about', pages: [{ id: 'about', label: 'About' }] },
    } };
    return new Response([
      { type: 'RUN_STARTED', threadId: body.threadId, runId: body.runId },
      { type: 'TEXT_MESSAGE_START', messageId: 'reply', role: 'assistant' },
      { type: 'TEXT_MESSAGE_CONTENT', messageId: 'reply', delta: 'Opening About.' },
      { type: 'TEXT_MESSAGE_END', messageId: 'reply' },
      { type: 'TOOL_CALL_START', toolCallId: 'navigate-once', toolCallName: 'tovu.page_action', parentMessageId: 'reply' },
      { type: 'TOOL_CALL_ARGS', toolCallId: 'navigate-once', delta: JSON.stringify(action) },
      { type: 'TOOL_CALL_END', toolCallId: 'navigate-once' },
      { type: 'RUN_FINISHED', threadId: body.threadId, runId: body.runId, result: { reason: 'navigation' } },
    ].map(event => frame({ event })).join(''), { headers: { 'content-type': 'text/event-stream' } });
  };
}

function attachedStream({ signal }: { signal: AbortSignal }): Response {
  let detach!: () => void;
  return new Response(new ReadableStream<Uint8Array>({ start(controller) {
    const abort = () => controller.close();
    signal.addEventListener('abort', abort, { once: true });
    detach = () => signal.removeEventListener('abort', abort);
    controller.enqueue(new TextEncoder().encode(frame({ event: { type: 'attached', sessionId: 's1', bindToken: 'live-token' } })));
  }, cancel() { detach(); } }));
}

function installNavigationBoundary({ dom, onAssign }: { dom: JSDOM; onAssign: (path: string) => void }) {
  const keys = ['window', 'EventTarget', 'MessageEvent'] as const;
  const saved = keys.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  for (const key of ['EventTarget', 'MessageEvent'] as const) {
    Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] });
  }
  // jsdom cannot replace a page. Keep its DOM and intercept only the browser navigation boundary.
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: new Proxy(dom.window, {
    get(target, key) {
      if (key === 'location') return { assign: onAssign };
      return Reflect.get(target, key, target);
    },
  }) });
  return () => keys.forEach((key, index) => {
    const descriptor = saved[index];
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  });
}

test('vanilla navigation preserves open state and saves the final transcript before default location.assign', { timeout: 3_000 }, async t => {
  const { dom, restore } = installDom({ html: PAGE }, { url: 'https://example.test/' });
  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
  let responded!: () => void, assigned!: () => void, finished!: () => void;
  const responseSent = new Promise<void>(resolve => { responded = resolve; });
  const navigation = new Promise<void>(resolve => { assigned = resolve; });
  const done = new Promise<void>(resolve => { finished = resolve; });
  const streams: AbortSignal[] = [];
  const prepared: PersistedSiteAssistantState[] = [];
  t.mock.method(globalThis, 'fetch', pageNetwork({ requests, streams,
    responded: () => { prepared.push(args.session.load()); responded(); },
  }));
  const args = createSiteVanillaArgs({ element: dom.window.document.getElementById('tovu-site-assistant-root')! });
  args.session.save({ state: { open: true, messages: [{ id: 'old', role: 'user', content: 'Previous question' }] } });
  const navigations: Array<{ path: string; state: PersistedSiteAssistantState }> = [];
  const restoreNavigation = installNavigationBoundary({ dom,
    onAssign: path => { navigations.push({ path, state: args.session.load() }); assigned(); },
  });
  t.after(() => { restoreNavigation(); restore(); });
  const events: AgentEvent[] = [], errors: string[] = [];
  const input = { history: [{ id: 'question', role: 'user' as const, content: 'Take me to About' }],
    assistantMessageId: 'assistant', signal: new AbortController().signal };
  const { runId } = await args.transport.startRun(input, {
    onEvent: event => events.push(event), onError: error => errors.push(error.message), onDone: finished,
  });
  t.after(() => args.transport.stopRun(runId));
  await Promise.all([responseSent, navigation, done]);
  assert.deepEqual(errors, []);
  assert.deepEqual(events, [{ kind: 'text', text: 'Opening About.' }]);
  assert.deepEqual(prepared, [{ open: true, messages: [{ id: 'old', role: 'user', content: 'Previous question' }] }]);
  assert.equal(navigations.length, 1);
  assert.equal(navigations[0]!.path, '/about');
  assert.equal(navigations[0]!.state.open, true);
  assert.deepEqual(navigations[0]!.state.messages.map(({ role, content }) => ({ role, content })), [
    { role: 'user', content: 'Take me to About' }, { role: 'assistant', content: 'Opening About.' },
  ]);
  assert.deepEqual(requests.map(request => request.url), [
    '/api/site-assistant/chat', '/api/site-assistant/frontend-sessions/s1/begin', '/api/site-assistant/frontend-sessions/s1/responses',
  ]);
  assert.deepEqual(requests[1]!.body, { sessionId: 's1', runId: 'logical-run', invocationId: 'navigate-once' });
  assert.equal(streams.length, 1);
  assert.equal(streams[0]!.aborted, true);
});
