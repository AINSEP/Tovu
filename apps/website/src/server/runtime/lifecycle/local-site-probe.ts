import type { probeLoopbackHttp } from "@jini-ai/platform/net";
import { requestLoopbackHttp } from "@jini-ai/platform/net";
import { orFallback } from "@jini-ai/core/errors/idioms";

/** Readiness probe for a local site child. The shared loopback probe connects by IPv4 address and
 * lets Node derive Host from that address, which the child's admission refuses; this one connects the
 * same way but names the URL's own authority. A redirect, refusal or transport error is not ready.
 * @complexity O(response bytes), bounded by the request helper's size and deadline limits.
 */
export const probeLocalSite: typeof probeLoopbackHttp = async ({ url }, { certificate, timeoutMs = 1500 } = {}) => {
  return orFallback({ work: async () => {
    const response = await requestLoopbackHttp({ url, method: "GET", headers: { host: new URL(url).host } }, { certificate, timeoutMs });
    return response.status === 200;
  }, fallback: false, step: "Probe a local site" });
};
