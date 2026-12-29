/** Tovu's filesystem, Express, theme and diagnostics ports for the public consent lifecycle. */
import { createHash, randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import express, { type Express, type Request, type Response, type NextFunction } from 'express';
import type { ConsentReply, ConsentRequestFacts, SiteConsentRuntimeHost, SiteConsentRegistrationPorts } from '@jini-ai/cookie-consent/site/runtime';
import { consentRateLimitKey, createConsentFileRecords, createNodeConsentFiles } from '@jini-ai/cookie-consent/node';
import { createNodeAtomicFilesystem, writeJsonFileAtomic } from '@jini-ai/platform/fs';
import { describeErrorForLog } from '@jini-ai/core/model-facing-tool-errors';
import { TOVU_ERROR_REDACTION_OPTIONS } from '@tovu/contracts/secret-redaction';
import { isLoopbackRenderRequest } from '#src/server/inbound/public-http/middleware/render-theme-override';
import { failureReporterOf, reportServerFailure } from '#src/server/inbound/shared/failure-recording';
import { createRateLimiter, resolveClientIp } from '#src/contracts/core/rate-limit/rate-limit';
import { NO_THEME_ID } from '#src/contracts/core/theme-ids';
import { resolveActiveTheme } from '#src/features/theme/active-theme';
import type { RouteDeps } from '#src/server/routes/types';
import { isStaticExportRequest } from '../../inbound/public-http/routes/site/pages/request-policy.js';
import { CONSENT_RECEIPTS_DIR_NAME, CONSENT_SAVE_PROFILE, readSiteConsentPolicy, resolveSiteConsentOrigin } from '../../inbound/public-http/middleware/site-consent.js';
import { asyncRoute } from '../../../platform/express/async-route.js';
import { browserDiagnosticsEnabled, siteBrowserDiagnosticsBridge, siteBrowserDiagnosticsModule } from '@jini-ai/observability/browser-diagnostics';
import { TELEMETRY_CONSENT } from './telemetry-consent.js';

type DocumentDeps = Pick<RouteDeps, 'cookieConsent' | 'consentAdapters'> & Partial<Pick<RouteDeps, 'settingsRepo' | 'workspaceId' | 'observability'>>;
type Host = SiteConsentRuntimeHost<RouteDeps, Request, Response, DocumentDeps>;

/** Mount the receipt endpoint (with Tovu's rate limit and the site's file store). */
/** The site's receipt files: the same directory the old engine and readiness's storage check use. */
const openReceiptStore: Host['openReceiptStore'] = ({ deps }, _optional = {}) =>
  createConsentFileRecords({ directory: path.join(deps.siteBinding.dir, CONSENT_RECEIPTS_DIR_NAME), files: createNodeConsentFiles({
    atomicWrite: async ({ filePath, data }, { createParent, mode, refuseSymlink }) => (
      createParent ? await fs.promises.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 }) : undefined,
      writeJsonFileAtomic({ filePath, data, fs: createNodeAtomicFilesystem({}, {}) }, { mode, refuseSymlink })
    ),
  }) });

/** Only requested facts touch Express: off-mode consent must not read a cookie or resolve an origin. */
const requestFacts = ({ request }: { request: Request }, _optional = {}): ConsentRequestFacts => ({
  header: ({ name }) => request.get(name), get ip() { return request.ip ?? null; }, get secure() { return request.secure; },
  get origin() { return resolveSiteConsentOrigin({ request }); }, get originalUrl() { return request.originalUrl; },
  get method() { return request.method; }, get path() { return request.path; },
  get body() { return Buffer.isBuffer(request.body) ? request.body : new Uint8Array(); },
  // Why: an export of a chosen theme renders through the same loopback app a screenshot does, but its
  // pages are published to real visitors, so they keep the banner.
  get preview() { return isLoopbackRenderRequest({ response: request.res }) && !isStaticExportRequest(request); },
  get exporting() { return isStaticExportRequest(request); },
});

const replyPorts = ({ response }: { response: Response }, _optional = {}): ConsentReply => ({
  status: ({ code }) => void response.status(code), type: ({ contentType }) => void response.type(contentType),
  set: ({ name, value }) => void response.set(name, value), setHeader: ({ name, value }) => void response.setHeader(name, value), json: ({ body }) => void response.json(body),
  send: ({ body }) => void response.send(typeof body === 'string' ? body : Buffer.from(body)),
  end: ({ body }) => void response.end(body), cookie: ({ name, value, options }) => void response.cookie(name, value, options),
  clearCookie: ({ name, options }) => void response.clearCookie(name, options),
});

