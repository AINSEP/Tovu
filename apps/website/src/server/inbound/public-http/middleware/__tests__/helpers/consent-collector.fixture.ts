import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { Request } from 'express';
import { createNoopTracker } from '@jini-ai/diagnostics/observability';
import type { ConsentPluginContribution } from '@jini-ai/core/contracts/headless/site-cookie-consent';
import type { ConsentAnalyticsProof } from '@jini-ai/core/contracts/site/cookie-consent';
import type { RouteDeps } from '#src/server/routes/types';
import { dispatchHttpRequest } from '#src/server/__tests__/helpers/in-process-http';
import { bindCookieConsentAnalyticsGate } from '#src/server/runtime/composition/site-cookie-consent';
import { adapterConsentBrowser } from './consent-adapter.fixture.js';
import { ORIGIN } from './consent-runtime.fixture.js';

/** Preserve the consent cookie captured when work began, independent of later browser writes. */
export function frozenRequest({ cookie }: { cookie: string }, _optional = {}): Request {
  return { get: (name: string) => name.toLowerCase() === 'cookie' ? cookie : undefined } as unknown as Request;
}

/** Fake only the collector's final effect; admission uses the mounted Express/Jini HTTP owner. */
export async function collectorConsentFixture({ t }: { t: TestContext },
  options: Parameters<typeof adapterConsentBrowser>[1] = {}) {
  const browser = await adapterConsentBrowser({ t }, options);
  const f = browser.fixture;
  const deliveries: { path: string; body: string; analyticsLevel: string | undefined }[] = [];
  const captures: string[] = [];
  const base = '/_consent/p/collector-fixture';
  const contribution: ConsentPluginContribution = {
    adapter: { id: 'collector-fixture', kind: 'consent-adapter', category: 'analytics', src: `${base}/adapter.mjs` },
    http: { path: base, handle: async ({ path, body, analyticsLevel }) => {
      deliveries.push({ path, body: Buffer.from(body).toString('utf8'), analyticsLevel });
      return { status: 202, body: '' };
    } },
  };
  // Mount after document boot: these witnesses exercise the HTTP/detached boundary, not module import.
  f.deps.consentAdapters = () => [contribution];
  f.deps.visitorTracker = { ...createNoopTracker({}), capture: ({ name }, _optional = {}) => { captures.push(name); } };
  f.deps.idGen = { newId: () => 'collector-visitor' };
  bindCookieConsentAnalyticsGate({ deps: f.deps });
  const collect = ({ headers = {} }: { headers?: Record<string, string> }, _options = {}) => dispatchHttpRequest({
    app: f.app, method: 'POST', url: `${base}/collect`, body: Buffer.from('{"event":"page-view"}'),
    headers: { origin: ORIGIN, cookie: browser.dom.window.document.cookie, 'content-type': 'application/json', ...headers },
  });
  return { ...f, browser, deliveries, captures, collect };
}

/** Hold at the public delivery port, then call the unchanged production binding with the same proof.
 * This is a controlled dispatch boundary, not an assertion about a vendor's private queue or timers. */
export function deferredDelivery({ deps, t }: { deps: RouteDeps; t: TestContext }, _optional = {}) {
  const allowed = deps.visitorAnalyticsDeliveryAllowed;
  assert.ok(allowed);
  const proofs: ConsentAnalyticsProof[] = [];
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  t.after(release);
  return { release, proofs, deps: { ...deps,
    visitorAnalyticsDeliveryAllowed: async ({ proof }: { proof: ConsentAnalyticsProof }, _options = {}) => {
      proofs.push(proof);
      await gate;
      return allowed({ proof });
    },
  } };
}
