import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { JSDOM } from 'jsdom';
import { createVisitorPageControl } from '../visitor-page-control';
import { createSiteAssistantTransport } from '../site-assistant-transport';
import type { ChatMessage } from '@jini-ai/chat/core';
import type { RunHandlers, StartRunInput } from '@jini-ai/chat/react';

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

function installPageGlobals({ dom }: { dom: JSDOM }, _optional = {}) {
  // Fill dispatches input/change events; keep DOM events and the bridge's EventTarget in one realm.
  const constructors = ['Element', 'Text', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLDetailsElement', 'Event', 'EventTarget', 'MessageEvent'] as const;
  const previous = constructors.map(name => Object.getOwnPropertyDescriptor(globalThis, name));
  for (const name of constructors) Object.defineProperty(globalThis, name, { configurable: true, value: dom.window[name] });
  return () => constructors.forEach((name, index) => {
    const descriptor = previous[index];
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete (globalThis as Record<string, unknown>)[name];
  });
}

/** One visitor page whose stream attaches at once; every begin and response request is recorded. */
function visitorPage({ log = [] as string[], html = PAGE_HTML, begin = async () => true,
  credentials = async () => Response.json({ tabCredential: 'tab' }),
  beginResponse = async () => Response.json({ begun: await begin() }),
} = {}, _optional = {}) {
  const dom = new JSDOM(html, { url: 'https://example.test/' });
  const restoreGlobals = installPageGlobals({ dom });
  const begins: { body: Record<string, unknown>; headers: Headers }[] = [];
  const responses: Record<string, unknown>[] = [];
  const settled = new EventTarget();
  const send: typeof fetch = async (url, init) => {
    if (String(url).endsWith('/credentials')) return credentials();
    if (String(url).includes('/stream?')) return new Response(new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: 'attached', sessionId: 's1', bindToken: 'live-token' })}\n\n`));
    } }));
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    if (String(url).endsWith('/begin')) {
      begins.push({ body, headers: new Headers(init?.headers) });
      log.push(`begin:${String(body.invocationId)}`);
      return beginResponse();
    }
    responses.push(body);
    log.push(`response:${String(body.invocationId)}`);
    settled.dispatchEvent(new Event('response'));
    return Response.json({ settled: true });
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
    restoreGlobals();
  };
  return { control, document: dom.window.document, begins, responses, settled, assigned, persisted, log, clicks: () => clicks, restore };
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

for (const changed of ['root', 'root revision', 'manifest', 'manifest contents'] as const) {
  test(`an approved navigation refuses a changed ${changed} before execution`, { timeout: 3_000 }, async t => {
    const page = visitorPage();
    t.after(page.restore);
    await page.control.headers();
    const root = page.document.querySelector('[data-visitor-page-root]')!;
    const manifest = page.document.getElementById('tovu-visitor-publication')!;
    if (changed === 'root') root.replaceWith(root.cloneNode(true));
    if (changed === 'root revision') root.setAttribute('data-agent-publication', 'new-review');
    if (changed === 'manifest') manifest.replaceWith(manifest.cloneNode(true));
    if (changed === 'manifest contents') manifest.textContent = JSON.stringify({ revision: 'new-review', elements: [] });
    const responded = once(page.settled, 'response', { signal: AbortSignal.timeout(2_000) });
    page.control.acceptBrowserInvocation({ runId: 'logical-run', action: {
      invocationId: 'old-navigation', capabilityId: 'page.navigate', input: NAVIGATE_INPUT,
    } });
    await responded;
    assert.equal(page.responses[0]?.ok, false, 'an old publication must not authorize the replacement document');
    assert.match(String(page.responses[0]?.message), /page changed/i);
    page.control.finish({ navigation: true, messages: [] });
    assert.deepEqual(page.assigned, []);
    assert.deepEqual(page.persisted, []);
  });
}

test('a navigation acknowledged by the old document cannot replace the new document at terminal', { timeout: 3_000 }, async t => {
  const page = visitorPage();
  t.after(page.restore);
  await page.control.headers();
  const responded = once(page.settled, 'response', { signal: AbortSignal.timeout(2_000) });
  page.control.acceptBrowserInvocation({ runId: 'logical-run', action: {
    invocationId: 'accepted-navigation', capabilityId: 'page.navigate', input: NAVIGATE_INPUT,
  } });
  await responded;
  // Let the real bridge consume the acknowledgement before replacing the document's root.
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(page.responses[0]?.ok, true);
  assert.deepEqual(page.log, ['begin:accepted-navigation', 'prepare', 'response:accepted-navigation']);
  const root = page.document.querySelector('[data-visitor-page-root]')!;
  root.replaceWith(root.cloneNode(true));
  page.control.finish({ navigation: true, messages: [] });
  assert.deepEqual(page.assigned, [], 'a delayed terminal must not navigate the replacement document');
  assert.deepEqual(page.persisted, [undefined], 'the obsolete navigation must not persist a success');
  page.control.finish({ navigation: true, messages: [] });
  assert.deepEqual(page.assigned, []);
});

const APPROVAL_ID = 'c'.repeat(22);
const FORM_HTML = `<script id="tovu-visitor-publication" type="application/json">{"revision":"reviewed","elements":[
  {"handle":"email","action":"fill"},{"handle":"send","action":"submit","target":{"action":"/contact","method":"get"}}]}</script>
  <main data-visitor-page-root data-agent-publication="reviewed"><form action="/contact">
  <input type="email" name="email" data-agent-element="email"><button type="submit" data-agent-element="send">Send</button></form></main>`;

/** Two real AG-UI segments; the test releases the terminal after observing the browser response. */
function approvalPageChat({ capabilityId, input, reason }: { capabilityId: string; input: Record<string, unknown>; reason: string }, _optional = {}) {
  const posts: { body: Record<string, unknown>; headers: Headers }[] = [];
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  let terminal!: Record<string, unknown>;
  let cancelled = false;
  const send: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as { threadId: string; runId: string };
    posts.push({ body, headers: new Headers(init?.headers) });
    const started = sseFrame({ type: 'RUN_STARTED', threadId: body.threadId, runId: body.runId });
    const reply = sseFrame({ type: 'TEXT_MESSAGE_START', messageId: 'approval-text', role: 'assistant' })
      + sseFrame({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'approval-text', delta: 'Checking the page.' })
      + sseFrame({ type: 'TEXT_MESSAGE_END', messageId: 'approval-text' });
    if (posts.length === 1) return new Response(started + reply + sseFrame({ type: 'RUN_FINISHED', threadId: body.threadId, runId: body.runId,
      outcome: { type: 'interrupt', interrupts: [{ id: APPROVAL_ID, reason: 'confirmation', message: 'Page action: Continue on this page' }] },
    }), { headers: { 'content-type': 'text/event-stream' } });
    terminal = { type: 'RUN_FINISHED', threadId: body.threadId, runId: body.runId, result: { reason } };
    const action = { runId: 'held-logical-run', invocationId: 'approved-effect', capabilityId, input };
    const frames = pageActionFrames({ toolCallId: 'approved-effect', action });
    return new Response(new ReadableStream<Uint8Array>({ start(controller) {
      stream = controller;
      // Both deliveries have the registry's same invocation id; they must produce one effect.
      controller.enqueue(new TextEncoder().encode(started + frames.join('') + frames.join('')));
    }, cancel() { cancelled = true; } }), { headers: { 'content-type': 'text/event-stream' } });
  };
  return { send, posts, finish: () => { if (cancelled) return; stream.enqueue(new TextEncoder().encode(sseFrame(terminal))); stream.close(); } };
}

/** Duplicate delivery may answer with a refusal before the original action's success arrives. */
async function successfulPageResponse({ page }: { page: ReturnType<typeof visitorPage> }, _optional = {}) {
  while (!page.responses.some(response => response.ok === true)) {
    await once(page.settled, 'response', { signal: AbortSignal.timeout(2_000) });
  }
}

const RESUMED_ACTIONS = [
  { name: 'click', html: PAGE_HTML, capabilityId: 'page.click', input: CLICK_INPUT, reason: 'stop' },
  { name: 'fill', html: FORM_HTML, capabilityId: 'page.fill', input: {
    handle: 'email', text: 'visitor@example.test', __visitorPage: { revision: 'reviewed', approved: true, pages: [] },
  }, reason: 'stop' },
  { name: 'navigate', html: PAGE_HTML, capabilityId: 'page.navigate', input: NAVIGATE_INPUT, reason: 'navigation' },
  { name: 'submit', html: FORM_HTML, capabilityId: 'page.click', input: {
    handle: 'send', __visitorPage: { revision: 'reviewed', approved: true, pages: [] },
  }, reason: 'navigation' },
];

for (const action of RESUMED_ACTIONS) {
  test(`approval resume executes ${action.name} once despite duplicate browser deliveries`, { timeout: 3_000 }, async t => {
    const page = visitorPage({ html: action.html });
    t.after(page.restore);
    let submissions = 0;
    let inputs = 0;
    page.document.querySelector('form')?.addEventListener('submit', event => { event.preventDefault(); submissions++; });
    page.document.querySelector('input')?.addEventListener('input', () => { inputs++; });
    const chat = approvalPageChat(action);
    let show!: () => void;
    const visible = new Promise<void>(resolve => { show = resolve; });
    const transport = createSiteAssistantTransport({}, { frontend: page.control, fetch: chat.send,
      onToolConfirmation: ({ directive }) => { if (directive) show(); },
    });
    const { handlers, errors, finished } = quietHandlers();
    const { runId } = await transport.startRun(visitorTurn(`Please ${action.name}`), handlers);
    t.after(() => transport.stopRun(runId));
    await visible;
    assert.deepEqual(page.begins, [], 'no browser effect is claimed while approval is parked');
    assert.equal(await transport.answerApproval({ challengeId: APPROVAL_ID, allow: true }), true);
    await successfulPageResponse({ page });
    assert.equal(submissions, 0, 'submission waits for the terminal transcript');
    chat.finish();
    await finished;
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(errors, []);
    assert.equal(chat.posts.length, 2, 'one start and one resume, without restarting the turn');
    assert.equal(chat.posts[1]?.body.parentRunId, chat.posts[0]?.body.runId);
    assert.deepEqual(chat.posts[1]?.body.resume, [{ interruptId: APPROVAL_ID, status: 'resolved', payload: 'allow' }]);
    assert.deepEqual(page.begins.map(begin => begin.body), [{ sessionId: 's1', runId: 'held-logical-run', invocationId: 'approved-effect' }]);
    assert.equal(chat.posts[1]?.headers.get('x-frontend-bind-token'), 'live-token');
    assert.equal(page.responses.filter(response => response.ok === true).length, 1);
    if (action.name === 'click') assert.equal(page.clicks(), 1);
    if (action.name === 'fill') assert.equal(page.document.querySelector('input')?.value, 'visitor@example.test');
    assert.equal(inputs, action.name === 'fill' ? 1 : 0);
    assert.deepEqual(page.assigned, action.name === 'navigate' ? ['/about'] : []);
    assert.equal(submissions, action.name === 'submit' ? 1 : 0);
    assert.ok(!JSON.stringify(page.persisted).includes(APPROVAL_ID), 'approval credentials stay out of the persisted transcript');
  });
}

test('approval resume cannot navigate a document replaced while the visitor decides', { timeout: 3_000 }, async t => {
  const page = visitorPage();
  t.after(page.restore);
  const chat = approvalPageChat({ capabilityId: 'page.navigate', input: NAVIGATE_INPUT, reason: 'navigation' });
  let show!: () => void;
  const visible = new Promise<void>(resolve => { show = resolve; });
  const transport = createSiteAssistantTransport({}, { frontend: page.control, fetch: chat.send,
    onToolConfirmation: ({ directive }) => { if (directive) show(); },
  });
  const { handlers, errors, finished } = quietHandlers();
  const { runId } = await transport.startRun(visitorTurn('Open about'), handlers);
  t.after(() => transport.stopRun(runId));
  await visible;
  const root = page.document.querySelector('[data-visitor-page-root]')!;
  root.replaceWith(root.cloneNode(true));
  const responded = once(page.settled, 'response', { signal: AbortSignal.timeout(2_000) });
  assert.equal(await transport.answerApproval({ challengeId: APPROVAL_ID, allow: true }), true);
  await responded;
  await new Promise<void>(resolve => setImmediate(resolve));
  chat.finish();
  await finished;
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(errors, []);
  assert.ok(page.responses.some(response => /page changed/i.test(String(response.message))));
  assert.equal(page.responses.some(response => response.ok === true), false);
  assert.deepEqual(page.assigned, []);
  assert.deepEqual(page.persisted, []);
});

test('an approved submission cannot outlive its publication after acknowledgement', { timeout: 3_000 }, async t => {
  const page = visitorPage({ html: FORM_HTML });
  t.after(page.restore);
  let submissions = 0;
  page.document.querySelector('form')!.addEventListener('submit', event => { event.preventDefault(); submissions++; });
  await page.control.headers();
  const responded = once(page.settled, 'response', { signal: AbortSignal.timeout(2_000) });
  page.control.acceptBrowserInvocation({ runId: 'logical-form-run', action: {
    invocationId: 'accepted-submit', capabilityId: 'page.click',
    input: { handle: 'send', __visitorPage: { revision: 'reviewed', approved: true, pages: [] } },
  } });
  await responded;
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(page.responses[0]?.output, { accepted: true, terminalSubmission: true });
  // The old driver still has the same form node. Revoking the host publication must revoke it too.
  page.document.getElementById('tovu-visitor-publication')!.textContent = JSON.stringify({ revision: 'new-review', elements: [] });
  page.control.finish({ navigation: true, messages: [] });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(submissions, 0);
  assert.deepEqual(page.persisted, [undefined]);
});

/** The HTTP edge deliberately returns a successful claim even after Stop, without a cancel frame. */
test('Stop during a resumed begin prevents a late claim from clicking and the next turn can attach', { timeout: 5_000 }, async t => {
  let release!: (begun: boolean) => void;
  let claiming!: () => void;
  const claimed = new Promise<boolean>(resolve => { release = resolve; });
  t.after(() => release(true));
  const claimStarted = new Promise<void>(resolve => { claiming = resolve; });
  let holdClaim = true;
  const page = visitorPage({ begin: () => {
    claiming();
    return holdClaim ? claimed : Promise.resolve(true);
  } });
  t.after(page.restore);
  const chat = approvalPageChat({ capabilityId: 'page.click', input: CLICK_INPUT, reason: 'stop' });
  let sendChat = chat.send;
  let show!: () => void;
  const visible = new Promise<void>(resolve => { show = resolve; });
  const transport = createSiteAssistantTransport({}, { frontend: page.control, fetch: (...args) => sendChat(...args),
    onToolConfirmation: ({ directive }) => { if (directive) show(); },
  });
  const first = quietHandlers();
  const { runId } = await transport.startRun(visitorTurn('Open the menu'), first.handlers);
  t.after(() => transport.stopRun(runId));
  await visible;
  assert.equal(await transport.answerApproval({ challengeId: APPROVAL_ID, allow: true }), true);
  await claimStarted;
  await transport.stopRun(runId);
  await first.finished;
  release(true);
  chat.finish();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(page.clicks(), 0, 'a successful begin arriving after Stop cannot authorize the old click');
  assert.equal(page.responses.some(response => response.ok === true), false);
  assert.deepEqual(page.control.currentHeaders(), {}, 'Stop retires the old page binding immediately');
  assert.deepEqual(first.errors, []);
  holdClaim = false;
  const next = quietHandlers();
  sendChat = chatAnswering({ middle:
    pageActionFrames({ toolCallId: 'next-click', action: { runId: 'next-logical-run', invocationId: 'next-click', capabilityId: 'page.click', input: CLICK_INPUT } }) });
  const responded = once(page.settled, 'response', { signal: AbortSignal.timeout(2_000) });
  await transport.startRun(visitorTurn('Try the menu again'), next.handlers);
  await next.finished;
  await responded;
  assert.equal(page.clicks(), 1, 'a fresh turn can execute through a fresh attachment');
  assert.deepEqual(next.errors, []);
});

test('a stopped attachment finishing late cannot replace the next turn binding', { timeout: 3_000 }, async t => {
  let release!: (response: Response) => void;
  const delayed = new Promise<Response>(resolve => { release = resolve; });
  let requests = 0;
  const page = visitorPage({ credentials: () => ++requests === 1 ? delayed : Promise.resolve(Response.json({ tabCredential: 'next-tab' })) });
  t.after(page.restore);
  const oldHeaders = page.control.headers();
  page.control.cancelTurn();
  const nextHeaders = await page.control.headers();
  assert.equal(nextHeaders['x-frontend-tab'], 'next-tab');
  release(Response.json({ tabCredential: 'old-tab' }));
  assert.deepEqual(await oldHeaders, {}, 'the retired headers request never becomes a live turn');
  assert.equal(page.control.currentHeaders()['x-frontend-tab'], 'next-tab');
  const responded = once(page.settled, 'response', { signal: AbortSignal.timeout(2_000) });
  page.control.acceptBrowserInvocation({ runId: 'new-run', action: { invocationId: 'new-click', capabilityId: 'page.click', input: CLICK_INPUT } });
  await responded;
  assert.equal(page.clicks(), 1);
  assert.equal(page.begins[0]!.headers.get('x-frontend-tab'), 'next-tab');
});

test('Stop after resumed submission acknowledgement clears the deferred native submission', { timeout: 3_000 }, async t => {
  const page = visitorPage({ html: FORM_HTML });
  t.after(page.restore);
  let submissions = 0;
  page.document.querySelector('form')!.addEventListener('submit', event => { event.preventDefault(); submissions++; });
  const chat = approvalPageChat({ capabilityId: 'page.click', input: {
    handle: 'send', __visitorPage: { revision: 'reviewed', approved: true, pages: [] },
  }, reason: 'navigation' });
  let show!: () => void;
  const visible = new Promise<void>(resolve => { show = resolve; });
  const transport = createSiteAssistantTransport({}, { frontend: page.control, fetch: chat.send,
    onToolConfirmation: ({ directive }) => { if (directive) show(); },
  });
  const turn = quietHandlers();
  const { runId } = await transport.startRun(visitorTurn('Send the form'), turn.handlers);
  t.after(() => transport.stopRun(runId));
  await visible;
  assert.equal(await transport.answerApproval({ challengeId: APPROVAL_ID, allow: true }), true);
  await successfulPageResponse({ page });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(submissions, 0, 'native submission is still deferred after acknowledgement');
  await transport.stopRun(runId);
  await turn.finished;
  // Even a host terminal already queued separately from the transport cannot revive the action.
  page.control.finish({ navigation: true, messages: [] });
  chat.finish();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(submissions, 0);
  assert.deepEqual(page.persisted, [undefined], 'only preparation ran; no successful transcript was persisted');
  assert.deepEqual(turn.errors, []);
});

test('Stop cancels a parked approval with its original tab identity after retiring page effects', { timeout: 3_000 }, async t => {
  let issued = 0;
  const page = visitorPage({ credentials: async () => Response.json({ tabCredential: `tab-${++issued}` }) });
  t.after(page.restore);
  const chat = approvalPageChat({ capabilityId: 'page.click', input: CLICK_INPUT, reason: 'stop' });
  let show!: () => void;
  const visible = new Promise<void>(resolve => { show = resolve; });
  const transport = createSiteAssistantTransport({}, { frontend: page.control, fetch: chat.send,
    onToolConfirmation: ({ directive }) => { if (directive) show(); },
  });
  const turn = quietHandlers();
  const { runId } = await transport.startRun(visitorTurn('Open the menu'), turn.handlers);
  t.after(() => transport.stopRun(runId));
  await visible;
  await transport.stopRun(runId);
  await turn.finished;
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(chat.posts.length, 2, 'one start and one cancelled resume');
  assert.deepEqual(chat.posts[1]!.body.resume, [{ interruptId: APPROVAL_ID, status: 'cancelled' }]);
  assert.equal(chat.posts[1]!.headers.get('x-frontend-tab'), 'tab-1');
  assert.equal(chat.posts[1]!.headers.get('x-frontend-tab'), chat.posts[0]!.headers.get('x-frontend-tab'));
  assert.equal(issued, 1, 'cancelling the old approval does not mint a replacement tab');
  assert.deepEqual(page.control.currentHeaders(), {});
  assert.equal(page.clicks(), 0);
  assert.deepEqual(turn.errors, []);
});

for (const html of [
  '<main data-visitor-page-root></main>',
  '<script id="tovu-visitor-publication" type="application/json">{"revision":"reviewed","elements":[]}</script>',
]) {
  test(`a page without both publication surfaces carries no frontend authority: ${html}`, async t => {
    const dom = new JSDOM(html, { url: 'https://example.test/' });
    const requests: unknown[] = [], effects: unknown[] = [];
    const control = createVisitorPageControl({ document: dom.window.document, beforeNavigate: value => { effects.push(value); } }, {
      fetch: async (...args) => { requests.push(args); return Response.json({ tabCredential: 'unused' }); },
      assign: value => { effects.push(value); },
    });
    t.after(() => { control.close(); dom.window.close(); });
    await control.ready;
    assert.deepEqual(await control.headers(), {});
    assert.deepEqual(control.currentHeaders(), {});
    control.acceptBrowserInvocation({ runId: 'unbound', action: { invocationId: 'unbound', capabilityId: 'page.navigate', input: NAVIGATE_INPUT } });
    control.finish({ navigation: true, messages: [{ id: 'a', role: 'assistant', content: 'No page action.' }] });
    assert.deepEqual(requests, []);
    assert.deepEqual(effects, []);
  });
}

for (const [status, body] of [[503, { tabCredential: 'must-not-be-trusted' }], [200, {}], [200, { tabCredential: 7 }], [200, { tabCredential: null }]] as const) {
  test(`credential refusal or malformed credentials grant no binding: ${status} ${JSON.stringify(body)}`, { timeout: 3_000 }, async t => {
    const dom = new JSDOM(PAGE_HTML, { url: 'https://example.test/' });
    const requests: { url: string; init: RequestInit | undefined }[] = [];
    const control = createVisitorPageControl({ document: dom.window.document, beforeNavigate() {} }, {
      fetch: async (url, init) => {
        requests.push({ url: String(url), init });
        if (url !== '/api/site-assistant/frontend-sessions/credentials') throw new Error(`unexpected credential request: ${String(url)}`);
        return Response.json(body, { status });
      },
      assign: () => assert.fail('refused credentials cannot navigate'),
    });
    t.after(() => { control.close(); dom.window.close(); });
    assert.deepEqual(await control.headers(), {});
    assert.deepEqual(control.currentHeaders(), {});
    assert.equal(requests.length, 1, 'no frontend stream is opened');
    assert.equal(requests[0]!.url, '/api/site-assistant/frontend-sessions/credentials');
    const { signal, ...options } = requests[0]!.init!;
    assert.deepEqual(options, { method: 'POST', mode: 'same-origin', redirect: 'error', credentials: 'same-origin' });
    assert.equal(signal?.aborted, false);
  });
}

test('invalid publication JSON fails before credentials and a corrected document can request credentials on the next attempt', async t => {
  const dom = new JSDOM(PAGE_HTML, { url: 'https://example.test/' });
  const document = dom.window.document;
  const config = document.getElementById('tovu-visitor-publication')!;
  const original = config.textContent;
  config.textContent = '{';
  const requests: string[] = [];
  const control = createVisitorPageControl({ document, beforeNavigate() {} }, {
    fetch: async url => { requests.push(String(url)); return Response.json({ error: 'not available' }, { status: 503 }); },
  });
  t.after(() => { control.close(); dom.window.close(); });
  await assert.rejects(control.headers(), { name: 'SyntaxError', message: /JSON/ });
  assert.deepEqual(requests, []);
  assert.deepEqual(control.currentHeaders(), {});
  config.textContent = original;
  assert.deepEqual(await control.headers(), {});
  assert.deepEqual(requests, ['/api/site-assistant/frontend-sessions/credentials']);
});

test('closing during credential acquisition drops the late credential without opening a stream', async t => {
  const dom = new JSDOM(PAGE_HTML, { url: 'https://example.test/' });
  let release!: (response: Response) => void;
  const response = new Promise<Response>(resolve => { release = resolve; });
  const requests: { url: string; signal: AbortSignal | null | undefined }[] = [];
  const control = createVisitorPageControl({ document: dom.window.document, beforeNavigate() {} }, {
    fetch: (url, init) => { requests.push({ url: String(url), signal: init?.signal }); return response; },
  });
  t.after(() => { control.close(); dom.window.close(); });
  const headers = control.headers();
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.signal?.aborted, false);
  control.close();
  release(Response.json({ tabCredential: 'too-late' }));
  assert.deepEqual(await headers, {});
  assert.deepEqual(control.currentHeaders(), {});
  assert.deepEqual(requests.map(request => request.url), ['/api/site-assistant/frontend-sessions/credentials']);
  assert.equal(requests[0]!.signal?.aborted, true);
});

for (const [name, input, message] of [
  ['missing plan', { handle: 'menu' }, 'Page action unavailable'],
  ['stale revision', { ...CLICK_INPUT, __visitorPage: { ...CLICK_INPUT.__visitorPage, revision: 'old' } }, 'Page action unavailable'],
  ['unapproved plan', { ...CLICK_INPUT, __visitorPage: { ...CLICK_INPUT.__visitorPage, approved: false } }, 'Page action unavailable'],
  ['reserved path', { ...NAVIGATE_INPUT, __visitorPage: { ...NAVIGATE_INPUT.__visitorPage, path: '/admin' } }, 'Unpublished navigation path'],
  ['query path', { ...NAVIGATE_INPUT, __visitorPage: { ...NAVIGATE_INPUT.__visitorPage, path: '/about?draft=1' } }, 'Unpublished navigation path'],
  ['missing navigation path', { page: 'about', __visitorPage: { revision: 'reviewed', approved: true, pages: [{ id: 'about', label: 'About' }] } }, 'Navigation target changed'],
] as const) {
  test(`a ${name} cannot authorize a page effect`, { timeout: 3_000 }, async t => {
    const page = visitorPage();
    t.after(page.restore);
    await page.control.headers();
    const responded = once(page.settled, 'response', { signal: AbortSignal.timeout(2_000) });
    page.control.acceptBrowserInvocation({ runId: 'review-run', action: {
      invocationId: 'invalid-plan', capabilityId: name.includes('path') ? 'page.navigate' : 'page.click', input,
    } });
    await responded;
    assert.equal(page.responses[0]?.ok, false);
    assert.equal(page.responses[0]?.message, message);
    assert.equal(page.clicks(), 0);
    page.control.finish({ navigation: true, messages: [] });
    assert.deepEqual(page.assigned, []);
    assert.deepEqual(page.persisted, []);
  });
}

test('a later page plan cannot reuse navigation pages from the preceding action', { timeout: 3_000 }, async t => {
  const page = visitorPage();
  t.after(page.restore);
  await page.control.headers();
  const firstResponse = once(page.settled, 'response', { signal: AbortSignal.timeout(2_000) });
  page.control.acceptBrowserInvocation({ runId: 'review-run', action: {
    invocationId: 'first-plan', capabilityId: 'page.navigate', input: NAVIGATE_INPUT,
  } });
  await firstResponse;
  assert.equal(page.responses[0]?.ok, true);
  assert.deepEqual(page.responses[0]?.output, { path: '/about' });
  const nextResponse = once(page.settled, 'response', { signal: AbortSignal.timeout(2_000) });
  page.control.acceptBrowserInvocation({ runId: 'review-run', action: {
    invocationId: 'replacement-plan', capabilityId: 'page.navigate',
    input: { ...NAVIGATE_INPUT, __visitorPage: { ...NAVIGATE_INPUT.__visitorPage, path: '/contact', pages: [{ id: 'contact', label: 'Contact' }] } },
  } });
  await nextResponse;
  assert.equal(page.responses[1]?.ok, false);
  assert.deepEqual(page.log, ['begin:first-plan', 'prepare', 'response:first-plan', 'begin:replacement-plan', 'response:replacement-plan']);
  page.control.finish({ navigation: true, messages: [] });
  assert.deepEqual(page.assigned, ['/about'], 'only the first acknowledged navigation retains authority');
});

for (const [name, response] of [
  ['HTTP refusal', () => Response.json({ begun: true }, { status: 403 })],
  ['invalid JSON', () => new Response('{')],
  ['null body', () => Response.json(null)],
  ['missing begun', () => Response.json({})],
  ['false begun', () => Response.json({ begun: false })],
  ['truthy string', () => Response.json({ begun: 'true' })],
] as const) {
  test(`a begin ${name} cannot click, and a later explicit claim still works`, { timeout: 3_000 }, async t => {
    let claims = 0;
    const page = visitorPage({ beginResponse: async () => ++claims === 1 ? response() : Response.json({ begun: true }) });
    t.after(page.restore);
    await page.control.headers();
    page.control.acceptBrowserInvocation({ runId: 'review-run', action: {
      invocationId: 'refused-claim', capabilityId: 'page.click', input: CLICK_INPUT,
    } });
    // The fake replies immediately; this drains its fetch/JSON continuation before the next claim.
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(claims, 1);
    const responded = once(page.settled, 'response', { signal: AbortSignal.timeout(2_000) });
    page.control.acceptBrowserInvocation({ runId: 'review-run', action: {
      invocationId: 'accepted-claim', capabilityId: 'page.click', input: CLICK_INPUT,
    } });
    await responded;
    assert.deepEqual(page.begins.map(begin => begin.body), [
      { sessionId: 's1', runId: 'review-run', invocationId: 'refused-claim' },
      { sessionId: 's1', runId: 'review-run', invocationId: 'accepted-claim' },
    ]);
    assert.deepEqual(page.responses.filter(result => result.ok === true).map(result => result.invocationId), ['accepted-claim']);
    assert.equal(page.clicks(), 1);
  });
}

test('the first attachment expires at ten seconds and the half-open stream is cancelled', { timeout: 3_000 }, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const dom = new JSDOM(PAGE_HTML, { url: 'https://example.test/' });
  const restoreGlobals = installPageGlobals({ dom });
  let opened!: () => void;
  const streamOpened = new Promise<void>(resolve => { opened = resolve; });
  let cancelled!: () => void;
  const streamCancelled = new Promise<void>(resolve => { cancelled = resolve; });
  const requests: string[] = [];
  const control = createVisitorPageControl({ document: dom.window.document, beforeNavigate() {} }, {
    fetch: async url => {
      requests.push(String(url));
      if (String(url).endsWith('/credentials')) return Response.json({ tabCredential: 'tab' });
      assert.match(String(url), /\/stream\?/);
      return new Response(new ReadableStream<Uint8Array>({ start() { opened(); }, cancel() { cancelled(); } }));
    },
  });
  t.after(() => { control.close(); dom.window.close(); restoreGlobals(); });
  let settled = false;
  const headers = control.headers();
  void headers.then(() => { settled = true; }, () => { settled = true; });
  const rejected = assert.rejects(headers, { name: 'Error', message: 'Page attachment expired' });
  await streamOpened;
  t.mock.timers.tick(9_999);
  await Promise.resolve();
  assert.equal(settled, false);
  t.mock.timers.tick(1);
  await rejected;
  await streamCancelled;
  assert.deepEqual(control.currentHeaders(), {});
  assert.equal(requests.length, 2);
});

test('a rejected frontend stream clears its attachment and permits a fresh credential attempt', { timeout: 3_000 }, async t => {
  const dom = new JSDOM(PAGE_HTML, { url: 'https://example.test/' });
  const restoreGlobals = installPageGlobals({ dom });
  const requests: string[] = [];
  let credentialRequests = 0;
  const failure = new Error('frontend attachment unavailable');
  const control = createVisitorPageControl({ document: dom.window.document, beforeNavigate() {} }, {
    fetch: async url => {
      requests.push(String(url));
      if (String(url).endsWith('/credentials')) {
        credentialRequests++;
        return credentialRequests === 1 ? Response.json({ tabCredential: 'first-tab' }) : Response.json({}, { status: 403 });
      }
      assert.match(String(url), /\/stream\?/);
      throw failure;
    },
  });
  t.after(() => { control.close(); dom.window.close(); restoreGlobals(); });
  await assert.rejects(control.headers(), error => error === failure);
  assert.deepEqual(control.currentHeaders(), {});
  assert.deepEqual(await control.headers(), {});
  assert.equal(credentialRequests, 2);
  assert.equal(requests.length, 3);
});

test('the default browser ports assign the accepted path after persisting the terminal transcript', { timeout: 3_000 }, async t => {
  const dom = new JSDOM(PAGE_HTML, { url: 'https://example.test/' });
  const restoreGlobals = installPageGlobals({ dom });
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const effects: unknown[] = [];
  const browserWindow = new Proxy(dom.window, { get(target, key) {
    if (key === 'location') return { assign: (path: string) => effects.push(path) };
    const value: unknown = Reflect.get(target, key, target);
    return typeof value === 'function' ? value.bind(target) : value;
  } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: browserWindow });
  const responded = new EventTarget();
  t.mock.method(globalThis, 'fetch', async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (url === '/api/site-assistant/frontend-sessions/credentials') return Response.json({ tabCredential: 'native-tab' });
    if (String(url).includes('/stream?')) return new Response(new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(new TextEncoder().encode(sseFrame({ type: 'attached', sessionId: 'native-session', bindToken: 'native-token' })));
    } }));
    if (String(url).endsWith('/begin')) return Response.json({ begun: true });
    assert.equal(String(url), '/api/site-assistant/frontend-sessions/native-session/responses');
    assert.equal(JSON.parse(String(init?.body)).invocationId, 'native-navigation');
    responded.dispatchEvent(new Event('response'));
    return Response.json({ settled: true });
  });
  const control = createVisitorPageControl({ document: dom.window.document, beforeNavigate: value => { effects.push(value); } });
  t.after(() => {
    control.close(); dom.window.close(); restoreGlobals();
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else delete (globalThis as { window?: unknown }).window;
  });
  await control.ready;
  assert.deepEqual(await control.headers(), { 'x-frontend-tab': 'native-tab', 'x-visitor-publication': 'reviewed', 'x-frontend-bind-token': 'native-token' });
  const acknowledgement = once(responded, 'response', { signal: AbortSignal.timeout(2_000) });
  control.acceptBrowserInvocation({ runId: 'native-run', action: { invocationId: 'native-navigation', capabilityId: 'page.navigate', input: NAVIGATE_INPUT } });
  await acknowledgement;
  // The response hook runs after the HTTP promise resolves, ahead of the next event-loop turn.
  await new Promise(resolve => setImmediate(resolve));
  const messages: ChatMessage[] = [{ id: 'terminal', role: 'assistant', content: 'Opening About.' }];
  control.finish({ navigation: true, messages });
  assert.deepEqual(effects, [{}, { messages }, '/about']);
});

test('a failed deferred form submission is reported once and cannot replay at the next terminal', { timeout: 3_000 }, async t => {
  const page = visitorPage({ html: FORM_HTML });
  t.after(page.restore);
  const form = page.document.querySelector('form')!;
  const failure = new Error('native submit fault');
  const submit = t.mock.method(form, 'requestSubmit', () => { throw failure; });
  let logged!: () => void;
  const reported = new Promise<void>(resolve => { logged = resolve; });
  const log = t.mock.method(console, 'error', (..._args: unknown[]) => { logged(); });
  await page.control.headers();
  const acknowledged = once(page.settled, 'response', { signal: AbortSignal.timeout(2_000) });
  page.control.acceptBrowserInvocation({ runId: 'form-run', action: {
    invocationId: 'failing-submit', capabilityId: 'page.click',
    input: { handle: 'send', __visitorPage: { revision: 'reviewed', approved: true, pages: [] } },
  } });
  await acknowledged;
  assert.equal(page.responses[0]?.ok, true);
  assert.deepEqual(page.responses[0]?.output, { accepted: true, terminalSubmission: true });
  assert.equal(submit.mock.calls.length, 0);
  page.control.finish({ navigation: true, messages: [] });
  await reported;
  assert.equal(submit.mock.calls.length, 1);
  assert.equal(log.mock.calls.length, 1);
  assert.equal(log.mock.calls[0]!.arguments[0], '[site-chat] Could not submit the page form');
  assert.match(String(log.mock.calls[0]!.arguments[1]), /native submit fault/);
  page.control.finish({ navigation: true, messages: [] });
  assert.equal(submit.mock.calls.length, 1);
  assert.deepEqual(page.assigned, []);
});

test('closing before attachment prevents credential acquisition even through ready and headers', async t => {
  const dom = new JSDOM(PAGE_HTML, { url: 'https://example.test/' });
  const requests: unknown[] = [];
  const control = createVisitorPageControl({ document: dom.window.document, beforeNavigate() {} }, {
    fetch: async (...args) => { requests.push(args); return Response.json({ tabCredential: 'unused' }); },
  });
  t.after(() => { control.close(); dom.window.close(); });
  control.close();
  await control.ready;
  assert.deepEqual(await control.headers(), {});
  assert.deepEqual(control.currentHeaders(), {});
  assert.deepEqual(requests, []);
});

test('a pre-aborted header request preserves the abort reason and never acquires credentials', async t => {
  let credentials = 0;
  const page = visitorPage({ credentials: async () => { credentials++; return Response.json({ tabCredential: 'unused' }); } });
  t.after(page.restore);
  const controller = new AbortController();
  const reason = new Error('visitor stopped before attaching');
  controller.abort(reason);
  await assert.rejects(page.control.headers({ signal: controller.signal }), error => error === reason);
  assert.equal(credentials, 0);
  assert.deepEqual(page.control.currentHeaders(), {});
});

test('a retired credential failure cannot invalidate a newer live binding', { timeout: 3_000 }, async t => {
  let rejectFirst!: (error: Error) => void;
  const firstCredential = new Promise<Response>((_resolve, reject) => { rejectFirst = reject; });
  let credentials = 0;
  const page = visitorPage({ credentials: () => ++credentials === 1 ? firstCredential : Promise.resolve(Response.json({ tabCredential: 'next-tab' })) });
  t.after(page.restore);
  const first = page.control.headers();
  page.control.cancelTurn();
  const expected = { 'x-frontend-tab': 'next-tab', 'x-visitor-publication': 'reviewed', 'x-frontend-bind-token': 'live-token' };
  assert.deepEqual(await page.control.headers(), expected);
  const failure = new Error('retired credential request failed');
  const rejected = assert.rejects(first, error => error === failure);
  rejectFirst(failure);
  await rejected;
  assert.deepEqual(page.control.currentHeaders(), expected);
  const responded = once(page.settled, 'response', { signal: AbortSignal.timeout(2_000) });
  page.control.acceptBrowserInvocation({ runId: 'next-run', action: { invocationId: 'next-click', capabilityId: 'page.click', input: CLICK_INPUT } });
  await responded;
  assert.equal(page.clicks(), 1);
  assert.equal(credentials, 2);
  assert.equal(page.begins[0]?.headers.get('x-frontend-tab'), 'next-tab');
});
