import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { JSDOM } from 'jsdom';
import { createVisitorPageControl } from '../visitor-page-control';
import { createSiteAssistantTransport } from '../site-assistant-transport';
import type { ChatMessage } from '@jini-ai/chat/core';
import type { ChatPaneAgentToolAction, RunHandlers, StartRunInput } from '@jini-ai/chat/react';

test('visitor page actions recover after a dropped stream before the next message is sent', async () => {
  const dom = new JSDOM('<script id="tovu-visitor-publication" type="application/json">{"revision":"reviewed","elements":[{"handle":"menu","action":"menu"}]}</script><main data-visitor-page-root data-agent-publication="reviewed"><button data-agent-element="menu">Menu</button></main>', { url: 'https://example.test/' });
  const constructors = ['Element', 'Text', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLDetailsElement'] as const;
  const previous = constructors.map(name => Object.getOwnPropertyDescriptor(globalThis, name));
  for (const name of constructors) Object.defineProperty(globalThis, name, { configurable: true, value: dom.window[name] });
  const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
  const responses: Record<string, unknown>[] = [];
  const responsesReady = new EventTarget();
  const frame = (index: number, value: unknown) => streams[index]!.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(value)}\n\n`));
  const send: typeof fetch = async (url, init) => {
    if (String(url).endsWith('/credentials')) return Response.json({ tabCredential: 'tab' });
    if (String(url).includes('/stream?')) return new Response(new ReadableStream<Uint8Array>({ start(controller) { streams.push(controller); } }));
    responses.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    assert.equal(new Headers(init?.headers).get('x-frontend-bind-token'), 'recovered-token');
    responsesReady.dispatchEvent(new Event("response"));
    return Response.json({ settled: true });
  };
  const control = createVisitorPageControl({ document: dom.window.document, beforeNavigate() {} }, { fetch: send });
  const turn = () => new Promise<void>(resolve => setImmediate(resolve));
  try {
    const first = control.headers();
    await turn();
    frame(0, { type: 'attached', sessionId: 'first', bindToken: 'old-token' });
    assert.equal((await first)['x-frontend-bind-token'], 'old-token');
    streams[0]!.close();
    await turn();
    const next = control.headers();
    let sent = false;
    void next.then(() => { sent = true; });
    await turn();
    assert.equal(sent, false, 'the next send must wait for a new binding');
    assert.equal(streams.length, 2);
    frame(1, { type: 'attached', sessionId: 'second', bindToken: 'recovered-token' });
    assert.equal((await next)['x-frontend-bind-token'], 'recovered-token');
    let clicks = 0;
    dom.window.document.querySelector('button')!.addEventListener('click', () => { clicks++; });
    const responseSent = once(responsesReady, "response", { signal: AbortSignal.timeout(2_000) });
    frame(1, { type: 'invocation', invocationId: 'click-menu', capabilityId: 'page.click', input: {
      handle: 'menu', __visitorPage: { revision: 'reviewed', approved: true, pages: [] },
    } });
    // Page writes settle the DOM before responding; one event-loop turn is not that contract.
    await responseSent;
    assert.equal(responses.at(-1)?.ok, true, JSON.stringify(responses.at(-1)));
    assert.equal(clicks, 1);
  } finally {
    control.close(); dom.window.close();
    constructors.forEach((name, index) => {
      const descriptor = previous[index];
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete (globalThis as Record<string, unknown>)[name];
    });
  }
});

const PAGE_HTML = '<script id="tovu-visitor-publication" type="application/json">{"revision":"reviewed","elements":[{"handle":"menu","action":"menu"}]}</script><main data-visitor-page-root data-agent-publication="reviewed"><button data-agent-element="menu">Menu</button></main>';
const CLICK_INPUT = { handle: 'menu', __visitorPage: { revision: 'reviewed', approved: true, pages: [] } };
const NAVIGATE_INPUT = { page: 'about', __visitorPage: { revision: 'reviewed', approved: true, path: '/about', pages: [{ id: 'about', label: 'About' }] } };

function installVisitorDom({ dom }: { dom: JSDOM }, _options = {}) {
  const constructors = ['Element', 'Text', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLDetailsElement'] as const;
  const previous = constructors.map(name => Object.getOwnPropertyDescriptor(globalThis, name));
  for (const name of constructors) Object.defineProperty(globalThis, name, { configurable: true, value: dom.window[name] });
  return () => constructors.forEach((name, index) => {
    const descriptor = previous[index];
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete (globalThis as Record<string, unknown>)[name];
  });
}

/** One visitor page whose stream attaches at once; every begin and response request is recorded. */
function visitorPage({ log = [] as string[], html = PAGE_HTML } = {}, {
  begin = () => Response.json({ begun: true }), respond = () => Response.json({ settled: true }),
}: { begin?: () => Response | Promise<Response>; respond?: () => Response | Promise<Response> } = {}) {
  const dom = new JSDOM(html, { url: 'https://example.test/' });
  const restoreDom = installVisitorDom({ dom });
  const begins: { body: Record<string, unknown>; headers: Headers }[] = [];
  const responses: Record<string, unknown>[] = [];
  const settled = new EventTarget();
  const send: typeof fetch = async (url, init) => {
    const path = new URL(String(url), 'https://example.test').pathname;
    if (path === '/api/site-assistant/frontend-sessions/credentials') {
      assert.equal(init?.method, 'POST');
      return Response.json({ tabCredential: 'tab' });
    }
    if (path === '/api/site-assistant/frontend-sessions/stream') return new Response(new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: 'attached', sessionId: 's1', bindToken: 'live-token' })}\n\n`));
      init!.signal!.addEventListener('abort', () => controller.error(init!.signal!.reason), { once: true });
    } }));
    assert.equal(init?.method, 'POST');
    assert.equal(new Headers(init?.headers).get('x-frontend-tab'), 'tab');
    assert.equal(new Headers(init?.headers).get('x-visitor-publication'), 'reviewed');
    assert.equal(new Headers(init?.headers).get('x-frontend-bind-token'), 'live-token');
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    if (path === '/api/site-assistant/frontend-sessions/s1/begin') {
      begins.push({ body, headers: new Headers(init?.headers) });
      log.push(`begin:${String(body.invocationId)}`);
      return begin();
    }
    assert.equal(path, '/api/site-assistant/frontend-sessions/s1/responses');
    responses.push(body);
    log.push(`response:${String(body.invocationId)}`);
    settled.dispatchEvent(new Event('response'));
    return respond();
  };
  const assigned: string[] = [];
  const persisted: (ChatMessage[] | undefined)[] = [];
  const control = createVisitorPageControl({ document: dom.window.document, beforeNavigate({ messages }) { log.push(messages ? 'persist' : 'prepare'); persisted.push(messages); } }, {
    fetch: send, assign({ path }) { log.push(`assign:${path}`); assigned.push(path); },
  });
  let clicks = 0;
  dom.window.document.querySelector('button')!.addEventListener('click', () => { clicks++; });
  const restore = () => {
    control.close(); dom.window.close();
    restoreDom();
  };
  return { control, document: dom.window.document, send, begins, responses, settled, assigned, persisted, log, clicks: () => clicks, restore };
}

