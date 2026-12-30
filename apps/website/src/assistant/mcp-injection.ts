/**
 * Host transport adapter: eligible CLIs use in-process HTTP; stdio remains the prelaunch fallback.
 * @file ADR-049 Decision 2 — resolves the `jini-mcp` bin `@jini-ai/daemon`'s `AgentExecutor` spawns
 * as a CLI-injected MCP server, so a spawned coding-agent CLI (Claude Code today — the one def
 * whose `externalMcpInjection` is `'claude-mcp-json'`) can reach Tovu's own registered tools
 * (`tool-registrations.ts`) through the daemon's `/api/delegated-tool-calls` route, instead of
 * only its own native filesystem/shell tools.
 *
 * Resolved via `require.resolve("@jini-ai/mcp")` + a sibling-path walk, NOT
 * `require.resolve("@jini-ai/mcp/dist/bin/serve.js")` directly: the package's `exports` map only
 * declares `"."` (`./dist/index.js`) — `bin` entries are outside that map, so Node's strict
 * subpath resolution rejects a direct `require.resolve` of the bin script with
 * `ERR_PACKAGE_PATH_NOT_EXPORTED` even though the file is really on disk (verified against
 * `@jini-ai/mcp@0.1.2`). Resolving the package's one exported entry point and walking to
 * `bin/serve.js` as a plain filesystem path sidesteps the exports map entirely — this is a path
 * string handed to `spawn`, never itself passed back through `require`/`import`.
 *
 * The bridge requires a per-run credential bound to its run's principal and bridge routes.
 * The proxy's boot-wide token trusts a caller-supplied principal header and must never be handed
 * to a model-driven bridge. Missing credentials would leave every delegated callback unauthenticated.
 */
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { McpJsonInjectionOptions } from "@jini-ai/daemon";
import * as httpMcp from "@jini-ai/mcp";

const require = createRequire(import.meta.url);

/** The site connector has its own entry in the CLI settings shared by desktop and other hosts. */
export const SITE_MCP_SERVER_NAME = "tovu-site";

/** Library-only HTTP surface; eligible runs prepare their own listener. */
type HttpMcpModule = Pick<typeof import("@jini-ai/mcp"), "assembleRunToolHost" | "startMcpHttpToolServer"> & {
  readonly MCP_HTTP_SESSION_MODE_SUPPORTED?: boolean;
};

/** The process facts that decide how the bridge is launched; injectable so both runtimes are testable. */
interface BridgeRuntime {
  /** Injectable library seam; no MCP listener or tool assembly until an eligible run prepares HTTP. */
  readonly loadHttpMcp?: () => Promise<HttpMcpModule>;
  readonly execPath: string;
  /** `process.versions.electron`: set whenever this process is the Electron binary, even as Node. */
  readonly electronVersion: string | undefined;
  readonly env: Readonly<Record<string, string | undefined>>;
}

const currentRuntime = (): BridgeRuntime => ({
  execPath: process.execPath,
  electronVersion: process.versions.electron,
  env: process.env,
});

/**
 * @param required.mintRunCredential - Mints the bridge's per-run credential.
 *   Required, with no fallback to the proxy's boot-wide token: that token makes a caller's principal
 *   header trusted, which a model-driven bridge must never be.
 */
export function resolveMcpJsonInjection(
  { daemonUrl, mintRunCredential }: { daemonUrl: string; mintRunCredential: (runId: string) => string }, { runtime = currentRuntime() }: { runtime?: BridgeRuntime } = {},
): McpJsonInjectionOptions {
  const entryPoint = require.resolve("@jini-ai/mcp");
  const script = join(dirname(entryPoint), "bin", "serve.js");
  // Inside the desktop app `execPath` is the Tovu Electron binary, which boots as a GUI app unless
  // ELECTRON_RUN_AS_NODE is set: the bridge then never speaks MCP, Claude times it out, and the run
  // has zero Tovu tools. Jini's agent env allowlist strips this process's own copy
  // before the CLI spawns the bridge, so it has to travel on the bridge entry itself.
  const underElectron = runtime.electronVersion !== undefined || runtime.env.ELECTRON_RUN_AS_NODE !== undefined;
  return {
    command: runtime.execPath,
    args: [script],
    // The marker env makes the bridge tag each delegated result so the shared correlation can match it to its run.
    env: { JINI_DELEGATED_RESULT_MARKERS: "1", ...(underElectron ? { ELECTRON_RUN_AS_NODE: "1" } : {}) },
    daemonUrl,
    federationRefresh: true,
    credential: ({ runId }) => mintRunCredential(runId),
    prepareHttp: async ({ runId }, options = {}) => {
      const mcp = runtime.loadHttpMcp ? await runtime.loadHttpMcp() : httpMcp;
      // The integration owner adds session mode. Until then retain the working stdio path;
      // stateless HTTP would silently lose published definitions and paged results.
      if (!("MCP_HTTP_SESSION_MODE_SUPPORTED" in mcp) || mcp.MCP_HTTP_SESSION_MODE_SUPPORTED !== true) {
        throw new Error("MCP HTTP session support unavailable");
      }
      const assembled = await mcp.assembleRunToolHost({ runId, resolveBaseUrl: () => daemonUrl }, {
        credential: mintRunCredential(runId), delegatedResultMarkers: true, federationRefresh: true, ...options,
      });
      const httpOptions = { ...assembled.options, sessionMode: true, warn: (message: string) => console.warn(`[assistant-mcp] ${message}`) };
      return mcp.startMcpHttpToolServer(assembled.required, httpOptions);
    },
  };
}
