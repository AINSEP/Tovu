/** Site RPC adapter for the daemon. Remote descriptors never acquire executable registrations. */
import { SESSION_CHAT_TOOL_IDS } from "#src/contracts/core/admin-session-tool-ids";
import { AsyncLocalStorage } from "node:async_hooks";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod/v3";
import { fetchDaemonText } from "../shared/refusal-reason.js";
import { redactedFailureText } from "#src/platform/failure-text";
import { FEDERATED_TOOL_CATALOG_PATH, FEDERATED_TOOL_ID_PREFIX, LOCAL_TOOL_IDS_HEADER } from "#src/contracts/core/federated-tool-catalog";
import type { ToolDescriptor, ToolRegistry } from "@jini-ai/core";
import { createRemoteToolExecutor } from "@jini-ai/daemon";
import { ResponseLimitExceededError } from "@jini-ai/platform/fetch-with-timeout";
import { buildToolCatalogQuery } from "#src/assistant/tool-catalog-query";
import { createPrefixToolFamilyPort, TOOL_CATALOG_ROUTE_PATH } from "@jini-ai/daemon/http";
import { buildComponentCatalogQuery, chartCatalogManifests } from "#src/assistant/component-catalog-query";
import type { DaemonCallContext } from "@jini-ai/daemon/daemon-call-context";
import { withToolCatalogAudit } from "#src/assistant/tool-audit-preset";
import type { ToolAttemptAuditSink } from "@jini-ai/core/contracts/site/daemon-tool-audit";

/** The one catalog failure a user can act on, so its message is written to be shown to them.
 * External tool servers and plugins set no bound on how many entries they add. */
export class SiteCatalogTooLargeError extends Error {
  override name = "SiteCatalogTooLargeError";
  constructor({ what, limitBytes }: { what: "tools" | "components"; limitBytes: number }, _optional = {}) {
    super(`The assistant's list of ${what} is over the ${limitBytes / (1024 * 1024)} MB limit. Turn off a plugin or external tool server that adds many ${what}.`);
  }
}

const componentResponse = z.object({ snapshot: z.object({
  generation: z.string(), siteProvider: z.string(), providers: z.array(z.object({
    id: z.string(), kinds: z.array(z.string()), javascript: z.string(), stylesheet: z.string().optional(),
  }).strict()),
}).strict() }).strict();
const toolResponse = z.object({ tools: z.array(z.object({
  id: z.string().min(1), description: z.string().optional(), inputSchema: z.unknown().optional(),
  readOnly: z.boolean().optional(), requiresConfirmation: z.boolean().optional(),
  timeoutMs: z.number().optional(), maxOutputBytes: z.number().optional(),
}).passthrough()) });
const preflightResponse = z.object({ prefix: z.string().nullable(), refusalPrefix: z.string(), pluginIds: z.array(z.string()), pinRefusal: z.string().optional() }).strict();
const guidanceOffer = z.object({ offerId: z.string().min(1), fullSections: z.array(z.object({ pluginId: z.string().min(1), text: z.string() }).strict()),
  fullPrefix: z.string(), catalogPrefix: z.string() }).strict();
const offerResponse = preflightResponse.extend({ offer: guidanceOffer.nullable() }).strict();
const commitResponse = z.object({ pluginIds: z.array(z.string()) }).strict();
type SiteCatalog = { tools: readonly ToolDescriptor[]; query: ReturnType<typeof buildToolCatalogQuery>; revision: number };
type LiveRun = { principalId: string; catalogKey?: string; componentsAsked?: number; componentsShown?: number; components?: ReturnType<typeof buildComponentCatalogQuery> };

type SiteToolsRequired = {
  baseUrl: string; token: string; localRegistry: Pick<ToolRegistry, "list">;
  contextFor: (required: { runId: string }) => DaemonCallContext;
  audit?: { sink: ToolAttemptAuditSink; workspaceId: string };
};
type SiteToolsOptional = { fetch?: typeof fetch; buildCatalog?: typeof buildToolCatalogQuery; console?: Pick<Console, 'warn'> };

/** Compose Tovu's principal-scoped discovery over the site's own RPC, with bounded, uncached reads.
 * `start` must finish before CLI launch; `finish` releases the principal after its last run.
 * @throws Transport/schema errors propagate; absent/terminal identities always fail closed.
 * @complexity O(t) catalog storage per live principal (t tools); O(1) run identity lookup.
 * @example const host = createDaemonSiteTools({ baseUrl, token, localRegistry, contextFor });
 */
