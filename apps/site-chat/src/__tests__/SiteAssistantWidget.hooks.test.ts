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

test('a pre-aborted turn started during mount settles before passive card wiring without fetching or persisting a reply', { timeout: 3_000 }, async t => {
  const { dom, restore } = installDom({ html: '<div id="tovu-site-assistant-root"></div>' });
  const sent: unknown[] = [], errors: Error[] = [], events: unknown[] = [], completed: unknown[] = [];
  const send = t.mock.method(globalThis, 'fetch', async (...args: Parameters<typeof fetch>) => {
    sent.push(args);
    return new Response(null, { status: 503 });
  });
  const abort = new AbortController();
  abort.abort();
  const root = createRoot(dom.window.document.getElementById('tovu-site-assistant-root')!);
  t.after(async () => {
    try { await act(async () => root.unmount()); }
    finally { send.mock.restore(); restore(); }
  });
  let view!: WidgetView;
  let settled!: () => void;
  const done = new Promise<void>(resolve => { settled = resolve; });
  // Layout effects model a child starting a turn during mount, before the widget's passive
  // effect replaces the initial receiver. The cancelled run must be safe in that interval.
  function MountCancelledTurn(_required: Record<string, never>, _optional = {}) {
    view = useSiteAssistantWidget({});
    React.useLayoutEffect(() => {
      void view.transport.startRun({ history: [{ id: 'cancelled-on-mount', role: 'user', content: 'cancel before sending' }], signal: abort.signal }, {
        onEvent: event => events.push(event), onError: error => errors.push(error),
        onDone: final => { completed.push(final); settled(); },
      });
    }, [view.transport]);
    return null;
  }
  await act(async () => root.render(React.createElement(MountCancelledTurn, {})));
  await done;
  assert.deepEqual(completed, [[]]);
  assert.deepEqual(errors, []);
  assert.deepEqual(events, []);
  assert.deepEqual(sent, []);
  assert.equal(view.toolConfirmation.pending, null);
  assert.equal(view.hasMessages, false);
  assert.deepEqual(loadSiteAssistantState(), { open: false, messages: [] });
});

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
  let detach: (() => void) | undefined;
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      const abort = () => controller.close();
      signal.addEventListener('abort', abort, { once: true });
      detach = () => signal.removeEventListener('abort', abort);
      controller.enqueue(new TextEncoder().encode(frame({ type: 'attached', sessionId: 'session-7', bindToken: 'bind-7' })));
    },
    cancel() { detach?.(); },
  }));
}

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
    if (path === '/api/site-assistant/frontend-sessions/session-7/begin' && init?.method === 'POST') {
      assert.deepEqual(body, { sessionId: 'session-7', runId: 'logical-run-7', invocationId: 'submit-7' });
      return Response.json({ begun: true });
    }
    if (path === '/api/site-assistant/chat' && init?.method === 'POST') {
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
    if (path === '/api/site-assistant/frontend-sessions/session-7/responses' && init?.method === 'POST') {
      assert.deepEqual(body, { invocationId: 'submit-7', ok: true, output: { accepted: true, terminalSubmission: true } });
      acknowledged();
      return Response.json({ settled: true });
    }
    throw new Error(`Unexpected widget request: ${init?.method} ${path}`);
  };
}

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
