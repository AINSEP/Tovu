import '../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js';
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import express from 'express';
import { JSDOM } from 'jsdom';
import { createToolNameMap } from '@jini-ai/core';
import { set as setLegacySetting } from '@jini-ai/core/settings';
import { writeVisitorTools } from '@jini-ai/cms/settings/site/visitor-tools-write';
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

/** Real visitor routes, admission, confirmations, registry, AG-UI client, bridge and DOM driver.
 * Only the provider HTTP reply and browser cookie/origin handling are supplied by the fixture. */
function deferred<T>(_required: Record<string, never> = {}, _optional = {}) {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
const providerReply = ({ parts }: { parts: unknown[] }, _optional = {}) => ({ status: 200,
  body: `data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts }, index: 0, finishReason: 'STOP' }] })}\n\n` });

async function boot({ t }: { t: TestContext }, _optional = {}) {
  const deps = createRouteDeps();
  await deps.siteTitleReady;
  const authorize = async () => ({ allowed: true, reason: 'test' });
  await setPublicAssistantSettings({ settingsRepo: deps.settingsRepo, getEffective: deps.getEffective, set: setLegacySetting,
    clock: deps.clock, ids: deps.idGen, authorize, principals: deps.principalRepo },
  { workspaceId: deps.workspaceId, patch: { publicEnabled: true }, callerPrincipalId: 'test-caller' });
  await writeVisitorTools({ visitorTools: VISITOR_TOOLS_HOST, writePolicies: SETTINGS_WRITE_POLICIES,
    deps: { repo: deps.settingsRepo, clock: deps.clock, ids: deps.idGen, authorize, principals: deps.principalRepo },
    workspaceId: deps.workspaceId, callerPrincipalId: 'test-caller', value: { version: 1, tools: { 'page.click': { mode: 'ask' } } } });
  const requests: Record<string, unknown>[] = [];
  const click = createToolNameMap({ toolIds: ['page.click'] }).wireNameFor({ toolId: 'page.click' })!;
  const providerUrl = await startStubProviderServer(t, (count, body) => {
    requests.push(body);
    return providerReply({ parts: count === 1
      ? [{ functionCall: { name: click, args: { handle: 'visitor-menu' }, id: 'model-menu' } }]
      : [{ text: 'The menu is open.' }] });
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
  return { baseUrl, deps, requests, logs, aborted: aborted.promise };
}

/** DOM event constructors must share a realm with the DOM driver and frontend stream bridge. */
function installDom({ dom }: { dom: JSDOM }, _optional = {}) {
  const names = ['Element', 'Text', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLTextAreaElement',
    'HTMLSelectElement', 'HTMLDetailsElement', 'Event', 'EventTarget', 'MessageEvent'] as const;
  const previous = names.map(name => Object.getOwnPropertyDescriptor(globalThis, name));
  for (const name of names) Object.defineProperty(globalThis, name, { configurable: true, value: dom.window[name] });
  return () => names.forEach((name, index) => {
    const descriptor = previous[index];
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete (globalThis as Record<string, unknown>)[name];
  });
}

type EdgeRequest = { path: string; body: Record<string, unknown>; headers: Headers; answer: unknown; status: number };
/** A browser cookie jar over REAL HTTP. The optional gate delays only delivery of a real begin reply. */
function browserHttp({ baseUrl }: { baseUrl: string }, { beginGate }: { beginGate?: Promise<void> } = {}) {
  let cookie = '';
  const posts: EdgeRequest[] = [];
  const begun = deferred<void>();
  const cancelled = deferred<number>();
  const send: typeof fetch = async (url, init = {}) => {
    const target = new URL(String(url), baseUrl);
    const headers = new Headers(init.headers);
    headers.set('origin', baseUrl); headers.set('sec-fetch-site', 'same-origin');
    if (cookie) headers.set('cookie', cookie);
    const body = typeof init.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {};
    const response = await fetch(target, { ...init, headers });
    const issuedCookie = response.headers.get('set-cookie');
    if (issuedCookie) cookie = issuedCookie.split(';')[0]!;
    if (init.method === 'POST') {
      const answer: unknown = target.pathname.endsWith('/chat') ? undefined : await response.clone().json();
      posts.push({ path: target.pathname, body, headers, answer, status: response.status });
      if (Array.isArray(body.resume) && body.resume.some(entry => entry.status === 'cancelled')) cancelled.resolve(response.status);
      if (target.pathname.endsWith('/begin')) { begun.resolve(); await beginGate; }
    }
    return response;
  };
  return { send, posts, begun: begun.promise, cancelled: cancelled.promise };
}

function browserPage({ t, server, http }: { t: TestContext; server: Awaited<ReturnType<typeof boot>>; http: ReturnType<typeof browserHttp> }, _optional = {}) {
  const html = publishVisitorPage({ workspaceId: server.deps.workspaceId, path: '/', html: '<html><body><main data-visitor-scope><button type="button" data-toolname="menu" data-tooldescription="Open menu" data-tool-action="menu">Menu</button></main><div id="tovu-site-assistant-root"></div></body></html>' });
  const dom = new JSDOM(html, { url: server.baseUrl });
  const restore = installDom({ dom });
  const control = createVisitorPageControl({ document: dom.window.document, beforeNavigate() {} }, { fetch: http.send });
  t.after(() => { control.close(); dom.window.close(); restore(); });
  let clicks = 0;
  dom.window.document.querySelector('button')!.addEventListener('click', () => { clicks++; });
  const deliveries: { runId: string; action: ChatPaneAgentToolAction }[] = [];
  const frontend = { headers: control.headers, currentHeaders: control.currentHeaders, finish: control.finish, cancelTurn: control.cancelTurn,
    acceptBrowserInvocation(required: { runId: string; action: ChatPaneAgentToolAction }) {
      deliveries.push(required);
      control.acceptBrowserInvocation(required);
      control.acceptBrowserInvocation(required);
    },
  };
  const approval = deferred<string>();
  const transport = createSiteAssistantTransport({}, { frontend, fetch: http.send, newTurnId: () => 'joined-turn-0001',
    onToolConfirmation: ({ directive }) => { if (directive) approval.resolve(directive.challengeId); },
  });
  const done = deferred<Parameters<RunHandlers['onDone']>[0]>();
  const errors: Error[] = [];
  const handlers: RunHandlers = { onEvent() {}, onError: error => errors.push(error), onDone: events => done.resolve(events) };
  return { control, transport, deliveries, approval: approval.promise, done: done.promise, errors, handlers, clicks: () => clicks };
}

async function startParked({ t, server, http }: { t: TestContext; server: Awaited<ReturnType<typeof boot>>; http: ReturnType<typeof browserHttp> }, _optional = {}) {
  const page = browserPage({ t, server, http });
  const { runId } = await page.transport.startRun({ history: [{ id: 'user-menu', role: 'user', content: 'Open the menu' }], signal: new AbortController().signal }, page.handlers);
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
  assert.doesNotMatch(JSON.stringify(events), /model-menu|tovu.page_action|__visitorPage/);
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
