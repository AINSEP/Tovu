import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import { createPost } from '@jini-ai/cms/posts/post-create';
import { RESERVED_SEGMENTS } from '@jini-ai/cms/routing/site/reserved-paths';
import { createSiteConsentService } from '@jini-ai/cookie-consent/site/service';
import { readSiteConsentAuthoringSettings } from '@jini-ai/cookie-consent/site/settings';
import type { DiscoveredTheme } from '#src/features/theme/theme';
import { createApp, createRouteDeps } from '#src/server/runtime/composition/app';
import { ensureSiteConsentPrivacy, siteConsentPorts } from '#src/server/runtime/composition/site-consent';
import { createSiteCookieConsentDeps } from '#src/server/runtime/composition/site-cookie-consent';
import { dispatchHttpRequest } from '#src/server/__tests__/helpers/in-process-http';

export const THEME_POLICY = 'Theme-authored privacy information';
export const OWNER_POLICY = 'Owner-authored privacy information';

/** Real static-page inputs; the owner may choose either this policy or the CMS Page at its slug. */
export function privacyRouteTheme(_required: Record<string, never>, _optional = {}): DiscoveredTheme {
  return {
    manifest: { id: 'tovu-starter', name: 'Privacy route proof', version: '0.1.0', tier: 'static', engine: 1,
      publishedPages: ['privacy'] },
    dir: '/nonexistent/consent-privacy-route-theme', tokens: {}, tokensLight: {}, templates: {},
    liquidTemplates: {}, handlebarsTemplates: {}, partials: {}, css: '', source: 'site', status: 'valid', errors: [],
    pages: {
      index: '<!doctype html><html><head></head><body><main>Home</main></body></html>',
      privacy: `<!doctype html><html><head></head><body><main>${THEME_POLICY}</main></body></html>`,
    },
  };
}

type MemoryDeps = ReturnType<typeof createRouteDeps>;

function localPrivacyOrigin({ t }: { t: TestContext }, _optional = {}): void {
  const previous = process.env.TOVU_PUBLIC_URL;
  process.env.TOVU_PUBLIC_URL = 'http://localhost';
  t.after(() => {
    if (previous === undefined) delete process.env.TOVU_PUBLIC_URL;
    else process.env.TOVU_PUBLIC_URL = previous;
  });
}

/** Use the original dependency object: its HTML store and audit factory close over these repos. */
export async function privacyRouteFixture({ t }: { t: TestContext }, { collision = false } = {}) {
  localPrivacyOrigin({ t });
  const deps = createRouteDeps();
  await deps.siteConsentReady;
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tovu-privacy-route-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  deps.siteBinding = { ...deps.siteBinding, dir: directory };
  deps.themes = [privacyRouteTheme({})];
  deps.cookieConsent = createSiteCookieConsentDeps({ workspaceId: deps.workspaceId,
    loadContributions: async () => ({ items: [], refusals: [] }) });
  if (collision) await addRouteContent({ deps, slug: 'privacy', title: 'Unrelated article', kind: 'post' });
  // Memory composition deliberately omits this production bootstrap; invoke its real host binding.
  await ensureSiteConsentPrivacy({ deps: Promise.resolve(deps) });
  // Public OFF reads intentionally return default copy; authoring retains bootstrap's alternate URL.
  const config = await readSiteConsentAuthoringSettings({ settingsRepo: deps.settingsRepo, workspaceId: deps.workspaceId });
  const page = await deps.postRepo.findBySlug({ workspaceId: deps.workspaceId, slug: config.privacyPolicyUrl.slice(1) });
  assert.ok(page, 'bootstrap must create and link a stored Page');
  // A bare inner-HTML Page receives the real CMS shell and conditional consent assets.
  // Authored loader tags survive OFF mode and must not be planted by this fixture.
  const proof = await addRouteContent({ deps, slug: 'consent-proof', title: 'Consent proof', kind: 'page',
    html: '<main>Consent proof</main>' });
  await deps.postRepo.save({ ...proof, templateChoice: '' });
  const app = createApp(deps);
  const auditApp = createApp(deps, { consentAudit: true });
  const service = createSiteConsentService({ ports: { ...siteConsentPorts({ deps }),
    // Keep the production audit routes/rendering, changing only transport to avoid a listening socket.
    renderPage: async ({ path: url }) => {
      const response = await dispatchHttpRequest({ app: auditApp, method: 'GET', url });
      return { html: response.body, ok: response.status === 200, truncated: false };
    },
  } });
  const principalId = await deps.ownerPrincipalId;
  const publish = async (_required: Record<string, never>, _optional = {}) => {
    const draft = await service.saveDraft({ principalId, config: { ...config, enabled: true }, expectedDraftId: null });
    await service.publish({ principalId, draftId: draft.revision.id, expectedPublishedId: null });
    return draft.revision.id;
  };
  return { deps, app, service, config, page, principalId, publish };
}

/** Normal CMS creation and HTML seeding, shared with bootstrap's own store implementation. */
export async function addRouteContent({ deps, slug, title, kind = 'page', html }: {
  deps: MemoryDeps; slug: string; title: string; kind?: 'page' | 'post'; html?: string;
}, _optional = {}) {
  const { post } = await createPost({ deps: { repo: deps.postRepo, reservedSegments: RESERVED_SEGMENTS, clock: deps.clock },
    input: { workspaceId: deps.workspaceId, id: deps.idGen.newId(), slug, title, kind, status: 'published' } });
  if (html !== undefined) await deps.pagesHtmlStore({ workspaceId: deps.workspaceId, postId: post.id }).ensureHtmlFormat({ seedHtml: html });
  const saved = await deps.postRepo.findById({ workspaceId: deps.workspaceId, id: post.id });
  assert.ok(saved);
  return saved;
}

/** Read the emitted banner link with scripts disabled, then follow it through the same public app. */
export async function followBannerPrivacy({ app }: { app: ReturnType<typeof createApp> }, _optional = {}) {
  const source = await dispatchHttpRequest({ app, method: 'GET', url: '/consent-proof' });
  assert.equal(source.status, 200);
  const dom = new JSDOM(source.body);
  let href: string;
  try {
    const links = dom.window.document.querySelectorAll<HTMLAnchorElement>('#jini-consent a[href^="/"]');
    assert.equal(links.length, 1, 'one local privacy link must be present in the actual banner');
    href = links[0]!.getAttribute('href')!;
    assert.match(href, /^\/[a-z0-9-]+\/?$/);
  } finally { dom.window.close(); }
  return { href, response: await dispatchHttpRequest({ app, method: 'GET', url: href }) };
}
