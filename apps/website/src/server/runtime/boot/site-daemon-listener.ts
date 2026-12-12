import { createServer, type RequestListener } from 'node:http';
import { reserveBootListener } from '@jini-ai/devops/local-dev';
import { stopServingWithinGrace } from '@jini-ai/server/shutdown';

import { isLoopbackAddress } from '@tovu/contracts/local-access';
import { checkLocalSocket, isDaemonCallback } from '../../inbound/shared/local-admission.js';

/** Give a LAN-bound site a reachable private callback without changing its public origin.
 * Loopback listeners are reused; otherwise bind an ephemeral IPv4 loopback HTTP listener to
 * the same site's private handlers. All callers still pass the existing authenticated peer gate.
 * @param required Public listener origin and the serving site's composed request handler.
 * @returns Callback origin and idempotent bounded close, owned by the site's boot/shutdown path.
 * @throws Listener bind errors; no alternate host or unauthenticated transport is attempted.
 * @complexity O(1) time/space; at most one extra socket per LAN-bound site, no process or timer loop.
 * @example const callback = await startSiteDaemonListener({ publicOrigin, handler: app });
 */
export async function startSiteDaemonListener(
  { publicOrigin, handler, address }: { publicOrigin: string; handler: RequestListener; address?: string },
  _options: Record<string, never> = {},
): Promise<{ origin: string; close(): Promise<void> }> {
  if (isLoopbackAddress({ address })) return { origin: publicOrigin, close: async () => {} };
  const server = createServer((request, response) => {
    // This callback socket serves native daemon requests only, before any route body parser.
    const path = request.url?.split('?', 1)[0];
    if (!path || !isDaemonCallback({ path })) { response.writeHead(404).end(); return; }
    const refusal = checkLocalSocket({ req: request, path });
    if (refusal) { response.writeHead(refusal.status).end(); return; }
    handler(request, response);
  });
  const port = await reserveBootListener({ server, port: 0, bindHost: '127.0.0.1' });
  let closing: Promise<void> | undefined;
  return { origin: `http://127.0.0.1:${port}`,
    close() {
      closing ??= stopServingWithinGrace({ server, workers: [] });
      return closing;
    },
  };
}
