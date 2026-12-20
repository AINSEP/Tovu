/** Site RPC adapter for the daemon. Remote descriptors never acquire executable registrations. */
import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod/v3";
import type { ToolDescriptor, ToolRegistry } from "@jini-ai/core";
import { createRemoteToolExecutor } from "@jini-ai/daemon";
import { fetchTextWithTimeout, ResponseLimitExceededError } from "@jini-ai/platform/fetch-with-timeout";
import { SITE_TOOL_CATALOG_MAX_PAGES, SITE_TOOL_CATALOG_PAGE_BYTES, SITE_TOOL_CATALOG_PAGING_HEADER } from "#src/assistant/site-tool-catalog-pages";
import { buildToolCatalogQuery } from "#src/assistant/tool-catalog-query";
import { createPrefixToolFamilyPort, TOOL_CATALOG_ROUTE_PATH } from "@jini-ai/daemon/http";
import { buildComponentCatalogQuery, chartCatalogManifests } from "#src/assistant/component-catalog-query";
import type { DaemonCallContext } from "@jini-ai/daemon/daemon-call-context";
import { withToolCatalogAudit } from "#src/assistant/tool-audit-preset";
import type { ToolAttemptAuditSink } from "@jini-ai/core/contracts/site/daemon-tool-audit";

const componentResponse = z.object({ snapshot: z.object({
  generation: z.string(), siteProvider: z.string(), providers: z.array(z.object({
    id: z.string(), kinds: z.array(z.string()), javascript: z.string(), stylesheet: z.string().optional(),
  }).strict()),
}).strict() }).strict();
const toolResponse = z.object({ tools: z.array(z.object({
  id: z.string().min(1), description: z.string().optional(), inputSchema: z.unknown().optional(),
  readOnly: z.boolean().optional(), requiresConfirmation: z.boolean().optional(),
  timeoutMs: z.number().optional(), maxOutputBytes: z.number().optional(),
}).passthrough()), page: z.object({
  snapshot: z.string().regex(/^[a-f0-9]{64}$/), nextOffset: z.number().int().positive().nullable(),
}).strict().optional() });
const preflightResponse = z.object({ prefix: z.string().nullable(), refusalPrefix: z.string(), pluginIds: z.array(z.string()) }).strict();
const guidanceOffer = z.object({ offerId: z.string().min(1), fullSections: z.array(z.object({ pluginId: z.string().min(1), text: z.string() }).strict()),
  fullPrefix: z.string(), catalogPrefix: z.string() }).strict();
const offerResponse = preflightResponse.extend({ offer: guidanceOffer.nullable() }).strict();
const commitResponse = z.object({ pluginIds: z.array(z.string()) }).strict();

type SiteCatalog = { tools: readonly ToolDescriptor[]; query: ReturnType<typeof buildToolCatalogQuery>; revision: number };
type LiveRun = { principalId: string; revision: number; componentRefresh?: symbol; components?: ReturnType<typeof buildComponentCatalogQuery> };

type SiteToolsRequired = {
  baseUrl: string; token: string; localRegistry: Pick<ToolRegistry, "list">;
  contextFor: (required: { runId: string }) => DaemonCallContext;
  audit?: { sink: ToolAttemptAuditSink; workspaceId: string };
};
type SiteToolsOptional = { fetch?: typeof fetch; buildCatalog?: typeof buildToolCatalogQuery };

/** Compose Tovu's principal-scoped discovery over the site's own RPC, with timed, uncached reads.
 * `start` must finish before CLI launch; `finish` releases the principal after its last run.
 * @throws Transport/schema errors propagate; absent/terminal identities always fail closed.
 * @complexity O(t) catalog storage per live principal (t tools); O(1) run identity lookup.
 * @example const host = createDaemonSiteTools({ baseUrl, token, localRegistry, contextFor });
 */
