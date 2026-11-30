import '../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js';
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import express from 'express';
import { JSDOM } from 'jsdom';
import { createToolNameMap } from '@jini-ai/core';
import { set as setLegacySetting } from '@jini-ai/core/settings';
import { writeVisitorTools } from '@jini-ai/cms/settings/site/visitor-tools-write';
import type { ChatMessage } from '@jini-ai/chat/core';
import { buildPostRecord } from '../../features/post/__tests__/post-record.fixture.js';
import type { ChatPaneAgentToolAction, RunHandlers } from '@jini-ai/chat/react';
import { setPublicAssistantSettings, setSiteAssistantCredential } from '../../assistant/index.js';
import { publishVisitorPage } from '#src/features/theme/visitor-publication';
import { VISITOR_TOOLS_HOST, SETTINGS_WRITE_POLICIES } from '#src/features/settings/settings-write-policies';
import { createRouteDeps } from '../runtime/composition/app.js';
import { createSiteAssistantModule } from '../runtime/composition/modules/site-assistant.js';
import { createVisitorPageControl } from '../../../../site-chat/src/visitor-page-control.js';
import { createSiteAssistantTransport } from '../../../../site-chat/src/site-assistant-transport.js';
import { startTestServer } from './helpers/http-test-server.js';
import { startStubProviderServer } from './helpers/stub-provider-server.js';
import { createRouteIncidentReporter } from './helpers/route-incident-reporter.js';
import { holdVisitorTerminal } from './helpers/visitor-terminal-gate.js';

/** Real visitor routes, admission, confirmations, registry, AG-UI client, bridge and DOM driver.
 * Only the provider HTTP reply and browser cookie/origin handling are supplied by the fixture. */
