import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { CookieJar, JSDOM, ResourceLoader, VirtualConsole, type DOMWindow } from 'jsdom';
import { createCommentsProviderRegistry } from '@jini-ai/capability-providers/comments';
import { renderCommentsMarkers } from '@jini-ai/cms/comments/site/public-markers';
import { renderFormCollection } from '@jini-ai/cms/forms/html-render';
import { CONSENT_COOKIE } from '@jini-ai/cookie-consent';
import type { ConsentAction, DeclaredScript, Flags, StoredChoice } from '@jini-ai/cookie-consent';
import { consentFixture } from '#src/features/consent/__tests__/fixture';
import { dispatchHttpRequest } from '#src/server/__tests__/helpers/in-process-http';
import type { RouteDeps } from '#src/server/routes/types';
import type { SiteCookieConsentDeps } from '@jini-ai/core/contracts/headless/site-cookie-consent';
import { pageShell } from '../../../http/site/render/document-shell.js';
import { applySiteCookieConsent, siteConsentDocumentAssets } from '../../site-cookie-consent.js';
import { CONSENT_RECEIPTS_DIR_NAME } from '../../site-consent.js';

export const ORIGIN = 'http://localhost';
export const FORM_URL = 'https://forms.example/contact';
export const AUTOMATIC = ['/assets/menu.js', '/assets/essential.js'];
export const OPTIONAL = ['/assets/theme-functional.js', '/assets/plugin-analytics.js', '/assets/comments-marketing.js'];
// Document-local theme/comments declarations precede activation-time plugin declarations.
export const RELEASE_ORDER = [OPTIONAL[0]!, OPTIONAL[2]!, OPTIONAL[1]!];

/** Only the provider effect is fake; marker resolution assigns the selected provider's category. */
async function commentsDocument(_required: Record<string, never>, _optional = {}) {
  const providers = createCommentsProviderRegistry({ selections: {
    read: async () => ({ providerId: 'fixture', revision: 1 }), compareAndSet: async () => false,
  } });
  providers.register({ definition: {
    id: 'fixture', label: 'Fixture comments', kind: 'embedded', consentCategory: 'marketing',
    csp: { scriptSrc: [], frameSrc: [], connectSrc: [], styleSrc: [] }, settingsSchema: [], implementation: 'adapter',
  }, resolve: async () => ({ kind: 'embedded', dashboardUrl: '/admin/comments', renderer: {
    renderThread: async () => ({ html: '<p>Approved comment</p>', scripts: [{ src: OPTIONAL[2]! }] }),
  } }) });
  const scripts: DeclaredScript[] = [];
  const html = await renderCommentsMarkers({
    html: '<div data-embed-config=\'{"type":"comments"}\'></div>', siteId: 'ws', providers,
    entry: { id: 'story', slug: 'story', title: 'Story', canonicalUrl: '/story', status: 'published' },
  }, { scripts: contribution => scripts.push(...contribution.scripts) });
  return { html, scripts };
}

function formDocument(_required: Record<string, never>, _optional = {}): string {
  return renderFormCollection({ slug: 'contact', fields: [],
    hooks: { field: 'data-field', form: 'data-form', success: 'data-success', error: 'data-error' },
    plan: { kind: 'embed', url: FORM_URL, publicUrl: FORM_URL, title: 'Contact form', consent: ['functional'],
      fallbackMessage: 'Open the contact form.', capabilities: { answers: 'Provider', validation: 'Provider', spamProtection: 'Provider' } },
  });
}

