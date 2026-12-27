/**
 * Compatibility binding for desktop's owner-session grants. The locked daemon release has
 * toolExecutionRoutes, but not the proposed host-tool-session API. Keep grants site-local
 * until that API ships; Jini still owns execution, streaming, errors and cancellation.
 * Extraction follow-up: ADS-memory/.local-artifacts/tovu-to-jini-extract/SURVEY.md.
 */
import { randomUUID } from "node:crypto";
import type { Principal, ToolDescriptor } from "@jini-ai/core";
import { ClientFacingError, isSameOriginBrowserWrite, jsonResponse, readJsonBody, type ServerRoute, type SseSchedulerPort } from "@jini-ai/core/contracts/server";
import type { ToolExecutor } from "@jini-ai/daemon";
import { toolExecutionRoutes, type DaemonRouteHost } from "@jini-ai/daemon/http";

type PreparedTools = { descriptors: readonly ToolDescriptor[]; executor: ToolExecutor; release: () => void };
type Grant = PreparedTools & {
  id: string; principal: Principal; workspaceId: string; runId: string; expiresAt: number;
  controller: AbortController; timer: unknown;
};
type Address = { workspaceId: string; runId: string };
type RouteCall = Parameters<ServerRoute["handler"]>[0];
const MAX_GRANTS = 256;

/** prepare() refuses a foreign workspace or non-owner with a FORBIDDEN ClientFacingError; the daemon
 *  route host redacts thrown errors to 500, so the issue route answers that refusal as its 403. */
function refusalAsUndefined(error: unknown): undefined {
  if (error instanceof ClientFacingError && error.apiError.code === "FORBIDDEN") return undefined;
  throw error;
}

function refused(_required: Record<string, never>, _optional = {}): Response {
  return jsonResponse({ status: 403, body: { error: { code: "FORBIDDEN", message: "desktop site tool scope is unavailable" } } });
}

function address({ value }: { value: unknown }, _optional = {}): Address | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { workspaceId, runId } = value as Partial<Address>;
  return typeof workspaceId === "string" && workspaceId.trim() && typeof runId === "string" && runId.trim()
    ? { workspaceId, runId } : undefined;
}

export function createDesktopSiteToolSessions({ now, mintId, scheduler, prepare }: {
  now: () => number; mintId: () => string; scheduler: SseSchedulerPort;
  prepare: (required: { principal: Principal } & Address) => Promise<PreparedTools>;
}, { ttlMs = 300_000 }: { ttlMs?: number } = {}) {
  const grants = new Map<string, Grant>();
  let closed = false;
  const revoke = ({ grant }: { grant: Grant }, _optional = {}) => {
    if (!grants.delete(grant.id)) return;
    scheduler.cancel({ handle: grant.timer });
    grant.controller.abort();
    grant.release();
  };
  return {
    issue: async ({ principal, workspaceId, runId }: { principal: Principal } & Address, _optional = {}) => {
      if (closed || grants.size >= MAX_GRANTS) return undefined;
      const tools = await prepare({ principal, workspaceId, runId });
      // Preparation crosses an await: shutdown or another issuance may have won meanwhile.
      if (closed || grants.size >= MAX_GRANTS) { tools.release(); return undefined; }
      const grant: Grant = { ...tools, descriptors: structuredClone(tools.descriptors),
        id: mintId(), principal: { id: principal.id }, workspaceId, runId, expiresAt: now() + ttlMs,
        controller: new AbortController(), timer: undefined };
      grants.set(grant.id, grant);
      grant.timer = scheduler.every({ intervalMs: ttlMs, callback: () => { revoke({ grant }); } });
      return grant;
    },
    find: ({ id, principal, workspaceId, runId }: { id: string; principal: Principal } & Address, _optional = {}) => {
      const grant = grants.get(id);
      if (!grant) return undefined;
      if (grant.expiresAt <= now()) { revoke({ grant }); return undefined; }
      return grant.principal.id === principal.id && grant.workspaceId === workspaceId && grant.runId === runId ? grant : undefined;
    },
    revoke,
    close: async (_required: Record<string, never>, _optional = {}) => {
      closed = true;
      for (const grant of grants.values()) revoke({ grant });
    },
  };
}

/** Dispatch only after the site's owner/session/origin and grant checks have succeeded.
 * The private bearer is made here and never returned to the browser. The real peer address is
 * retained, so Jini's loopback check still applies to desktop execution.
 */
async function execute({ call, grant, body, host, token }: {
  call: RouteCall; grant: Grant; body: Record<string, unknown>; host: DaemonRouteHost; token: string;
}, _optional = {}): Promise<Response> {
  const executor: ToolExecutor = { ...grant.executor, execute: (toolCall, options = {}) =>
    grant.executor.execute(toolCall, { ...options, signal: options.signal
      ? AbortSignal.any([options.signal, grant.controller.signal]) : grant.controller.signal }) };
  const [route] = toolExecutionRoutes({ host, executor, env: { JINI_TOOL_EXEC_TOKEN: token }, listToolsFor: () => grant.descriptors });
  const headers = new Headers({ "content-type": "application/json", authorization: `Bearer ${token}` });
  const request = new Request(call.request.url, { method: "POST", headers, signal: call.request.signal,
    body: JSON.stringify({ executionId: body.executionId, toolId: body.toolId, input: body.input,
      principal: grant.principal, run: { id: grant.runId } }) });
  return route!.handler({ ...call, request });
}