const sseFrame = (event: Record<string, unknown>) => `data: ${JSON.stringify(event)}\n\n`;
/** A complete reviewed page action as the server projects it onto the visitor's AG-UI segment. */
function pageActionFrames({ toolCallId, action }: { toolCallId: string; action: Record<string, unknown> }) {
  const json = JSON.stringify(action);
  return [
    sseFrame({ type: 'TOOL_CALL_START', toolCallId, toolCallName: 'tovu.page_action', parentMessageId: 'm1' }),
    sseFrame({ type: 'TOOL_CALL_ARGS', toolCallId, delta: json.slice(0, 20) }),
    sseFrame({ type: 'TOOL_CALL_ARGS', toolCallId, delta: json.slice(20) }),
    sseFrame({ type: 'TOOL_CALL_END', toolCallId }),
  ];
}
/** The visitor chat endpoint answering one turn with the given frames between text and terminal. */
function chatAnswering({ middle, reason = 'stop', posts = [] as Record<string, unknown>[] }: { middle: string[]; reason?: string; posts?: Record<string, unknown>[] }): typeof fetch {
  return (async (_url: string, init: RequestInit) => {
    const ids = JSON.parse(String(init.body)) as { threadId: string; runId: string };
    posts.push({ runId: ids.runId, headers: new Headers(init.headers) });
    const frames = [sseFrame({ type: 'RUN_STARTED', ...ids }), sseFrame({ type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' }),
      sseFrame({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'On it.' }), sseFrame({ type: 'TEXT_MESSAGE_END', messageId: 'm1' }),
      ...middle, sseFrame({ type: 'RUN_FINISHED', ...ids, result: { reason } })];
    return new Response(new ReadableStream<Uint8Array>({ start(controller) {
      for (const value of frames) controller.enqueue(new TextEncoder().encode(value));
      controller.close();
    } }), { headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
}
const visitorTurn = (content: string): StartRunInput => ({ history: [{ id: 'u1', role: 'user', content }], signal: new AbortController().signal });
const quietHandlers = () => {
  const errors: Error[] = [];
  let done!: () => void;
  const finished = new Promise<void>(resolve => { done = resolve; });
  return { errors, finished, handlers: { onEvent() {}, onError: (error: Error) => { errors.push(error); }, onDone: () => done() } satisfies RunHandlers };
};

test('an effect from another run is ignored', async () => {
  const page = visitorPage();
  try {
    const transport = createSiteAssistantTransport({}, { frontend: page.control, fetch: chatAnswering({ middle: [
      ...pageActionFrames({ toolCallId: 'current-invocation', action: { runId: 'logical-run', invocationId: 'current-invocation', capabilityId: 'page.click', input: CLICK_INPUT } }),
      ...pageActionFrames({ toolCallId: 'other-invocation', action: { runId: 'previous-logical-run', invocationId: 'other-invocation', capabilityId: 'page.click', input: CLICK_INPUT } }),
    ] }) });
    const { handlers, errors, finished } = quietHandlers();
    const responded = once(page.settled, 'response', { signal: AbortSignal.timeout(2_000) });
    await transport.startRun(visitorTurn('open the menu'), handlers);
    await finished;
    await responded;
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(errors, []);
    assert.deepEqual(page.begins.map(begin => begin.body), [{ sessionId: 's1', runId: 'logical-run', invocationId: 'current-invocation' }]);
    // Begin travels with the original attachment's credentials and the live bind token.
    assert.equal(page.begins[0]!.headers.get('x-frontend-tab'), 'tab');
    assert.equal(page.begins[0]!.headers.get('x-visitor-publication'), 'reviewed');
    assert.equal(page.begins[0]!.headers.get('x-frontend-bind-token'), 'live-token');
    assert.deepEqual(page.responses.map(response => response.invocationId), ['current-invocation']);
    assert.equal(page.clicks(), 1);
    // Without a live turn binding (the page closed it), nothing reaches the bridge at all.
    page.control.close();
    page.control.acceptBrowserInvocation({ runId: 'logical-run', action: { invocationId: 'late-invocation', capabilityId: 'page.click', input: CLICK_INPUT } });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(page.begins.length, 1);
  } finally { page.restore(); }
});

test('result carries the invocation id', async () => {
  const page = visitorPage();
  const posts: Record<string, unknown>[] = [];
  try {
    const transport = createSiteAssistantTransport({}, { frontend: page.control, fetch: chatAnswering({ posts, middle: [
      // A model-side call id that differs from the delivered tool call is not a capability.
      ...pageActionFrames({ toolCallId: 'reg-inv-2', action: { runId: 'logical-run-1', invocationId: 'model-call-9', capabilityId: 'page.click', input: CLICK_INPUT } }),
      ...pageActionFrames({ toolCallId: 'reg-inv-1', action: { runId: 'logical-run-1', invocationId: 'reg-inv-1', capabilityId: 'page.click', input: CLICK_INPUT } }),
    ] }) });
    const { handlers, errors, finished } = quietHandlers();
    const responded = once(page.settled, 'response', { signal: AbortSignal.timeout(2_000) });
    const { runId } = await transport.startRun(visitorTurn('open the menu'), handlers);
    await finished;
    await responded;
    assert.deepEqual(errors, []);
    // The claim names the server's logical run from the delivery, not the client's AG-UI run id.
    assert.equal(posts[0]!.runId, runId);
    assert.notEqual(runId, 'logical-run-1');
    assert.deepEqual(page.begins.map(begin => begin.body), [{ sessionId: 's1', runId: 'logical-run-1', invocationId: 'reg-inv-1' }]);
    assert.deepEqual(page.responses.map(response => response.invocationId), ['reg-inv-1']);
    assert.equal(page.clicks(), 1);
  } finally { page.restore(); }
});

test('navigation persists before the document is replaced and never replays', async () => {
  const page = visitorPage();
  try {
    const transport = createSiteAssistantTransport({}, { frontend: page.control, fetch: chatAnswering({ reason: 'navigation', middle:
      pageActionFrames({ toolCallId: 'reg-nav-1', action: { runId: 'logical-run-1', invocationId: 'reg-nav-1', capabilityId: 'page.navigate', input: NAVIGATE_INPUT } }) }) });
    const { handlers, errors, finished } = quietHandlers();
    await transport.startRun(visitorTurn('take me to about'), handlers);
    await finished;
    for (let i = 0; i < 50 && page.assigned.length === 0; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.deepEqual(errors, []);
    assert.deepEqual(page.log, ['begin:reg-nav-1', 'prepare', 'response:reg-nav-1', 'persist', 'assign:/about']);
    // What survives the reload is chat only: the saved reply carries no page action to act on again.
    const saved = page.persisted.at(-1)!.at(-1)!;
    assert.equal(saved.content, 'On it.');
    assert.ok((saved.events ?? []).every(event => event.kind === 'text'), JSON.stringify(saved.events));
    page.control.finish({ navigation: true, messages: page.persisted.at(-1) });
    assert.deepEqual(page.assigned, ['/about'], 'a terminal alone never repeats the accepted navigation');
  } finally { page.restore(); }
});

test('closing an attached page drops its live headers and does not reattach on a later read', async t => {
  const page = visitorPage();
  t.after(page.restore);
  assert.deepEqual(page.control.currentHeaders(), {});
  await page.control.ready;
  assert.deepEqual(await page.control.headers(), {
    'x-frontend-tab': 'tab', 'x-visitor-publication': 'reviewed', 'x-frontend-bind-token': 'live-token',
  });
  assert.deepEqual(page.control.currentHeaders(), {
    'x-frontend-tab': 'tab', 'x-visitor-publication': 'reviewed', 'x-frontend-bind-token': 'live-token',
  });
  page.control.close();
  assert.deepEqual(page.control.currentHeaders(), {});
  assert.deepEqual(await page.control.headers(), {});
});

test('an approved form submits once, only after its acknowledgement and terminal transcript', { timeout: 3_000 }, async t => {
  const page = visitorPage({ html: `
    <script id="tovu-visitor-publication" type="application/json">{"revision":"reviewed","elements":[{"handle":"send","action":"submit","target":{"action":"/contact","method":"get"}}]}</script>
    <main data-visitor-page-root data-agent-publication="reviewed">
      <form action="/contact"><button type="submit" data-agent-element="send">Send the form</button></form>
    </main>` });
  t.after(page.restore);
  const form = page.document.querySelector('form')!;
  const submitters: (string | null)[] = [];
  form.addEventListener('submit', event => {
    event.preventDefault();
    page.log.push('submit');
    submitters.push(event.submitter?.textContent ?? null);
  });
  const submitted = new Promise<void>(resolve => form.addEventListener('submit', () => resolve(), { once: true }));

  await page.control.headers();
  const acknowledged = once(page.settled, 'response', { signal: AbortSignal.timeout(2_000) });
  page.control.acceptBrowserInvocation({ runId: 'logical-form-run', action: {
    invocationId: 'submit-contact', capabilityId: 'page.click',
    input: { handle: 'send', __visitorPage: { revision: 'reviewed', approved: true, pages: [] } },
  } });
  await acknowledged;

  assert.deepEqual(page.begins.map(begin => begin.body), [{ sessionId: 's1', runId: 'logical-form-run', invocationId: 'submit-contact' }]);
  assert.equal(page.responses[0]?.ok, true);
  assert.deepEqual(page.responses[0]?.output, { accepted: true, terminalSubmission: true });
  assert.deepEqual(page.log, ['begin:submit-contact', 'prepare', 'response:submit-contact']);
  assert.deepEqual(submitters, []);

  const messages: ChatMessage[] = [{ id: 'completed', role: 'assistant', content: 'The form is ready to submit.' }];
  page.control.finish({ navigation: true, messages });
  await submitted;
  assert.deepEqual(page.log, ['begin:submit-contact', 'prepare', 'response:submit-contact', 'persist', 'submit']);
  assert.deepEqual(page.persisted, [undefined, messages]);
  assert.deepEqual(page.assigned, [], 'native form submission is not a location assignment');
  page.control.finish({ navigation: true, messages });
  assert.deepEqual(submitters, ['Send the form']);
});

/** Wait for the real bridge's response and its acknowledgement hooks, rather than a guessed delay. */
async function deliverPageAction({ page, invocationId, capabilityId, input }: {
  page: ReturnType<typeof visitorPage>; invocationId: string; capabilityId: ChatPaneAgentToolAction['capabilityId']; input: Record<string, unknown>;
}, _options = {}) {
  const responded = once(page.settled, 'response', { signal: AbortSignal.timeout(2_000) });
  page.control.acceptBrowserInvocation({ runId: 'logical-run', action: { invocationId, capabilityId, input } });
  await responded;
  await new Promise<void>(resolve => setImmediate(resolve));
  const response = page.responses.find(value => value.invocationId === invocationId);
  assert.notEqual(response, undefined, 'the response must belong to the delivered invocation');
  return response!;
}

const invalidPagePlans: { name: string; plan: unknown }[] = [
  { name: 'missing', plan: undefined },
  { name: 'null', plan: null },
  { name: 'stale revision', plan: { revision: 'previous', approved: true, pages: [] } },
  { name: 'declined approval', plan: { revision: 'reviewed', approved: false, pages: [] } },
  { name: 'truthy non-boolean approval', plan: { revision: 'reviewed', approved: 'yes', pages: [] } },
];
for (const { name, plan } of invalidPagePlans) {
  test(`a ${name} page plan refuses the click with the approval error`, { timeout: 3_000 }, async t => {
    const page = visitorPage();
    t.after(page.restore);
    await page.control.headers();
    const response = await deliverPageAction({ page, invocationId: 'invalid-plan', capabilityId: 'page.click',
      input: { handle: 'menu', __visitorPage: plan } });
    assert.deepEqual(response, { invocationId: 'invalid-plan', ok: false, message: 'Page action unavailable' });
    assert.equal(page.clicks(), 0);
    // A refused plan must not poison the next invocation on the same attachment.
    const recovered = await deliverPageAction({ page, invocationId: 'valid-plan', capabilityId: 'page.click', input: CLICK_INPUT });
    assert.equal(recovered.ok, true);
    assert.equal(page.clicks(), 1);
  });
}

for (const path of ['/admin/settings', '//outside.test/about', '/about?draft=true']) {
  test(`an approved navigation to ${path} is refused before persistence or assignment`, { timeout: 3_000 }, async t => {
    const page = visitorPage();
    t.after(page.restore);
    await page.control.headers();
    page.control.finish({ navigation: true, messages: [{ id: 'end', role: 'assistant', content: 'Ready.' }] });
    const response = await deliverPageAction({ page, invocationId: 'unsafe-path', capabilityId: 'page.navigate',
      input: { ...NAVIGATE_INPUT, __visitorPage: { ...NAVIGATE_INPUT.__visitorPage, path } } });
    assert.deepEqual(response, { invocationId: 'unsafe-path', ok: false, message: 'Unpublished navigation path' });
    assert.deepEqual(page.assigned, []);
    assert.deepEqual(page.persisted, []);
  });
}

test('a published page without its approved path refuses navigation with the target-changed error', { timeout: 3_000 }, async t => {
  const page = visitorPage();
  t.after(page.restore);
  await page.control.headers();
  const response = await deliverPageAction({ page, invocationId: 'missing-path', capabilityId: 'page.navigate', input: {
    page: 'about', __visitorPage: { revision: 'reviewed', approved: true, pages: [{ id: 'about', label: 'About' }] },
  } });
  assert.deepEqual(response, { invocationId: 'missing-path', ok: false, message: 'Navigation target changed' });
  page.control.finish({ navigation: true });
  assert.deepEqual(page.assigned, []);
  assert.deepEqual(page.persisted, []);
});

test('a coerced page id cannot substitute for the approved navigation target', { timeout: 3_000 }, async t => {
  const page = visitorPage();
  t.after(page.restore);
  await page.control.headers();
  const response = await deliverPageAction({ page, invocationId: 'coerced-target', capabilityId: 'page.navigate', input: {
    page: '17', __visitorPage: { revision: 'reviewed', approved: true, path: '/offers', pages: [{ id: 17, label: 'Offers' }] },
  } });
  assert.deepEqual(response, { invocationId: 'coerced-target', ok: false, message: 'Navigation target changed' });
  page.control.finish({ navigation: true });
  assert.deepEqual(page.assigned, []);
  assert.deepEqual(page.persisted, []);
});

test('each approved action replaces the previous page allowlist without changing the delivered input', { timeout: 3_000 }, async t => {
  const page = visitorPage();
  t.after(page.restore);
  await page.control.headers();
  const firstInput = { __visitorPage: { revision: 'reviewed', approved: true, pages: [
    { id: 'about', label: 'About' }, { id: 'contact', label: 'Contact' }, { id: 'help', label: 'Help' },
  ] } };
  const first = await deliverPageAction({ page, invocationId: 'list-first', capabilityId: 'page.find_elements', input: firstInput });
  assert.equal(first.ok, true);
  assert.deepEqual((first.output as { pages: unknown }).pages, [
    { id: 'about', label: 'About' }, { id: 'contact', label: 'Contact' }, { id: 'help', label: 'Help' },
  ]);
  const second = await deliverPageAction({ page, invocationId: 'list-next', capabilityId: 'page.find_elements', input: {
    __visitorPage: { revision: 'reviewed', approved: true, pages: [{ id: 'news', label: 'Latest news' }] },
  } });
  assert.equal(second.ok, true);
  assert.deepEqual((second.output as { pages: unknown }).pages, [{ id: 'news', label: 'Latest news' }]);
  assert.deepEqual(firstInput, { __visitorPage: { revision: 'reviewed', approved: true, pages: [
    { id: 'about', label: 'About' }, { id: 'contact', label: 'Contact' }, { id: 'help', label: 'Help' },
  ] } });
});

test('starting another turn forgets an acknowledged navigation and requires a new terminal', { timeout: 3_000 }, async t => {
  const page = visitorPage();
  t.after(page.restore);
  await page.control.headers();
  const first = await deliverPageAction({ page, invocationId: 'old-navigation', capabilityId: 'page.navigate', input: NAVIGATE_INPUT });
  assert.equal(first.ok, true);
  assert.deepEqual(page.assigned, []);
  await page.control.headers();
  page.control.finish({ navigation: true });
  assert.deepEqual(page.assigned, [], 'the previous turn cannot supply this turn\'s destination');
  await page.control.headers();
  const next = await deliverPageAction({ page, invocationId: 'new-navigation', capabilityId: 'page.navigate', input: {
    page: 'contact', __visitorPage: { revision: 'reviewed', approved: true, path: '/contact', pages: [{ id: 'contact', label: 'Contact' }] },
  } });
  assert.equal(next.ok, true);
  page.control.finish({ navigation: false });
  assert.deepEqual(page.assigned, [], 'neither a stale terminal nor a non-navigation finish may flush the new destination');
  const messages: ChatMessage[] = [{ id: 'new-end', role: 'assistant', content: 'Opening contact.' }];
  page.control.finish({ navigation: true, messages });
  assert.deepEqual(page.assigned, ['/contact']);
  assert.deepEqual(page.persisted, [undefined, undefined, messages]);
});

test('a terminal arriving before its navigation response persists its messages when navigation is acknowledged', { timeout: 3_000 }, async t => {
  const page = visitorPage();
  t.after(page.restore);
  await page.control.headers();
  const messages: ChatMessage[] = [{ id: 'early-end', role: 'assistant', content: 'Opening about now.' }];
  page.control.finish({ navigation: true, messages });
  assert.deepEqual(page.assigned, []);
  assert.deepEqual(page.persisted, []);
  const response = await deliverPageAction({ page, invocationId: 'terminal-first', capabilityId: 'page.navigate', input: NAVIGATE_INPUT });
  assert.equal(response.ok, true);
  assert.deepEqual(page.assigned, ['/about']);
  assert.deepEqual(page.persisted, [undefined, messages]);
  assert.deepEqual(page.log, ['begin:terminal-first', 'prepare', 'response:terminal-first', 'persist', 'assign:/about']);
});

const FORM_HTML = `
  <script id="tovu-visitor-publication" type="application/json">{"revision":"reviewed","elements":[{"handle":"send","action":"submit","target":{"action":"/contact","method":"get"}}]}</script>
  <main data-visitor-page-root data-agent-publication="reviewed">
    <form action="/contact"><button type="submit" data-agent-element="send">Send the form</button></form>
  </main>`;

test('a replaced submitter cannot inherit an acknowledged form submission or retry after failure', { timeout: 3_000 }, async t => {
  const page = visitorPage({ html: FORM_HTML });
  t.after(page.restore);
  const submitted: string[] = [];
  const form = page.document.querySelector('form')!;
  form.addEventListener('submit', event => { event.preventDefault(); submitted.push('submit'); });
  const logs: unknown[][] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => { logs.push(args); });
  await page.control.headers();
  const response = await deliverPageAction({ page, invocationId: 'replace-submitter', capabilityId: 'page.click', input: {
    handle: 'send', __visitorPage: { revision: 'reviewed', approved: true, pages: [] },
  } });
  assert.deepEqual(response, { invocationId: 'replace-submitter', ok: true, output: { accepted: true, terminalSubmission: true } });
  const original = form.querySelector('button')!;
  original.replaceWith(original.cloneNode(true));
  const messages: ChatMessage[] = [{ id: 'end', role: 'assistant', content: 'Submitting contact.' }];
  page.control.finish({ navigation: true, messages });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(submitted, []);
  assert.deepEqual(page.persisted, [undefined, messages]);
  assert.deepEqual(page.assigned, []);
  assert.deepEqual(logs, [['[site-chat] Could not submit the page form', 'Error']]);
  page.control.finish({ navigation: true, messages });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(logs, [['[site-chat] Could not submit the page form', 'Error']]);
  assert.deepEqual(submitted, []);
});

test('a terminal received while the submission response is pending waits for acknowledgement', { timeout: 3_000 }, async t => {
  let acknowledge!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => { acknowledge = resolve; });
  const page = visitorPage({ html: FORM_HTML }, { respond: () => pending });
  t.after(page.restore);
  t.after(() => acknowledge(Response.json({ settled: true })));
  const submits: string[] = [];
  const form = page.document.querySelector('form')!;
  form.addEventListener('submit', event => { event.preventDefault(); submits.push('submitted'); });
  await page.control.headers();
  const posted = once(page.settled, 'response', { signal: AbortSignal.timeout(2_000) });
  page.control.acceptBrowserInvocation({ runId: 'logical-run', action: { invocationId: 'held-submit', capabilityId: 'page.click', input: {
    handle: 'send', __visitorPage: { revision: 'reviewed', approved: true, pages: [] },
  } } });
  await posted;
  assert.deepEqual(page.responses, [{ invocationId: 'held-submit', ok: true, output: { accepted: true, terminalSubmission: true } }]);
  const messages: ChatMessage[] = [{ id: 'end-first', role: 'assistant', content: 'Sending contact.' }];
  page.control.finish({ navigation: true, messages });
  assert.deepEqual(submits, []);
  assert.deepEqual(page.persisted, [undefined]);
  const submitted = new Promise<void>(resolve => form.addEventListener('submit', () => resolve(), { once: true }));
  acknowledge(Response.json({ settled: true }));
  await submitted;
  assert.deepEqual(submits, ['submitted']);
  assert.deepEqual(page.persisted, [undefined, messages]);
  assert.deepEqual(page.log, ['begin:held-submit', 'prepare', 'response:held-submit', 'persist']);
  page.control.finish({ navigation: true, messages });
  assert.deepEqual(submits, ['submitted']);
});

test('a rejected form acknowledgement never submits and the next action clears the deferred effect', { timeout: 3_000 }, async t => {
  let responseCount = 0;
  const page = visitorPage({ html: FORM_HTML }, { respond: () => ++responseCount === 1
    ? Response.json({ settled: false }, { status: 409 }) : Response.json({ settled: true }) });
  t.after(page.restore);
  const submits: string[] = [];
  page.document.querySelector('form')!.addEventListener('submit', event => { event.preventDefault(); submits.push('submitted'); });
  await page.control.headers();
  const first = await deliverPageAction({ page, invocationId: 'unacknowledged', capabilityId: 'page.click', input: {
    handle: 'send', __visitorPage: { revision: 'reviewed', approved: true, pages: [] },
  } });
  assert.deepEqual(first, { invocationId: 'unacknowledged', ok: true, output: { accepted: true, terminalSubmission: true } });
  page.control.finish({ navigation: true });
  assert.deepEqual(submits, []);
  const next = await deliverPageAction({ page, invocationId: 'read-after-refusal', capabilityId: 'page.find_elements', input: {
    __visitorPage: { revision: 'reviewed', approved: true, pages: [{ id: 'contact', label: 'Contact' }] },
  } });
  assert.equal(next.ok, true);
  assert.deepEqual((next.output as { pages: unknown }).pages, [{ id: 'contact', label: 'Contact' }]);
  page.control.finish({ navigation: true });
  assert.deepEqual(submits, []);
  assert.deepEqual(page.persisted, [undefined]);
});

const refusedClaims = [
  { name: 'an HTTP refusal', reply: () => Response.json({ begun: true }, { status: 403 }) },
  { name: 'invalid JSON', reply: () => new Response('not JSON') },
  { name: 'a null body', reply: () => Response.json(null) },
  { name: 'a missing begun flag', reply: () => Response.json({}) },
  { name: 'an explicit refusal', reply: () => Response.json({ begun: false }) },
  { name: 'a truthy begun flag', reply: () => Response.json({ begun: 'yes' }) },
  { name: 'a network failure', reply: () => { throw new TypeError('offline'); } },
];
for (const { name, reply } of refusedClaims) {
  test(`${name} cannot claim a click, while a later explicit claim can`, { timeout: 3_000 }, async t => {
    let claims = 0;
    const page = visitorPage({}, { begin: () => ++claims === 1 ? reply() : Response.json({ begun: true }) });
    t.after(page.restore);
    await page.control.headers();
    page.control.acceptBrowserInvocation({ runId: 'logical-run', action: { invocationId: 'refused-claim', capabilityId: 'page.click', input: CLICK_INPUT } });
    // The page queue makes this successful response a barrier after the refused claim.
    const response = await deliverPageAction({ page, invocationId: 'accepted-claim', capabilityId: 'page.click', input: CLICK_INPUT });
    assert.equal(response.ok, true);
    assert.deepEqual(page.begins.map(value => value.body), [
      { sessionId: 's1', runId: 'logical-run', invocationId: 'refused-claim' },
      { sessionId: 's1', runId: 'logical-run', invocationId: 'accepted-claim' },
    ]);
    assert.deepEqual(page.responses.map(value => value.invocationId), ['accepted-claim']);
    assert.equal(page.clicks(), 1);
  });
}

test('default browser ports assign the approved path once after persisting the terminal messages', { timeout: 3_000 }, async t => {
  const page = visitorPage();
  t.after(page.restore);
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const paths: string[] = [];
  const order: string[] = [];
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: {
    assign(path: string) { paths.push(path); order.push('assign'); },
  } } });
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else delete (globalThis as Record<string, unknown>).window;
  });
  t.mock.method(globalThis, 'fetch', page.send);
  const persisted: (ChatMessage[] | undefined)[] = [];
  const control = createVisitorPageControl({ document: page.document, beforeNavigate({ messages }) {
    persisted.push(messages); order.push(messages ? 'persist' : 'prepare');
  } });
  t.after(() => control.close());
  await control.headers();
  const response = await deliverPageAction({ page: { ...page, control }, invocationId: 'default-navigation', capabilityId: 'page.navigate', input: NAVIGATE_INPUT });
  assert.equal(response.ok, true);
  assert.deepEqual(paths, []);
  const messages: ChatMessage[] = [{ id: 'end', role: 'assistant', content: 'Opening about.' }];
  control.finish({ navigation: true, messages });
  assert.deepEqual(paths, ['/about']);
  assert.deepEqual(persisted, [undefined, messages]);
  assert.deepEqual(order, ['prepare', 'persist', 'assign']);
  assert.deepEqual(control.currentHeaders(), { 'x-frontend-tab': 'tab', 'x-visitor-publication': 'reviewed', 'x-frontend-bind-token': '' });
  control.finish({ navigation: true, messages });
  assert.deepEqual(paths, ['/about']);
});