/** Real publication, document construction, served npm bundles and disposable receipt files. */
export async function consentRuntimeFixture({ t }: { t: TestContext }, options: { consent?: SiteCookieConsentDeps } = {}) {
  const originalOrigin = process.env.TOVU_PUBLIC_URL;
  process.env.TOVU_PUBLIC_URL = ORIGIN;
  t.after(() => {
    if (originalOrigin === undefined) delete process.env.TOVU_PUBLIC_URL;
    else process.env.TOVU_PUBLIC_URL = originalOrigin;
  });
  const f = consentFixture({ t });
  const draft = await f.service.saveDraft({ principalId: 'owner', config: f.config, expectedDraftId: null });
  await f.service.publish({ principalId: 'owner', draftId: draft.revision.id, expectedPublishedId: null });
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tovu-consent-runtime-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const comments = await commentsDocument({});
  let now = Date.parse('2026-11-29T12:00:00Z');
  const deps = { workspaceId: 'ws', consentStore: f.store, siteConsentReady: Promise.resolve(),
    siteBinding: { dir: directory }, clock: { nowMs: () => now, nowIso: () => new Date(now).toISOString() },
    cookieConsent: options.consent ?? { regionResolvers: async () => [], scriptDeclarations: async () => ({
      scripts: [{ src: OPTIONAL[1]!, consent: ['analytics'] }], problems: [],
    }) },
  } as unknown as RouteDeps;
  const app = express();
  // Omit the injected-client option: a missing/broken published bundle must fail this proof.
  applySiteCookieConsent({ app, deps, consent: deps.cookieConsent! });
  await deps.cookieConsent!.refresh!();
  app.get(['/', '/other-page'], async (req, res) => {
    const scripts: DeclaredScript[] = [{ src: AUTOMATIC[0]! }, { src: AUTOMATIC[1]!, consent: ['necessary'] },
      { src: OPTIONAL[0]!, consent: ['functional'] }, ...comments.scripts];
    const documentAssets = await siteConsentDocumentAssets({ deps, request: req, scripts });
    res.type('html').send(pageShell({ title: 'Consent proof', theme: null,
      body: `<main>${comments.html}${formDocument({})}</main>`, documentAssets }));
  });
  app.get([...AUTOMATIC, ...OPTIONAL], (req, res) => res.type('js').send(
    `(window.consentExecutions ??= []).push(${JSON.stringify(req.path)});`));
  const receipt = async ({ id }: { id: string }, _options = {}) => JSON.parse(
    await readFile(path.join(directory, CONSENT_RECEIPTS_DIR_NAME, `${id}.json`), 'utf8')) as {
      action: ConsentAction; policyVersion: string; choices: Flags & { necessary: true }; gpc: boolean;
    };
  return { ...f, app, deps, directory, receipt, policy: `${f.config.policyVersion}:${draft.revision.id}`,
    advance: ({ ms }: { ms: number }, _options = {}) => { now += ms; } };
}

type RuntimeFixture = Awaited<ReturnType<typeof consentRuntimeFixture>>;
type Signal = 'gpc' | 'dnt';
type TransportFault = { status: number; body: string; headers?: Record<string, string> };
type BrowserTransport = (required: { path: string; method: string }) => TransportFault | undefined;
type BrowserResponse = { path: string; method: string; status: number | null };
type BrowserOptions = { jar?: CookieJar; page?: string; signal?: Signal; holdReceipt?: boolean;
  boot?: 'withheld'; transport?: BrowserTransport; html?: string };

/** Transport is in-process Express. Provider resources are local fakes and cannot contact a vendor. */
class SiteResources extends ResourceLoader {
  readonly requests: string[] = [];
  private readonly fixture: RuntimeFixture;
  constructor({ fixture }: { fixture: RuntimeFixture }, _optional = {}) { super(); this.fixture = fixture; }
  override fetch(...[url]: Parameters<ResourceLoader['fetch']>): ReturnType<ResourceLoader['fetch']> {
    this.requests.push(url);
    const response = this.load({ url });
    return Object.assign(response, { abort: () => {} });
  }
  private async load({ url }: { url: string }, _optional = {}): Promise<Buffer> {
    if (url === FORM_URL) return Buffer.from('<!doctype html><title>Provider form</title>');
    assert.equal(new URL(url).origin, ORIGIN, 'unexpected third-party resource');
    const response = await dispatchHttpRequest({ app: this.fixture.app, method: 'GET', url: new URL(url).pathname });
    assert.equal(response.status, 200, `resource ${url} must be served by Tovu`);
    return Buffer.from(response.body);
  }
}

function privacyHeaders({ signal }: { signal?: Signal }, _optional = {}): Record<string, string> {
  if (signal === 'gpc') return { 'sec-gpc': '1' };
  return signal === 'dnt' ? { dnt: '1' } : {};
}

/** Bounded scheduling turns, with no fixed sleep and no simulated consent implementation. */
export async function until({ condition, message }: { condition: () => boolean; message: string }, _optional = {}): Promise<void> {
  const deadline = performance.now() + 3000;
  while (!condition()) {
    assert.ok(performance.now() < deadline, message);
    await new Promise<void>(resolve => setImmediate(resolve));
  }
}

