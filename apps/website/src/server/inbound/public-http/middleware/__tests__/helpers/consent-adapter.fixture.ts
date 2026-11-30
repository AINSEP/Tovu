import type { TestContext } from 'node:test';
import { siteConsentDocumentAssets } from '../../site-cookie-consent.js';
import { pageShell } from '../../../http/site/render/document-shell.js';
import { AUTOMATIC, consentRuntimeFixture, openConsentBrowser } from './consent-runtime.fixture.js';

/** Raw optional scripts/remote frames require reload, so isolate the revocable adapter contract.
 * The page still uses production document construction, context, durable receipts and npm bundles. */
export async function adapterConsentBrowser({ t }: { t: TestContext }, options: Parameters<typeof openConsentBrowser>[1] = {}) {
  const f = await consentRuntimeFixture({ t }, { consent: {
    regionResolvers: async () => [], scriptDeclarations: async () => ({ scripts: [], problems: [] }),
  } });
  f.app.get('/adapter-only', async (request, response) => {
    const documentAssets = await siteConsentDocumentAssets({ deps: f.deps, request,
      scripts: AUTOMATIC.map(src => ({ src })) });
    response.type('html').send(pageShell({ title: 'Adapter consent proof', theme: null,
      body: '<main>Adapter lifecycle</main>', documentAssets }));
  });
  const browser = await openConsentBrowser({ fixture: f, t }, { ...options, page: '/adapter-only' });
  return { ...browser, fixture: f };
}
