import { createSiteConsentRuntime } from '@jini-ai/cookie-consent/site/runtime';
import type { Express } from 'express';
import type { RouteDeps } from '#src/server/routes/types';
import { REGION_COOKIE } from '@jini-ai/cookie-consent/contract';
import { createTovuSiteConsentHost, createTovuSiteConsentRegistration } from '#src/server/runtime/composition/site-consent-http';

/** Public declared-script assets, published context, receipts and plugin admission.
 * Documents receive asset contributions during construction; public responses are never scanned. */
export const CONSENT_ENDPOINT = '/_consent';
export const CONSENT_LOADER_SRC = '/_consent/load.js';

/** Bind one shared lifecycle to Tovu's routes, storage, themes and composed error reporter. */
const runtime = createSiteConsentRuntime({
  host: createTovuSiteConsentHost({}),
  config: {
    endpoint: CONSENT_ENDPOINT, pluginBase: `${CONSENT_ENDPOINT}/p`, extensionSrc: '/_consent/extensions.min.js', loaderSrc: CONSENT_LOADER_SRC,
    regionCookieName: REGION_COOKIE, legacyCookieName: 'jini_consent',
    exportUnavailableWarning: 'Cookie preferences could not be loaded. This published copy has no cookie banner.',
    staticExportHeader: 'X-Tovu-Static-Export', diagnosticsPath: '/_jini/browser-analytics/site/diagnostics.js',
    receiptBodyLimit: '4kb', pluginBodyLimit: '256kb',
  },
});

export const {
  siteConsentPlugins, readSiteVisitorConsent, siteReceiptAllowsAnalytics, readSiteAnalyticsProof,
  siteConsentDocumentAssets, siteConsentExportAssets,
} = runtime;

/** Each Express app binds its own registration ports; publication remains shared across mounts. */
export function applySiteCookieConsent({ app, ...input }: {
  app: Express; deps: RouteDeps; consent: NonNullable<RouteDeps['cookieConsent']>;
}, optional: Parameters<typeof runtime.applySiteCookieConsent>[1] = {}): void {
  runtime.applySiteCookieConsent({ ...input, registration: createTovuSiteConsentRegistration({ app }) }, optional);
}
