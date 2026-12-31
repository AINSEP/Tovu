import { AsyncLocalStorage } from "node:async_hooks";
import { adminSessionPrincipal, recordedAdminSessionChat } from "#src/assistant/admin-session-tools";
import { reportAutomaticPreflightFailure } from "./assistant-plugin-preflight-diagnostics.js";
import { assistantDaemonToken, delegatedAssistantDaemonConnection } from "../../lifecycle/assistant-daemon-connection.js";
import type { AssistantDaemonConnection } from "@tovu/contracts/daemon-connection";
/**
 * @file The server end of the agent daemon's tool RPC (ADR-070, memory-savings plan §2.3-§2.4): the
 * daemon keeps the run, this process runs the site tools. `POST /internal/tool-executions` and
 * `GET /internal/tool-catalog` (Jini's `toolExecutionRoutes`) sit on the BYOK tool surface's
 * own executor, so a daemon call is gated, approved, audited and recovered exactly as a BYOK call is.
 *
 * Also here: the daemon-call adapters the BYOK module composes into that surface, each a no-op
 * outside a daemon call so BYOK turns behave as before — the three chat-attachment tools (over the
 * daemon-owned attachment store, through its lookup route), the plugin-install attachment reader,
 * and native approval memory keyed to the daemon's conversation.
 */
import { registerAgentDaemonCoreRoutes } from "./agent-daemon-core-rpc.js";
import { basename, dirname } from "node:path";
import { openFsFileForRead } from "#src/features/fs-files/fs-files";
import { json, type Express } from "express";
import type { RequestHandler } from "express";
import type { RememberedApprovalPort, ToolRegistration } from "@jini-ai/core";
import type { Clock } from "@jini-ai/core/primitives";
import { MAX_DOCUMENT_BYTES } from "@jini-ai/cms/media";
import { createRemoteAttachmentLookup, toolExecutionRoutes, DEFAULT_TOOL_EXEC_MAX_BODY_BYTES, agentPluginPreflightRoute, AGENT_PLUGIN_PREFLIGHT_ROUTE_PATH, type AgentPluginPreflightRouteDeps, type AttachmentLookup, type AuthorizeToolRun, TOOL_CATALOG_ROUTE_PATH } from "@jini-ai/daemon/http";
import { mountJsonRoute } from "@jini-ai/http-kit";
import { err, ok, type Result, type ServerRoute } from "@jini-ai/core/contracts/server";
import { commitGuidanceOffer, prepareGuidanceOffer, type PinnedPrefix, type PreparedGuidanceOffer } from "./assistant-agent-plugin-guidance-rpc.js";
import { jsonResponse } from "@jini-ai/core/contracts/server";
import { requireToolExecutionCallerExpress, type InternalRouteTarget } from "./tool-execution-caller-express.js";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { daemonRouteHost, mountJiniRoutes, NO_OPERATION_TRACKING } from "../../../../platform/express/jini-routes.js";
import type { AdminChartProviderSnapshot } from "@jini-ai/core/contracts/headless/chart-providers";
import type { AdminCommandSurface } from "#src/assistant/index";
import { withMediaDescriptionGuidance } from "#src/assistant/media-description-guidance";
import type { DurableRunHead, DurableRunStore } from "@jini-ai/chat/server/durable-runs";
import { durableAttemptOwnsAnswer } from "@jini-ai/daemon/run-start-decisions";
import { TOOL_EXEC_TOKEN_ENV_VAR, currentToolExecToken } from "#src/assistant/daemon-access";
import { FEDERATED_TOOL_CATALOG_PATH, FEDERATED_TOOL_ID_PREFIX, LOCAL_TOOL_IDS_HEADER } from "#src/contracts/core/federated-tool-catalog";
import { parseDaemonCallContext, readDaemonCallContext, runWithDaemonCallContext } from "@jini-ai/daemon/daemon-call-context";
import type { ConversationToolApprovalStore } from "@jini-ai/core/contracts/site/assistant-mcp-services";
import { createNativeApprovalMemory } from "@jini-ai/core/native-approval-memory";
import { refuseUnexpectedKeys } from "@jini-ai/core";
import { AttachmentRejectedError } from "@jini-ai/daemon/http";
import { buildLibrarySaveAttachmentTool } from "@jini-ai/cms/media/site/library-save-attachment";
import { buildPromoteChatAttachmentTool } from "@jini-ai/cms/media/site/promote-chat-attachment";
import { buildListPendingChatAttachmentsTool } from "@jini-ai/cms/media/site/list-pending-chat-attachments";
import { createDocumentArchiveReader } from "@jini-ai/cms/media/site/document-archive";
import * as yauzl from "yauzl";
import { createYauzlAgentPluginArchiveReader, type YauzlPort } from "@jini-ai/agent-plugins/lifecycle/yauzl";
import type { InstallAttachmentReader } from "@jini-ai/core/contracts/headless/plugin-install-source";
import { getAgentDaemonUrl } from "../../lifecycle/agent-daemon-port.js";
import { createPluginInstallAttachmentReader } from "../plugin-install-attachment-reader.js";
import { parseRunStartContextRef } from "#src/assistant/run-start-context";
import type { AutomaticPluginRun, createAutomaticPluginRuns } from "@jini-ai/agent-plugins/site/automatic-agent-plugins";
import { getAgentDef } from "@jini-ai/agent-runtime";
import { DEFAULT_AGENT_ID } from "#src/server/inbound/assistant/default-agent-id";
import { fetchDaemonText } from "#src/server/inbound/shared/refusal-reason";
import { respondToApiError } from "#src/server/error-mapping/respond";
import { translateRetiredPluginRefs } from "#src/features/agent-plugins/bundled-catalog";
/** Host binding: the installed yauzl SDK + agent-plugins streaming reader back the document archive guard. */
const documentArchiveDeps = { yauzl: yauzl as unknown as YauzlPort, createArchiveReader: createYauzlAgentPluginArchiveReader };

