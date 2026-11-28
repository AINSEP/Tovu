import type { Request } from "express";
import type { Clock as ClockPort, UUID } from "@jini-ai/core/primitives";

import { loadAnalyticsProviders } from "@jini-ai/agent-plugins/site/analytics-provider-registry";
import type { LoadPluginContributions } from "#src/features/agent-plugins/lifecycle";
import { type AnalyticsForwarderCredential, ANALYTICS_FORWARDER_CONTRACT, ANALYTICS_INGEST_HOOK_CONTRACT, asAnalyticsForwarderModule, asAnalyticsIngestHook, createAnalyticsForwarderRegistry } from "@jini-ai/analytics";
import { ANALYTICS_PROVIDERS_TTL_MS, cacheAnalyticsProviders, createAnalyticsForwarding, createPluginAnalyticsHooks } from "@jini-ai/analytics/site/forwarding";
import { warnAnalytics } from "#src/features/analytics/warn";
import type { AnalyticsIngestRouteDeps } from "@jini-ai/analytics/site/jini-adapters";
import type { HttpClientPort } from "#src/platform/http/ports";
import type { RouteDeps } from "#src/server/routes/types";
import { readSiteVisitorConsent } from "../../inbound/public-http/middleware/site-cookie-consent.js";

/**
 * @file Composition glue for analytics vendor forwarding (`.cloud-coord/analytics-DESIGN.md`):
 * `buildAnalyticsProviders` is what the real root (`deps.ts`) puts on `RouteDeps`, and
 * `analyticsProviderRouteDeps` is what `createApp` adds to the public beacon route. The consent
 * decision uses the same published consent owner as the public runtime.
 */

/** The analytics package's contracts/validators/registry and this product's manifest filenames, for the plugin loader. */
const analyticsProviderPorts = {
  forwarders: { contract: ANALYTICS_FORWARDER_CONTRACT, filename: "tovu-analytics-forwarders.json", validate: asAnalyticsForwarderModule },
  hooks: { contract: ANALYTICS_INGEST_HOOK_CONTRACT, filename: "tovu-analytics-hooks.json", validate: asAnalyticsIngestHook },
  createForwarderRegistry: () => createAnalyticsForwarderRegistry(),
};

/**
 * The real root's `analyticsProviders`: plugin providers and vendor credentials (both cached per TTL) from the
 * custom-credential store, and the guarded egress client adapted to the engine's object-shaped port.
 * @complexity O(1) at build; loads are lazy and cached.
 */
export function buildAnalyticsProviders(
  required: {
    workspaceId: UUID;
    loadContributions: LoadPluginContributions;
    clock: Pick<ClockPort, "nowMs">;
    /** `resolveCustomCredentialByLabel` bound to the site's credential repo + sealer. */
    findCredential: (required: { workspaceId: UUID; label: string }) => Promise<{ baseUrl: string; connection: { token: string; username?: string } } | null>;
    httpClient: HttpClientPort;
  },
  _optional: Record<string, never> = {},
): NonNullable<RouteDeps["analyticsProviders"]> {
  const { workspaceId, loadContributions, clock, findCredential, httpClient } = required;
  const resolve = async ({ label }: { label: string }, _optional = {}): Promise<AnalyticsForwarderCredential | null> => {
    const resolved = await findCredential({ workspaceId, label });
    if (!resolved) return null;
    const { token, username } = resolved.connection;
    return { token, baseUrl: resolved.baseUrl, ...(username ? { username } : {}) };
  };
  // A beacon is high-volume: decrypt a vendor key at most once per TTL per label. A rotated key
  // takes effect within the TTL; a failed lookup is not cached (the next beacon retries).
  const credentials = new Map<string, { at: number; value: Promise<AnalyticsForwarderCredential | null> }>();
  return {
    load: cacheAnalyticsProviders({ load: () => loadAnalyticsProviders({ workspaceId, loadContributions, analytics: analyticsProviderPorts }), clock, warn: (message) => warnAnalytics({ message }) }),
    resolveCredential: ({ label }) => {
      const now = clock.nowMs();
      const hit = credentials.get(label);
      if (hit && now - hit.at < ANALYTICS_PROVIDERS_TTL_MS) return hit.value;
      const value = resolve({ label });
      credentials.set(label, { at: now, value });
      value.catch(() => { if (credentials.get(label)?.value === value) credentials.delete(label); });
      return value;
    },
    httpClient: { send: ({ request }) => httpClient.send(request) },
  };
}

/**
 * Beacon-route additions: per-request forwarders and the plugin `beforeIngest` chain. Empty when
 * the root supplied no providers (hermetic root), keeping the built-in-only, hook-free path.
 * @complexity O(1) at registration.
 */
export function analyticsProviderRouteDeps(
  routeDeps: RouteDeps,
  _optional: Record<string, never> = {},
): Pick<AnalyticsIngestRouteDeps<Request>, "forwarders" | "hooks" | "vendorHooksAllowed"> {
  const providers = routeDeps.analyticsProviders;
  if (!providers) return {};
  return {
    forwarders: createAnalyticsForwarding<unknown>({
      workspaceId: routeDeps.workspaceId,
      config: routeDeps.analyticsConfig,
      loadProviders: providers.load,
      // Owner decision 2026-11-23: when the visitor's analytics consent is not 'full', nothing is forwarded to any
      // analytics provider (no anonymous-level tier for vendors) — pinned by `__tests__/analytics-consent-off.pin.unit.test.ts`.
      // These general forwarders have no anonymous-level contract.
      // Consent gate: when the visitor has not allowed full analytics (consent off, or only the
      // anonymous level), nothing is forwarded to any vendor. Pinned by
      // `composition/__tests__/analytics-consent-off.pin.unit.test.ts`.
      consentAllowsAnalytics: async ({ request }) => (await readSiteVisitorConsent({ deps: routeDeps, req: request as Request })).analyticsLevel === 'full',
      resolveCredential: providers.resolveCredential,
      httpClient: providers.httpClient,
      warn: (message) => warnAnalytics({ message }),
    }),
    hooks: createPluginAnalyticsHooks({ loadProviders: providers.load, warn: (message) => warnAnalytics({ message }) }),
    vendorHooksAllowed: async ({ request }) => (await readSiteVisitorConsent({ deps: routeDeps, req: request })).analyticsLevel === 'full',
  };
}
