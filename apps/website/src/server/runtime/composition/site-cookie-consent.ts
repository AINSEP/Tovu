/** @file Composition for declared-script consent and the server analytics gate. */
import type { Request } from 'express';
import type { RawContribution, RegionResolver } from '@jini-ai/core/contracts/site/cookie-consent';
import type { LoadPluginContributions } from '#src/features/agent-plugins/lifecycle';
import { PAGEVIEW_SCRIPT_DECLARATION } from '#src/features/analytics/pageview-client';
import { loadSiteConsentBridges, loadSiteConsentScripts, loadSiteRegionResolvers } from '@jini-ai/cookie-consent/site/region-plugins';
import { reportConsentPluginFailure } from '#src/features/consent/host-bindings';
import type { RouteDeps } from '#src/server/routes/types';
import { readSiteAnalyticsProof, siteReceiptAllowsAnalytics } from '../../inbound/public-http/middleware/site-cookie-consent.js';
import type { SiteCookieConsentDeps } from '@jini-ai/core/contracts/headless/site-cookie-consent';

/** Region readers are re-read at most once a minute, so switching a host plugin on or off applies
 * without a restart and a page view never waits on the plugin directory. */
const REGION_TTL_MS = 60_000;

/**
 * `TOVU_CONSENT_INGRESS` names the host plugin in front of this server (e.g. `cloudflare`); only
 * its region readers are trusted. `TOVU_CONSENT_REGION_HEADER` (older setting) still works as one
 * more trusted header. Neither set = strict for everyone (Fly, Electron).
 * @complexity O(1); region readers load lazily.
 */
export function createSiteCookieConsentDeps(
  { workspaceId, loadContributions }: { workspaceId: string; loadContributions: LoadPluginContributions },
  { env = process.env, nowMs = Date.now }: { env?: NodeJS.ProcessEnv; nowMs?: () => number } = {},
): SiteCookieConsentDeps {
  const ingress = env.TOVU_CONSENT_INGRESS?.trim() || undefined;
  const legacyHeader = env.TOVU_CONSENT_REGION_HEADER?.trim() || undefined;
  let cached: { at: number; value: Promise<readonly RegionResolver[]> } | undefined;
  let bridges: { at: number; value: Promise<readonly RawContribution[]> } | undefined;
  let scripts: { at: number; value: ReturnType<typeof loadSiteConsentScripts> } | undefined;
  return {
    scriptDeclarations: () => {
      if (scripts && nowMs() - scripts.at < REGION_TTL_MS) return scripts.value;
      // The site's own pageview sender is declared beside plugin scripts, so one consent rule covers both.
      const value = loadSiteConsentScripts({ workspaceId, loadContributions })
        .then(loaded => ({ ...loaded, scripts: [PAGEVIEW_SCRIPT_DECLARATION, ...loaded.scripts] }));
      scripts = { at: nowMs(), value };
      return scripts.value;
    },
    browserPlugins: () => {
      if (bridges && nowMs() - bridges.at < REGION_TTL_MS) return bridges.value;
      bridges = { at: nowMs(), value: loadSiteConsentBridges({ workspaceId, loadContributions, reportFailure: reportConsentPluginFailure }) };
      return bridges.value;
    },
    regionResolvers: () => {
      if (cached && nowMs() - cached.at < REGION_TTL_MS) return cached.value;
      cached = { at: nowMs(), value: loadSiteRegionResolvers({ workspaceId, loadContributions, reportFailure: reportConsentPluginFailure }, { ingress, legacyHeader }) };
      return cached.value;
    },
  };
}

/** Replace the visitor analytics proof/delivery ports with the cookie-consent reading of the same rule:
 * a server receipt for an analytics grant under the current policy. Excluded visitors are never captured.
 * @complexity O(cookie header) plus one policy read per call. */
export function bindCookieConsentAnalyticsGate(
  { deps }: { deps: RouteDeps },
  { isExcluded = async () => false }: { isExcluded?: (required: { request: Request }) => Promise<boolean> } = {},
): void {
  deps.visitorAnalyticsProof = async ({ request }) => {
    try { return await isExcluded({ request }) ? undefined : await readSiteAnalyticsProof({ deps, req: request }); }
    catch { return undefined; }
  };
  // Rechecked at delivery: a withdrawn (retired) or forged receipt, or one from before the latest
  // publication, no longer counts.
  deps.visitorAnalyticsDeliveryAllowed = async ({ proof }) => {
    try { return await siteReceiptAllowsAnalytics({ deps, proof }); }
    catch { return false; }
  };
}
