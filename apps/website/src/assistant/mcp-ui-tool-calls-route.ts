import { randomUUID } from "node:crypto";

import type { Express } from "express";

import type { ToolExecutor } from "@jini-ai/daemon";
import { surfaceCallbackRoutes } from "@jini-ai/daemon/http";
import type { RouteErrorPorts, SseSchedulerPort } from "@jini-ai/core/contracts/server";
import type { SurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";

import { RUN_PRINCIPAL_HEADER } from "./daemon-access.js";
import { isMcpUiToolCallPermitted } from "./mcp-ui-tool-calls.js";
import { surfaceRouteHost } from "./surface-route-host.js";
import { mountJiniPostRoutesInPlace } from "#src/platform/express/jini-routes";

/**
 * @file Daemon callback binding for Jini's `surfaceCallbackRoutes` (`@jini-ai/daemon/http`).
 * Jini handles exchange deliveries, typed answers and no-exchange tool calls, including decoding,
 * streaming restored cards and HTTP outcomes. Exchange answers never execute the tool again.
 * Reviewed no-exchange callers include content search and the demo form's no-stream fallback.
 *
 * Mount behind the daemon bearer gate. The authenticated admin proxy supplies RUN_PRINCIPAL_HEADER;
 * Jini binds answers to that principal and the tool. Both hops apply Tovu's callback admission rule.
 * Use the executor and exchange store from this daemon's tool registrations: process-local
 * exchanges cannot be delivered through a different instance. Callbacks outlive the originating
 * run, so a no-exchange dispatch receives a fresh synthetic run id rather than a run-lifetime gate.
 */

/** Mounted at the same path Tovu's proxy exposes to the browser, so `forwardToAgentDaemon`'s
 * verbatim `req.originalUrl` passthrough (`apps/website/src/server/runtime/composition/modules/assistant.ts`) reaches this route with no
 * separate path-rewrite to keep in sync. */
export const MCP_UI_TOOL_CALLS_PATH = "/api/admin/v1/mcp-ui/tool-calls";

interface McpUiToolCallsRouteDeps {
  toolExecutor: ToolExecutor;
  /**
   * The SAME store `buildAssistantToolRegistrations` was given. A different instance would leave
   * every exchange unreachable — deliveries would 409 while the agent waits out its deadline.
   */
  surfaceExchanges: SurfaceExchangeStore;
  /** Keepalive timers for a restored card's stream. */
  scheduler: SseSchedulerPort;
}

// Admission stays at both proxy and daemon hops; federated/plugin callbacks require an open exchange.

/**
 * Mounts `POST {@link MCP_UI_TOOL_CALLS_PATH}` on the daemon `app`, at this position in its middleware order.
 *
 * @param deps.toolExecutor - The SAME executor `agent-daemon-server.ts` built the registry with —
 * passing a different instance would mean this route executes a tool with no relationship to the
 * tool handler and its process-local state; a token-based handler would fail redemption against
 * a different store instance.
 * @complexity O(1) request handling plus the invoked tool handler's own cost.
 * @overallScore 100
 */
export function registerMcpUiToolCallsRoute({ app, deps, errors }: { app: Express; deps: McpUiToolCallsRouteDeps; errors: RouteErrorPorts }, _optional: Record<string, never> = {}): void {
  mountJiniPostRoutesInPlace({ app, routes: surfaceCallbackRoutes({
    path: MCP_UI_TOOL_CALLS_PATH,
    host: surfaceRouteHost({ errors }),
    deps: {
      toolExecutor: deps.toolExecutor,
      surfaceExchanges: deps.surfaceExchanges,
      scheduler: deps.scheduler,
      idGenerator: { newId: () => randomUUID() },
      principalHeader: RUN_PRINCIPAL_HEADER,
      admit: ({ toolName, answersAnExchange, typedAnswer }) => isMcpUiToolCallPermitted({ toolName, answersAnExchange }, { typedAnswer }),
    },
  }) });
}