export function createDaemonSiteTools(required: SiteToolsRequired, optional: SiteToolsOptional = {}) {
  const state = createDaemonSiteToolsState(required, optional);
  const registry: Pick<ToolRegistry, "list" | "has"> = { list: (_required = {}, _options = {}) => {
    const entry = live(state);
    const catalog = state.principals.get(entry.catalogKey ?? "");
    if (!catalog) throw new Error("site tool catalog is unavailable");
    const local = state.localRegistry.list({});
    const localIds = new Set(local.map(tool => tool.id));
    return [...local, ...catalog.tools.filter(tool => !localIds.has(tool.id))];
  }, has: ({ toolId }: { toolId: string }) => registry.list({}).some(tool => tool.id === toolId) };
  const catalog = {
    search: (required: Parameters<ReturnType<typeof buildToolCatalogQuery>["search"]>[0], optional?: Parameters<ReturnType<typeof buildToolCatalogQuery>["search"]>[1]) => scopedCatalog(state).search(required, optional),
    describe: (required: Parameters<ReturnType<typeof buildToolCatalogQuery>["describe"]>[0], optional?: Parameters<ReturnType<typeof buildToolCatalogQuery>["describe"]>[1]) => scopedCatalog(state).describe(required, optional),
    // The server reads these itself when it publishes a run's start-up tools; the model asked for none of them.
    describeForStartup: (required: Parameters<ReturnType<typeof buildToolCatalogQuery>["describe"]>[0], optional?: Parameters<ReturnType<typeof buildToolCatalogQuery>["describe"]>[1]) => principalCatalog(state).describe(required, optional),
  };
  return { start: start.bind(undefined, state), finish: finish.bind(undefined, state), refreshTools: refreshChangedTools.bind(undefined, state),
    withRun: <T>(input: { runId: string; fn: () => T }, options = {}) => withRun(state, input, options), registry, catalog, refreshComponents: refreshComponents.bind(undefined, state), preflight: preflight.bind(undefined, state),
    offerPluginGuidance: offerPluginGuidance.bind(undefined, state), commitPluginGuidance: commitPluginGuidance.bind(undefined, state), families: createPrefixToolFamilyPort({ registry, familyId: "content_read", selectorKeys: ["resource", "type", "entity", "kind"] }),
    components: {
      search: (required: Parameters<ReturnType<typeof buildComponentCatalogQuery>["search"]>[0], optional?: Parameters<ReturnType<typeof buildComponentCatalogQuery>["search"]>[1]) => components(state).search(required, optional),
      describe: (required: Parameters<ReturnType<typeof buildComponentCatalogQuery>["describe"]>[0]) => components(state).describe(required),
    },
    remote: createRemoteToolExecutor({ baseUrl: state.baseUrl, token: state.token }, { contextFor: ({ run }) => ({ ...state.contextFor({ runId: run.id }), localToolIds: state.localRegistry.list({}).map(tool => tool.id) }) }),
  };
}

function createDaemonSiteToolsState({ baseUrl, token, localRegistry, contextFor, audit }: SiteToolsRequired, optional: SiteToolsOptional) {
  const scope = new AsyncLocalStorage<string>();
  const runs = new Map<string, LiveRun>();
  const principals = new Map<string, SiteCatalog>();
  let revision = 0;
  return { baseUrl, token, localRegistry, contextFor, audit, optional, scope, runs, principals, revision };
}

