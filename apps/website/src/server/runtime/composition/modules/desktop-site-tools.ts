/** Desktop runs keep their own chat; this adapter lends them the serving site's gated tools. */
import { randomUUID } from "node:crypto";
import type { Principal, ToolDescriptor } from "@jini-ai/core";
import { ClientFacingError, type ServerRoute } from "@jini-ai/core/contracts/server";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { createHostToolSessions, registerHostToolSessionRoutes, HOST_TOOL_SESSIONS_PATH } from "@jini-ai/daemon/http";
import type { ToolExecutor } from "@jini-ai/daemon";
import { runWithDaemonCallContext } from "@jini-ai/daemon/daemon-call-context";
import type { Express, RequestHandler, Router } from "express";
import type { RouteDeps } from "#src/server/routes/types";
import { requireAdminSession } from "#src/server/inbound/admin-http/dev-auth";
import { getAuthedCredentialKind, getAuthedPrincipal } from "#src/server/inbound/admin-http/admin-request-auth";
import { adminBrowserWriteOrigin } from "#src/server/inbound/shared/admin-route-mount-support";
import { DESKTOP_MCP_ID } from "#src/assistant/desktop-mcp-runtime";
import type { AssistantServerFederation } from "./assistant-server-federation.js";
import { daemonRouteHost, mountJiniRoutes, NO_OPERATION_TRACKING } from "#src/platform/express/jini-routes";

export const DESKTOP_SITE_TOOLS_PATH = "/api/admin/v1/assistant/desktop-site-tools";
const GRANT_TTL_MS = 5 * 60 * 1000;
type DesktopSiteToolDeps = Parameters<typeof requireAdminSession>[0] & Pick<RouteDeps, "ownerPrincipalId">;
type SiteCalls = AssistantServerFederation["daemonCalls"];

function forbidden(_required: Record<string, never>, _optional = {}): never {
  throw new ClientFacingError({ apiError: { code: "FORBIDDEN", message: "desktop site tool scope is unavailable" } });
}

/** Only a real owner session may lend this site to desktop. An API key cannot mint a grant. */
function ownerSessionGate({ deps }: { deps: DesktopSiteToolDeps }, _optional = {}): RequestHandler {
  return (_req, res, next) => {
    void deps.ownerPrincipalId.then(ownerId => {
      if (getAuthedCredentialKind(res) !== "session" || getAuthedPrincipal(res).id !== ownerId) {
        res.status(403).json({ error: { code: "FORBIDDEN", message: "an owner session is required" } });
        return;
      }
      next();
    }).catch(next);
  };
}

/** Desktop federation would call back into its own host. Frontend tools require a site tab. */
function supportedSiteTool({ tool }: { tool: ToolDescriptor }, _optional = {}): boolean {
  return tool.metadata?.mcpSource?.id !== DESKTOP_MCP_ID && !/^(?:page\.|chat\.|admin\.)/.test(tool.id);
}

/** Capture discovery once; recheck the serving catalog on each execution so OFF still takes effect.
 * The existing site executor remains the owner of permission, confirmation, audit and recovery.
 * No browser attachment or conversation context is borrowed from a different site's chat. */
function siteGrantExecutor({ calls, descriptors }: { calls: SiteCalls; descriptors: readonly ToolDescriptor[] }, _optional = {}): ToolExecutor {
  const ids = new Set(descriptors.map(tool => tool.id));
  return {
    ...calls.executor,
    execute: async (call, options) => {
      if (!ids.has(call.toolId)) forbidden({});
      const current = await calls.listToolsFor({ principalId: call.principal.id }, {});
      if (!current.some(tool => tool.id === call.toolId && supportedSiteTool({ tool }))) forbidden({});
      // A desktop run has no site-chat conversation. Isolate it from ambient BYOK/daemon context.
      return runWithDaemonCallContext({ context: {}, fn: () => calls.executor.execute(call, options) }, {});
    },
  };
}

/** Jini authenticates a Web Request; Express owns this request's already-validated session.
 * Keep the association only while dispatching, without copying a cookie or minting a credential. */
function bindOwnerRequest({ route, principals }: { route: ServerRoute; principals: WeakMap<Request, Principal> }, _optional = {}): ServerRoute {
  return { ...route, path: route.path.replace(HOST_TOOL_SESSIONS_PATH, DESKTOP_SITE_TOOLS_PATH),
    handler: async call => {
      const principal = call.locals?.principal as Principal | undefined;
      if (call.locals?.authCredentialKind === "session" && principal) principals.set(call.request, { id: principal.id });
      try { return await route.handler(call); }
      finally { principals.delete(call.request); }
    },
  };
}

/** Bind Jini's revocable, process-local grants to the site's existing authenticated principal.
 * The grant ID is a scoped reference: every request still needs the owner's live site session.
 * @complexity O(tools) per preparation; timers and execution streams are owned by Jini.
 */
export function registerDesktopSiteToolRoutes({ app, deps, reporter, calls }: {
  app: Express | Router; deps: DesktopSiteToolDeps; reporter: ErrorReporter; calls: SiteCalls;
}, { now = () => Date.parse(deps.clock.nowIso()), ttlMs = GRANT_TTL_MS }: { now?: () => number; ttlMs?: number } = {}) {
  const host = daemonRouteHost({ context: adminBrowserWriteOrigin, parserLimitBytes: 1024 * 1024,
    errors: { reporter, observability: NO_OPERATION_TRACKING } }, {});
  const sessions = createHostToolSessions({ now, mintId: () => randomUUID(), scheduler: host.scheduler,
    prepare: async ({ principal, workspaceId }: { principal: Principal; workspaceId: string; runId: string }) => {
      if (workspaceId !== deps.workspaceId || principal.id !== await deps.ownerPrincipalId) forbidden({});
      const descriptors = (await calls.listToolsFor({ principalId: principal.id }, {})).filter(tool => supportedSiteTool({ tool }));
      return { descriptors, executor: siteGrantExecutor({ calls, descriptors }), release: () => {} };
    },
  }, { ttlMs });
  const routes: ServerRoute[] = [];
  const principals = new WeakMap<Request, Principal>();
  registerHostToolSessionRoutes({ app: { route: route => { routes.push(bindOwnerRequest({ route, principals })); } }, host, sessions,
    authenticate: ({ request }) => principals.get(request) ?? null,
  });
  app.use(DESKTOP_SITE_TOOLS_PATH, requireAdminSession(deps), ownerSessionGate({ deps }));
  mountJiniRoutes({ app, routes }, { reporter });
  return sessions;
}