/** Publish one site-prepared consent/state event through the daemon's existing credential gate.
 * No stream or retries: the daemon owns the log, the server owns plugin decisions. A failed
 * delivery propagates to the controller; credentials and payloads are never logged.
 * @complexity O(payload bytes), bounded to 1 MiB with a five-second transport deadline.
 * @example await publishDaemonPluginEvent({ runId, principalId, payload });
 */
export async function publishDaemonPluginEvent(required: { runId: string; principalId: string; payload: Record<string, unknown> },
  optional: { connection?: Pick<AssistantDaemonConnection, "url" | "token"> } = {},
): Promise<void> {
  const token = optional.connection?.token ?? assistantDaemonToken({}, {});
  if (!token) throw new Error("daemon plugin event delivery is unavailable");
  const body = JSON.stringify(required);
  if (Buffer.byteLength(body) > 1024 * 1024) throw new Error("plugin event is too large");
  const { response, reason } = await fetchDaemonText({ url: new URL(`${optional.connection?.url ?? getAgentDaemonUrl()}/internal/agent-plugin-events`), timeoutMs: 5_000, maxResponseBytes: 4 * 1024,
    init: { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body, redirect: "error" } }, { exactSecrets: [token] });
  if (!response.ok) throw new Error(`daemon plugin event delivery was refused (${response.status})${reason}`);
}

type PluginPreflightPorts = {
  controller: Pick<ReturnType<typeof createAutomaticPluginRuns>, "start" | "forget"> & Partial<Pick<ReturnType<typeof createAutomaticPluginRuns>, "guidanceIds" | "offer" | "commit">>;
  pinnedPrefix: (required: { pluginRefIds: readonly string[] }) => Promise<PinnedPrefix>;
  emit: typeof publishDaemonPluginEvent;
  refusalPrefix: () => string;
};

type ComponentCatalogDeps = {
  runStore: Pick<DurableRunStore, "find"> | undefined; workspaceId: string;
  plugins?: PluginPreflightPorts;
  core?: Parameters<typeof registerAgentDaemonCoreRoutes>[0]["deps"];
  components?: { pluginRuntimeReady: Promise<void>; siteTitleReady: Promise<void>;
    chartProviderSnapshot?: (required: Record<string, never>) => Promise<AdminChartProviderSnapshot> };
};

/**
 * Mounts the tool RPC on `router`, which `app.ts` mounts ahead of the public JSON parser (the route
 * gates on token + loopback, then parses its own 16 MiB body). The token is read per request from
 * module memory (`currentToolExecToken`), never from `process.env`.
 * @param required.reporter The site's one reporter: a tool-RPC route incident, and a stream the bridge loses after headers, are each one record under one ERR- id.
 * @complexity O(1) setup.
 */