function deferred<T>(_required: Record<string, never> = {}, _optional = {}) {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
const providerReply = ({ parts }: { parts: unknown[] }, _optional = {}) => ({ status: 200,
  body: `data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts }, index: 0, finishReason: 'STOP' }] })}\n\n` });

type BrowserAction = { name: string; toolId: string; input: Record<string, unknown>; html: string; terminalText: string };
const MENU_HTML = '<button type="button" data-toolname="menu" data-tooldescription="Open menu" data-tool-action="menu">Menu</button>';
const FORM_HTML = '<form action="/contact"><input type="email" name="email" data-toolname="email" data-tooldescription="Email address" data-tool-action="fill"><button type="submit" data-toolname="send" data-tooldescription="Send form" data-tool-action="submit">Send</button></form>';
const CLICK: BrowserAction = { name: 'click', toolId: 'page.click', input: { handle: 'visitor-menu' }, html: MENU_HTML, terminalText: 'The menu is open.' };
const FILL: BrowserAction = { name: 'fill', toolId: 'page.fill', input: { handle: 'visitor-email', text: 'visitor@example.test' }, html: FORM_HTML, terminalText: 'The field is filled.' };
const NAVIGATE: BrowserAction = { name: 'navigate', toolId: 'page.navigate', input: { slug: 'about' }, html: MENU_HTML, terminalText: 'Opening the page.' };
const SUBMIT: BrowserAction = { name: 'submit', toolId: 'page.click', input: { handle: 'visitor-send' }, html: FORM_HTML, terminalText: 'Form submission accepted.' };

async function seedPublicPages({ deps }: { deps: ReturnType<typeof createRouteDeps> }, _optional = {}) {
  for (const slug of ['contact', 'about']) {
    // The memory root already seeds /about; duplicate slugs make navigation select that older row.
    const existing = await deps.postRepo.findBySlug({ workspaceId: deps.workspaceId, slug });
    if (existing) await deps.postRepo.hardDelete({ workspaceId: deps.workspaceId, id: existing.id });
    await deps.postRepo.save(buildPostRecord({
      id: `joined-${slug}`, workspaceId: deps.workspaceId, slug, title: slug, kind: 'page',
    }));
  }
}

async function boot({ t }: { t: TestContext }, { action = CLICK, toolRequests = [1] }: { action?: BrowserAction; toolRequests?: number[] } = {}) {
  const deps = createRouteDeps();
  await deps.siteTitleReady;
  await seedPublicPages({ deps });
  const authorize = async () => ({ allowed: true, reason: 'test' });
  await setPublicAssistantSettings({ settingsRepo: deps.settingsRepo, getEffective: deps.getEffective, set: setLegacySetting,
    clock: deps.clock, ids: deps.idGen, authorize, principals: deps.principalRepo },
  { workspaceId: deps.workspaceId, patch: { publicEnabled: true }, callerPrincipalId: 'test-caller' });
  await writeVisitorTools({ visitorTools: VISITOR_TOOLS_HOST, writePolicies: SETTINGS_WRITE_POLICIES,
    deps: { repo: deps.settingsRepo, clock: deps.clock, ids: deps.idGen, authorize, principals: deps.principalRepo },
    workspaceId: deps.workspaceId, callerPrincipalId: 'test-caller', value: { version: 1, tools: { [action.toolId]: { mode: 'ask' } } } });
  const requests: Record<string, unknown>[] = [];
  const wireName = createToolNameMap({ toolIds: [action.toolId] }).wireNameFor({ toolId: action.toolId })!;
  const providerUrl = await startStubProviderServer(t, (count, body) => {
    requests.push(body);
    return providerReply({ parts: toolRequests.includes(count)
      ? [{ functionCall: { name: wireName, args: action.input, id: 'model-action' } }]
      : [{ text: action.terminalText }] });
  });
  await setSiteAssistantCredential({ repo: deps.siteAssistantCredentialRepo, sealer: deps.siteAssistantSecretSealer,
    keyring: deps.siteAssistantSecretKeyring, clock: deps.clock },
  { workspaceId: deps.workspaceId, apiKey: 'browser-resume-test-key', model: 'test-model', baseUrl: providerUrl });
  let baseUrl = '';
  deps.originRegistry.canonicalOrigin = async () => {
    const origin = new URL(baseUrl);
    return { scheme: 'http', host: origin.hostname, port: Number(origin.port), source: 'dev-capability', verifiedAt: deps.clock.nowIso() };
  };
  const logs: { code: string; diagnostic: unknown }[] = [];
  const aborted = deferred<void>();
  const module = createSiteAssistantModule({ deps: { ...deps, siteAssistantErrorLog: entry => {
    logs.push(entry);
    if (entry.code === 'provider_error') aborted.resolve();
  } }, reporter: createRouteIncidentReporter().reporter }, { env: { TOVU_VISITOR_TOOLS_POLICY: 'on' } });
  t.after(() => module.shutdown());
  const app = express(); app.use(express.json()); module.registerRoutes?.({ app });
  baseUrl = await startTestServer(app, t);
  return { baseUrl, deps, requests, logs, action, aborted: aborted.promise };
}

/** DOM event constructors must share a realm with the DOM driver and frontend stream bridge. */
function installDom({ dom }: { dom: JSDOM }, _optional = {}) {
  const names = ['Element', 'Text', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLTextAreaElement',
    'HTMLSelectElement', 'HTMLDetailsElement', 'HTMLAnchorElement', 'HTMLFormElement', 'HTMLLabelElement', 'Event', 'EventTarget', 'MessageEvent'] as const;
  const previous = names.map(name => Object.getOwnPropertyDescriptor(globalThis, name));
  for (const name of names) Object.defineProperty(globalThis, name, { configurable: true, value: dom.window[name] });
  return () => names.forEach((name, index) => {
    const descriptor = previous[index];
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete (globalThis as Record<string, unknown>)[name];
  });
}

type EdgeRequest = { path: string; body: Record<string, unknown>; headers: Headers; answer: unknown; status: number };
type BrowserHttpOptions = {
  beginGate?: Promise<void>; responseGate?: Promise<void>; terminalGate?: Promise<void>;
  loseResponse?: boolean; loseResponseBeforeAcceptance?: boolean; refuseBegin?: boolean;
};

/** Observe actual replies, including bodyless cancellation and plain-text owner refusals. */
async function edgeAnswer({ response, path }: { response: Response; path: string }, _optional = {}): Promise<unknown> {
  if (path.endsWith('/chat') || response.status === 204) return undefined;
  return response.headers.get('content-type')?.includes('application/json')
    ? response.clone().json() : response.clone().text();
}

/** Repeat the bounded duplicate-before-begin order for every invocation, including a fresh turn. */
function duplicateDeliveryOrder(_required = {}, _optional = {}) {
  const duplicates = new Map<unknown, ReturnType<typeof deferred<void>>>();
  const entry = ({ invocationId }: { invocationId: unknown }, _options = {}) => {
    let value = duplicates.get(invocationId);
    if (!value) { value = deferred<void>(); duplicates.set(invocationId, value); }
    return value;
  };
  return {
    wait: (required: { invocationId: unknown }, _options = {}) => entry(required).promise,
    answered: (required: { invocationId: unknown }, _options = {}) => entry(required).resolve(),
  };
}

/** Delay reply delivery independently of server settlement, with a deterministic duplicate order. */
function browserObservations({ beginGate, responseGate, loseResponse }: BrowserHttpOptions, _optional = {}) {
  const posts: EdgeRequest[] = [];
  const begun = deferred<void>();
  const beginRead = deferred<void>();
  const responded = deferred<void>();
  const responseReturned = deferred<void>();
  const responseRead = deferred<void>();
  const cancelled = deferred<number>();
  const duplicates = duplicateDeliveryOrder();
  const record = async ({ path, body, headers, response }: Omit<EdgeRequest, 'answer' | 'status'> & { response: Response }, _optional = {}) => {
    const answer = await edgeAnswer({ response, path });
    posts.push({ path, body, headers, answer, status: response.status });
    if (path.endsWith('/responses') && body.message === 'already executed on this surface') duplicates.answered({ invocationId: body.invocationId });
    if (Array.isArray(body.resume) && body.resume.some(entry => entry.status === 'cancelled')) cancelled.resolve(response.status);
    if (path.endsWith('/begin')) {
      const read = response.json.bind(response);
      // Stream failure aborts the claim signal; observe its real read even if fetch aborts the body.
      response.json = async () => { try { return await read(); } finally { beginRead.resolve(); } };
      begun.resolve(); await beginGate;
    }
    if (path.endsWith('/responses') && body.ok === true) {
      // Observe the bridge reading the actual acknowledgement, rather than just fetch resolving.
      const read = response.json.bind(response);
      response.json = async () => { const result = await read(); responseRead.resolve(); return result; };
      responded.resolve();
      await responseGate;
      responseReturned.resolve();
      if (loseResponse) throw new TypeError('The browser lost the response acknowledgement');
    }
  };
  return { record, waitForDuplicate: duplicates.wait, posts,
    begun: begun.promise, beginRead: beginRead.promise, responded: responded.promise, responseReturned: responseReturned.promise,
    responseRead: responseRead.promise, cancelled: cancelled.promise };
}

/** Drop a real HTTP stream; retirement means the bridge observed failure and closed its owner. */
function frontendStreamDrops(_required = {}, _optional = {}) {
  const streams: { drop: () => void; retired: Promise<void> }[] = [];
  return { streams, request({ target, init }: { target: URL; init: RequestInit }, _options = {}): RequestInit {
    if (!target.pathname.endsWith('/stream')) return init;
    if (!init.signal) throw new Error('The frontend stream request needs its bridge cancellation signal');
    const retired = deferred<void>();
    const dropped = new AbortController();
    init.signal.addEventListener('abort', () => retired.resolve(), { once: true });
    streams.push({ drop: () => dropped.abort(), retired: retired.promise });
    return { ...init, signal: AbortSignal.any([init.signal, dropped.signal]) };
  } };
}

function loseUnsentResult({ path, body, enabled, lost }: {
  path: string; body: Record<string, unknown>; enabled: boolean | undefined;
  lost: (request: { path: string; body: Record<string, unknown> }) => void;
}, _optional = {}) {
  if (!enabled || !path.endsWith('/responses') || body.ok !== true) return;
  lost({ path, body });
  throw new TypeError('The browser lost the page result before it reached the server');
}

function gateResumedTerminal({ response, path, body, release, held }: {
  response: Response; path: string; body: Record<string, unknown>; release: Promise<void> | undefined; held: () => void;
}, _optional = {}) {
  if (!release || !path.endsWith('/chat') || !Array.isArray(body.resume) || !response.ok || response.status === 204) return response;
  return holdVisitorTerminal({ response, release, held });
}

/** Real HTTP cookie jar. No fixture replaces an admission, confirmation, claim or result verdict. */
function browserHttp({ baseUrl }: { baseUrl: string }, options: BrowserHttpOptions = {}) {
  let cookie = '';
  const observations = browserObservations(options);
  const terminalHeld = deferred<void>();
  const responseLost = deferred<{ path: string; body: Record<string, unknown> }>();
  const streamDrops = frontendStreamDrops();
  const send: typeof fetch = async (url, init = {}) => {
    const target = new URL(String(url), baseUrl);
    const headers = new Headers(init.headers);
    headers.set('origin', baseUrl); headers.set('sec-fetch-site', 'same-origin');
    if (cookie) headers.set('cookie', cookie);
    if (options.refuseBegin && target.pathname.endsWith('/begin')) headers.set('x-frontend-bind-token', 'retired-token');
    const body = typeof init.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {};
    // An in-flight duplicate arrives before begin, so its refusal cannot settle the real effect.
    if (target.pathname.endsWith('/begin')) await observations.waitForDuplicate({ invocationId: body.invocationId });
    loseUnsentResult({ path: target.pathname, body, enabled: options.loseResponseBeforeAcceptance, lost: responseLost.resolve });
    const response = await fetch(target, streamDrops.request({ target, init: { ...init, headers } }));
    const issuedCookie = response.headers.get('set-cookie');
    if (issuedCookie) cookie = issuedCookie.split(';')[0]!;
    if (init.method === 'POST') await observations.record({ path: target.pathname, body, headers, response });
    return gateResumedTerminal({ response, path: target.pathname, body, release: options.terminalGate, held: () => terminalHeld.resolve() });
  };
  return { send, ...observations, streams: streamDrops.streams, terminalHeld: terminalHeld.promise, responseLost: responseLost.promise };
}

/** Observe native effects without replacing the real DOM driver's implementation. */
function pageEffects({ document }: { document: Document }, _optional = {}) {
  const log: string[] = [];
  const assigned: string[] = [];
  const persisted: (ChatMessage[] | undefined)[] = [];
  const effect = deferred<void>();
  let clicks = 0; let inputs = 0; let changes = 0; let submissions = 0;
  document.querySelector('button')?.addEventListener('click', () => { clicks++; });
  document.querySelector('input')?.addEventListener('input', () => { inputs++; });
  document.querySelector('input')?.addEventListener('change', () => { changes++; });
  document.querySelector('form')?.addEventListener('submit', event => {
    event.preventDefault(); submissions++; log.push('submit'); effect.resolve();
  });
  return { log, assigned, persisted, effect: effect.promise,
    clicks: () => clicks, inputs: () => inputs, changes: () => changes, submissions: () => submissions,
    beforeNavigate({ messages }: { messages?: ChatMessage[] }, _optional = {}) {
      log.push(messages ? 'persist' : 'prepare'); persisted.push(messages);
    },
    assign({ path }: { path: string }, _optional = {}) { assigned.push(path); log.push('navigate'); effect.resolve(); },
  };
}

function browserPage({ t, server, http }: { t: TestContext; server: Awaited<ReturnType<typeof boot>>; http: ReturnType<typeof browserHttp> }, _optional = {}) {
  const html = publishVisitorPage({ workspaceId: server.deps.workspaceId, path: '/contact', html: `<html><body><main data-visitor-scope>${server.action.html}</main><div id="tovu-site-assistant-root"></div></body></html>` });
  const dom = new JSDOM(html, { url: `${server.baseUrl}/contact` });
  const restore = installDom({ dom });
  const effects = pageEffects({ document: dom.window.document });
  const control = createVisitorPageControl({ document: dom.window.document, beforeNavigate: effects.beforeNavigate }, { fetch: http.send, assign: effects.assign });
  t.after(() => { control.close(); dom.window.close(); restore(); });
  const deliveries: { runId: string; action: ChatPaneAgentToolAction }[] = [];
  const frontend = { headers: control.headers, currentHeaders: control.currentHeaders, cancelTurn: control.cancelTurn,
    finish(required: Parameters<typeof control.finish>[0], _optional = {}) { effects.log.push('terminal'); control.finish(required); },
    acceptBrowserInvocation(required: { runId: string; action: ChatPaneAgentToolAction }, _optional = {}) {
      deliveries.push(required);
      control.acceptBrowserInvocation(required);
      control.acceptBrowserInvocation(required);
    },
  };
  let approval = deferred<string>();
  let turnNumber = 0;
  const transport = createSiteAssistantTransport({}, { frontend, fetch: http.send, newTurnId: () => `joined-turn-${String(++turnNumber).padStart(4, '0')}`,
    onToolConfirmation: ({ directive }) => { if (directive) approval.resolve(directive.challengeId); },
  });
  return { ...effects, document: dom.window.document, control, transport, deliveries, approval: approval.promise,
    nextApproval(_required = {}, _options = {}) { approval = deferred<string>(); return approval.promise; }, ...observeVisitorRun() };
}

function observeVisitorRun(_required = {}, _optional = {}) {
  const done = deferred<Parameters<RunHandlers['onDone']>[0]>();
  const errors: Error[] = [];
  const handlers: RunHandlers = { onEvent() {}, onError: error => errors.push(error), onDone: events => done.resolve(events) };
  return { done: done.promise, errors, handlers };
}

async function startParked({ t, server, http }: { t: TestContext; server: Awaited<ReturnType<typeof boot>>; http: ReturnType<typeof browserHttp> },
  { page = browserPage({ t, server, http }) }: { page?: ReturnType<typeof browserPage> } = {}) {
  const { runId } = await page.transport.startRun({ history: [{ id: 'user-menu', role: 'user', content: `Please ${server.action.name}` }], signal: new AbortController().signal }, page.handlers);
  t.after(() => page.transport.stopRun(runId));
  const challengeId = await page.approval;
  assert.equal(server.requests.length, 1, 'approval holds the original provider tool call');
  assert.equal(page.clicks(), 0);
  assert.deepEqual(page.deliveries, [], 'the registry has not delivered an unapproved action');
  return { ...page, runId, challengeId };
}

/** Replay the original turn through the actual admission gate, never the approval resume branch. */
async function refuseDuplicateTurn({ http, server }: { http: ReturnType<typeof browserHttp>; server: Awaited<ReturnType<typeof boot>> }, _optional = {}) {
  const first = http.posts.find(post => post.path.endsWith('/chat'))!;
  const response = await http.send(`${server.baseUrl}/api/site-assistant/chat`, {
    method: 'POST', headers: first.headers, body: JSON.stringify(first.body),
  });
  assert.equal(response.status, 409);
  const error = await response.json() as { code: string };
  assert.equal(error.code, 'DUPLICATE_TURN');
}

/** Correlate approval segment, logical run, claim and accepted response across the real stack. */
function assertJoinedSuccess({ page, http, server, providerRequests }: {
  page: Awaited<ReturnType<typeof startParked>>; http: ReturnType<typeof browserHttp>;
  server: Awaited<ReturnType<typeof boot>>; providerRequests: number;
}, _optional = {}) {
  assert.equal(page.deliveries.length, 1);
  const delivery = page.deliveries[0]!;
  const begins = http.posts.filter(post => post.path.endsWith('/begin'));
  assert.deepEqual(begins.map(post => post.answer), [{ begun: true }]);
  assert.equal(begins[0]!.body.runId, delivery.runId);
  assert.equal(begins[0]!.body.sessionId, begins[0]!.path.split('/').at(-2));
  assert.ok(begins[0]!.headers.get('x-visitor-publication'));
  assert.equal(begins[0]!.body.invocationId, delivery.action.invocationId);
  const resumes = http.posts.filter(post => Array.isArray(post.body.resume));
  assert.equal(resumes.length, 1);
  assert.equal(resumes[0]!.body.parentRunId, page.runId);
  assert.notEqual(delivery.runId, page.runId);
  assert.notEqual(delivery.runId, resumes[0]!.body.runId);
  assert.equal(begins[0]!.headers.get('x-frontend-bind-token'), resumes[0]!.headers.get('x-frontend-bind-token'));
  const responses = http.posts.filter(post => post.path.endsWith('/responses') && post.body.ok === true);
  assert.equal(responses.length, 1, 'one success despite duplicate browser delivery');
  assert.equal(responses[0]!.body.invocationId, delivery.action.invocationId);
  assert.deepEqual(responses[0]!.answer, { settled: true });
  const duplicate = http.posts.filter(post => post.path.endsWith('/responses') && post.body.message === 'already executed on this surface');
  assert.equal(duplicate.length, 1);
  assert.deepEqual(duplicate[0]!.answer, { settled: false }, 'an unclaimed duplicate result cannot settle the invocation');
  assert.equal(server.requests.length, providerRequests);
}

/** A new admission, approval and effect on the same document; never replay the disconnected turn. */
async function completeFreshTurn({ t, page, http, server, original, providerRequests, credentialRequests }: {
  t: TestContext; page: ReturnType<typeof browserPage>; http: ReturnType<typeof browserHttp>;
  server: Awaited<ReturnType<typeof boot>>; original: Record<string, string>;
  providerRequests: number; credentialRequests: number;
}, _optional = {}) {
  const next = observeVisitorRun();
  const approval = page.nextApproval();
  const deliveries = page.deliveries.length;
  const { runId } = await page.transport.startRun({ history: [
    { id: 'user-menu', role: 'user', content: `Please ${server.action.name}` },
    { id: 'user-recovery', role: 'user', content: `Please ${server.action.name} again` },
  ], signal: new AbortController().signal }, next.handlers);
  t.after(() => page.transport.stopRun(runId));
  const challengeId = await approval;
  assert.notEqual(challengeId, await page.approval);
  const rebound = page.control.currentHeaders();
  assert.equal(http.streams.length, 2);
  assert.ok(rebound['x-frontend-bind-token']);
  assert.notEqual(rebound['x-frontend-bind-token'], original['x-frontend-bind-token']);
  assert.equal(rebound['x-visitor-publication'], original['x-visitor-publication']);
  if (credentialRequests === 1) assert.equal(rebound['x-frontend-tab'], original['x-frontend-tab']);
  assert.equal(http.posts.filter(post => post.path.endsWith('/credentials')).length, credentialRequests);
  assert.equal(await page.transport.answerApproval({ challengeId, allow: true }), true);
  const events = await next.done;
  if (server.action === NAVIGATE || server.action === SUBMIT) await page.effect;
  assert.deepEqual(next.errors, []);
  assert.equal(page.deliveries.length, deliveries + 1);
  const delivery = page.deliveries.at(-1)!;
  const begin = http.posts.find(post => post.path.endsWith('/begin') && post.body.invocationId === delivery.action.invocationId)!;
  assert.deepEqual(begin.answer, { begun: true });
  assert.equal(begin.body.runId, delivery.runId);
  assert.equal(begin.headers.get('x-frontend-bind-token'), rebound['x-frontend-bind-token']);
  const result = http.posts.find(post => post.path.endsWith('/responses') && post.body.invocationId === delivery.action.invocationId && post.body.ok === true)!;
  assert.deepEqual(result.answer, { settled: true });
  const duplicate = http.posts.find(post => post.path.endsWith('/responses') && post.body.invocationId === delivery.action.invocationId && post.body.ok === false)!;
  assert.deepEqual(duplicate.answer, { settled: false });
  const starts = http.posts.filter(post => post.path.endsWith('/chat') && post.status === 200 && !Array.isArray(post.body.resume));
  assert.equal(starts.length, 2, 'there are exactly two admitted visitor messages');
  assert.deepEqual(starts.map(post => post.body.forwardedProps), [{ turnId: 'joined-turn-0001' }, { turnId: 'joined-turn-0002' }]);
  assert.doesNotMatch(JSON.stringify(events), /tovu.page_action|__visitorPage|x-frontend|model-action/);
  assert.ok(!JSON.stringify(events).includes(challengeId));
  assert.equal(server.requests.length, providerRequests);
  await refuseDuplicateTurn({ http, server });
  assert.equal(server.requests.length, providerRequests, 'the original admitted message remains deduplicated after recovery');
}

test('approved visitor browser delivery resumes the same admitted run and clicks once', { timeout: 20_000 }, async t => {
  const server = await boot({ t });
  const http = browserHttp(server);
  const page = await startParked({ t, server, http });
  await refuseDuplicateTurn({ http, server });
  assert.equal(server.requests.length, 1);
  assert.equal(await page.transport.answerApproval({ challengeId: page.challengeId, allow: true }), true);
  const events = await page.done;
  assert.deepEqual(page.errors, []);
  assert.equal(page.clicks(), 1, 'duplicate browser delivery has one DOM effect');
  assert.equal(page.deliveries.length, 1);
  const [delivery] = page.deliveries;
  const begins = http.posts.filter(post => post.path.endsWith('/begin'));
  assert.deepEqual(begins.map(post => post.answer), [{ begun: true }]);
  assert.deepEqual(begins[0]!.body, { sessionId: begins[0]!.path.split('/').at(-2), runId: delivery!.runId, invocationId: delivery!.action.invocationId });
  const chats = http.posts.filter(post => post.path.endsWith('/chat') && Array.isArray(post.body.resume));
  assert.equal(chats.length, 1);
  assert.equal(chats[0]!.body.parentRunId, page.runId);
  assert.notEqual(delivery!.runId, page.runId, 'begin uses the server logical run, not either client segment id');
  assert.notEqual(delivery!.runId, chats[0]!.body.runId);
  assert.equal(begins[0]!.headers.get('x-frontend-bind-token'), chats[0]!.headers.get('x-frontend-bind-token'));
  assert.ok(begins[0]!.headers.get('x-visitor-publication'));
  const responses = http.posts.filter(post => post.path.endsWith('/responses') && post.body.ok === true);
  assert.equal(responses.length, 1, 'the DOM effect produces one success response');
  assert.deepEqual(responses[0]!.answer, { settled: true }, 'the real registry accepted that response');
  assert.equal(server.requests.length, 2, 'one initial provider request and one tool-result continuation');
  const initialContents = server.requests[0]!.contents as unknown[];
  const resumedContents = server.requests[1]!.contents as unknown[];
  assert.deepEqual(resumedContents.slice(0, initialContents.length), initialContents);
  assert.equal(resumedContents.length, initialContents.length + 2, 'the continuation appends the model call and its tool result');
  assert.match(JSON.stringify(server.requests[1]), /functionResponse/);
  assert.match(JSON.stringify(events), /The menu is open/);
  assert.doesNotMatch(JSON.stringify(events), /model-menu|model-action|tovu.page_action|__visitorPage/);
  await refuseDuplicateTurn({ http, server });
  assert.equal(server.requests.length, 2, 'accepted retries never start another provider turn');
});

test('Stop after the real resumed claim prevents a delayed begin reply from clicking or spending again', { timeout: 20_000 }, async t => {
  const server = await boot({ t });
  const gate = deferred<void>();
  t.after(() => gate.resolve());
  const http = browserHttp(server, { beginGate: gate.promise });
  const page = await startParked({ t, server, http });
  assert.equal(await page.transport.answerApproval({ challengeId: page.challengeId, allow: true }), true);
  await http.begun;
  assert.deepEqual(http.posts.find(post => post.path.endsWith('/begin'))!.answer, { begun: true }, 'the server authorized begin before Stop');
  await page.transport.stopRun(page.runId);
  await page.done;
  // Return the successful HTTP reply before waiting for the server's cancelled frame.
  gate.resolve();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(page.clicks(), 0);
  assert.deepEqual(page.control.currentHeaders(), {});
  assert.equal(http.posts.some(post => post.path.endsWith('/responses') && post.body.ok === true), false);
  await server.aborted;
  assert.deepEqual(page.errors, []);
  assert.equal(server.requests.length, 1, 'Stop neither continues the tool result nor starts another provider run');
  await refuseDuplicateTurn({ http, server });
  assert.equal(server.requests.length, 1);
});

test('Stop on a parked browser approval denies the original owner without another provider request', { timeout: 20_000 }, async t => {
  const server = await boot({ t });
  const http = browserHttp(server);
  const page = await startParked({ t, server, http });
  await page.transport.stopRun(page.runId);
  await page.done;
  assert.equal(await http.cancelled, 204, 'the real resume route accepted Stop from the original tab');
  await server.aborted;
  const chats = http.posts.filter(post => post.path.endsWith('/chat'));
  assert.equal(chats.length, 2);
  assert.deepEqual(chats[1]!.body.resume, [{ interruptId: page.challengeId, status: 'cancelled' }]);
  assert.equal(chats[1]!.headers.get('x-frontend-tab'), chats[0]!.headers.get('x-frontend-tab'));
  assert.equal(http.posts.filter(post => post.path.endsWith('/credentials')).length, 1);
  assert.deepEqual(page.control.currentHeaders(), {});
  assert.deepEqual(page.deliveries, []);
  assert.equal(page.clicks(), 0);
  assert.deepEqual(page.errors, []);
  assert.equal(server.requests.length, 1, 'the parked tool was denied and aborted rather than continued');
});

test('approved visitor fill resumes the held run and edits the field once', { timeout: 20_000 }, async t => {
  const server = await boot({ t }, { action: FILL });
  const http = browserHttp(server);
  const page = await startParked({ t, server, http });
  assert.equal(page.document.querySelector('input')!.value, '');
  assert.equal(await page.transport.answerApproval({ challengeId: page.challengeId, allow: true }), true);
  await page.done;
  assert.deepEqual(page.errors, []);
  assert.equal(page.document.querySelector('input')!.value, 'visitor@example.test');
  assert.equal(page.inputs(), 1, 'duplicate deliveries emit one input event');
  assert.equal(page.changes(), 1);
  assert.deepEqual(page.assigned, []);
  assert.deepEqual(page.persisted, []);
  assertJoinedSuccess({ page, http, server, providerRequests: 2 });
  assert.match(JSON.stringify(server.requests[1]), /functionResponse/);
  await refuseDuplicateTurn({ http, server });
  assert.equal(server.requests.length, 2);
});

for (const action of [NAVIGATE, SUBMIT]) {
  test(`approved visitor ${action.name} waits for a delayed acknowledgement after terminal and acts once`, { timeout: 20_000 }, async t => {
    const server = await boot({ t }, { action });
    const acknowledgement = deferred<void>();
    t.after(() => acknowledgement.resolve());
    const http = browserHttp(server, { responseGate: acknowledgement.promise });
    const page = await startParked({ t, server, http });
    assert.equal(await page.transport.answerApproval({ challengeId: page.challengeId, allow: true }), true);
    await http.responded;
    await page.done;
    assert.deepEqual(page.errors, []);
    assert.deepEqual(page.assigned, []);
    assert.equal(page.submissions(), 0, 'a server terminal alone cannot release a native submission');
    assert.deepEqual(page.persisted, [undefined], 'preparation occurs before response; terminal alone cannot persist success');
    acknowledgement.resolve();
    await page.effect;
    assert.equal(page.submissions(), action === SUBMIT ? 1 : 0);
    assert.deepEqual(page.assigned, action === NAVIGATE ? ['/about'] : []);
    assert.deepEqual(page.log, ['prepare', 'terminal', 'persist', action.name]);
    assert.equal(page.persisted.at(-1)?.at(-1)?.content, action.terminalText);
    assert.equal(page.persisted.at(-1)?.at(-1)?.runStatus, 'succeeded');
    assert.doesNotMatch(JSON.stringify(page.persisted), /tovu.page_action|__visitorPage|x-frontend|model-action/);
    assert.ok(!JSON.stringify(page.persisted).includes(page.challengeId));
    assertJoinedSuccess({ page, http, server, providerRequests: 1 });
    const response = http.posts.find(post => post.path.endsWith('/responses') && post.body.ok === true)!;
    if (action === SUBMIT) assert.deepEqual(response.body.output, { accepted: true, terminalSubmission: true });
    else assert.equal(page.deliveries[0]!.action.input.page, 'joined-about');
    page.control.finish({ navigation: true, messages: page.persisted.at(-1) });
    assert.equal(page.submissions(), action === SUBMIT ? 1 : 0);
    assert.deepEqual(page.assigned, action === NAVIGATE ? ['/about'] : []);
    await refuseDuplicateTurn({ http, server });
    assert.equal(server.requests.length, 1, 'terminal effects do not start a provider continuation or replay');
  });
}

test('frontend loss while approval is parked can Stop its original owner and complete a fresh turn', { timeout: 20_000 }, async t => {
  const server = await boot({ t }, { toolRequests: [1, 2] });
  const http = browserHttp(server);
  const page = await startParked({ t, server, http });
  const original = page.control.currentHeaders();
  http.streams[0]!.drop();
  await http.streams[0]!.retired;
  assert.equal(page.control.currentHeaders()['x-frontend-bind-token'], '');
  await page.transport.stopRun(page.runId);
  await page.done;
  assert.equal(await http.cancelled, 204, 'losing the DOM stream does not change the approval owner');
  await server.aborted;
  const cancelled = http.posts.find(post => Array.isArray(post.body.resume))!;
  assert.deepEqual(cancelled.body.resume, [{ interruptId: page.challengeId, status: 'cancelled' }]);
  assert.equal(cancelled.headers.get('x-frontend-tab'), original['x-frontend-tab']);
  assert.deepEqual(page.control.currentHeaders(), {});
  assert.equal(await page.transport.answerApproval({ challengeId: page.challengeId, allow: true }), false);
  assert.deepEqual(page.errors, []);
  assert.deepEqual(page.deliveries, []);
  assert.equal(page.clicks(), 0);
  assert.equal(server.requests.length, 1);
  await refuseDuplicateTurn({ http, server });
  await completeFreshTurn({ t, page, http, server, original, providerRequests: 3, credentialRequests: 2 });
  assert.equal(page.clicks(), 1, 'only the new, separately approved turn clicks');
});

test('frontend loss during an authorized begin retires the late claim and permits a fresh visitor turn', { timeout: 20_000 }, async t => {
  const server = await boot({ t }, { toolRequests: [1, 3] });
  const claim = deferred<void>();
  t.after(() => claim.resolve());
  const http = browserHttp(server, { beginGate: claim.promise });
  const page = await startParked({ t, server, http });
  const original = page.control.currentHeaders();
  assert.equal(await page.transport.answerApproval({ challengeId: page.challengeId, allow: true }), true);
  await http.begun;
  assert.deepEqual(http.posts.find(post => post.path.endsWith('/begin'))!.answer, { begun: true });
  http.streams[0]!.drop();
  await http.streams[0]!.retired;
  assert.equal(page.control.currentHeaders()['x-frontend-bind-token'], '');
  claim.resolve();
  await http.beginRead;
  await page.done;
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(page.clicks(), 0, 'a granted claim returned after stream retirement cannot reach the driver');
  assert.equal(http.posts.some(post => post.path.endsWith('/responses') && post.body.ok === true), false);
  assert.deepEqual(page.errors, []);
  assert.equal(server.requests.length, 2, 'detach returns one failed tool result to the held provider turn');
  assert.match(JSON.stringify(server.requests[1]), /functionResponse/);
  const oldBegin = http.posts.find(post => post.path.endsWith('/begin'))!;
  await refuseDuplicateTurn({ http, server });
  await completeFreshTurn({ t, page, http, server, original, providerRequests: 4, credentialRequests: 1 });
  assert.equal(page.clicks(), 1);
  const retired = await http.send(`${server.baseUrl}${oldBegin.path}`, {
    method: 'POST', headers: { ...original, 'content-type': 'application/json' },
    body: JSON.stringify(oldBegin.body),
  });
  assert.equal(retired.status, 403, 'the old claim cannot borrow the fresh turn binding');
  assert.equal(await retired.text(), 'Forbidden');
  assert.equal(page.clicks(), 1);
});

for (const action of [NAVIGATE, SUBMIT]) {
  test(`frontend loss during ${action.name} acknowledgement revokes the old handoff and a fresh turn acts once`, { timeout: 20_000 }, async t => {
    const server = await boot({ t }, { action, toolRequests: [1, 2] });
    const acknowledgement = deferred<void>();
    const terminal = deferred<void>();
    t.after(() => { acknowledgement.resolve(); terminal.resolve(); });
    const http = browserHttp(server, { responseGate: acknowledgement.promise, terminalGate: terminal.promise });
    const page = await startParked({ t, server, http });
    const original = page.control.currentHeaders();
    assert.equal(await page.transport.answerApproval({ challengeId: page.challengeId, allow: true }), true);
    await http.responded;
    await http.terminalHeld;
    assert.deepEqual(http.posts.find(post => post.path.endsWith('/responses') && post.body.ok === true)!.answer, { settled: true });
    http.streams[0]!.drop();
    await http.streams[0]!.retired;
    assert.equal(page.control.currentHeaders()['x-frontend-bind-token'], '');
    acknowledgement.resolve();
    await http.responseRead;
    await new Promise<void>(resolve => setImmediate(resolve));
    terminal.resolve();
    await page.done;
    page.control.finish({ navigation: true, messages: [] });
    assert.equal(page.submissions(), 0);
    assert.deepEqual(page.assigned, []);
    assert.deepEqual(page.persisted, [undefined], 'stream retirement revokes the pending acknowledgement handoff');
    assert.deepEqual(page.errors, []);
    assert.equal(server.requests.length, 1, 'the accepted terminal result never starts a provider continuation');
    await refuseDuplicateTurn({ http, server });
    await completeFreshTurn({ t, page, http, server, original, providerRequests: 2, credentialRequests: 1 });
    assert.equal(page.submissions(), action === SUBMIT ? 1 : 0);
    assert.deepEqual(page.assigned, action === NAVIGATE ? ['/about'] : []);
    assert.deepEqual(page.log, ['prepare', 'terminal', 'prepare', 'terminal', 'persist', action.name]);
    assert.equal(page.persisted.at(-1)?.at(-1)?.runStatus, 'succeeded');
    assert.equal(page.persisted.at(-1)?.at(-1)?.content, action.terminalText);
    assert.doesNotMatch(JSON.stringify(page.persisted), /tovu.page_action|__visitorPage|x-frontend|model-action/);
    page.control.finish({ navigation: true, messages: page.persisted.at(-1) });
    assert.equal(page.submissions(), action === SUBMIT ? 1 : 0);
    assert.deepEqual(page.assigned, action === NAVIGATE ? ['/about'] : []);
  });
}

test('a real frontend stream detach rebinds before the next visitor turn without extra provider spend', { timeout: 20_000 }, async t => {
  const server = await boot({ t });
  const http = browserHttp(server);
  const page = browserPage({ t, server, http });
  const previous = await page.control.headers();
  assert.ok(previous['x-frontend-bind-token']);
  assert.equal(http.streams.length, 1);
  assert.equal(server.requests.length, 0, 'attaching the document does not start a provider turn');
  http.streams[0]!.drop();
  await http.streams[0]!.retired;
  assert.equal(page.control.currentHeaders()['x-frontend-bind-token'], '', 'the dead token is cleared before another send');
  const parked = await startParked({ t, server, http }, { page });
  const recovered = page.control.currentHeaders();
  assert.equal(http.streams.length, 2);
  assert.ok(recovered['x-frontend-bind-token']);
  assert.notEqual(recovered['x-frontend-bind-token'], previous['x-frontend-bind-token']);
  assert.equal(recovered['x-frontend-tab'], previous['x-frontend-tab'], 'reconnect keeps the visitor tab identity');
  assert.equal(recovered['x-visitor-publication'], previous['x-visitor-publication']);
  assert.equal(http.posts.filter(post => post.path.endsWith('/credentials')).length, 1);
  assert.equal(await page.transport.answerApproval({ challengeId: parked.challengeId, allow: true }), true);
  await page.done;
  assert.deepEqual(page.errors, []);
  assert.equal(page.clicks(), 1);
  assertJoinedSuccess({ page: parked, http, server, providerRequests: 2 });
  const begin = http.posts.find(post => post.path.endsWith('/begin'))!;
  assert.equal(begin.headers.get('x-frontend-bind-token'), recovered['x-frontend-bind-token']);
  const stale = await http.send(`${server.baseUrl}${begin.path}`, { method: 'POST',
    headers: { ...recovered, 'content-type': 'application/json', 'x-frontend-bind-token': previous['x-frontend-bind-token']! },
    body: JSON.stringify(begin.body) });
  assert.equal(stale.status, 403, 'the real owner gate refuses the retired binding');
  assert.equal(await stale.text(), 'Forbidden');
  assert.equal(page.clicks(), 1);
  await refuseDuplicateTurn({ http, server });
  assert.equal(server.requests.length, 2);
});

test('a lost native submission acknowledgement never submits or replays the admitted turn', { timeout: 20_000 }, async t => {
  const server = await boot({ t }, { action: SUBMIT });
  const acknowledgement = deferred<void>();
  t.after(() => acknowledgement.resolve());
  const http = browserHttp(server, { responseGate: acknowledgement.promise, loseResponse: true });
  const page = await startParked({ t, server, http });
  assert.equal(await page.transport.answerApproval({ challengeId: page.challengeId, allow: true }), true);
  await http.responded;
  await page.done;
  assert.deepEqual(http.posts.find(post => post.path.endsWith('/responses') && post.body.ok === true)!.answer, { settled: true });
  acknowledgement.resolve();
  await http.responseReturned;
  await new Promise<void>(resolve => setImmediate(resolve));
  page.control.finish({ navigation: true, messages: [] });
  assert.equal(page.submissions(), 0);
  assert.deepEqual(page.assigned, []);
  assert.deepEqual(page.persisted, [undefined], 'an unobserved acknowledgement never persists a deferred success');
  assert.deepEqual(page.errors, []);
  assert.equal(server.requests.length, 1);
  await refuseDuplicateTurn({ http, server });
  assert.equal(server.requests.length, 1);
});

test('a real refused begin never edits the page or spends on a continuation', { timeout: 20_000 }, async t => {
  const server = await boot({ t }, { action: FILL });
  const http = browserHttp(server, { refuseBegin: true });
  const page = await startParked({ t, server, http });
  assert.equal(await page.transport.answerApproval({ challengeId: page.challengeId, allow: true }), true);
  await http.begun;
  await new Promise<void>(resolve => setImmediate(resolve));
  const begin = http.posts.find(post => post.path.endsWith('/begin'))!;
  assert.equal(begin.status, 403, 'the real owner gate refuses the altered bind token');
  assert.equal(begin.answer, 'Forbidden');
  assert.equal(page.document.querySelector('input')!.value, '');
  assert.equal(page.inputs(), 0);
  assert.equal(http.posts.some(post => post.path.endsWith('/responses') && post.body.ok === true), false);
  await page.transport.stopRun(page.runId);
  await page.done;
  await server.aborted;
  assert.deepEqual(page.control.currentHeaders(), {});
  assert.equal(server.requests.length, 1);
  await refuseDuplicateTurn({ http, server });
  assert.equal(server.requests.length, 1);
});

test('document replacement after the real begin prevents a resumed field edit', { timeout: 20_000 }, async t => {
  const server = await boot({ t }, { action: FILL });
  const claim = deferred<void>();
  t.after(() => claim.resolve());
  const http = browserHttp(server, { beginGate: claim.promise });
  const page = await startParked({ t, server, http });
  assert.equal(await page.transport.answerApproval({ challengeId: page.challengeId, allow: true }), true);
  await http.begun;
  assert.deepEqual(http.posts.find(post => post.path.endsWith('/begin'))!.answer, { begun: true });
  const root = page.document.querySelector('[data-visitor-page-root]')!;
  root.replaceWith(root.cloneNode(true));
  claim.resolve();
  await page.done;
  const refusal = http.posts.find(post => post.path.endsWith('/responses') && post.body.ok === false && /page changed/i.test(String(post.body.message)));
  assert.ok(refusal, 'the real bridge reports the obsolete publication after the authorized begin');
  assert.deepEqual(refusal.answer, { settled: true });
  assert.equal(page.document.querySelector('input')!.value, '');
  assert.equal(page.inputs(), 0);
  assert.deepEqual(page.errors, []);
  assert.deepEqual(page.persisted, []);
  assert.equal(http.posts.some(post => post.path.endsWith('/responses') && post.body.ok === true), false);
  assert.equal(server.requests.length, 2, 'one error-result continuation finishes the same provider turn');
  assert.match(JSON.stringify(server.requests[1]), /functionResponse/);
  await refuseDuplicateTurn({ http, server });
  assert.equal(server.requests.length, 2);
});

for (const action of [NAVIGATE, SUBMIT]) {
  test(`approved visitor ${action.name} waits for terminal after acknowledgement and acts once`, { timeout: 20_000 }, async t => {
    const server = await boot({ t }, { action });
    const terminal = deferred<void>();
    t.after(() => terminal.resolve());
    const http = browserHttp(server, { terminalGate: terminal.promise });
    const page = await startParked({ t, server, http });
    assert.equal(await page.transport.answerApproval({ challengeId: page.challengeId, allow: true }), true);
    await http.terminalHeld;
    await http.responseRead;
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(page.log, ['prepare'], 'an acknowledged intent still waits for the terminal transcript');
    assert.equal(page.submissions(), 0);
    assert.deepEqual(page.assigned, []);
    assert.deepEqual(page.persisted, [undefined]);
    assertJoinedSuccess({ page, http, server, providerRequests: 1 });
    terminal.resolve();
    await page.done;
    await page.effect;
    assert.deepEqual(page.errors, []);
    assert.deepEqual(page.log, ['prepare', 'terminal', 'persist', action.name]);
    assert.equal(page.persisted.at(-1)?.at(-1)?.content, action.terminalText);
    assert.equal(page.persisted.at(-1)?.at(-1)?.runStatus, 'succeeded');
    assert.doesNotMatch(JSON.stringify(page.persisted), /tovu.page_action|__visitorPage|x-frontend|model-action/);
    assert.ok(!JSON.stringify(page.persisted).includes(page.challengeId));
    page.control.finish({ navigation: true, messages: page.persisted.at(-1) });
    assert.equal(page.submissions(), action === SUBMIT ? 1 : 0);
    assert.deepEqual(page.assigned, action === NAVIGATE ? ['/about'] : []);
    await refuseDuplicateTurn({ http, server });
    assert.equal(server.requests.length, 1);
  });

  test(`document replacement after ${action.name} acknowledgement revokes the deferred effect at terminal`, { timeout: 20_000 }, async t => {
    const server = await boot({ t }, { action });
    const terminal = deferred<void>();
    t.after(() => terminal.resolve());
    const http = browserHttp(server, { terminalGate: terminal.promise });
    const page = await startParked({ t, server, http });
    assert.equal(await page.transport.answerApproval({ challengeId: page.challengeId, allow: true }), true);
    await http.terminalHeld;
    await http.responseRead;
    await new Promise<void>(resolve => setImmediate(resolve));
    assertJoinedSuccess({ page, http, server, providerRequests: 1 });
    assert.deepEqual(page.log, ['prepare']);
    const root = page.document.querySelector('[data-visitor-page-root]')!;
    root.replaceWith(root.cloneNode(true));
    terminal.resolve();
    await page.done;
    await new Promise<void>(resolve => setImmediate(resolve));
    page.control.finish({ navigation: true, messages: [] });
    assert.equal(page.submissions(), 0, 'the old form cannot submit into a replacement document');
    assert.deepEqual(page.assigned, [], 'the old navigation cannot replace the new document');
    assert.deepEqual(page.persisted, [undefined], 'a revoked effect never persists a successful handoff');
    assert.deepEqual(page.log, ['prepare', 'terminal']);
    assert.deepEqual(page.errors, []);
    await refuseDuplicateTurn({ http, server });
    assert.equal(server.requests.length, 1);
  });

  test(`losing ${action.name} response before server acceptance prevents a handoff and provider replay`, { timeout: 20_000 }, async t => {
    const server = await boot({ t }, { action });
    const http = browserHttp(server, { loseResponseBeforeAcceptance: true });
    const page = await startParked({ t, server, http });
    assert.equal(await page.transport.answerApproval({ challengeId: page.challengeId, allow: true }), true);
    const lost = await http.responseLost;
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(lost.body.invocationId, page.deliveries[0]!.action.invocationId);
    assert.equal(lost.body.ok, true, 'the bridge attempted its prepared result');
    assert.equal(http.posts.some(post => post.path.endsWith('/responses') && post.body.ok === true), false,
      'the successful result never reached the server');
    assert.deepEqual(http.posts.filter(post => post.path.endsWith('/begin')).map(post => post.answer), [{ begun: true }]);
    assert.deepEqual(page.log, ['prepare'], 'without settlement the real server is still waiting');
    assert.equal(page.submissions(), 0);
    assert.deepEqual(page.assigned, []);
    await page.transport.stopRun(page.runId);
    await page.done;
    await server.aborted;
    page.control.finish({ navigation: true, messages: [] });
    assert.equal(page.submissions(), 0);
    assert.deepEqual(page.assigned, []);
    assert.deepEqual(page.persisted, [undefined]);
    assert.deepEqual(page.control.currentHeaders(), {});
    assert.deepEqual(page.errors, []);
    await refuseDuplicateTurn({ http, server });
    assert.equal(server.requests.length, 1, 'Stop retires the pending result without a continuation or admitted replay');
  });
}
