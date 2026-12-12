/** Temporary structural policy shared by Tovu's loopback listeners. Callers own credentials. */
export type LocalAccess = 'open' | 'locked';
type Admission = {
  boundOrigin: string;
  remoteAddress: string | undefined;
  rawHeaders: readonly string[];
  allowSameOrigin: boolean;
  expectsJson: boolean;
};
type Verdict = { ok: true } | { ok: false; status: 403 | 415; code: string };
export interface LocalAccessPort {
  check(required: Admission, optional?: Record<string, never>): Verdict;
}

export function launchCookieName({ port }: { port: number }, _optional = {}) {
  return `tovu_launch_${port}`;
}

export function isLoopbackAddress({ address }: { address: string | undefined }, _optional = {}) {
  if (!address) return false;
  if (address === '::1') return true;
  const ip = address.replace(/^::ffff:/i, '');
  return /^127(?:\.\d{1,3}){3}$/.test(ip) && ip.split('.').every(part => Number(part) <= 255);
}

export const localAccess: LocalAccessPort = {
  check({ boundOrigin, remoteAddress, rawHeaders, allowSameOrigin, expectsJson }, _optional = {}) {
    const denied = { ok: false, status: 403, code: 'LOCAL_ACCESS_REFUSED' } as const;
    if (!isLoopbackAddress({ address: remoteAddress })) return denied;
    // Match the advertised spelling. Parsing the request with URL would normalize aliases.
    const authority = /^https?:\/\/([^/?#@]+)$/i.exec(boundOrigin)?.[1]?.toLowerCase();
    if (!authority) return denied;
    const headers = new Map<string, string>();
    for (let i = 0; i < rawHeaders.length; i += 2) {
      const key = rawHeaders[i]!.toLowerCase();
      if (!['host', 'origin', 'sec-fetch-site', 'content-type'].includes(key)) continue;
      if (headers.has(key) || rawHeaders[i + 1] === undefined) return denied;
      headers.set(key, rawHeaders[i + 1]!);
    }
    if (headers.get('host')?.toLowerCase() !== authority) return denied;
    const origin = headers.get('origin');
    if (origin !== undefined && (!allowSameOrigin || origin.toLowerCase() !== boundOrigin.toLowerCase())) return denied;
    const site = headers.get('sec-fetch-site');
    if (site !== undefined && site !== 'same-origin' && site !== 'none') return denied;
    if (expectsJson && headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
      return { ok: false, status: 415, code: 'JSON_REQUIRED' };
    }
    return { ok: true };
  },
};