export function registerAssistantToolExecRoutes({ router, reporter, toolSurface, runStore, workspaceId, components, plugins, core }: {
  router: InternalRouteTarget; reporter: ErrorReporter; toolSurface: Pick<AdminCommandSurface, "daemonCalls">;
} & ComponentCatalogDeps, _optional = {}): void {
  const tokenEnv: NodeJS.ProcessEnv = { get [TOOL_EXEC_TOKEN_ENV_VAR]() { return currentToolExecToken(); } };
  if (core) registerAgentDaemonCoreRoutes({ router, deps: core, env: tokenEnv });
  // The routes read their own body after their caller gate, so no parser sits above the list and the raw stream is handed on.
  const catalogSession = new AsyncLocalStorage<{ authenticated: boolean }>();
  const listToolsFor: ListSiteTools = ({ principalId }, optional) =>
    toolSurface.daemonCalls.listToolsFor({ principalId, adminSessionChat: catalogSession.getStore()?.authenticated === true }, optional);
  const routes = toolExecutionRoutes({ executor: toolSurface.daemonCalls.executor, listToolsFor: omitShadowedSiteTools(listToolsFor), env: tokenEnv, host: toolRpcRouteHost({ reporter }) }, {
    tokenEnvVar: TOOL_EXEC_TOKEN_ENV_VAR,
    authorizeRun: requireSiteToolRun({ runStore, workspaceId, plugins, catalogSession }),
    runWithContext: ({ context, fn }) => runWithDaemonCallContext({ context: parseDaemonCallContext({ value: context }), fn }),
  });
  const federatedCatalog = federatedCatalogRoute({ reporter, toolSurface, runStore, workspaceId, plugins, env: tokenEnv });
  mountJiniRoutes({ app: router, routes: [...routes, federatedCatalog].map(route => bindLocalToolIds(route, { catalogSession })) }, { rawBody: true, reporter });
  // Same private caller gate as execution; never mounted through browser-auth routes.
  router.get("/internal/component-catalog", requireToolExecutionCallerExpress({ env: tokenEnv }, { tokenEnvVar: TOOL_EXEC_TOKEN_ENV_VAR }),
    componentCatalogHandler({ runStore, workspaceId, plugins, ...(components ? { components } : {}) }));
  // Same token gate, 1 KiB body and no-store answer as before; Jini's spec owns the three body shapes.
  router.post(AGENT_PLUGIN_PREFLIGHT_ROUTE_PATH, requireToolExecutionCallerExpress({ env: tokenEnv }, { tokenEnvVar: TOOL_EXEC_TOKEN_ENV_VAR }),
    json({ limit: "1kb" }), (_req, res, next) => { res.set("cache-control", "no-store"); next(); });
  mountJsonRoute({ app: router as unknown as Express, adapter: { originPolicy: { isSameOrigin: () => false }, errors: { reporter, observability: NO_OPERATION_TRACKING } }, spec: agentPluginPreflightRoute, deps: agentPluginPreflightDeps({ runStore, workspaceId, plugins, reporter }) });
}

/** Jini's catalog route, with its caller gate and run check, listing only federated tools. A live
 * run asks every few seconds and the whole catalog is over a megabyte. */
function federatedCatalogRoute({ reporter, toolSurface, runStore, workspaceId, plugins, env }: ComponentCatalogDeps & {
  reporter: ErrorReporter; toolSurface: Pick<AdminCommandSurface, "daemonCalls">; env: NodeJS.ProcessEnv;
}, _optional = {}) {
  const { executor, listToolsFor } = toolSurface.daemonCalls;
  const [, catalog] = toolExecutionRoutes({ executor, env, host: toolRpcRouteHost({ reporter }),
    listToolsFor: omitShadowedSiteTools(async (required, optional = {}) =>
      (await listToolsFor(required, optional)).filter(tool => tool.id.startsWith(FEDERATED_TOOL_ID_PREFIX))) },
  { tokenEnvVar: TOOL_EXEC_TOKEN_ENV_VAR, authorizeRun: requireSiteToolRun({ runStore, workspaceId, plugins }) });
  if (!catalog) throw new Error("The tool execution routes no longer include a catalog.");
  return { ...catalog, path: FEDERATED_TOOL_CATALOG_PATH };
}

