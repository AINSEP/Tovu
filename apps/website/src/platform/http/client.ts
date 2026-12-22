// Jini implementation: packages/platform/src/http/guarded/client.ts
/** Tovu HTTP wiring: Jini owns address checks, deadlines, redirects, and response bounds. */
import {
  createHttpClient as createGuardedHttpClient,
  createNodeGuardedHttpPorts,
  defaultPlatformMessages,
  EgressRefusedError,
} from "@jini-ai/platform/http/guarded";
import {
  type GuardedClock,
  type DnsResolver,
  type EgressPolicy,
} from "@jini-ai/core/contracts/runtime";
import type { HttpClientPort as JiniHttpClientPort } from "@jini-ai/core/primitives";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { trackHttpClient } from "@jini-ai/diagnostics/observability";
import { type ObservabilityPort } from "@jini-ai/core/contracts/observability";
import type { HttpClientPort, HttpResponse, HttpTransportAdapter } from "./ports.js";

// GitHub rejects otherwise valid authenticated requests without a User-Agent with a bare 403.
// Keep an honest product identifier here; a live package-version read adds filesystem/layout
// coupling to every outbound request for a header that can be bumped with the package version.
const DEFAULT_USER_AGENT = "Tovu/0.1.0";
export const EGRESS_REFUSED_MESSAGE = "egress to the requested host was refused by this site's outbound network policy";

/** Outbound calls slower than this get a log line, as do failed and throttled ones. */
const SLOW_OUTBOUND_MS = 3_000;

// Host only: paths, queries and URL credentials can carry tokens and personal data.
function logOutbound({ url, outcome, startedAt }: { url: string; outcome: string; startedAt: number }): void {
  const host = URL.canParse(url) ? new URL(url).host : "unknown";
  console.warn(`[outbound] ${host} ${outcome} ${Math.round(performance.now() - startedAt)}ms`);
}

async function sendLogged(
  { url, send }: { url: string; send: () => Promise<HttpResponse> },
): Promise<HttpResponse> {
  const startedAt = performance.now();
  try {
    const response = await send();
    if (response.status >= 400 || performance.now() - startedAt >= SLOW_OUTBOUND_MS) {
      logOutbound({ url, outcome: String(response.status), startedAt });
    }
    return response;
  } catch (error) {
    logOutbound({ url, outcome: `failed (${describeErrorForLog({ err: error })})`, startedAt });
    throw error;
  }
}

/** Keeps the existing request ABI and host refusal copy without exposing internal DNS details.
 * Only the neutral fallback is replaced; explicit safe hostname/classification messages survive.
 * Per-call redirect refusal reaches Jini so credential probes cannot inherit follow-redirect policy.
 * Operational errors propagate unchanged, and the refusal keeps Jini's exported class identity.
 */
function toTovuHttpClient({ client }: { client: JiniHttpClientPort }): HttpClientPort {
  return {
    async send(request, options = {}) {
      try {
        return await sendLogged({ url: request.url, send: () => client.send({ request }, options) });
      } catch (error) {
        if (error instanceof EgressRefusedError && error.callerSafeMessage === defaultPlatformMessages.egressRefused()) {
          throw new EgressRefusedError({ message: error.message }, { callerSafeMessage: EGRESS_REFUSED_MESSAGE });
        }
        throw error;
      }
    },
  };
}

/** Optional collaborators every client constructor accepts. `observability` records one outbound
 * call per send (scheme/host/port and status only — never path, query or headers); omitted or the
 * no-op port, the guarded client is returned unwrapped. */
export interface HttpClientOptions { observability?: ObservabilityPort; }

function observed({ client }: { client: JiniHttpClientPort }, { observability }: HttpClientOptions): JiniHttpClientPort {
  return observability ? trackHttpClient({ client, observability }) : client;
}

/** Adapts existing transport/consumer contracts without exposing an unguarded client.
 * Inject DNS and clock ports for deterministic guard checks; native defaults perform no I/O here.
 * @example createHttpClient({ transport, policy }, { dns, clock })
 */
export function createHttpClient(
  { transport, policy }: { transport: HttpTransportAdapter; policy: EgressPolicy },
  optional: { dns?: DnsResolver; clock?: GuardedClock } & HttpClientOptions = {}
): HttpClientPort {
  const native = createNodeGuardedHttpPorts({});
  const client = createGuardedHttpClient({
    transport: { requestPinned: ({ request, peer }) => transport.requestPinned(request, peer) },
    policy,
    dns: optional.dns ?? native.dns,
    clock: optional.clock ?? native.clock,
    userAgent: DEFAULT_USER_AGENT,
  });
  return toTovuHttpClient({ client: observed({ client }, optional) });
}

/** Binds Tovu's egress policy and user agent to the native pinned transport.
 * @param options Optional observability port (see {@link HttpClientOptions}). */
export function createDefaultHttpClient({ policy }: { policy: EgressPolicy }, options: HttpClientOptions = {}): HttpClientPort {
  const native = createNodeGuardedHttpPorts({});
  const client = createGuardedHttpClient({ ...native, policy, userAgent: DEFAULT_USER_AGENT });
  return toTovuHttpClient({ client: observed({ client }, options) });
}
