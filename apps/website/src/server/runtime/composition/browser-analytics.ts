/** @file Browser analytics composition: the plugin contributes code; existing consent owns release. */
import type { Express } from 'express';
import { captureHtmlResponse } from '@jini-ai/http-kit/html-response';
import { getEffective } from '@jini-ai/core/settings';
import { injectBrowserAnalytics } from '@jini-ai/analytics/product';
import { TELEMETRY_CONSENT } from './telemetry-consent.js';
import type { RouteDeps } from '#src/server/routes/types';
import { createServerLogger } from '#src/platform/observability/server-logger';
import { redactedFailureText } from '#src/platform/failure-text';

const logger = createServerLogger({ event: 'admin.analytics-consent' });

/** All admin delivery variants (SEA, file, Vite proxy) share the existing bounded HTML capture.
 * Metrics denial is off, matching server telemetry; public cookieless decisions belong to Jini
 * consent. Read per response so a later admin page observes a changed owner setting. O(HTML bytes).
 */
export function applyAdminBrowserAnalytics({ app, deps }: { app: Express; deps: RouteDeps }, _optional = {}): void {
  // Public metadata only: never send the contribution's source, key or endpoint here.
  app.get('/_jini/browser-analytics', (req, res) => {
    const surface = req.query.surface === 'admin' ? 'admin' : 'site';
    res.setHeader('Cache-Control', 'no-store');
    res.json((deps.browserAnalytics?.({ surface }) ?? []).flatMap(item => item.configuration ? [item.configuration.revision] : []));
  });
  app.use(['/admin', '/admin/*'], (_req, res, next) => {
    if (!deps.browserAnalytics) { next(); return; }
    captureHtmlResponse({ response: res, transform: async ({ body }) => {
      if (res.statusCode >= 400 || res.getHeader('Content-Encoding')) return body;
      let allowed = false;
      try { allowed = (await getEffective({ deps: { repo: deps.settingsRepo }, ...TELEMETRY_CONSENT, scopeContext: { workspaceId: deps.workspaceId } }))?.value === true; }
      catch (error) {
        // A failed consent read never enables browser telemetry.
        // Consent is unknown, so keep delivery off and put the reason only in the server log.
        logger.warn({ message: 'Could not read consent for browser analytics' }, { meta: { diagnostic: redactedFailureText({ error }) } });
      }
      const html = injectBrowserAnalytics({ html: body.toString('utf8'), surface: 'admin', delivery: 'live',
        contributions: deps.browserAnalytics?.({ surface: 'admin' }) ?? [], consent: { hasChoice: allowed, analytics: allowed } });
      res.setHeader('Cache-Control', 'private, no-store');
      res.removeHeader('Content-Length'); res.removeHeader('ETag');
      return Buffer.from(html);
    } });
    next();
  });
}