function browserFetch({ fixture, win, signal, gate, posts, requests, responses, transport }: {
  fixture: RuntimeFixture; win: DOMWindow; signal: Signal | undefined; gate: Promise<void>;
  posts: { body: Record<string, unknown>; status: number }[];
  requests: { path: string; method: string }[];
  responses: BrowserResponse[]; transport: BrowserTransport | undefined;
}, _optional = {}): typeof fetch {
  return async (input, init = {}) => {
    const url = new URL(String(input), ORIGIN);
    assert.equal(url.origin, ORIGIN);
    const method = init.method ?? 'GET';
    requests.push({ path: url.pathname, method });
    const headers = { ...Object.fromEntries(new Headers(init.headers)), ...privacyHeaders({ signal }),
      cookie: win.document.cookie, ...(method === 'POST' ? { origin: ORIGIN } : {}) };
    const body = init.body === undefined ? undefined : Buffer.from(String(init.body));
    // Only transport failures are injected; healthy traffic always uses the production HTTP routes.
    const response = await Promise.resolve().then(() => transport?.({ path: url.pathname, method }))
      .then(fault => fault ?? dispatchHttpRequest({ app: fixture.app, method, url: url.pathname, headers, body }))
      .catch(error => { responses.push({ path: url.pathname, method, status: null }); throw error; });
    const cookies = response.headers?.['set-cookie'];
    for (const cookie of Array.isArray(cookies) ? cookies : cookies ? [String(cookies)] : []) {
      win.document.cookie = cookie;
    }
    if (method === 'POST') {
      posts.push({ body: JSON.parse(String(init.body)) as Record<string, unknown>, status: response.status });
      await gate;
    }
    responses.push({ path: url.pathname, method, status: response.status });
    return new Response(response.body, { status: response.status, headers: { 'content-type': 'application/json' } });
  };
}

export async function openConsentBrowser({ fixture, t }: { fixture: RuntimeFixture; t: TestContext }, options: BrowserOptions = {}) {
  const jar = options.jar ?? new CookieJar();
  const resources = new SiteResources({ fixture });
  const errors: Error[] = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', error => errors.push(error));
  const posts: { body: Record<string, unknown>; status: number }[] = [];
  const requests: { path: string; method: string }[] = [];
  const responses: BrowserResponse[] = [];
  let releaseReceipt = () => {};
  const gate = options.holdReceipt ? new Promise<void>(resolve => { releaseReceipt = resolve; }) : Promise.resolve();
  // Previously served bytes model a stale HTML cache; context and assets still come from the live app.
  const response = options.html === undefined
    ? await dispatchHttpRequest({ app: fixture.app, method: 'GET', url: options.page ?? '/' })
    : { status: 200, body: options.html };
  assert.equal(response.status, 200);
  const dom = new JSDOM(response.body, { url: ORIGIN + (options.page ?? '/'), cookieJar: jar, resources,
    runScripts: 'dangerously', virtualConsole, beforeParse: win => {
      win.fetch = browserFetch({ fixture, win, signal: options.signal, gate, posts, requests, responses, transport: options.transport });
      win.Date.now = () => fixture.deps.clock.nowMs();
      Object.defineProperty(win.navigator, 'globalPrivacyControl', { value: options.signal === 'gpc' });
      Object.defineProperty(win.navigator, 'doNotTrack', { value: options.signal === 'dnt' ? '1' : null });
    },
  });
  t.after(() => { releaseReceipt(); dom.window.close(); });
  await until({ condition: () => browserReady({ dom, withheld: options.boot === 'withheld' }),
    message: 'the served consent bundles must boot and bind the banner' });
  await until({ condition: () => executions({ dom }).length >= AUTOMATIC.length, message: 'ordinary scripts must execute' });
  return { dom, jar, resources, errors, posts, requests, responses, releaseReceipt };
}

function browserReady({ dom, withheld }: { dom: JSDOM; withheld: boolean }, _optional = {}): boolean {
  const { document, jiniConsent } = dom.window;
  if (document.readyState !== 'complete') return false;
  if (withheld) return true;
  return Boolean(jiniConsent) && document.documentElement.hasAttribute('data-consent-open') === (jiniConsent?.get().status === 'pending');
}

export function executions({ dom }: { dom: JSDOM }, _optional = {}): string[] {
  return Array.from((Reflect.get(dom.window, 'consentExecutions') as string[] | undefined) ?? []);
}

export function storedChoice({ dom }: { dom: JSDOM }, _optional = {}): StoredChoice {
  const part = dom.window.document.cookie.split(/;\s*/).find(cookie => cookie.startsWith(CONSENT_COOKIE + '='));
  assert.ok(part, 'the browser must persist its choice');
  return JSON.parse(decodeURIComponent(part.slice(CONSENT_COOKIE.length + 1))) as StoredChoice;
}

export async function clickChoice({ browser, action, choices }: {
  browser: Awaited<ReturnType<typeof openConsentBrowser>>; action: ConsentAction; choices?: Flags;
}, _optional = {}): Promise<void> {
  const { document } = browser.dom.window;
  if (choices) for (const [name, checked] of Object.entries(choices)) {
    const input = document.querySelector<HTMLInputElement>(`#jini-consent input[name="${name}"]`);
    assert.ok(input);
    input.checked = checked;
  }
  const button = document.querySelector<HTMLButtonElement>(`#jini-consent [data-consent-action="${action}"]`);
  assert.ok(button);
  button.click();
  await until({ condition: () => storedChoice({ dom: browser.dom }).r !== undefined && document.getElementById('jini-consent')!.hidden,
    message: `${action} must persist a server-confirmed choice and settle the banner` });
}
