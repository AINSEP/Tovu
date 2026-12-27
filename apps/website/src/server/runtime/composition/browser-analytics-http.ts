import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { failureReporterOf, reportServerFailure } from "../../inbound/shared/failure-recording.js";
import { markTerminalResponse } from "../../inbound/shared/request-admissions.js";
/** @file Same-origin provider delivery, admitted by the site's existing consent owner. */
import express, { type Express, type Request, type Response } from 'express';
import { getEffective } from '@jini-ai/core/settings';
import { readSiteVisitorConsent } from '../../inbound/public-http/middleware/site-cookie-consent.js';
import type { RouteDeps } from '#src/server/routes/types';
import { createRateLimiter, resolveClientIp } from '#src/contracts/core/rate-limit/rate-limit';
import { resolveSiteConsentOrigin } from '../../inbound/public-http/middleware/site-consent.js';
import { currentCredential } from '../../inbound/admin-http/dev-auth.js';
import { TELEMETRY_CONSENT } from './telemetry-consent.js';
import { receiveBrowserDiagnostics } from '@jini-ai/observability/browser-diagnostics';

/** Require a same-origin browser POST; never trust a caller's chosen upstream URL. O(1). */
function sameOrigin({ request }: { request: Request }, _options = {}): boolean {
  try { return new URL(request.get('origin') ?? '').origin === resolveSiteConsentOrigin({ request }); }
  catch { return false; }
}

/** Assets are inert until imported by the bridge. Site collection requires full analytics permission;
 * admin collection follows the operator setting, independently of the public banner. O(1) reads. */
export function applyBrowserAnalyticsHttp({ app, deps }: { app: Express; deps: RouteDeps }, { reporter }: { reporter?: Pick<ErrorReporter, "record"> } = {}): void {
  const limiter = createRateLimiter({ profile: { windowSeconds: 60, max: 120, burst: 20 }, clock: deps.clock });
  app.use('/_jini/browser-analytics', express.raw({ type: () => true, limit: '256kb' }), async (request, response, next) => {
    const surface = request.path.split('/')[1];
    if (surface !== 'site' && surface !== 'admin') { next(); return; }
    response.setHeader('Cache-Control', 'private, no-store');
    try {
      if (request.path === '/site/diagnostics') await dispatchBrowserDiagnostics({ request, response, deps, surface: 'site', limiter });
      else await dispatchBrowserAnalyticsHttp({ request, response, deps, surface, limiter });
    } catch (error) {
      const { errorId } = reportServerFailure({ error, operation: 'browser-analytics.collect' }, {
        reporter: reporter ?? failureReporterOf({ res: response }), res: response,
      });
      markTerminalResponse({ res: response }, { errorId });
      if (response.headersSent) { response.destroy(); return; }
      response.setHeader('x-tovu-error-id', errorId);
      response.status(502).end();
    }
  });
}

type CollectionRequest = { request: Request; deps: RouteDeps; surface: 'site' | 'admin'; limiter: ReturnType<typeof createRateLimiter> };
type BrowserDispatch = CollectionRequest & { response: Response };

async function dispatchBrowserAnalyticsHttp(required: BrowserDispatch, _options = {}): Promise<void> {
  const { request, response, deps, surface } = required;
  const fullPath = '/_jini/browser-analytics' + request.path;
  const contribution = deps.browserAnalytics?.({ surface }).find(item => item.http && fullPath.startsWith(item.http.path + '/'));
  if (!contribution?.http) { response.status(404).end(); return; }
  if (request.method !== 'GET') {
    const refusal = await collectionRefusal(required);
    if (refusal) { response.status(refusal).end(); return; }
  }
  await deliver({ request, response, http: contribution.http, fullPath });
}

async function dispatchBrowserDiagnostics(required: BrowserDispatch, _options = {}): Promise<void> {
  const { request, response, deps } = required;
  if (request.method !== 'POST') { response.status(404).end(); return; }
  const refusal = await collectionRefusal(required);
  if (refusal) { response.status(refusal).end(); return; }
  await deliver({ request, response, http: { path: '/_jini/browser-analytics/site', handle: input => receiveBrowserDiagnostics(input, { deps: { settingsRepo: deps.settingsRepo, workspaceId: deps.workspaceId, observability: deps.observability, consentSetting: TELEMETRY_CONSENT } }) }, fullPath: '/_jini/browser-analytics/site/diagnostics' });
}

async function collectionRefusal({ request, deps, surface, limiter }: CollectionRequest, _options = {}): Promise<403 | 429 | undefined> {
  if (!(await collectionAllowed({ request, deps, surface }))) return 403;
  if (!(await limiter.check({ key: resolveClientIp(request) })).allowed) return 429;
}

/** No cookie or proof crosses the provider port. Failed policy/setting reads deny delivery. O(1). */
async function collectionAllowed({ request, deps, surface }: {
  request: Request; deps: RouteDeps; surface: 'site' | 'admin';
}, _options = {}): Promise<boolean> {
  if (!sameOrigin({ request })) return false;
  // Generic browser contributions cannot enforce anonymous restrictions; explicit anonymous
  // adapters use the consent plugin collector, which carries their server-owned analytics level.
  if (surface === 'site') return (await readSiteVisitorConsent({ deps, req: request })).analyticsLevel === 'full';
  if ((await currentCredential({ deps, req: request }))?.kind !== 'session') return false;
  return (await getEffective({ deps: { repo: deps.settingsRepo }, ...TELEMETRY_CONSENT, scopeContext: { workspaceId: deps.workspaceId } }))?.value === true;
}

/** Forward only the bounded bytes and media type; browser cookies remain inside the host. O(body). */
async function deliver({ request, response, http, fullPath }: {
  request: Request; response: Response; http: NonNullable<import('@jini-ai/core/contracts/observability').BrowserAnalyticsContribution['http']>; fullPath: string;
}, _options = {}): Promise<void> {
  const result = await http.handle({ method: request.method, path: fullPath.slice(http.path.length),
    body: Buffer.isBuffer(request.body) ? request.body : new Uint8Array(), contentType: request.get('content-type') ?? 'application/octet-stream' });
  if (result.contentType) response.setHeader('Content-Type', result.contentType);
  if (request.method === 'GET' && result.cacheControl) response.setHeader('Cache-Control', result.cacheControl);
  response.status(result.status).end(result.body);
}
