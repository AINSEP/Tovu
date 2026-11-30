import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import express, { type Request, type Response } from 'express';
import { CookieJar, JSDOM, ResourceLoader, VirtualConsole } from 'jsdom';
import type { ConsentAction } from '@jini-ai/cookie-consent';
import type { DiscoveredTheme } from '#src/features/theme/index';
import { consentFixture } from '#src/features/consent/__tests__/fixture';
import { createRouteDeps } from '#src/server/runtime/composition/app';
import { dispatchHttpRequest } from '#src/server/__tests__/helpers/in-process-http';
import { applySiteCookieConsent, siteConsentDocumentAssets } from '#src/server/inbound/public-http/middleware/site-cookie-consent';
import { pageShell } from '#src/server/inbound/public-http/http/site/render/document-shell';
import { until } from '#src/server/inbound/public-http/middleware/__tests__/helpers/consent-runtime.fixture';
import { exportSite } from '../../site-exporter.js';

export const EXPORT_SCRIPTS = ['/_consent/proof/automatic.js', '/_consent/proof/functional.js', '/_consent/proof/analytics.js'];
const STATIC_ORIGIN = 'https://static.example.test';
type ExportMode = 'default-off' | 'explicit-off' | 'enabled';

/** Publish privacy explicitly: ordinary theme pages are private until opted in. */
function exportTheme({ dir }: { dir: string }, _optional = {}): DiscoveredTheme {
  return { manifest: { id: 'export-proof', name: 'Export proof', version: '0.1.0', tier: 'static', publishedPages: ['privacy'] },
    dir, source: 'site', status: 'valid', errors: [], tokens: {}, tokensLight: {}, templates: {}, liquidTemplates: {},
    handlebarsTemplates: {}, pages: { index: '<main>Home</main>', privacy: '<main>Privacy policy</main>' }, partials: {}, css: '' };
}

async function exportDeps({ t, mode, root }: { t: TestContext; mode: ExportMode; root: string }, _optional = {}) {
  const deps = createRouteDeps();
  await deps.siteConsentReady;
  if (mode !== 'default-off') {
    const policy = consentFixture({ t });
    const draft = await policy.service.saveDraft({ principalId: 'owner', config: { ...policy.config, enabled: mode === 'enabled' }, expectedDraftId: null });
    await policy.service.publish({ principalId: 'owner', draftId: draft.revision.id, expectedPublishedId: null });
    deps.consentStore = policy.store;
  }
  const themeDir = path.join(root, 'theme');
  await mkdir(themeDir);
  deps.themes = [exportTheme({ dir: themeDir })];
  deps.resolveActiveThemeId = async () => 'export-proof';
  deps.listPublishedPosts = async () => ({ posts: [] });
  deps.resolveStorefrontProducts = async () => [];
  deps.cookieConsent = { regionResolvers: async () => [],
    scriptDeclarations: async () => ({ scripts: [
      { src: EXPORT_SCRIPTS[0]! }, { src: EXPORT_SCRIPTS[1]!, consent: ['functional'] },
      { src: EXPORT_SCRIPTS[2]!, consent: ['analytics'] },
    ], problems: [] }),
    browserPlugins: async () => [{ id: 'live-bridge', kind: 'consent-bridge', src: '/_consent/p/live/bridge.mjs' }],
  };
  return { ...deps, siteBinding: { ...deps.siteBinding, dir: path.join(root, 'site') } };
}

/** Live collectors are available to composition but must never be requested or copied by export. */
export async function consentExportFixture({ t, mode }: { t: TestContext; mode: ExportMode }, _optional = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'tovu-consent-export-runtime-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const deps = await exportDeps({ t, mode, root });
  const liveCollectorCalls: string[] = [];
  deps.consentAdapters = ({ base }) => [{ adapter: { id: 'live-sdk', kind: 'consent-adapter', category: 'analytics', src: `${base}/live/adapter.mjs` },
    http: { path: `${base}/live`, handle: async ({ path: requestPath }) => {
      liveCollectorCalls.push(requestPath);
      return { status: 204, body: '' };
    } },
  }];
  const app = express();
  applySiteCookieConsent({ app, deps, consent: deps.cookieConsent! });
  await deps.cookieConsent!.refresh!();
  const render = async (req: Request, res: Response) => {
    const documentAssets = await siteConsentDocumentAssets({ deps, request: req, scripts: [], static: true });
    res.type('html').send(pageShell({ title: 'Static consent proof', theme: null,
      body: `<main>${req.path === '/privacy' ? 'Privacy policy' : 'Exported page'}</main>`, documentAssets }));
  };
  app.get(['/', '/privacy'], render);
  app.get(['/robots.txt', '/llms.txt'], (_req, res) => res.type('text').send('User-agent: *\nAllow: /\n'));
  app.get(['/sitemap.xml', '/feed.xml'], (_req, res) => res.type('xml').send('<fixture/>'));
  app.get(EXPORT_SCRIPTS, (req, res) => res.type('js').send(
    `(window.exportExecutions ??= []).push(${JSON.stringify(req.path)});`));
  app.use((req, res) => { res.status(404); void render(req, res); });
  const liveLoader = await dispatchHttpRequest({ app, method: 'GET', url: '/_consent/load.js' });
  assert.equal(liveLoader.status, 200);
  const outputDir = path.join(root, 'output');
  const report = await exportSite({ routeDeps: { ...deps, createSiteApp: () => app }, outputDir,
    basePath: '/docs', includeThemePreviews: false });
  return { outputDir, report, liveCollectorCalls, liveLoader: liveLoader.body, enabled: mode === 'enabled' };
}

