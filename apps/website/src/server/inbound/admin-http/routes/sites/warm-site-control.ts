/** Warm children delegate Sites management to the original dev host, never own another pool. */
import { respondToApiError } from "#src/server/error-mapping/respond";
import type { Express, Response } from 'express';
import { requestLoopbackHttp } from '@jini-ai/platform/net';
import { failureReporterOf, sendAdminFailure } from "#src/server/inbound/shared/admin-failure";
import type { SiteBinding } from '@jini-ai/core/contracts/site/platform-site-dir';
import { resolveCheckoutRoot } from '#src/platform/site-dir/product-root';
import { resolveDevTls, resolveDevTlsCertPaths } from '#src/platform/dev-host/dev-tls';
import { DEV_WARM_SITE_CONTROL_MS } from '#src/platform/dev-host/warm-site-timeouts';

/** Preserve the child's actual serving binding in a host-owned listing. O(sites) time/space. */
export function warmSiteListing({ snapshot, binding }: { snapshot: Record<string, unknown>; binding: SiteBinding }, _options = {}) {
  const sites = Array.isArray(snapshot.sites) ? snapshot.sites as Array<{ name: string }> : [];
  return { ...snapshot, currentSite: { ...binding, listed: sites.some(site => site.name === binding.name) },
    sites: sites.map(site => ({ ...site, active: site.name === binding.name })) };
}

/** Relay only this resource after the ordinary admin session gate. Forward the original cookies,
 * so the host still authenticates/authorizes its own port-keyed session; no session is copied or
 * minted for a different site. The child subsequently authenticates on its own port as usual.
 * @returns True when this child delegates management; false for the host and every non-dev boot.
 * @complexity O(response bytes), bounded to 1 MiB and a per-operation timeout by the local HTTP adapter.
 */
export function registerWarmSiteControl({ app, binding, workspaceId }: { app: Express; binding: SiteBinding; workspaceId: string },
  { env = process.env }: { env?: NodeJS.ProcessEnv } = {}): boolean {
  const origin = env.TOVU_DEV_WARM_CONTROL_URL;
  const hostWorkspace = env.TOVU_DEV_WARM_CONTROL_WORKSPACE;
  if (env.TOVU_DEV_WARM_SITES !== '1' || !origin || !hostWorkspace) return false;
  const tls = resolveDevTls(resolveDevTlsCertPaths({ repoRoot: resolveCheckoutRoot({}) }), { env });
  const prefix = `/api/admin/v1/workspaces/${encodeURIComponent(workspaceId)}/system/sites`;
  app.use(prefix, async (req, res) => {
    try {
      const suffix = req.originalUrl.slice(prefix.length);
      const target = `${origin}/api/admin/v1/workspaces/${encodeURIComponent(hostWorkspace)}/system/sites${suffix}`;
      const timeoutMs = req.method === 'POST' && /\/activate\/?(?:\?|$)/.test(suffix) ? DEV_WARM_SITE_CONTROL_MS : 55_000;
      // express.json() leaves `{}` on every request it skips, GET included. The loopback client sends a
      // GET body unframed, so the host would read it as the start of a second request and answer 400.
      const relaysBody = !['GET', 'HEAD'].includes(req.method) && req.body !== undefined;
      // The transport dials numeric loopback, but the host admits only its configured authority.
      const reply = await requestLoopbackHttp({ url: target, method: req.method,
        headers: { host: new URL(origin).host, cookie: req.headers.cookie ?? '', 'content-type': 'application/json' },
        ...(relaysBody ? { body: JSON.stringify(req.body) } : {}),
      }, { certificate: tls.credentials?.cert, timeoutMs });
      sendHostReply({ res, reply, suffix, method: req.method, binding });
    } catch (error) {
      try {
        sendAdminFailure({ res, error, reporter: failureReporterOf({ res }) }, { operation: 'warm-sites:control', message: 'The dev site manager is unavailable. Return to the original dev server.' });
      } catch { /* Keep the original failure path if diagnostics fail. */
        console.warn('tovu dev: warm site management host is unavailable.', '[diagnostic unavailable]');
        respondToApiError({ res, code: 'SERVICE_UNAVAILABLE', message: 'The dev site manager is unavailable. Return to the original dev server.' }, { status: 503 });
      }
    }
  });
  return true;
}

/** Answer the child's request with the host's reply: previews as bytes, the listing re-bound to this child.
 * @complexity O(reply bytes).
 */
function sendHostReply(
  { res, reply, suffix, method, binding }: { res: Response; reply: Awaited<ReturnType<typeof requestLoopbackHttp>>; suffix: string; method: string; binding: SiteBinding },
  _options = {},
): void {
  // Set-Cookie is intentionally not relayed: those are the host's credentials, never this
  // child's. Session renewal remains at each origin's ordinary auth endpoints.
  if (/\/preview(?:\?|$)/.test(suffix) && reply.status === 200) {
    res.status(200).type(reply.contentType ?? 'image/png').send(reply.body);
    return;
  }
  const snapshot = JSON.parse(reply.body.toString('utf8')) as Record<string, unknown>;
  // A refusal is not a catalog snapshot and must not acquire this child's site details.
  const isListing = reply.status === 200 && method === 'GET' && (suffix === '' || suffix.startsWith('?'));
  res.status(reply.status).json(isListing ? warmSiteListing({ snapshot, binding }) : snapshot);
}