/** Carry the narrower wire view only for this request. Jini still owns the caller and run gates. */
function bindLocalToolIds(route: ServerRoute, { catalogSession }: { catalogSession: AsyncLocalStorage<{ authenticated: boolean }> }): ServerRoute {
  if (route.path !== TOOL_CATALOG_ROUTE_PATH && route.path !== FEDERATED_TOOL_CATALOG_PATH) return route;
  return { ...route, handler: context => {
    const ids = new URLSearchParams(context.request.headers.get(LOCAL_TOOL_IDS_HEADER) ?? "");
    return runWithDaemonCallContext({ context: { localToolIds: ids.getAll("id") }, fn: async () => catalogSession.run({ authenticated: false }, () => route.handler(context)) });
  } };
}

type ListSiteTools = AdminCommandSurface["daemonCalls"]["listToolsFor"];

/** Discard shadowed descriptors before Jini serializes the roster the daemon has to read. */
function omitShadowedSiteTools(list: ListSiteTools, _optional = {}): ListSiteTools {
  return async (required, optional = {}) => {
    const tools = await list(required, optional);
    const shadowed = new Set(readDaemonCallContext()?.localToolIds);
    return shadowed.size ? tools.filter(tool => !shadowed.has(tool.id)) : tools;
  };
}

const preflightNotLive = <T>(): Result<T> => err({ error: { code: "NOT_FOUND", message: "a live site run is required" } });
const preflightUnavailable = <T>(): Result<T> => err({ error: { code: "SERVICE_UNAVAILABLE", message: "plugin preflight is unavailable" } });

/** One preflight request, never a run-lifetime stream. Identity and prompt state come only from
 * the accepted site attempt. The existing controller keeps consent for subsequent tool calls;
 * short server-to-daemon callbacks append its surfaces to the daemon-owned log.
 * @complexity Indexed run lookups across awaits; plugin discovery belongs to the injected owner.
 */
function agentPluginPreflightDeps(deps: ComponentCatalogDeps & { reporter: ErrorReporter }, _options = {}): AgentPluginPreflightRouteDeps {
  const { runStore, workspaceId, plugins } = deps;
  const guidancePorts = () => runStore && plugins ? { ...plugins,
    findLive: ({ runId }: { runId: string }) => findLiveSiteToolRun({ runId, runStore, workspaceId, plugins }),
    contextFor: ({ run, context, signal }: Parameters<typeof sitePluginContext>[0]) => sitePluginContext({
      run, context, signal, plugins, lookup: () => findLiveSiteToolRun({ runId: run.runId, runStore, workspaceId, plugins }),
    }).pluginContext,
  } : undefined;
  // `prefix: null` (a refused explicit pick) passes through unchanged so the daemon fails the start closed.
  const asPrepared = (result: Result<PreparedGuidanceOffer | LegacyPrepared>) => result as Awaited<ReturnType<AgentPluginPreflightRouteDeps["prepare"]>>;
  return {
    prepare: async ({ runId, mode }, { signal } = {}) => {
      if (mode === "legacy") return asPrepared(await prepareSitePluginRun({ ...deps, runId }, { signal }));
      const ports = guidancePorts();
      if (!ports) return runStore ? preflightUnavailable() : preflightNotLive();
      return asPrepared(await prepareGuidanceOffer({ ...ports, runId }, { signal }));
    },
    commit: async ({ runId, offerId, deliveredIds }, { signal } = {}) => {
      const ports = guidancePorts();
      if (!ports) return runStore ? preflightUnavailable() : preflightNotLive();
      return commitGuidanceOffer({ ...ports, runId, offerId, deliveredIds }, { signal });
    },
  };
}

type LegacyPrepared = { prefix: string | null; refusalPrefix: string; pluginIds: readonly string[]; pinRefusal?: string };

/** Validate ownership across pinned and automatic preparation. The response has no executable
 * registrations and cannot retain an open event stream. O(1) lookups plus plugin-owner work. */