type DaemonSiteToolsState = ReturnType<typeof createDaemonSiteToolsState>;

  /** Native run scope covers synchronous package catalog/metadata ports across awaited calls.
   * A missing run is an error, never the last caller's snapshot. O(1). */
  function withRun<T>(state: DaemonSiteToolsState, { runId, fn }: { runId: string; fn: () => T }, _options = {}): T {
    live(state, { runId });
    return state.scope.run(runId, fn);
  }

  /** Resolve only an entry that is still live; never infer identity from an unscoped browser call. */
  function live(state: DaemonSiteToolsState, { runId = state.scope.getStore() }: { runId?: string } = {}): LiveRun {
    const entry = runId === undefined ? undefined : state.runs.get(runId);
    if (!entry) throw new Error("a live run is required for site discovery");
    return entry;
  }

  /** One timed, byte-bounded read. Redirects are refused so the private bearer cannot leave the site.
   * Uses Jini's existing body-limit/timeout owner and process TLS trust roots; never retries.
   * @complexity O(b) time/space, capped at 1 MiB components / 16 MiB tool descriptors. */
  async function read(state: DaemonSiteToolsState, { path, query, maxResponseBytes }: { path: string; query: Record<string, string>; maxResponseBytes: number }, { localToolIds }: { localToolIds?: URLSearchParams } = {}): Promise<unknown> {
    const url = new URL(path, state.baseUrl);
    url.search = new URLSearchParams(query).toString();
    try {
      const headers = new Headers({ authorization: `Bearer ${state.token}` });
      if (localToolIds?.size) headers.set(LOCAL_TOOL_IDS_HEADER, localToolIds.toString());
      const { response, text, reason } = await fetchDaemonText({ url, timeoutMs: 15_000, maxResponseBytes,
        init: { headers, cache: "no-store", redirect: "error" } },
      { ...(state.optional.fetch ? { fetch: state.optional.fetch } : {}), exactSecrets: [state.token], strictUtf8: true });
      if (!response.ok) throw new Error(`site catalog refused (${response.status})${reason}`);
      return JSON.parse(text) as unknown;
    } catch (error) {
      throw reportReadFailure(state, { path, error });
    }
  }

  /** Log a failed catalog read and return the error the caller sees. */
  function reportReadFailure(state: DaemonSiteToolsState, { path, error }: { path: string; error: unknown }): unknown {
    // JSON parser messages may quote the catalog payload.
    const detail = error instanceof SyntaxError ? "The site returned malformed JSON." : redactedFailureText({ error }, { exactSecrets: [state.token] });
    (state.optional.console ?? console).warn(`[agent-daemon] site catalog unavailable: ${path}`, detail);
    if (!(error instanceof ResponseLimitExceededError)) return error;
    const what = path === "/internal/component-catalog" ? "components" : "tools";
    return new SiteCatalogTooLargeError({ what, limitBytes: error.limitBytes });
  }

  /** Refresh on every start, retaining an existing entry only while another run of its principal
   * lives. A late response cannot resurrect a terminal run or overwrite a newer start. O(t). */
  async function start(state: DaemonSiteToolsState, { runId, principalId }: { runId: string; principalId: string }, _options = {}): Promise<void> {
    const previous = state.runs.get(runId);
    if (previous && previous.principalId !== principalId) throw new Error("a live run cannot change principal");
    const entry: LiveRun = { principalId, ...(previous?.catalogKey ? { catalogKey: previous.catalogKey } : {}) };
    state.runs.set(runId, entry);
    try {
      await refreshTools(state, { runId });
    } catch (error) { if (state.runs.get(runId) === entry) finish(state, { runId }); throw error; }
  }

  /** Use the same shadowing policy for the initial catalog and subsequent polls. */
  function localCatalogIds({ localRegistry }: Pick<DaemonSiteToolsState, "localRegistry">, _optional = {}): URLSearchParams {
    const ids = new URLSearchParams();
    for (const tool of localRegistry.list({})) ids.append("id", tool.id);
    return ids;
  }

  /** A live run's poll. Only a tool server's tools change mid-run, so read just those and fetch the
   * whole catalog when they differ from what this principal already holds. */
  async function refreshChangedTools(state: DaemonSiteToolsState, { runId }: { runId: string }, _optional = {}): Promise<void> {
    const { principalId, catalogKey } = live(state, { runId });
    const { tools } = toolResponse.parse(await read(state, { path: FEDERATED_TOOL_CATALOG_PATH, query: { runId, principalId }, maxResponseBytes: 16 * 1024 * 1024 }, { localToolIds: localCatalogIds(state) }));
    const held = state.principals.get(catalogKey ?? "")?.tools.filter(tool => tool.id.startsWith(FEDERATED_TOOL_ID_PREFIX));
    if (isDeepStrictEqual(held, tools)) return;
    await refreshTools(state, { runId });
  }

  /** Read the site's current admissions with the same principal and lifetime checks as startup. */
  async function refreshTools(state: DaemonSiteToolsState, { runId }: { runId: string }, _optional = {}): Promise<void> {
    const entry = live(state, { runId });
    const { principalId } = entry;
    const revision = ++state.revision;
    const localToolIds = localCatalogIds(state);
    const parsed = toolResponse.parse(await read(state, { path: TOOL_CATALOG_ROUTE_PATH, query: { runId, principalId }, maxResponseBytes: 16 * 1024 * 1024 }, { localToolIds }));
    if (state.runs.get(runId) !== entry) throw new Error("a live run is required for site discovery");
    const tools = parsed.tools as readonly ToolDescriptor[];
    // An API-authenticated run must never borrow the same person's signed-in chat roster.
    const key = JSON.stringify([principalId, tools.some(tool => SESSION_CHAT_TOOL_IDS.has(tool.id))]);
    const previous = entry.catalogKey;
    entry.catalogKey = key;
    releaseCatalog(state, previous);
    const current = state.principals.get(key);
    if (current && current.revision > revision) return;
    // Polling a stable server roster should keep the existing search index.
    if (current && isDeepStrictEqual(current.tools, tools)) {
      current.revision = revision;
      return;
    }
    installCatalog(state, { key, tools, revision });
  }

  /** Replace a principal's catalog: local tools first, site tools only where no local id exists. O(t). */
  function installCatalog(state: DaemonSiteToolsState, { key, tools, revision }: { key: string; tools: readonly ToolDescriptor[]; revision: number }, _options = {}): void {
    const local = state.localRegistry.list({});
    const localIds = new Set(local.map(tool => tool.id));
    const roster = [...local, ...tools.filter(tool => !localIds.has(tool.id))];
    // Admission and Agent Plugin preflight need descriptors only. Stay on this immutable roster
    // until the agent or the startup discovery path actually asks the full-text index a question.
    const query = (state.optional.buildCatalog ?? buildToolCatalogQuery)({ list: () => roster }, { deferIndex: true });
    state.principals.get(key)?.query.dispose();
    state.principals.set(key, { tools, query, revision });
  }

  /** Retain catalogs until this principal's final run ends; discard pending component state too.
   * @complexity O(r) scan of live runs; one bounded map per daemon, no background work. */
  function finish(state: DaemonSiteToolsState, { runId }: { runId: string }, _options = {}): void {
    const entry = state.runs.get(runId);
    state.runs.delete(runId);
    // A roster is retained only by runs with the same credential authority.
    releaseCatalog(state, entry?.catalogKey);
  }

  function releaseCatalog(state: DaemonSiteToolsState, key: string | undefined): void {
    if (key === undefined || [...state.runs.values()].some(run => run.catalogKey === key)) return;
    state.principals.get(key)?.query.dispose();
    state.principals.delete(key);
  }

  /** Refresh before each component request, clearing stale data before I/O. Only wire metadata is
   * accepted; executable/Zod manifests are reconstructed by the existing catalog owner. O(p+k). */
  async function refreshComponents(state: DaemonSiteToolsState, { runId }: { runId: string }, _options = {}): Promise<void> {
    const entry = live(state, { runId });
    entry.components = undefined;
    // Refreshes of one run can overlap and answer out of order, so each takes a number.
    const asked = (entry.componentsAsked ?? 0) + 1;
    entry.componentsAsked = asked;
    const { snapshot } = componentResponse.parse(await read(state, { path: "/internal/component-catalog", query: { runId }, maxResponseBytes: 1024 * 1024 }));
    if (state.runs.get(runId) !== entry) throw new Error("a live run is required for site discovery");
    // An answer older than the one already shown is dropped.
    if (asked < (entry.componentsShown ?? 0)) return;
    entry.componentsShown = asked;
    const manifests = chartCatalogManifests({ snapshot });
    entry.components = buildComponentCatalogQuery({ getManifests: () => manifests });
  }

  /** Ask the sole plugin owner to prepare this attempt. Consent surfaces arrive as short callbacks
   * to the daemon log, so this response ends at preparation, never at run termination. The bound
   * wait allows a human to answer the existing consent exchange; cancellation closes it promptly.
   * @throws Transport/schema errors or a run ending during preparation. No retries.
   * @complexity O(prefix bytes), bounded to 1 MiB and ten minutes including human consent.
   */
  async function preflight(state: DaemonSiteToolsState, { runId, signal }: { runId: string; signal?: AbortSignal }, _options = {}): Promise<z.infer<typeof preflightResponse>> {
    return preparePlugins(state, { runId, body: { runId }, schema: preflightResponse }, signal ? { signal } : {});
  }

  /** Offer mode: `prefix` carries pins only; `offer` carries optional guidance nothing has recorded yet.
   * Same transport, bound and liveness check as `preflight`. No retries. O(prefix bytes). */
  async function offerPluginGuidance(state: DaemonSiteToolsState, { runId }: { runId: string }, { signal }: { signal?: AbortSignal | undefined } = {}): Promise<z.infer<typeof offerResponse>> {
    return preparePlugins(state, { runId, body: { op: "offer", runId }, schema: offerResponse }, signal ? { signal } : {});
  }

  async function preparePlugins<T>(state: DaemonSiteToolsState, { runId, body, schema }: { runId: string; body: Record<string, unknown>; schema: z.ZodType<T> }, { signal }: { signal?: AbortSignal | undefined } = {}): Promise<T> {
    const entry = live(state, { runId });
    const { response, text, reason } = await postPreflight(state, { body, timeoutMs: 10 * 60_000 }, { signal });
    if (!response.ok) throw new Error(`site plugin preparation is unavailable (${response.status})${reason}`);
    if (state.runs.get(runId) !== entry) throw new Error("a live run is required for site discovery");
    return schema.parse(JSON.parse(text));
  }

  /** Record which offered ids the launched prompt actually carries. Only a lost reply is retried, at
   * most once, with the identical run, offer and ids, and only while the run is unaborted and still the
   * same live entry; the server's cached receipt makes that replay record nothing twice. A refusal,
   * an aborted run or a replaced entry is never retried. O(ids).
   */
  async function commitPluginGuidance(state: DaemonSiteToolsState, { runId, offerId, deliveredIds }: { runId: string; offerId: string; deliveredIds: readonly string[] }, { signal }: { signal?: AbortSignal | undefined } = {}): Promise<z.infer<typeof commitResponse>> {
    const entry = live(state, { runId });
    const send = () => postPreflight(state, { body: { op: "commit", runId, offerId, deliveredIds: [...deliveredIds] }, timeoutMs: 60_000 }, { signal });
    let reply: Awaited<ReturnType<typeof send>>;
    try { reply = await send(); }
    catch (error) {
      if (signal?.aborted || state.runs.get(runId) !== entry) throw error;
      reply = await send();
    }
    if (!reply.response.ok) throw new Error(`site plugin guidance could not be recorded (${reply.response.status})${reply.reason}`);
    if (state.runs.get(runId) !== entry) throw new Error("a live run is required for site discovery");
    return commitResponse.parse(JSON.parse(reply.text));
  }

  /** Authenticated, bounded, uncached, no-redirect POST to the one preflight path. */
  function postPreflight(state: DaemonSiteToolsState, { body, timeoutMs }: { body: Record<string, unknown>; timeoutMs: number }, { signal }: { signal?: AbortSignal | undefined } = {}) {
    return fetchDaemonText({ url: new URL("/internal/agent-plugin-preflight", state.baseUrl), timeoutMs, maxResponseBytes: 1024 * 1024,
      init: { method: "POST", headers: { authorization: `Bearer ${state.token}`, "content-type": "application/json" },
        body: JSON.stringify(body), ...(signal ? { signal } : {}), cache: "no-store", redirect: "error" } },
    { ...(state.optional.fetch ? { fetch: state.optional.fetch } : {}), exactSecrets: [state.token], strictUtf8: true });
  }

  /** The live run's principal catalog, never audited. Fails closed when the run or its catalog is gone. */
  function principalCatalog(state: DaemonSiteToolsState) {
    const entry = live(state);
    const query = state.principals.get(entry.catalogKey ?? "")?.query;
    if (!query) throw new Error("site tool catalog is unavailable");
    return query;
  }

  /** Attribute discovery to this request's real identity, sharing only the principal's FTS index.
   * The audit wrapper owns recording; constructing it adds no index or background resource. O(1). */
  function scopedCatalog(state: DaemonSiteToolsState) {
    const entry = live(state);
    const runId = state.scope.getStore();
    if (runId === undefined) throw new Error("site tool catalog has no active run id");
    const query = principalCatalog(state);
    return state.audit ? withToolCatalogAudit({ catalog: query, sink: state.audit.sink, identity: {
      workspaceId: state.audit.workspaceId, runId, principalId: entry.principalId,
    } }, {}) : query;
  }

  /** A failed refresh cannot expose either a previous principal's providers or the core fallback. */
  function components(state: DaemonSiteToolsState) {
    const query = live(state).components;
    if (!query) throw new Error("component catalog is unavailable");
    return query;
  }
