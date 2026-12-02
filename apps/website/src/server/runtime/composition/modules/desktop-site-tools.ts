/** Desktop runs keep their own chat; this adapter lends them the serving site's gated tools. */
import { randomUUID } from "node:crypto";
import type { Principal, ToolDescriptor } from "@jini-ai/core";
import { ClientFacingError, isSameOriginBrowserWrite, jsonResponse, readJsonBody, type ServerRoute } from "@jini-ai/core/contracts/server";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { toolExecutionRoutes, type DaemonRouteHost } from "@jini-ai/daemon/http";
import type { ToolExecutor } from "@jini-ai/daemon";
import { runWithDaemonCallContext } from "@jini-ai/daemon/daemon-call-context";
import type { Express, RequestHandler, Router } from "express";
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

type SiteCall = Parameters<ServerRoute["handler"]>[0];
interface SiteGrant {
  id: string; principalId: string; workspaceId: string; runId: string; expiresAt: number;
  descriptors: readonly ToolDescriptor[]; controller: AbortController;
  timer: ReturnType<typeof setTimeout>; execute: ServerRoute["handler"];
}

function grantRefusal(_required: Record<string, never>, _optional = {}): Response {
  return jsonResponse({ status: 403, body: { error: { code: "FORBIDDEN", message: "Desktop site tool scope is unavailable." } } });
}

/** A site grant binds its authenticated owner to a desktop run, never to a wire principal.
 * Reuse the published daemon RPC for validation, streaming, surfaces and disconnect cancellation.
 * The private RPC token stays in this process; it is never an alternative browser credential. */