async function prepareSitePluginRun({ runStore, workspaceId, plugins, runId, reporter }: ComponentCatalogDeps & { runId: string; reporter: ErrorReporter }, { signal }: { signal?: AbortSignal | undefined } = {}): Promise<Result<LegacyPrepared>> {
  if (!runStore) return preflightNotLive();
  const lookup = () => findLiveSiteToolRun({ runId, runStore, workspaceId, plugins });
  const run = await lookup();
  if (!run?.principalId) return preflightNotLive();
  if (!plugins) return preflightUnavailable();
  const parsed = JSON.parse(run.request.contextRef) as Record<string, unknown>;
  const context = parseRunStartContextRef({ contextRef: JSON.stringify({ ...parsed, principalId: run.principalId }) });
  const pinnedPrefix = await plugins.pinnedPrefix({ pluginRefIds: context.pluginRefIds });
  if (!(await lookup())) return preflightNotLive();
  if (typeof pinnedPrefix !== "string") return ok({ value: { prefix: null, refusalPrefix: plugins.refusalPrefix(), pluginIds: [], pinRefusal: pinnedPrefix.refusal } });
  const prefix = await prepareAutomaticSitePlugins({ run: { ...run, principalId: run.principalId }, context, pinnedPrefix, plugins, signal, lookup, reporter });
  if (!(await lookup())) return preflightNotLive();
  return ok({ value: legacyPreparedGuidance({ prefix, plugins, runId }) });
}

function legacyPreparedGuidance({ prefix, plugins, runId }: { prefix: string; plugins: PluginPreflightPorts; runId: string }, _options = {}): LegacyPrepared {
  // Older controllers can supply a prefix without exposing the IDs behind it.
  const pluginIds = plugins.controller.guidanceIds?.({ runId }) ?? [];
  return { prefix, refusalPrefix: plugins.refusalPrefix(), pluginIds };
}

/** The run's consent/usage emitters; every emission rechecks the live attempt before reaching the daemon log.
 * Capture both connection halves before controller work can outlive this daemon scope: a late
 * answer must never be re-authorized with a replacement scope's fresh proxy credential. O(1). */
function sitePluginContext({ run, context, signal, plugins, lookup }: {
  run: DurableRunHead & { principalId: string }; context: ReturnType<typeof parseRunStartContextRef>; signal: AbortSignal;
  plugins?: Pick<PluginPreflightPorts, "emit">; lookup?: () => Promise<DurableRunHead | undefined>;
}, _optional = {}): { pluginContext: AutomaticPluginRun; emit: (payload: Record<string, unknown>) => Promise<void> } {
  const connection = delegatedAssistantDaemonConnection({}, {});
  const emit = async (payload: Record<string, unknown>) => {
    if (plugins && lookup && await lookup()) await plugins.emit({ runId: run.runId, principalId: run.principalId, payload }, connection ? { connection } : {});
  };
  const pluginContext: AutomaticPluginRun = {
    principal: { id: run.principalId }, conversationId: run.conversationId, state: context.agentPluginState,
    query: context.userPrompt ?? context.prompt, pinned: translateRetiredPluginRefs({ pluginRefIds: context.pluginRefIds }), signal,
    emitSurface: emission => emit({ ...emission.payload, type: emission.channel, ...(emission.channel === "mcp-ui" ? { toolUseId: `agent-plugins:${run.runId}` } : {}) }),
    publish: value => emit({ type: "agent_plugins", ...value }),
  };
  return { emit, pluginContext };
}

/** Bind the existing controller to durable identity and a log emitter that rechecks liveness.
 * Pinned failures remain explicit; automatic guidance preserves its existing fail-open contract.
 * @complexity One controller start, indexed checks per emitted event; O(prefix bytes) space.
 */
