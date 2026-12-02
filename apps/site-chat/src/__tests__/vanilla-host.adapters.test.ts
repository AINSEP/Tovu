/**
 * The vanilla widget's product adapters, driven through the args `createSiteVanillaArgs` hands Jini
 * and through `mountSiteVanillaChat` with an injected `mount`. Page globals (document,
 * sessionStorage, requestAnimationFrame) come from `react-dom-harness.ts`'s isolated jsdom, the
 * environment these adapters are written for; navigation uses the `assign` port or an intercepted
 * ambient location boundary when testing the host's default adapter.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { installDom } from './react-dom-harness';
import type { PersistedSiteAssistantState } from '../session-store';

const { createSiteVanillaArgs, mountSiteVanillaChat } = await import('../vanilla-host');

const PAGE = '<!doctype html><html><body><div id="tovu-site-assistant-root"></div><article><h1 class="entry-title">Example Post</h1></article></body></html>';
const target = { slug: 'example-post', title: 'Example Post', path: '/example-post' };

test('vanilla adapters: ids, aborts, session persistence without a directive executor', t => {
  const { dom, restore } = installDom({ html: PAGE }, { url: 'https://example.test/' });
  t.after(restore);
  const args = createSiteVanillaArgs({ element: dom.window.document.getElementById('tovu-site-assistant-root')! });
  assert.equal(args.document, dom.window.document, 'the page document is the default');
  assert.match(args.ids(), /^[0-9a-f-]{36}$/);
  assert.notEqual(args.ids(), args.ids());
  assert.ok(args.createAbortController() instanceof AbortController);
  args.session.save({ state: { open: true, messages: [] } });
  assert.equal(args.session.load().open, true);
  args.session.clear();
  assert.equal(args.session.load().open, false);
});

test('vanilla frames run on the next animation frame and can be cancelled', async t => {
  const { dom, restore } = installDom({ html: PAGE }, { url: 'https://example.test/' });
  t.after(restore);
  const args = createSiteVanillaArgs({ element: dom.window.document.getElementById('tovu-site-assistant-root')! });
  const ran: string[] = [];
  args.scheduleFrame({ callback: () => ran.push('kept') });
  const cancel = args.scheduleFrame({ callback: () => ran.push('cancelled') });
  cancel();
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.deepEqual(ran, ['kept']);
});

type Mount = Parameters<typeof mountSiteVanillaChat>[0]['mount'];

test('mountSiteVanillaChat mounts into the page root with its open intent, and does nothing without one', t => {
  const { dom, restore } = installDom({ html: '<!doctype html><body></body>' }, { url: 'https://example.test/' });
  t.after(restore);
  const opens: boolean[] = [];
  const mount: Mount = (_args, { initialOpen }) => { opens.push(initialOpen); return { controller: { send: async () => {}, getState: () => ({ busy: false, error: null }) } }; };
  mountSiteVanillaChat({ mount });
  assert.deepEqual(opens, []);
  const root = dom.window.document.body.appendChild(dom.window.document.createElement('div'));
  root.id = 'tovu-site-assistant-root';
  mountSiteVanillaChat({ mount });
  root.dataset.chatOpen = 'true';
  mountSiteVanillaChat({ mount });
  assert.deepEqual(opens, [false, true]);
});

test('in the comparison frame, a send relays to the widget and reports busy and error states', async t => {
  const { dom, restore } = installDom({ html: '<!doctype html><body><div id="tovu-site-assistant-root" data-chat-compare="vanilla"></div></body>' }, { url: 'https://example.test/' });
  t.after(restore);
  const root = dom.window.document.getElementById('tovu-site-assistant-root')!;
  const state = { busy: false, error: null as string | null };
  const sent: string[] = [];
  mountSiteVanillaChat({ mount: () => ({ controller: {
    send: async ({ text }) => { sent.push(text); },
    getState: () => state,
  } }) });
  // The comparison channel releases its own lock just after `done`; let it settle between sends.
  const send = async (text: string) => {
    const reply = await new Promise<string | undefined>(resolve => {
      root.dispatchEvent(new dom.window.CustomEvent('tovu-compare-send', { detail: { text, done: resolve } }));
    });
    await new Promise(resolve => setImmediate(resolve));
    return reply;
  };
  assert.equal(await send('hello'), undefined);
  state.error = 'Provider is unavailable.';
  assert.equal(await send('again'), 'Provider is unavailable.');
  state.busy = true;
  assert.equal(await send('third'), 'This pane is already replying.');
  assert.deepEqual(sent, ['hello', 'again']);
});

test('vanilla mount restores the conversation open state without a page open hint', t => {
  const { dom, restore } = installDom({ html: PAGE }, { url: 'https://example.test/' });
  t.after(restore);
  const element = dom.window.document.getElementById('tovu-site-assistant-root')!;
  createSiteVanillaArgs({ element }).session.save({ state: {
    open: true, messages: [{ id: 'previous-question', role: 'user', content: 'Where are the docs?' }],
  } });
  const seen: unknown[] = [];
  const mount: Mount = (args, options) => {
    seen.push({ element: args.element, open: options.initialOpen, state: args.session.load() });
    return { controller: { send: async () => {}, getState: () => ({ busy: false, error: null }) } };
  };
  mountSiteVanillaChat({ mount });
  assert.deepEqual(seen, [{
    element, open: true,
    state: { open: true, messages: [{ id: 'previous-question', role: 'user', content: 'Where are the docs?' }] },
  }]);
});

test('vanilla adapters use an explicit document instead of the ambient page for translations', t => {
  const { dom, restore } = installDom({ html: PAGE }, { url: 'https://example.test/' });
  t.after(restore);
  dom.window.document.documentElement.lang = 'es';
  const supplied = new JSDOM('<html lang="fr"><body><div id="root"></div></body></html>');
  t.after(() => supplied.window.close());
  const element = supplied.window.document.getElementById('root')!;
  const args = createSiteVanillaArgs({ element }, { document: supplied.window.document });
  assert.equal(args.document, supplied.window.document);
  assert.equal(args.copy.title, 'Interroger ce site');
  assert.deepEqual(args.suggestions, ['Que puis-je trouver sur ce site ?', 'Montre-moi les derniers articles']);
  assert.equal(element.getAttribute('data-agent-private'), '');
  assert.equal(dom.window.document.getElementById('tovu-site-assistant-root')!.hasAttribute('data-agent-private'), false);
});

function deferred<T>(_required: Record<string, never>, _options = {}) {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

/** Model the fetch body's abort lifecycle so a closed page cannot leave a stream or retry alive. */
function eventStream({ signal }: { signal?: AbortSignal | null }, _options = {}) {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let open = true;
  const close = () => {
    if (!open) return;
    open = false;
    signal?.removeEventListener('abort', close);
    controller.close();
  };
  const body = new ReadableStream<Uint8Array>({
    start(value) { controller = value; },
    cancel() { open = false; signal?.removeEventListener('abort', close); },
  });
  signal?.addEventListener('abort', close, { once: true });
  return {
    response: new Response(body, { headers: { 'content-type': 'text/event-stream' } }), close,
    write: ({ event }: { event: Record<string, unknown> }) => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`)),
  };
}

function navigationReply({ threadId, runId }: { threadId: string; runId: string }, _options = {}) {
  const action = { runId: 'logical-navigation', invocationId: 'nav-1', capabilityId: 'page.navigate', input: {
    page: 'about', __visitorPage: { revision: 'reviewed', approved: true, path: '/about', pages: [{ id: 'about', label: 'About' }] },
  } };
  return [
    { type: 'RUN_STARTED', threadId, runId },
    { type: 'TEXT_MESSAGE_START', messageId: 'reply', role: 'assistant' },
    { type: 'TEXT_MESSAGE_CONTENT', messageId: 'reply', delta: 'Opening About.' },
    { type: 'TEXT_MESSAGE_END', messageId: 'reply' },
    { type: 'TOOL_CALL_START', toolCallId: 'nav-1', toolCallName: 'tovu.page_action', parentMessageId: 'reply' },
    { type: 'TOOL_CALL_ARGS', toolCallId: 'nav-1', delta: JSON.stringify(action) },
    { type: 'TOOL_CALL_END', toolCallId: 'nav-1' },
  ];
}

/** Only the credentials, attachment, claimed navigation and chat routes are served. */
function navigationServer({ readState }: { readState: () => PersistedSiteAssistantState }, _options = {}) {
  const responded = deferred<{ body: unknown; state: PersistedSiteAssistantState }>({});
  const channels: ReturnType<typeof eventStream>[] = [];
  let chat!: ReturnType<typeof eventStream>;
  let ids!: { threadId: string; runId: string };
  const send: typeof fetch = async (url, init = {}) => {
    const path = new URL(String(url), 'https://example.test').pathname;
    if (path === '/api/site-assistant/frontend-sessions/credentials' && init.method === 'POST') return Response.json({ tabCredential: 'tab' });
    const headers = new Headers(init.headers);
    assert.equal(headers.get('x-frontend-tab'), 'tab');
    assert.equal(headers.get('x-visitor-publication'), 'reviewed');
    if (path === '/api/site-assistant/frontend-sessions/stream' && !init.method) {
      const stream = eventStream({ signal: init.signal }); channels.push(stream);
      stream.write({ event: { type: 'attached', sessionId: 's1', bindToken: 'live-token' } });
      return stream.response;
    }
    assert.equal(headers.get('x-frontend-bind-token'), 'live-token');
    assert.equal(init.method, 'POST');
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    if (path === '/api/site-assistant/frontend-sessions/s1/begin') {
      assert.deepEqual(body, { sessionId: 's1', runId: 'logical-navigation', invocationId: 'nav-1' });
      return Response.json({ begun: true });
    }
    if (path === '/api/site-assistant/frontend-sessions/s1/responses') {
      responded.resolve({ body, state: readState() });
      return Response.json({ settled: true });
    }
    assert.equal(path, '/api/site-assistant/chat');
    assert.equal(headers.get('accept'), 'text/event-stream; agui=1');
    assert.equal(typeof body.threadId, 'string'); assert.equal(typeof body.runId, 'string');
    ids = { threadId: body.threadId as string, runId: body.runId as string };
    chat = eventStream({ signal: init.signal }); channels.push(chat);
    for (const event of navigationReply(ids)) chat.write({ event });
    return chat.response;
  };
  return { send, responded: responded.promise,
    finish: (_required: Record<string, never>, _optional = {}) => {
      chat.write({ event: { type: 'RUN_FINISHED', ...ids, result: { reason: 'navigation' } } }); chat.close();
    },
    close: () => { for (const channel of channels) channel.close(); },
  };
}

for (const useDefaultAssign of [false, true]) {
  test(`vanilla navigation preserves chat before acknowledgement and saves the reply before ${useDefaultAssign ? 'window.location.assign' : 'the injected assign port'}`, { timeout: 3_000 }, async t => {
    const html = PAGE.replace('</body>', '<script id="tovu-visitor-publication" type="application/json">{"revision":"reviewed","elements":[]}</script><main data-visitor-page-root data-agent-publication="reviewed"></main></body>');
    const { dom, restore } = installDom({ html }, { url: 'https://example.test/' });
    const originalFetch = globalThis.fetch;
    const signal = new AbortController();
    const server = navigationServer({ readState: () => args.session.load() });
    t.after(() => { signal.abort(); server.close(); globalThis.fetch = originalFetch; restore(); });
    globalThis.fetch = server.send;
    const navigated = deferred<void>({});
    const assignments: Array<{ path: string; state: PersistedSiteAssistantState }> = [];
    const assign = ({ path }: { path: string }) => { assignments.push({ path, state: args.session.load() }); navigated.resolve(); };
    const element = dom.window.document.getElementById('tovu-site-assistant-root')!;
    const args = useDefaultAssign ? createSiteVanillaArgs({ element }) : createSiteVanillaArgs({ element }, { assign });
    const open = !useDefaultAssign;
    args.session.save({ state: { open, messages: [{ id: 'stored', role: 'user', content: 'Earlier question' }] } });
    const errors: Error[] = [];
    await args.transport.startRun({
      history: [{ id: 'question', role: 'user', content: 'Take me to About' }], assistantMessageId: 'answer', signal: signal.signal,
    }, { onEvent() {}, onDone() {}, onError: error => { errors.push(error); } });
    const response = await server.responded;
    assert.deepEqual(response, {
      body: { invocationId: 'nav-1', ok: true, output: { navigatedTo: 'about', path: '/about', before: { elementCount: 0 }, after: { elementCount: 0 } } },
      state: { open, messages: [{ id: 'stored', role: 'user', content: 'Earlier question' }] },
    });
    assert.deepEqual(assignments, [], 'the page stays put while the terminal reply is withheld');
    // jsdom cannot replace documents; substitute only the ambient location boundary at hand-off.
    if (useDefaultAssign) Object.defineProperty(globalThis, 'window', { configurable: true, writable: true,
      value: { location: { assign: (path: string) => assign({ path }) } },
    });
    server.finish({});
    await navigated.promise;
    assert.deepEqual(errors, []);
    assert.deepEqual(assignments, [{ path: '/about', state: { open, messages: [
      { id: 'question', role: 'user', content: 'Take me to About' },
      { id: 'answer', role: 'assistant', content: 'Opening About.', events: [{ kind: 'text', text: 'Opening About.' }], runStatus: 'succeeded' },
    ] } }]);
    assert.deepEqual(args.session.load(), assignments[0]!.state);
  });
}