/** The package exports this formatter only from its root. Load it on asset-mount failures,
 * since visitor reads share this host and never format an asset-mount warning. */
const formatAssetError: Host['formatError'] = ({ error }) => {
  const { formatErrorForLog }: Pick<typeof import('@jini-ai/core'), 'formatErrorForLog'> = createRequire(import.meta.url)('@jini-ai/core');
  return formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS);
};

/** Bind Express here; Jini receives separate operations with no app or `use` convention. */
export function createTovuSiteConsentRegistration({ app }: { app: Express }, _optional = {}): SiteConsentRegistrationPorts<Request, Response> {
  const raw = ({ bodyLimit, handle }: Parameters<SiteConsentRegistrationPorts<Request, Response>['mountCollector']>[0], _optional = {}) => [
    express.raw({ type: () => true, limit: bodyLimit }),
    (request: Request, response: Response, next: NextFunction) => handle({ request, response, next }),
  ] as const;
  return {
    mountGet: ({ path, handle }) => void app.get(path, (request, response, next) => handle({ request, response, next })),
    mountReceiptPost: input => void app.post(input.path, ...raw(input)),
    mountCollector: input => void app.use(input.path, ...raw(input)),
    mountReadiness: ({ handle }) => void app.use(asyncRoute({ handler: async (request, response, next) => handle({ request, response, next }) })),
  };
}

/** These are host adapters only; routing, publication and receipt orchestration live in Jini. */
export function createTovuSiteConsentHost(_required: Record<string, never>, _optional = {}): Host {
  return {
    schedule: ({ run, delayMs }) => ((timer) => () => clearTimeout(timer))(setTimeout(run, delayMs)),
    readPolicy: readSiteConsentPolicy, nowMs: ({ deps }) => deps.clock.nowMs(), openReceiptStore,
    createLimiter: ({ deps, purpose }) => createRateLimiter({ profile: purpose === 'receipt' ? CONSENT_SAVE_PROFILE : { windowSeconds: 60, max: 120, burst: 20 }, clock: deps.clock }),
    // The receipts' key (an IPv6 /64), so rotating addresses inside one network shares one budget.
    rateLimitKey: ({ request }) => consentRateLimitKey({ address: resolveClientIp(request) }), receiptId: () => randomBytes(24).toString('base64url'),
    loadClient: () => fs.readFileSync(createRequire(import.meta.url).resolve('@jini-ai/cookie-consent/client.min.js')),
    hashClient: ({ body }) => createHash('sha256').update(body).digest('hex'),
    loadExtension: () => fs.readFileSync(path.join(path.dirname(createRequire(import.meta.url).resolve('@jini-ai/cookie-consent/client.min.js')), 'extensions.min.js')),
    request: requestFacts, reply: replyPorts,
    theme: ({ deps }) => ({ readThemeId: deps.resolveActiveThemeId?.bind(deps), resolveTheme: required => resolveActiveTheme({ deps, ...required }), noThemeId: NO_THEME_ID }),
    diagnosticsEnabled: ({ deps }) => browserDiagnosticsEnabled({ observability: deps.observability, consentSetting: TELEMETRY_CONSENT }, deps),
    diagnosticsContribution: () => ({ id: siteBrowserDiagnosticsBridge.id, kind: siteBrowserDiagnosticsBridge.kind, src: siteBrowserDiagnosticsBridge.src }),
    diagnosticsModule: () => siteBrowserDiagnosticsModule,
    attachAssets: ({ response, assets }) => void (response.locals.siteConsentAssets = assets),
    reportFailure: ({ response, error, operation }) => reportServerFailure({ error, operation }, { reporter: failureReporterOf({ res: response }) }),
    diagnosticFailure: ({ operation }) => console.error(operation === 'consent:save' ? '[consent] save failed' : operation === 'consent:public-context' ? '[consent] public context unavailable' : '[consent] static loader unavailable', '[diagnostic unavailable]'),
    formatError: formatAssetError,
    warn: ({ asset, diagnostic }) => console.warn(asset === 'client' ? '[consent] The cookie preferences client could not be loaded. Its browser route is disabled.' : '[consent] The cookie preferences extensions could not be loaded. Their browser route is disabled.', diagnostic),
    policyFailure: ({ error }) => console.warn('[consent] Cookie preferences could not refresh. The last loaded preferences remain in use; a later request will try again:', describeErrorForLog({ err: error })),
    declarationFailure: () => console.warn('[consent] Plugin scripts could not refresh. The last loaded scripts remain in use; a later request will try again.'),
  };
}