async function prepareAutomaticSitePlugins({ run, context, pinnedPrefix, plugins, signal, lookup, reporter }: {
  run: DurableRunHead & { principalId: string }; context: ReturnType<typeof parseRunStartContextRef>;
  pinnedPrefix: string; plugins: PluginPreflightPorts; signal?: AbortSignal | undefined;
  lookup: () => Promise<DurableRunHead | undefined>; reporter: ErrorReporter;
}, _options = {}): Promise<string> {
  const runId = run.runId;
  const abort = new AbortController();
  // A dropped preparation request releases this attempt. Durable pending answers can still
  // rejoin their logical turn. Normal response completion leaves the controller live for tools.
  signal?.addEventListener("abort", () => {
    abort.abort();
    plugins.controller.forget({ runId }, { preservePending: true });
  }, { once: true });
  const { emit, pluginContext: baseContext } = sitePluginContext({ run, context, signal: abort.signal, plugins, lookup });
  const pluginContext: AutomaticPluginRun = {
    ...baseContext,
    maxPromptArgBytes: getAgentDef({ id: run.request.agentId ?? DEFAULT_AGENT_ID })?.maxPromptArgBytes,
  };
  try {
    const automaticPrefix = await plugins.controller.start({ runId, messageId: run.messageId, context: pluginContext });
    return [pinnedPrefix, automaticPrefix].filter(Boolean).join("\n\n");
  } catch (error) {
    if (!abort.signal.aborted) await reportAutomaticPreflightFailure({ reporter, error, runId, emit });
    return pinnedPrefix;
  }
}

/** Read metadata only after readiness, checking the live attempt across asynchronous boundaries.
 * Missing/foreign/terminal runs are indistinguishable (404); no principal is accepted on the wire.
 * @complexity Three indexed lookups and O(p + k) projection for p providers and k kinds; no cache.
 */
function componentCatalogHandler({ runStore, workspaceId, components, plugins }: ComponentCatalogDeps, _optional = {}): RequestHandler {
  return (req, res, next) => {
    const runId = req.query.runId;
    const refuse = () => { respondToApiError({ res, code: "NOT_FOUND", message: "a live site run is required" }); };
    if (typeof runId !== "string" || !runId || req.query.principalId !== undefined || !runStore) { refuse(); return; }
    void (async () => {
      if (!(await findLiveSiteToolRun({ runId, runStore, workspaceId, plugins }))) { refuse(); return; }
      if (!components?.chartProviderSnapshot) { respondToApiError({ res, code: "COMPONENT_CATALOG_UNAVAILABLE", message: "component catalog is unavailable" }, { status: 503 }); return; }
      await Promise.all([components.pluginRuntimeReady, components.siteTitleReady]);
      if (!(await findLiveSiteToolRun({ runId, runStore, workspaceId, plugins }))) { refuse(); return; }
      const snapshot = await components.chartProviderSnapshot({});
      if (!(await findLiveSiteToolRun({ runId, runStore, workspaceId, plugins }))) { refuse(); return; }
      // res.json would let Express add an ETag and turn a later request into a stale 304.
      res.status(200).setHeader("content-type", "application/json; charset=utf-8");
      res.setHeader("cache-control", "no-store");
      res.end(JSON.stringify({ snapshot: { generation: snapshot.generation, siteProvider: snapshot.siteProvider,
        providers: snapshot.providers.map(({ id, kinds, javascript, stylesheet }) => ({ id, kinds, javascript,
          ...(stylesheet === undefined ? {} : { stylesheet }) })),
      } }));
    })().catch(next);
  };
}

/** Shared authority for execution and both catalogs. The stored live attempt supplies identity;
 * a supplied principal only constrains it. Missing, foreign and terminal records fail closed.
 * @complexity One indexed lookup and O(1) extra space. Storage failures propagate to the route.
 * @example const run = await findLiveSiteToolRun({ runId, runStore, workspaceId });
 */
export async function findLiveSiteToolRun({ runId, runStore, workspaceId, principalId, plugins }: {
  runId: string; runStore: Pick<DurableRunStore, "find">; workspaceId: string; principalId?: string;
  plugins?: Pick<PluginPreflightPorts, "controller">;
}, _optional = {}): Promise<DurableRunHead | undefined> {
  const run = await runStore.find({ runId }, {});
  if (!durableAttemptOwnsAnswer({ attempt: run }) || run?.runId !== runId || run.workspaceId !== workspaceId) {
    plugins?.controller.forget({ runId }, { preservePending: true });
    return undefined;
  }
  return principalId === undefined || run.principalId === principalId ? run : undefined;
}