/** Real streaming HTTP boundary with attachment delivery and credentials controlled by the test. */
function pendingAttachment({ credentials = () => Promise.resolve(Response.json({ tabCredential: 'tab' })) }: {
  credentials?: () => Promise<Response>;
} = {}, _options = {}) {
  const dom = new JSDOM(PAGE_HTML, { url: 'https://example.test/' });
  const restoreDom = installVisitorDom({ dom });
  const opened = new EventTarget();
  const streams: { controller: ReadableStreamDefaultController<Uint8Array>; signal: AbortSignal }[] = [];
  const paths: string[] = [];
  const send: typeof fetch = async (url, init) => {
    const path = new URL(String(url), 'https://example.test').pathname;
    paths.push(path);
    if (path === '/api/site-assistant/frontend-sessions/credentials') {
      assert.equal(init?.method, 'POST');
      return credentials();
    }
    assert.equal(path, '/api/site-assistant/frontend-sessions/stream');
    assert.deepEqual(Object.fromEntries(new Headers(init?.headers)), { 'x-frontend-tab': 'tab', 'x-visitor-publication': 'reviewed' });
    assert.equal(init?.signal instanceof AbortSignal, true);
    return new Response(new ReadableStream<Uint8Array>({ start(controller) {
      streams.push({ controller, signal: init!.signal! });
      init!.signal!.addEventListener('abort', () => controller.error(init!.signal!.reason), { once: true });
      opened.dispatchEvent(new Event('stream'));
    } }));
  };
  const control = createVisitorPageControl({ document: dom.window.document, beforeNavigate() {} }, { fetch: send });
  return { control, opened, streams, paths, document: dom.window.document,
    frame({ index = 0, value }: { index?: number; value: Record<string, unknown> }, _options = {}) {
      streams[index]!.controller.enqueue(new TextEncoder().encode(sseFrame(value)));
    },
    restore() { control.close(); dom.window.close(); restoreDom(); },
  };
}

