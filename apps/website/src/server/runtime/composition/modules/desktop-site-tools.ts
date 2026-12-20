import { recordContentPostMiss } from "#src/assistant/content-post-miss";
/** Desktop runs keep their own chat; this adapter lends them the serving site's gated tools. */
import { randomUUID } from "node:crypto";
import type { Principal, ToolDescriptor } from "@jini-ai/core";
import { ClientFacingError, type ServerRoute } from "@jini-ai/core/contracts/server";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { createDesktopSiteToolSessions, registerDesktopSiteToolSessionRoutes } from "./desktop-site-tool-sessions.js";
import type { ToolExecutor } from "@jini-ai/daemon";
import { runWithDaemonCallContext } from "@jini-ai/daemon/daemon-call-context";
import type { RequestHandler } from "express";
import type { RouteDeps } from "#src/server/routes/types";
import { requireAdminSession } from "#src/server/inbound/admin-http/dev-auth";
import { getAuthedCredentialKind, getAuthedPrincipal } from "#src/server/inbound/admin-http/admin-request-auth";
import { adminBrowserWriteOrigin } from "#src/server/inbound/shared/admin-route-mount-support";
import { DESKTOP_MCP_ID } from "#src/assistant/desktop-mcp-runtime";
import { readAssistantPermanentDeletesPolicy } from "#src/assistant/permanent-delete-settings";
import { isChatToolAllowed } from "#src/assistant/assistant-permanent-deletes-policy";
import type { AssistantServerFederation } from "./assistant-server-federation.js";
import { daemonRouteHost, mountJiniRoutes, NO_OPERATION_TRACKING } from "#src/platform/express/jini-routes";

export const DESKTOP_SITE_TOOLS_PATH = "/api/admin/v1/assistant/desktop-site-tools";
const GRANT_TTL_MS = 5 * 60 * 1000;
type DesktopSiteToolDeps = Parameters<typeof requireAdminSession>[0] & Pick<RouteDeps,
  "ownerPrincipalId" | "settingsRepo" | "getEffective" | "settingsUiTabsReady">;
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

/** Lending the site to desktop requires its explicit delete policy, even for its owner. */
async function listSiteTools({ deps, calls, principalId }: {
  deps: DesktopSiteToolDeps; calls: SiteCalls; principalId: string;
}, _optional = {}): Promise<readonly ToolDescriptor[]> {
  const [tools, policy] = await Promise.all([
    calls.listToolsFor({ principalId }, {}),
    readAssistantPermanentDeletesPolicy({ ...deps, settingsReady: deps.settingsUiTabsReady }),
  ]);
  return tools.filter(tool => supportedSiteTool({ tool }) && isChatToolAllowed({ toolId: tool.id, policy }));
}

/** Capture discovery once; recheck the serving catalog on each execution so OFF still takes effect.
 * The existing site executor remains the owner of permission, confirmation, audit and recovery.
 * No browser attachment or conversation context is borrowed from a different site's chat. */
function siteGrantExecutor({ deps, calls, descriptors, signal, assertLive }: {
  deps: DesktopSiteToolDeps; calls: SiteCalls; descriptors: readonly ToolDescriptor[]; signal: AbortSignal; assertLive: () => void;
}, _optional = {}): ToolExecutor {
  const ids = new Set(descriptors.map(tool => tool.id));
  return {
    ...calls.executor,
    execute: async (call, options) => {
      assertLive();
      if (!ids.has(call.toolId)) forbidden({});
      const current = await listSiteTools({ deps, calls, principalId: call.principal.id });
      if (!current.some(tool => tool.id === call.toolId)) forbidden({});
      // A desktop run has no site-chat conversation. Isolate it from ambient BYOK/daemon context.
      return runWithDaemonCallContext({ context: {}, fn: () => {
        assertLive();
        return calls.executor.execute(call, { ...options, signal: options?.signal ? AbortSignal.any([signal, options.signal]) : signal });
      } }, {});
    },
  };
}

/** Jini authenticates a Web Request; Express owns this request's already-validated session.
 * Keep the association only while dispatching, without copying a cookie or minting a credential. */
function bindOwnerRequest({ route, principals }: { route: ServerRoute; principals: WeakMap<Request, Principal> }, _optional = {}): ServerRoute {
  return { ...route,
    handler: async call => {
      const principal = call.locals?.principal as Principal | undefined;
      if (call.locals?.authCredentialKind === "session" && principal) principals.set(call.request, { id: principal.id });
      try { return await route.handler(call); }
      finally { principals.delete(call.request); }
    },
  };
}

/** The two `use` forms this module and its lazy mounter call. Why: `.use` on an `Express | Router`
 * union resolves against neither type's overload set (TS2769), while both satisfy this shape. */
type MountTarget = {
  use(path: string, ...handlers: RequestHandler[]): unknown;
  use(handler: RequestHandler): unknown;
};

/** Bind process-local desktop grants to the site's live authenticated owner session. */
export function registerDesktopSiteToolRoutes({ app, deps, reporter, calls }: {
  app: MountTarget; deps: DesktopSiteToolDeps; reporter: ErrorReporter; calls: SiteCalls;
}, { now = () => Date.parse(deps.clock.nowIso()), ttlMs = GRANT_TTL_MS }: { now?: () => number; ttlMs?: number } = {}) {
  const host = daemonRouteHost({ context: adminBrowserWriteOrigin, parserLimitBytes: 1024 * 1024,
    errors: { reporter, observability: NO_OPERATION_TRACKING } }, {});
  const sessions = createDesktopSiteToolSessions({ now, mintId: () => randomUUID(), scheduler: host.scheduler,
    prepare: async ({ principal, workspaceId }: { principal: Principal; workspaceId: string; runId: string }) => {
      if (workspaceId !== deps.workspaceId || principal.id !== await deps.ownerPrincipalId) forbidden({});
      const descriptors = await listSiteTools({ deps, calls, principalId: principal.id });
      const controller = new AbortController();
      const expiresAt = now() + ttlMs;
      const assertLive = () => {
        if (controller.signal.aborted || now() >= expiresAt) forbidden({});
      };
      return { descriptors, executor: recordContentPostMiss({
        inner: siteGrantExecutor({ deps, calls, descriptors, signal: controller.signal, assertLive }), reporter,
      }),
        release: () => { controller.abort(); } };
    },
  }, { ttlMs });
  const routes: ServerRoute[] = [];
  const principals = new WeakMap<Request, Principal>();
  registerDesktopSiteToolSessionRoutes({ app: { route: route => { routes.push(bindOwnerRequest({ route, principals })); } }, host, sessions,
    path: DESKTOP_SITE_TOOLS_PATH,
    authenticate: ({ request }) => principals.get(request) ?? null,
  });
  app.use(DESKTOP_SITE_TOOLS_PATH, requireAdminSession(deps), ownerSessionGate({ deps }));
  mountJiniRoutes({ app, routes }, { reporter });
  return sessions;
}
