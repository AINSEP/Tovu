import assert from 'node:assert/strict';
import test from 'node:test';
import type { JSDOM } from 'jsdom';
import { React, act, createRoot, installDom } from './react-dom-harness';
import { clearSiteAssistantState, loadSiteAssistantState } from '../session-store';

const { useSiteAssistantWidget } = await import('../SiteAssistantWidget.hooks');
type WidgetView = ReturnType<typeof useSiteAssistantWidget>;

function Probe({ capture }: { capture: (view: WidgetView) => void }) {
  capture(useSiteAssistantWidget({}));
  return null;
}

function installPageConstructors({ window }: { window: JSDOM['window'] }, _optional = {}) {
  const keys = ['Text', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLDetailsElement'] as const;
  const saved = keys.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  keys.forEach(key => Object.defineProperty(globalThis, key, { configurable: true, value: window[key] }));
  return () => keys.forEach((key, index) => {
    const descriptor = saved[index];
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete (globalThis as Record<string, unknown>)[key];
  });
}

const frame = (event: Record<string, unknown>, _optional = {}) => `data: ${JSON.stringify(event)}\n\n`;

function attachedStream({ signal }: { signal: AbortSignal }, _optional = {}) {
  // ReadableStream invokes start synchronously before a reader can cancel.
  let detach!: () => void;
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      const abort = () => controller.close();
      signal.addEventListener('abort', abort, { once: true });
      detach = () => signal.removeEventListener('abort', abort);
      controller.enqueue(new TextEncoder().encode(frame({ type: 'attached', sessionId: 'session-7', bindToken: 'bind-7' })));
    },
    cancel() { detach(); },
  }));
}

test('the attached page-stream fixture cancels its abort listener when its reader is cancelled', async t => {
  const controller = new AbortController();
  const add = t.mock.method(controller.signal, 'addEventListener');
  const remove = t.mock.method(controller.signal, 'removeEventListener');
  const response = attachedStream({ signal: controller.signal });
  const reader = response.body!.getReader();
  const chunk = await reader.read();
  assert.equal(chunk.done, false);
  assert.equal(new TextDecoder().decode(chunk.value), 'data: {"type":"attached","sessionId":"session-7","bindToken":"bind-7"}\n\n');
  assert.equal(add.mock.callCount(), 1);
  const [type, listener, options] = add.mock.calls[0]!.arguments;
  assert.equal(type, 'abort');
  assert.deepEqual(options, { once: true });
  await reader.cancel();
  assert.equal(remove.mock.callCount(), 1);
  assert.deepEqual(remove.mock.calls[0]!.arguments, ['abort', listener]);
  assert.deepEqual(await reader.read(), { value: undefined, done: true });
});

test('page constructors restore both existing descriptors and absent globals', t => {
  const { dom, restore } = installDom();
  const restoreOriginal = installPageConstructors({ window: dom.window });
  t.after(() => { restoreOriginal(); restore(); });
  const sentinel = { value: 'existing constructor', configurable: true, writable: false, enumerable: true };
  Object.defineProperty(globalThis, 'Text', sentinel);
  Reflect.deleteProperty(globalThis, 'HTMLDetailsElement');
  const undo = installPageConstructors({ window: dom.window });
  assert.equal(globalThis.Text, dom.window.Text);
  assert.equal(globalThis.HTMLDetailsElement, dom.window.HTMLDetailsElement);
  undo();
  assert.deepEqual(Object.getOwnPropertyDescriptor(globalThis, 'Text'), sentinel);
  assert.equal(Object.hasOwn(globalThis, 'HTMLDetailsElement'), false);
});

/** The real frontend protocol: attach, claim the reviewed action, then acknowledge it. */
function pageAndChatFetch({ acknowledged, streams }: { acknowledged: () => void; streams: AbortSignal[] }, _optional = {}): typeof fetch {
  return async (url, init) => {
    const path = String(url);
    if (path === '/api/site-assistant/frontend-sessions/credentials' && init?.method === 'POST') return Response.json({ tabCredential: 'tab-7' });
    if (path.includes('/api/site-assistant/frontend-sessions/') && path.includes('/stream?')) {
      assert.ok(init?.signal, 'the page stream must be cancellable');
      streams.push(init.signal);
      return attachedStream({ signal: init.signal });
    }
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    // An absent init has already failed JSON.parse above; only its method may be absent here.
    const method = init!.method;
    if (path === '/api/site-assistant/frontend-sessions/session-7/begin' && method === 'POST') {
      assert.deepEqual(body, { sessionId: 'session-7', runId: 'logical-run-7', invocationId: 'submit-7' });
      return Response.json({ begun: true });
    }
    if (path === '/api/site-assistant/chat' && method === 'POST') {
      const ids = { threadId: body.threadId, runId: body.runId };
      const action = { runId: 'logical-run-7', invocationId: 'submit-7', capabilityId: 'page.click',
        input: { handle: 'send', __visitorPage: { revision: 'reviewed', approved: true, pages: [] } } };
      return new Response([
        frame({ type: 'RUN_STARTED', ...ids }),
        frame({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'reply-7', delta: 'Your form is ready.' }),
        frame({ type: 'TOOL_CALL_START', toolCallId: 'submit-7', toolCallName: 'tovu.page_action', parentMessageId: 'reply-7' }),
        frame({ type: 'TOOL_CALL_ARGS', toolCallId: 'submit-7', delta: JSON.stringify(action) }),
        frame({ type: 'TOOL_CALL_END', toolCallId: 'submit-7' }),
        frame({ type: 'RUN_FINISHED', ...ids, result: { reason: 'navigation' } }),
      ].join(''), { headers: { 'Content-Type': 'text/event-stream' } });
    }
    if (path === '/api/site-assistant/frontend-sessions/session-7/responses' && method === 'POST') {
      assert.deepEqual(body, { invocationId: 'submit-7', ok: true, output: { accepted: true, terminalSubmission: true } });
      acknowledged();
      return Response.json({ settled: true });
    }
    throw new Error(`Unexpected widget request: ${method} ${path}`);
  };
}