function siteToolGrantRoutes({ deps, calls, host, now, ttlMs }: {
  deps: DesktopSiteToolDeps; calls: SiteCalls; host: DaemonRouteHost; now: () => number; ttlMs: number;
}, _optional = {}) {
  const grants = new Map<string, SiteGrant>();
  const token = randomUUID();
  let closed = false;
  const revoke = ({ grant }: { grant: SiteGrant }, _optional = {}) => {
    grants.delete(grant.id);
    clearTimeout(grant.timer);
    grant.controller.abort();
  };
  const principalId = ({ call }: { call: SiteCall }, _optional = {}): string | undefined =>
    call.locals?.authCredentialKind === "session" ? (call.locals.principal as Principal | undefined)?.id : undefined;
  const readScope = async ({ request }: { request: Request }, _optional = {}) => {
    const parsed = await readJsonBody({ request }, { maxBytes: host.jsonBodyMaxBytes });
    return parsed.ok && typeof parsed.value === "object" && parsed.value !== null && !Array.isArray(parsed.value)
      ? parsed.value as Record<string, unknown> : undefined;
  };
  const find = ({ call, scope }: { call: SiteCall; scope: Record<string, unknown> }, _optional = {}) => {
    const grant = grants.get(call.params.grantId ?? "");
    if (!grant) return undefined;
    if (now() >= grant.expiresAt) { revoke({ grant }); return undefined; }
    return !closed && principalId({ call }) === grant.principalId
      && scope.workspaceId === grant.workspaceId && scope.runId === grant.runId ? grant : undefined;
  };
  const issue: ServerRoute["handler"] = async call => {
    const scope = await readScope({ request: call.request });
    if (!scope || typeof scope.runId !== "string" || !scope.runId) {
      return jsonResponse({ status: 400, body: { error: { code: "BAD_REQUEST", message: "A desktop runId is required." } } });
    }
    const ownerId = await deps.ownerPrincipalId;
    if (closed || scope.workspaceId !== deps.workspaceId || principalId({ call }) !== ownerId) return grantRefusal({});
    const descriptors = await listSiteTools({ deps, calls, principalId: ownerId });
    if (closed) return grantRefusal({});
    const id = randomUUID();
    const expiresAt = now() + ttlMs;
    const controller = new AbortController();
    const assertLive = () => {
      if (closed || controller.signal.aborted || now() >= expiresAt) forbidden({});
    };
    const executor = siteGrantExecutor({ deps, calls, descriptors, signal: controller.signal, assertLive });
    const execute = toolExecutionRoutes({ executor, listToolsFor: () => descriptors,
      env: { DESKTOP_SITE_TOOL_RPC: token }, host }, { tokenEnvVar: "DESKTOP_SITE_TOOL_RPC" })
      .find(route => route.method === "POST")!.handler;
    const grant: SiteGrant = { id, principalId: ownerId, workspaceId: deps.workspaceId, runId: scope.runId,
      expiresAt, descriptors, controller, execute, timer: setTimeout(() => revoke({ grant }), ttlMs) };
    grant.timer.unref();
    grants.set(id, grant);
    return jsonResponse({ status: 201, body: { id, workspaceId: grant.workspaceId, runId: grant.runId, expiresAt } },
      { headers: { "cache-control": "no-store" } });
  };
  const catalog: ServerRoute["handler"] = async call => {
    const scope = Object.fromEntries(new URL(call.request.url).searchParams);
    const grant = find({ call, scope });
    return grant ? jsonResponse({ status: 200, body: { tools: grant.descriptors } }, { headers: { "cache-control": "no-store" } }) : grantRefusal({});
  };
  const execute: ServerRoute["handler"] = async call => {
    const scope = await readScope({ request: call.request });
    if (!scope) return grantRefusal({});
    const grant = find({ call, scope });
    if (!grant) return grantRefusal({});
    // Only the owner/run captured at issuance reaches Jini; discard caller context entirely.
    const request = new Request(call.request.url, { method: "POST", signal: call.request.signal,
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ executionId: scope.executionId, toolId: scope.toolId, input: scope.input,
        principal: { id: grant.principalId }, run: { id: grant.runId } }) });
    return grant.execute({ ...call, request });
  };
  const remove: ServerRoute["handler"] = async call => {
    const grant = find({ call, scope: Object.fromEntries(new URL(call.request.url).searchParams) });
    if (!grant) return grantRefusal({});
    revoke({ grant });
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  };
  const routes: ServerRoute[] = [
    { method: "POST", path: DESKTOP_SITE_TOOLS_PATH, handler: issue },
    { method: "GET", path: `${DESKTOP_SITE_TOOLS_PATH}/:grantId/tools`, handler: catalog },
    { method: "POST", path: `${DESKTOP_SITE_TOOLS_PATH}/:grantId/executions`, handler: execute },
    { method: "DELETE", path: `${DESKTOP_SITE_TOOLS_PATH}/:grantId`, handler: remove },
  ];
  return { routes: routes.map(route => ({ ...route, handler: async (call: SiteCall) => {
      // Reads also expose owner capabilities, so require the same browser origin on every verb.
      if (!isSameOriginBrowserWrite({ origin: call.request.headers.get("origin") ?? undefined,
        host: call.request.headers.get("host") ?? undefined, fetchSite: call.request.headers.get("sec-fetch-site") ?? undefined })) return grantRefusal({});
      return route.handler(call);
    } })), close: async (_required: Record<string, never>, _optional = {}) => {
    closed = true;
    for (const grant of grants.values()) revoke({ grant });
  } };
}

/** Bind process-local desktop grants to the site's live authenticated owner session. */
export function registerDesktopSiteToolRoutes({ app, deps, reporter, calls }: {
  app: Express | Router; deps: DesktopSiteToolDeps; reporter: ErrorReporter; calls: SiteCalls;
}, { now = () => Date.parse(deps.clock.nowIso()), ttlMs = GRANT_TTL_MS }: { now?: () => number; ttlMs?: number } = {}) {
  const host = daemonRouteHost({ context: adminBrowserWriteOrigin, parserLimitBytes: 1024 * 1024,
    errors: { reporter, observability: NO_OPERATION_TRACKING } }, {});
  const { routes, close } = siteToolGrantRoutes({ deps, calls, host, now, ttlMs });
  app.use(DESKTOP_SITE_TOOLS_PATH, requireAdminSession(deps), ownerSessionGate({ deps }));
  mountJiniRoutes({ app, routes }, { reporter });
  return { close };
}
