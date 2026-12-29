/** A supervised local site binds IPv4 loopback but advertises this name. Admission accepts only the
 * advertised spelling, so its entrypoint and the parent that calls it must both read it from here. */
export const LOCAL_SITE_ADVERTISED_HOST = 'localhost';

/** The origin a supervised local site accepts requests for. @complexity O(1). */
export function localSiteOrigin(
  { scheme, port }: { scheme: string; port: number },
  _options = {},
): string {
  return `${scheme}://${LOCAL_SITE_ADVERTISED_HOST}:${port}`;
}

/** Publish the site's selected listener to its tool host and inherited daemon environment.
 * Explicit CLI host/port selections win over inherited values; wildcard binds use localhost.
 * @complexity O(1); writes one environment variable and returns the same origin.
 */
export function pinSiteListenerOrigin(
  { scheme, host, port }: { scheme: 'http' | 'https'; host: string | undefined; port: number },
  { env = process.env }: { env?: NodeJS.ProcessEnv } = {},
): string {
  const hostname = host && host !== '0.0.0.0' && host !== '::' ? host : 'localhost';
  const authorityHost = hostname.includes(':') ? `[${hostname}]` : hostname;
  const origin = `${scheme}://${authorityHost}:${port}`;
  env.TOVU_SITE_LISTENER_ORIGIN = origin;
  return origin;
}

/** Read the pinned listener selected before composition. Direct composition callers fall back to
 * the same PORT/TLS inputs as the entrypoint; public registrations do not use this dev fallback.
 * @throws TypeError for an invalid pinned URL, rather than silently mailing links to another server.
 * @complexity O(1), one native URL parse.
 */
export function readSiteListenerOrigin(
  { fallbackScheme }: { fallbackScheme: "http" | "https" },
  { env = process.env }: { env?: NodeJS.ProcessEnv } = {},
): URL {
  return new URL(siteListenerOriginValue({ env, fallbackScheme: () => fallbackScheme }));
}

/** Preserve the configured spelling and defer TLS discovery until a fallback is needed. */
export function siteListenerOriginValue(
  { env, fallbackScheme }: { env: NodeJS.ProcessEnv; fallbackScheme: () => 'http' | 'https' },
): string {
  return env.TOVU_SITE_LISTENER_ORIGIN ?? `${fallbackScheme()}://localhost:${Number(env.PORT ?? 3000)}`;
}

/** Origin preserves the configured spelling. The socket bind independently determines reuse. */
export interface SiteListener { origin: string; address: string }

export function bindSiteListener(
  { server, host, scheme }: { server: Pick<import("node:net").Server, "address">; host: string | undefined; scheme: "http" | "https" },
  _options = {},
): SiteListener {
  const bound = server.address();
  if (!bound || typeof bound === "string") throw new Error("Expected a bound TCP site listener");
  return { address: bound.address, origin: pinSiteListenerOrigin({ host, scheme, port: bound.port }) };
}