/** What a tool-RPC request names: the run and the principal, from the body (an execution) or the query (a catalog read). */
function namedRun(request: Parameters<AuthorizeToolRun>[0]): { runId: unknown; principalId: unknown; toolAccess?: unknown } {
  if (request.kind === "catalog") return { runId: request.query.runId, principalId: request.query.principalId };
  const body = request.body as { run?: { id?: unknown }; principal?: { id?: unknown; toolAccess?: unknown } } | undefined;
  return { runId: body?.run?.id, principalId: body?.principal?.id, toolAccess: body?.principal?.toolAccess };
}

/** Binds both RPC routes to this site's current answer attempt. Wire identity and roles confer no
 * authority; only the stored principal is forwarded. A read-only request may still attenuate it.
 * Missing storage fails closed. One indexed lookup per request; O(1) extra space. A storage failure is thrown, so it reaches the host's error path and nothing executes. */
function requireSiteToolRun({ runStore, workspaceId, plugins, catalogSession }: {
  runStore: Pick<DurableRunStore, "find"> | undefined; workspaceId: string;
  plugins?: PluginPreflightPorts; catalogSession?: AsyncLocalStorage<{ authenticated: boolean }>;
}, _optional = {}): AuthorizeToolRun {
  const refuse = () => ({ allowed: false as const,
    response: jsonResponse({ status: 403, body: { error: { code: "FORBIDDEN", message: "a live site run with its recorded principal is required" } } }) });
  return async (request) => {
    const { runId, principalId, toolAccess } = namedRun(request);
    if (!runStore || typeof runId !== "string" || typeof principalId !== "string") return refuse();
    const run = await findLiveSiteToolRun({ runStore, runId, workspaceId, principalId, plugins });
    if (!run) return refuse();
    const session = recordedAdminSessionChat({ contextRef: run.request.contextRef });
    if (request.kind === "catalog") {
      const scope = catalogSession?.getStore();
      if (scope) scope.authenticated = session;
      return { allowed: true as const };
    }
    // The principal replaces whatever the caller wrote; every other field it sent is dropped. Its id is the stored run's own:
    // `findLiveSiteToolRun` returned the run only because the stored principal equals the one named, so the two cannot differ.
    return { allowed: true as const, principal: adminSessionPrincipal({ principal: { id: principalId, ...(toolAccess === "read-only" ? { toolAccess: "read-only" as const } : {}) }, authenticated: session }) };
  };
}

/** The host the tool RPC list is given. These routes are called by a local process, never a browser, so no request counts as same-origin; the list never asks. Its body limit is its own (`maxBodyBytes`), not a parser's. */
function toolRpcRouteHost({ reporter }: { reporter: ErrorReporter }) {
  // The site's own reporter owns a tool-RPC route incident; this process tracks no operations, hence the explicit no-op.
  return daemonRouteHost({ context: { originPolicy: { isSameOrigin: () => false } }, parserLimitBytes: DEFAULT_TOOL_EXEC_MAX_BODY_BYTES,
    errors: { reporter, observability: NO_OPERATION_TRACKING } });
}

/** The daemon's attachment store, reached over its lookup route with the daemon token; `undefined` with no token. */
function defaultDaemonAttachmentLookup(): AttachmentLookup | undefined {
  const token = assistantDaemonToken({}, {});
  return token ? createRemoteAttachmentLookup({ baseUrl: getAgentDaemonUrl(), token }, { pathPrefix: new URL(getAgentDaemonUrl()).pathname.replace(/\/$/, "") }) : undefined;
}

/** The attached refs of the message that started the daemon's run; none outside a daemon call. */
const messageAttachmentRefs = (): readonly string[] => readDaemonCallContext()?.attachmentRefs ?? [];

/**
 * The three chat-attachment tools, mirroring `agent-daemon-server.ts`'s registrations. The store is
 * the daemon's (its sole owner); this process never builds one. Outside a daemon call `getStore`
 * answers `undefined`, which each tool already reports as "not available".
 * @param required.registrations The surface's own registrations; promote reuses `media_upload_asset`'s handler.
 * @param optional.getLookup Test seam; defaults to the daemon's remote lookup.
 * @complexity O(registrations) to find `media_upload_asset`.
 */
