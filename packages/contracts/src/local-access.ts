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

const ADMISSION_HEADERS = ['host', 'origin', 'sec-fetch-site', 'content-type'];

/** The admission headers, or `undefined` when one repeats or has no value: an ambiguous request. */
function admissionHeaders({ rawHeaders }: { rawHeaders: readonly string[] }, _optional = {}): Map<string, string> | undefined {
  const headers = new Map<string, string>();
  for (let i = 0; i < rawHeaders.length; i += 2) {
    const key = rawHeaders[i]!.toLowerCase();
    if (!ADMISSION_HEADERS.includes(key)) continue;
    if (headers.has(key) || rawHeaders[i + 1] === undefined) return undefined;
    headers.set(key, rawHeaders[i + 1]!);
  }
  return headers;
}

/** Whether the browser-supplied provenance headers allow this request. */
function provenanceAllowed(
  { headers, boundOrigin, allowSameOrigin }: { headers: Map<string, string>; boundOrigin: string; allowSameOrigin: boolean },
  _optional = {},
): boolean {
  const origin = headers.get('origin');
  if (origin !== undefined && (!allowSameOrigin || origin.toLowerCase() !== boundOrigin.toLowerCase())) return false;
  const site = headers.get('sec-fetch-site');
  return site === undefined || site === 'same-origin' || site === 'none';
}

/** The bound origin's authority as advertised, lowercased; `undefined` for anything but a bare origin. */
function boundAuthority({ boundOrigin }: { boundOrigin: string }, _optional = {}): string | undefined {
  // Match the advertised spelling. Parsing the request with URL would normalize aliases.
  return /^https?:\/\/([^/?#@]+)$/i.exec(boundOrigin)?.[1]?.toLowerCase();
}

function isJsonContentType({ contentType }: { contentType: string | undefined }, _optional = {}): boolean {
  return contentType?.split(';', 1)[0]?.trim().toLowerCase() === 'application/json';
}

export const localAccess: LocalAccessPort = {
  check({ boundOrigin, remoteAddress, rawHeaders, allowSameOrigin, expectsJson }, _optional = {}) {
    const denied = { ok: false, status: 403, code: 'LOCAL_ACCESS_REFUSED' } as const;
    if (!isLoopbackAddress({ address: remoteAddress })) return denied;
    const authority = boundAuthority({ boundOrigin });
    if (!authority) return denied;
    const headers = admissionHeaders({ rawHeaders });
    if (!headers || headers.get('host')?.toLowerCase() !== authority) return denied;
    if (!provenanceAllowed({ headers, boundOrigin, allowSameOrigin })) return denied;
    if (expectsJson && !isJsonContentType({ contentType: headers.get('content-type') })) {
      return { ok: false, status: 415, code: 'JSON_REQUIRED' };
    }
    return { ok: true };
  },
};
