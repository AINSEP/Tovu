import { formatErrorForLog } from '@jini-ai/core';
import { TOVU_ERROR_REDACTION_OPTIONS } from '@tovu/contracts/secret-redaction';
/** Electron-main adapter: Jini owns HTTP/SDK hosting, the desktop table owns tool behavior. */
import { createMcpHttpToolServerRuntime, startMcpHttpToolServer, type McpHttpToolServerHandle } from '@jini-ai/mcp';
import { startCapabilityDelivery } from '@jini-ai/mcp/federation/hosted';
import { createServer } from 'node:http';
import { localAccess, type LocalAccess } from '@tovu/contracts/local-access';
import { randomBytes } from 'node:crypto';
import { assertLoopbackAdminUrl } from './desktop-auth.ts';
import { createSitesMcpToolHost, type ToolContext } from './sites-mcp-tools.ts';
import { DESKTOP_MCP_URL_ENV, DESKTOP_MCP_TOKEN_ENV, DESKTOP_MCP_HANDOFF_ENV, SITES_MCP_SERVER_ID } from './sites-mcp-identity.ts';

type ReadLocalAccess = () => LocalAccess;

/** Keep Jini's listener lifecycle and SDK dispatch intact on both start paths. */
function admittedStart({ readLocalAccess }: { readLocalAccess: ReadLocalAccess }): typeof startMcpHttpToolServer {
  return async (required, options = {}) => {
    let host: McpHttpToolServerHandle | undefined;
    host = await startMcpHttpToolServer(required, {
      ...options,
      createHttpServer: listener => createServer((request, response) => {
        const refuse = (status: number) => {
          response.writeHead(status, { 'Cache-Control': 'no-store', Connection: 'close' }).end();
        };
        if (!host) return refuse(503);
        const admission = localAccess.check({
          boundOrigin: new URL(host.url).origin,
          remoteAddress: request.socket.remoteAddress,
          rawHeaders: request.rawHeaders,
          allowSameOrigin: false,
          expectsJson: request.method === 'POST',
        });
        if (!admission.ok) return refuse(admission.status);
        if (readLocalAccess() !== 'open') return listener(request, response);

        // Installed MCP authenticates synchronously, then passes this request to the SDK
        // after reading the body. Restore caller headers before that continuation runs.
        const original = request.headers.authorization;
        try {
          request.headers.authorization = `Bearer ${host.token}`;
          listener(request, response);
        } finally {
          if (original === undefined) delete request.headers.authorization;
          else request.headers.authorization = original;
        }
      }),
    });
    return host;
  };
}

/** Start the owning main's endpoint without a launcher, keyring or saved connection.
 * @example const bridge = await startDesktopMcpHttp({ context }, { warn });
 * @throws Listener errors for the main's best-effort startup/retry policy.
 * @complexity O(tool count) setup; dispatch cost belongs to each existing tool handler.
 */
export async function startDesktopMcpHttp({ context }: { context: ToolContext },
  { warn, readLocalAccess = () => 'open' }: { warn?: (message: string) => void; readLocalAccess?: ReadLocalAccess } = {},
): Promise<McpHttpToolServerHandle & { env: Record<string, string> }> {
  // Keep listener startup best-effort: an unavailable tools host degrades tools, not site boot.
  const table = createSitesMcpToolHost({ context });
  const host = await admittedStart({ readLocalAccess })({ name: SITES_MCP_SERVER_ID, version: '1', tools: table.tools, resolveBaseUrl: () => '' }, { warn });
  return { ...host, env: { [DESKTOP_MCP_URL_ENV]: host.url, [DESKTOP_MCP_TOKEN_ENV]: host.token },
    async close(required, optional = {}) { await host.close(required, optional); await table.drain({}); },
  };
}

/** One main owns one listener, shared by every site it spawns. Startup errors warn and retry
 * in the background; an attaching main never calls this supplier for someone else's server.
 * @example const runtime = createDesktopMcpHttpRuntime({ context, warn });
 * @complexity O(1) state; per-call work belongs to the table/HTTP host.
 */
export function createDesktopMcpHttpRuntime({ context, warn }: { context: ToolContext; warn: (required: { message: string }) => void },
  { start, fetch: fetchImpl = globalThis.fetch, readLocalAccess = () => 'open' }: {
    start?: typeof startDesktopMcpHttp; fetch?: typeof fetch; readLocalAccess?: ReadLocalAccess;
  } = {},
): { environment(required: Record<string, never>, optional?: Record<string, never>): Promise<Record<string, string>>;
  connectSite(required: { adminUrl: string; onExit: (required: { listener: () => void }) => void }, optional?: Record<string, never>): void;
  close(required: Record<string, never>, optional?: Record<string, never>): Promise<void> } {
  const table = createSitesMcpToolHost({ context });
  const handoffToken = randomBytes(32).toString('hex');
  const disconnects = new Set<() => void>();
  let stopped = false;
  // The factory runs behind a best-effort boundary so startup errors do not refuse site boot
  // during the preparation/release handoff. Jini owns listener retries once available.
  const warnListener = (message: string) => warn({ message });
  const runtime = Promise.resolve().then(() => createMcpHttpToolServerRuntime({
    name: SITES_MCP_SERVER_ID, version: '1', tools: table.tools, resolveBaseUrl: () => '',
  }, {
    warn: warnListener,
    start: start ? () => start({ context }, { warn: warnListener, readLocalAccess }) : admittedStart({ readLocalAccess }),
  })).catch(error => {
    warn({ message: `tovu-desktop: desktop tools host unavailable for this application release. ${formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS)}` });
    return undefined;
  });
  return {
    async environment(required, optional = {}) {
      if (stopped) return {};
      const capability = await (await runtime)?.capability(required, optional);
      if (stopped) return {};
      return { [DESKTOP_MCP_HANDOFF_ENV]: handoffToken,
        ...(capability ? { [DESKTOP_MCP_URL_ENV]: capability.url, [DESKTOP_MCP_TOKEN_ENV]: capability.token } : {}) };
    },
    connectSite({ adminUrl, onExit }, _optional = {}) {
      if (stopped) return;
      // Endpoint policy stays here: a loopback admin URL and this one fixed path, checked before any
      // delivery exists. Jini only POSTs to the endpoint it is handed and never follows a redirect.
      const endpoint = new URL('/internal/desktop-mcp-capability', assertLoopbackAdminUrl({ adminUrl }));
      let delivery: ReturnType<typeof startCapabilityDelivery> | undefined;
      let exited = false;
      const disconnect = () => { exited = true; delivery?.disconnect({}); disconnects.delete(disconnect); };
      disconnects.add(disconnect);
      onExit({ listener: disconnect });
      if (exited) return;
      // Delivery retries belong to the same Jini runtime that repairs the listener. Only this
      // spawning main has the handoff token. Attaching windows never call connectSite.
      delivery = startCapabilityDelivery({ endpoint, handoffToken, host: runtime, fetch: fetchImpl,
        // A fixed string: the cause may name a path or port, and nothing here may carry a token.
        onUnavailable: () => { warn({ message: 'tovu-desktop: desktop capability recovery unavailable for this application release.' }); },
      });
    },
    async close(required, optional = {}) {
      stopped = true;
      for (const disconnect of disconnects) disconnect();
      await (await runtime)?.close(required, optional);
      await table.drain({});
    },
  };
}