test('a half-open attachment expires at ten seconds, aborts its stream and retries with fresh credentials', { timeout: 3_000 }, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const page = pendingAttachment();
  t.after(page.restore);
  const opened = once(page.opened, 'stream');
  const ready = page.control.ready;
  const expired = assert.rejects(ready, { name: 'Error', message: 'Page attachment expired' });
  let finished = false;
  void ready.then(() => { finished = true; }, () => { finished = true; });
  await opened;
  t.mock.timers.tick(9_999);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(finished, false);
  assert.equal(page.streams[0]!.signal.aborted, false);
  t.mock.timers.tick(1);
  await expired;
  assert.equal(page.streams[0]!.signal.aborted, true);
  assert.deepEqual(page.control.currentHeaders(), {});
  const reopened = once(page.opened, 'stream');
  const retry = page.control.headers();
  await reopened;
  page.frame({ index: 1, value: { type: 'attached', sessionId: 'fresh-session', bindToken: 'fresh-token' } });
  assert.deepEqual(await retry, { 'x-frontend-tab': 'tab', 'x-visitor-publication': 'reviewed', 'x-frontend-bind-token': 'fresh-token' });
  assert.deepEqual(page.paths, [
    '/api/site-assistant/frontend-sessions/credentials', '/api/site-assistant/frontend-sessions/stream',
    '/api/site-assistant/frontend-sessions/credentials', '/api/site-assistant/frontend-sessions/stream',
  ]);
  t.mock.timers.tick(10_000);
  assert.equal(page.streams[1]!.signal.aborted, false, 'a successful attachment clears its expiry timer');
});