export function buildDaemonAttachmentTools(
  { deps, registrations }: { deps: Omit<Parameters<typeof buildLibrarySaveAttachmentTool>[0]["deps"], "refuseUnexpectedKeys">; registrations: readonly ToolRegistration[] },
  { getLookup = defaultDaemonAttachmentLookup }: { getLookup?: () => AttachmentLookup | undefined } = {},
): ToolRegistration[] {
  const getStore = (): AttachmentLookup | undefined => (readDaemonCallContext() ? getLookup() : undefined);
  // The daemon checked the issued path's run and integrity. Reuse the bounded stream reader
  // for both Library and media so growth after stat cannot trigger an unbounded allocation.
  const readAttachmentFile = ({ path }: { path: string }, _optional = {}): Promise<Uint8Array> =>
    openFsFileForRead({ rootPath: dirname(path), relativePath: basename(path), maxBytes: MAX_DOCUMENT_BYTES });
  const tools: ToolRegistration[] = [
    buildLibrarySaveAttachmentTool({ deps: { ...deps, refuseUnexpectedKeys: (input, allowed) => refuseUnexpectedKeys({ input, allowed }) }, getStore, getMessageAttachmentRefs: messageAttachmentRefs, archiveReader: createDocumentArchiveReader(documentArchiveDeps), readFile: readAttachmentFile, isAttachmentRejected: ({ error }) => error instanceof AttachmentRejectedError, byteLengthUtf8: ({ text }) => Buffer.byteLength(text, "utf8"), encodeUtf8: ({ text }) => Buffer.from(text, "utf8"), description: 'Save a document to this site\'s private, assistant-only Library so it survives chat cleanup. Supply EITHER attachmentRef from this exact message (use chat_list_pending_attachments), OR name plus content for generated Markdown/plain text, e.g. {name:"BRAND.md",content:"# Brand\\n..."}. Generated text needs a .md/.txt plain filename and a non-empty UTF-8 body. Generated text caps at 100 MiB. Attached documents use the chat upload limit. Attachments accept .md, .txt, .pdf, .docx, .csv, .json, .doc, .xls, .rtf, .xlsx, .pptx, .pages, .key. For picked-folder/site documents use files_copy with destination:{kind:"library"}. Documents are never published; other attachments remain temporary.' }),
    buildListPendingChatAttachmentsTool({ getStore, getMessageAttachmentRefs: messageAttachmentRefs }),
  ];
  const mediaUpload = registrations.find((registration) => registration.descriptor.id === "media_upload_asset");
  if (mediaUpload) {
    const promote = buildPromoteChatAttachmentTool({
      getStore, mediaUploadHandler: mediaUpload.handler, readFile: readAttachmentFile,
      isAttachmentRejected: ({ error }) => error instanceof AttachmentRejectedError,
      // Encoding is synchronous and read-only. View the exact slice to avoid a second attachment-sized allocation.
      encodeBase64: ({ bytes }) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64"),
    });
    tools.push(withMediaDescriptionGuidance({ registration: promote }));
  }
  return tools;
}

/**
 * Plugin-install attachments: in a daemon call only the run's own message refs are readable (as the
 * daemon's reader binds them); otherwise BYOK's owner-scoped reader, unchanged.
 */
export function createDaemonAwareInstallAttachmentReader({ uploadDirectory }: { uploadDirectory: string }, _optional = {}): InstallAttachmentReader {
  const daemon = createPluginInstallAttachmentReader({}, { uploadDirectory, getMessageAttachmentRefs: messageAttachmentRefs });
  const byok = createPluginInstallAttachmentReader({}, { uploadDirectory });
  return (input, options) => (readDaemonCallContext() ? daemon : byok)(input, options);
}

/**
 * Native approval memory keyed to the daemon's conversation. A BYOK turn has none, so outside a
 * daemon call nothing is remembered (`has` → false, `grant` → no-op) — exactly as with no memory
 * bound; binding the real one there would fail every "yes" with NATIVE_APPROVAL_CONVERSATION_REQUIRED.
 */
export function createDaemonApprovalMemory({ store, workspaceId, clock }: { store: ConversationToolApprovalStore; workspaceId: string; clock: Clock }, _optional = {}): RememberedApprovalPort {
  const inner = createNativeApprovalMemory({ store, workspaceId, clock, conversationIdForRun: () => readDaemonCallContext()?.conversationId });
  return {
    has: async (input) => (readDaemonCallContext() ? inner.has(input) : false),
    grant: async (input) => { if (readDaemonCallContext()) await inner.grant(input); },
  };
}