type RouteKind = "issue" | "tools" | "execute" | "revoke";
type ToolSessions = ReturnType<typeof createDesktopSiteToolSessions>;
type ToolSessionGrant = NonNullable<ReturnType<ToolSessions["find"]>>;

/** Only an authenticated, same-origin browser write reaches a tool session. */
function admittedPrincipal({ request, authenticate }: { request: Request; authenticate: (required: { request: Request }) => Principal | null }): Principal | null {
  const principal = authenticate({ request });
  if (!principal) return null;
  return isSameOriginBrowserWrite({ origin: request.headers.get("origin") ?? undefined,
    host: request.headers.get("host") ?? new URL(request.url).host,
    fetchSite: request.headers.get("sec-fetch-site") ?? undefined }) ? principal : null;
}

/** A POST's bounded JSON body or a GET's query; a refused body answers its own 413 or 400. */
async function routeBody({ method, request, host }: { method: ServerRoute["method"]; request: Request; host: DaemonRouteHost }): Promise<{ body: unknown } | { response: Response }> {
  if (method !== "POST") return { body: Object.fromEntries(new URL(request.url).searchParams) };
  const read = await readJsonBody({ request }, { maxBytes: host.jsonBodyMaxBytes });
  if (read.ok) return { body: read.value };
  return { response: jsonResponse({ status: read.error.code === "PAYLOAD_TOO_LARGE" ? 413 : 400,
    body: { error: { code: read.error.code, message: read.error.message } } }) };
}

async function issueGrant({ sessions, principal, target }: { sessions: ToolSessions; principal: Principal; target: NonNullable<ReturnType<typeof address>> }): Promise<Response> {
  const grant = await sessions.issue({ principal, ...target }).catch(refusalAsUndefined);
  return grant ? jsonResponse({ status: 201, body: { id: grant.id, workspaceId: grant.workspaceId, runId: grant.runId, expiresAt: grant.expiresAt } },
    { headers: { "cache-control": "no-store" } }) : refused({});
}

/** Revoke, list or execute on a grant the caller already holds. */
function answerGrant({ kind, call, grant, body, host, token }: {
  kind: Exclude<RouteKind, "issue">; call: RouteCall; grant: ToolSessionGrant; body: unknown; host: DaemonRouteHost; token: string;
}): Response | Promise<Response> {
  if (kind === "revoke") return new Response(null, { status: 204 });
  if (kind === "tools") return jsonResponse({ status: 200, body: { tools: grant.descriptors } }, { headers: { "cache-control": "no-store" } });
  return execute({ call, grant, body: body as Record<string, unknown>, host, token });
}

/** One endpoint's handler: admission, body, address, then the grant step its kind names. */
function toolSessionHandler({ method, kind, host, sessions, authenticate, token }: {
  method: ServerRoute["method"]; kind: RouteKind; host: DaemonRouteHost; sessions: ToolSessions; token: string;
  authenticate: (required: { request: Request }) => Principal | null;
}): ServerRoute["handler"] {
  return async call => {
    const { request } = call;
    const principal = admittedPrincipal({ request, authenticate });
    if (!principal) return refused({});
    const read = await routeBody({ method, request, host });
    if ("response" in read) return read.response;
    const target = address({ value: read.body });
    if (!target) return jsonResponse({ status: 400, body: { error: { code: "VALIDATION", message: "workspaceId and runId are required" } } });
    if (kind === "issue") return issueGrant({ sessions, principal, target });
    const grant = sessions.find({ id: call.params.id ?? "", principal, ...target });
    if (!grant) return refused({});
    if (kind === "revoke") sessions.revoke({ grant });
    return answerGrant({ kind, call, grant, body: read.body, host, token });
  };
}

/** Four desktop endpoints, backed by the site's existing executor and authenticated principal. */
export function registerDesktopSiteToolSessionRoutes({ app, host, sessions, authenticate, path }: {
  app: { route: (route: ServerRoute) => void }; host: DaemonRouteHost;
  sessions: ToolSessions; path: string;
  authenticate: (required: { request: Request }) => Principal | null;
}, _optional = {}): void {
  const token = randomUUID();
  const register = ({ method, suffix, kind }: { method: ServerRoute["method"]; suffix: string; kind: RouteKind }, _options = {}) => {
    app.route({ method, path: `${path}${suffix}`, handler: toolSessionHandler({ method, kind, host, sessions, authenticate, token }) });
  };
  register({ method: "POST", suffix: "", kind: "issue" });
  register({ method: "GET", suffix: "/:id/tools", kind: "tools" });
  register({ method: "POST", suffix: "/:id/executions", kind: "execute" });
  register({ method: "DELETE", suffix: "/:id", kind: "revoke" });
}