test('the page protocol fixture rejects wrong methods, missing stream signals and missing request bodies', async () => {
  const streams: AbortSignal[] = [];
  const send = pageAndChatFetch({ acknowledged: assert.fail, streams });
  for (const path of [
    '/api/site-assistant/frontend-sessions/credentials',
    '/api/site-assistant/frontend-sessions/session-7/begin',
    '/api/site-assistant/chat',
    '/api/site-assistant/frontend-sessions/session-7/responses',
    '/unknown',
  ]) {
    await assert.rejects(send(path, { method: 'GET', body: '{}' }), {
      name: 'Error', message: `Unexpected widget request: GET ${path}`,
    });
  }
  await assert.rejects(send('/api/site-assistant/frontend-sessions/session-7/stream?tab=7'), {
    name: 'AssertionError', message: 'the page stream must be cancellable',
  });
  await assert.rejects(send('/api/site-assistant/chat'), { name: 'SyntaxError', message: /undefined/ });
  await assert.rejects(send('/api/site-assistant/frontend-sessions/credentials'), { name: 'SyntaxError', message: /undefined/ });
  await assert.rejects(send('/unknown', { body: '{}' }), { name: 'Error', message: 'Unexpected widget request: undefined /unknown' });
  assert.deepEqual(streams, []);
});

test('the widget saves its live thread before acknowledgement and the final reply before native form submission', { timeout: 4_000 }, async t => {
  const { dom, restore } = installDom({ html: `
    <div id="tovu-site-assistant-root"></div>
    <script id="tovu-visitor-publication" type="application/json">{"revision":"reviewed","elements":[{"handle":"send","action":"submit","target":{"action":"/contact","method":"get"}}]}</script>
    <main data-visitor-page-root data-agent-publication="reviewed"><form action="/contact"><button type="submit" data-agent-element="send">Send the form</button></form></main>`,
  }, { url: 'https://example.test/' });
  const restoreConstructors = installPageConstructors({ window: dom.window });
  const history = [{ id: 'user-7', role: 'user' as const, content: 'Submit the contact form' }];
  const prepared: ReturnType<typeof loadSiteAssistantState>[] = [];
  const submitted: ReturnType<typeof loadSiteAssistantState>[] = [];
  const streams: AbortSignal[] = [];
  const send = t.mock.method(globalThis, 'fetch', pageAndChatFetch({ acknowledged: () => prepared.push(loadSiteAssistantState()), streams }));
  const root = createRoot(dom.window.document.getElementById('tovu-site-assistant-root')!);
  t.after(async () => {
    try { await act(async () => root.unmount()); }
    finally { send.mock.restore(); restoreConstructors(); restore(); }
  });
  const form = dom.window.document.querySelector('form')!;
  const submission = new Promise<void>(resolve => form.addEventListener('submit', event => {
    event.preventDefault();
    submitted.push(loadSiteAssistantState());
    resolve();
  }, { once: true }));
  let view!: WidgetView;
  await act(async () => root.render(React.createElement(Probe, { capture: current => { view = current; } })));
  act(() => { view.toggleOpen(); });
  act(() => { view.handleMessagesChange(history); });
  // Force the synchronous handoff to restore the live thread; a prior effect's write must
  // not make the acknowledgment assertion pass after the handoff callback is deleted.
  clearSiteAssistantState();
  assert.deepEqual(loadSiteAssistantState(), { open: false, messages: [] });
  const errors: Error[] = [];
  await act(async () => {
    await view.transport.startRun({ history, assistantMessageId: 'assistant-7', signal: new AbortController().signal }, {
      onEvent: () => {}, onError: error => errors.push(error), onDone: () => {},
    });
    await submission;
  });

  assert.deepEqual(errors, []);
  assert.deepEqual(prepared, [{ open: true, messages: history }]);
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0]!.open, true);
  assert.deepEqual(submitted[0]!.messages.map(({ id, role, content }) => ({ id, role, content })), [
    { id: 'user-7', role: 'user', content: 'Submit the contact form' },
    { id: 'assistant-7', role: 'assistant', content: 'Your form is ready.' },
  ]);
  assert.doesNotMatch(JSON.stringify(submitted), /logical-run-7|submit-7|bind-7|tab-7|__visitorPage/);
  assert.equal(streams.length, 1);
  assert.equal(streams[0]!.aborted, true);
});