test('an explicitly refused attachment rejects with its message and cancels the expiry timer', { timeout: 3_000 }, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const schedule = t.mock.method(globalThis, 'setTimeout');
  const clear = t.mock.method(globalThis, 'clearTimeout');
  const page = pendingAttachment();
  t.after(page.restore);
  const opened = once(page.opened, 'stream');
  const ready = page.control.ready;
  const refused = assert.rejects(ready, { name: 'Error', message: 'Publication was withdrawn' });
  await opened;
  page.frame({ value: { type: 'error', message: 'Publication was withdrawn' } });
  await refused;
  assert.equal(page.streams[0]!.signal.aborted, true);
  assert.deepEqual(page.control.currentHeaders(), {});
  const expiry = schedule.mock.calls.find(call => call.arguments[1] === 10_000);
  assert.notEqual(expiry, undefined, 'the attachment must have armed its ten-second expiry');
  assert.notEqual(expiry!.result, undefined);
  assert.equal(clear.mock.calls.some(call => call.arguments[0] === expiry!.result), true,
    'the rejected-ready path must cancel the actual attachment timer');
});

test('closing while credentials are pending discards their late result without opening a stream', { timeout: 3_000 }, async t => {
  let reply!: (response: Response) => void;
  const credentials = new Promise<Response>(resolve => { reply = resolve; });
  const page = pendingAttachment({ credentials: () => credentials });
  t.after(page.restore);
  t.after(() => reply(Response.json({ tabCredential: 'tab' })));
  const ready = page.control.ready;
  assert.deepEqual(page.paths, ['/api/site-assistant/frontend-sessions/credentials']);
  page.control.close();
  reply(Response.json({ tabCredential: 'tab' }));
  await ready;
  assert.deepEqual(page.control.currentHeaders(), {});
  assert.deepEqual(await page.control.headers(), {});
  assert.deepEqual(page.paths, ['/api/site-assistant/frontend-sessions/credentials']);
  assert.deepEqual(page.streams, []);
});

for (const { name, reply } of [
  { name: 'declined credentials', reply: () => Response.json({ tabCredential: 'tab' }, { status: 403 }) },
  { name: 'non-string credentials', reply: () => Response.json({ tabCredential: 42 }) },
]) {
  test(`${name} expose no binding and open no stream`, { timeout: 3_000 }, async t => {
    const page = pendingAttachment({ credentials: async () => reply() });
    t.after(page.restore);
    assert.deepEqual(await page.control.headers(), {});
    assert.deepEqual(page.control.currentHeaders(), {});
    assert.deepEqual(page.paths, ['/api/site-assistant/frontend-sessions/credentials']);
    assert.deepEqual(page.streams, []);
  });
}

for (const selector of ['#tovu-visitor-publication', '[data-visitor-page-root]']) {
  test(`a document missing ${selector} never requests attachment credentials`, { timeout: 3_000 }, async t => {
    const page = pendingAttachment();
    t.after(page.restore);
    page.document.querySelector(selector)!.remove();
    await page.control.ready;
    assert.deepEqual(await page.control.headers(), {});
    assert.deepEqual(page.control.currentHeaders(), {});
    assert.deepEqual(page.paths, []);
  });
}