type ExportFixture = Awaited<ReturnType<typeof consentExportFixture>>;

/** Only read copied files. A wrong origin or missing subpath is an assertion failure, never a live fallback. */
class ExportResources extends ResourceLoader {
  readonly requests: string[] = [];
  private readonly fixture: ExportFixture;
  constructor({ fixture }: { fixture: ExportFixture }, _optional = {}) { super(); this.fixture = fixture; }
  override fetch(...[url]: Parameters<ResourceLoader['fetch']>): ReturnType<ResourceLoader['fetch']> {
    const parsed = new URL(url);
    assert.equal(parsed.origin, STATIC_ORIGIN);
    assert.ok(parsed.pathname.startsWith('/docs/'), `asset lost its deployment subpath: ${url}`);
    this.requests.push(parsed.pathname);
    return Object.assign(readFile(path.join(this.fixture.outputDir, parsed.pathname.slice('/docs/'.length))), { abort: () => {} });
  }
}

export async function exportedBrowser({ fixture, t }: { fixture: ExportFixture; t: TestContext },
  { jar = new CookieJar(), page = '/' }: { jar?: CookieJar; page?: '/' | '/privacy' } = {}) {
  const resources = new ExportResources({ fixture });
  const errors: Error[] = [];
  const fetches: string[] = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', error => errors.push(error));
  const file = page === '/' ? 'index.html' : 'privacy/index.html';
  const html = await readFile(path.join(fixture.outputDir, file), 'utf8');
  const dom = new JSDOM(html, { url: STATIC_ORIGIN + '/docs' + page, cookieJar: jar, resources,
    runScripts: 'dangerously', virtualConsole, beforeParse: win => {
      win.fetch = async input => { fetches.push(String(input)); throw new Error('An exported page must not contact a live consent service.'); };
    },
  });
  t.after(() => dom.window.close());
  await until({ condition: () => dom.window.document.readyState === 'complete'
    && (!fixture.enabled || Boolean(dom.window.jiniConsent)
      && dom.window.document.documentElement.hasAttribute('data-consent-open') === (dom.window.jiniConsent!.get().status === 'pending')),
    message: 'the copied document and npm bundles must boot and bind the banner' });
  await until({ condition: () => exportExecutions({ dom }).length >= 1, message: 'the copied automatic script must execute' });
  return { dom, jar, errors, fetches, requests: resources.requests };
}

export function exportExecutions({ dom }: { dom: JSDOM }, _optional = {}): string[] {
  return Array.from((Reflect.get(dom.window, 'exportExecutions') as string[] | undefined) ?? []);
}

export async function chooseExport({ browser, action, analytics = false }: {
  browser: Awaited<ReturnType<typeof exportedBrowser>>; action: ConsentAction; analytics?: boolean;
}, _optional = {}) {
  const { document, jiniConsent } = browser.dom.window;
  for (const category of ['functional', 'analytics', 'marketing']) {
    const input = document.querySelector<HTMLInputElement>(`#jini-consent input[name="${category}"]`);
    assert.ok(input);
    input.checked = category === 'analytics' && analytics;
  }
  const button = document.querySelector<HTMLButtonElement>(`#jini-consent [data-consent-action="${action}"]`);
  assert.ok(button);
  button.click();
  await until({ condition: () => jiniConsent!.get().action === action && document.getElementById('jini-consent')!.hidden,
    message: `the exported banner must save ${action} locally` });
}