export function createDaemonSiteTools(required: SiteToolsRequired, optional: SiteToolsOptional = {}) {
  const state = createDaemonSiteToolsState(required, optional);
  const registry: Pick<ToolRegistry, "list" | "has"> = { list: (_required = {}, _options = {}) => {
    const entry = live(state);
    const catalog = state.principals.get(entry.principalId);
    if (!catalog) throw new Error("site tool catalog is unavailable");
    const local = state.localRegistry.list({});
    const localIds = new Set(local.map(tool => tool.id));
    return [...local, ...catalog.tools.filter(tool => !localIds.has(tool.id))];
  }, has: ({ toolId }: { toolId: string }) => registry.list({}).some(tool => tool.id === toolId) };
  const catalog = {
    search: (required: Parameters<ReturnType<typeof buildToolCatalogQuery>["search"]>[0], optional?: Parameters<ReturnType<typeof buildToolCatalogQuery>["search"]>[1]) => scopedCatalog(state).search(required, optional),
    describe: (required: Parameters<ReturnType<typeof buildToolCatalogQuery>["describe"]>[0]) => scopedCatalog(state).describe(required),
  };
  return { start: start.bind(undefined, state), finish: finish.bind(undefined, state),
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

  function catalogError({ catalog, stage, code, cause }: {
    catalog: string; stage: string; code: string; cause: unknown;
  }) {
    return Object.assign(new Error(`site ${catalog} catalog failed at ${stage} (${code})`, { cause }), { catalog, stage, code });
  }

  async function read<T>(state: DaemonSiteToolsState, { catalog, path, query, schema, maxResponseBytes, signal }: {
    catalog: "tool" | "component"; path: string; query: Record<string, string>;
    schema: z.ZodType<T, z.ZodTypeDef, unknown>; maxResponseBytes: number; signal?: AbortSignal;
  }): Promise<T> {
    const url = new URL(path, state.baseUrl);
    url.search = new URLSearchParams(query).toString();
    const headers = new Headers({ authorization: `Bearer ${state.token}` });
    if (catalog === "tool") headers.set(SITE_TOOL_CATALOG_PAGING_HEADER, "1");
    const { response, text } = await fetchTextWithTimeout({ url, timeoutMs: 15_000,
      init: { headers, cache: "no-store", redirect: "error", ...(signal ? { signal } : {}) },
    }, { ...(state.optional.fetch ? { fetch: state.optional.fetch } : {}), maxResponseBytes, strictUtf8: true }).catch(cause => {
      const code = cause instanceof ResponseLimitExceededError ? "CATALOG_RESPONSE_LIMIT" : "CATALOG_READ_FAILED";
      throw catalogError({ catalog, stage: "read", code, cause });
    });
    if (!response.ok) throw catalogError({ catalog, stage: "http", code: "CATALOG_REFUSED", cause: new Error(`HTTP ${response.status}`) });
    let value: unknown;
    try { value = JSON.parse(text); }
    catch (cause) { throw catalogError({ catalog, stage: "json", code: "CATALOG_INVALID_JSON", cause }); }
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw catalogError({ catalog, stage: "schema", code: "CATALOG_INVALID_SCHEMA", cause: parsed.error });
    return parsed.data;
  }

  function incompleteCatalog(message: string) {
    return catalogError({ catalog: "tool", stage: "pagination", code: "CATALOG_INCOMPLETE", cause: new Error(message) });
  }

  async function readTools(state: DaemonSiteToolsState, { runId, entry }: { runId: string; entry: LiveRun }): Promise<readonly ToolDescriptor[]> {
    const tools: z.infer<typeof toolResponse>["tools"] = [];
    const query: Record<string, string> = { runId, principalId: entry.principalId };
    const signal = AbortSignal.timeout(15_000);
    for (let count = 0; count < SITE_TOOL_CATALOG_MAX_PAGES; count++) {
      const result = await read(state, { catalog: "tool", path: TOOL_CATALOG_ROUTE_PATH, query, schema: toolResponse,
        maxResponseBytes: SITE_TOOL_CATALOG_PAGE_BYTES, signal });
      if (state.runs.get(runId) !== entry) throw new Error("a live run is required for site discovery");
      const page = result.page;
      if (query.snapshot !== undefined && page?.snapshot !== query.snapshot) throw incompleteCatalog("snapshot changed");
      for (const tool of result.tools) tools.push(tool);
      if (page?.nextOffset == null) return tools as readonly ToolDescriptor[];
      if (result.tools.length === 0 || page.nextOffset !== tools.length) throw incompleteCatalog("invalid next offset");
      query.snapshot = page.snapshot;
      query.offset = String(page.nextOffset);
    }
    throw incompleteCatalog("page limit reached");
  }

  /** Refresh on every start, retaining an existing entry only while another run of its principal
   * lives. A late response cannot resurrect a terminal run or overwrite a newer start. O(t). */
  async function start(state: DaemonSiteToolsState, { runId, principalId }: { runId: string; principalId: string }, _options = {}): Promise<void> {
    const previous = state.runs.get(runId);
    if (previous && previous.principalId !== principalId) throw new Error("a live run cannot change principal");
    const entry: LiveRun = { principalId, revision: ++state.revision };
    state.runs.set(runId, entry);
    try {
      const tools = await readTools(state, { runId, entry });
      if (state.runs.get(runId) !== entry) throw new Error("a live run is required for site discovery");
      if ((state.principals.get(principalId)?.revision ?? 0) > entry.revision) return;
      installCatalog(state, { principalId, tools, revision: entry.revision });
    } catch (error) { if (state.runs.get(runId) === entry) finish(state, { runId }); throw error; }
  }

  /** Replace a principal's catalog: local tools first, site tools only where no local id exists. O(t). */
  function installCatalog(state: DaemonSiteToolsState, { principalId, tools, revision }: { principalId: string; tools: readonly ToolDescriptor[]; revision: number }, _options = {}): void {
    const local = state.localRegistry.list({});
    const localIds = new Set(local.map(tool => tool.id));
    const query = (state.optional.buildCatalog ?? buildToolCatalogQuery)({ list: () => [...local, ...tools.filter(tool => !localIds.has(tool.id))] });
    state.principals.get(principalId)?.query.dispose();
    state.principals.set(principalId, { tools, query, revision });
  }

  /** Retain catalogs until this principal's final run ends; discard pending component state too.
   * @complexity O(r) scan of live runs; one bounded map per daemon, no background work. */
  function finish(state: DaemonSiteToolsState, { runId }: { runId: string }, _options = {}): void {
    const entry = state.runs.get(runId);
    state.runs.delete(runId);
    if (!entry || [...state.runs.values()].some(run => run.principalId === entry.principalId)) return;
    state.principals.get(entry.principalId)?.query.dispose();
    state.principals.delete(entry.principalId);
  }

  /** Refresh before each component request, clearing stale data before I/O. Only wire metadata is
   * accepted; executable/Zod manifests are reconstructed by the existing catalog owner. O(p+k). */
  async function refreshComponents(state: DaemonSiteToolsState, { runId }: { runId: string }, _options = {}): Promise<void> {
    const entry = live(state, { runId });
    const refresh = Symbol();
    entry.componentRefresh = refresh;
    delete entry.components;
    const { snapshot } = await read(state, { catalog: "component", path: "/internal/component-catalog",
      query: { runId }, schema: componentResponse, maxResponseBytes: 1024 * 1024 });
    if (state.runs.get(runId) !== entry) throw new Error("a live run is required for site discovery");
    if (entry.componentRefresh !== refresh) throw new Error("component catalog refresh was superseded");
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
    const { response, text } = await postPreflight(state, { body, timeoutMs: 10 * 60_000 }, { signal });
    if (!response.ok) throw new Error("site plugin preparation is unavailable");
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
    if (!reply.response.ok) throw new Error("site plugin guidance could not be recorded");
    if (state.runs.get(runId) !== entry) throw new Error("a live run is required for site discovery");
    return commitResponse.parse(JSON.parse(reply.text));
  }

  /** Authenticated, bounded, uncached, no-redirect POST to the one preflight path. */
  function postPreflight(state: DaemonSiteToolsState, { body, timeoutMs }: { body: Record<string, unknown>; timeoutMs: number }, { signal }: { signal?: AbortSignal | undefined } = {}) {
    return fetchTextWithTimeout({ url: new URL("/internal/agent-plugin-preflight", state.baseUrl), timeoutMs,
      init: { method: "POST", headers: { authorization: `Bearer ${state.token}`, "content-type": "application/json" },
        body: JSON.stringify(body), ...(signal ? { signal } : {}), cache: "no-store", redirect: "error" } },
    { ...(state.optional.fetch ? { fetch: state.optional.fetch } : {}), maxResponseBytes: 1024 * 1024, strictUtf8: true });
  }

  /** Attribute discovery to this request's real identity, sharing only the principal's FTS index.
   * The audit wrapper owns recording; constructing it adds no index or background resource. O(1). */
  function scopedCatalog(state: DaemonSiteToolsState) {
    const entry = live(state);
    const runId = state.scope.getStore();
    if (runId === undefined) throw new Error("site tool catalog has no active run id");
    const query = state.principals.get(entry.principalId)?.query;
    if (!query) throw new Error("site tool catalog is unavailable");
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