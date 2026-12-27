import { UNAVAILABLE_ERROR_ID } from "@jini-ai/core/errors/reporter";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { runDetached } from "./assistant-detached-task.js";
import type { HttpClientPort as JiniHttpClientPort } from "@jini-ai/core/primitives";
import { afterSettled } from "@jini-ai/core/errors/idioms";
import { getEffective, type SetValueRequired, type SettingsRepoPort } from "@jini-ai/core/settings";
import {
  BUILTIN_SEARCH_PROVIDER_ID, createSearchIndexer, createSearchProviderRegistry, createSearchService, searchIndexName,
  type SearchAccessPort, type SearchDocumentSource, type SearchIndexer, type SearchIndexStatePort,
  type SearchProviderContext, type SearchProviderRegistry, type SearchService, type SearchSourceEvent, type SearchTarget, type SearchTargetPort,
} from "@jini-ai/search";
import type { SearchProvider } from "@jini-ai/core/contracts/site/search";
import { contributeProviders } from "@jini-ai/agent-plugins/lifecycle";
import { createSqlSearchIndexStore, type SearchIndexTables } from "@jini-ai/search/site/index-state-store";

import type { LoadPluginContributions } from "#src/features/agent-plugins/lifecycle";
import { loadSearchProviderContributions, type LoadedSearchProviders } from "#src/features/agent-plugins/search-provider-registry";
import type { MemberContext } from "@jini-ai/user-management/members/types";
import { deriveInstallationId } from "@jini-ai/cms/publish/trust/keys";
import { set } from "#src/features/settings/index";
import { createCmsSearchAccessPort, memberSearchAudiences } from "@jini-ai/search/site/access";
import { createCmsSearchDocumentSources } from "@jini-ai/search/site/cms-document-source";
import { createCmsSearchRules } from "#src/features/site-search/cms-search-rules";
import { toRecord } from "@jini-ai/cms/posts/sql/repo.rows";
import { readSearchProviderSetting, writeSearchProviderSetting } from "@jini-ai/search/site/settings";
import type { KeyringPort } from "@jini-ai/core/contracts/vault";
import { schemaErasedKernel, type ContentKernel } from "#src/platform/db/content-kernel";
import { SqliteMediaRepo } from "#src/platform/db/sqlite/media-repo.sqlite";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { sqlAgentPauseHoldStore } from "../agent-pause-gate.js";
import { mediaPublicPath, mediaUrlKey } from "@jini-ai/cms/media/site/public-path";
import type { MediaRecord } from "@jini-ai/cms/media";
import { createMediaSearchAccessPort, createMediaSearchSource, isPublicSearchImage, unionSearchAccessPorts, type MediaSearchPorts } from "@jini-ai/search/site/media-search-source";
import type { HttpClientPort } from "#src/platform/http/index";

/**
 * @file Site search composition (lots S4/S5/S6): binds `@jini-ai/search`'s generic registry, query
 * service and indexer to this site — the CMS document sources, the `search_index_*` bookkeeping
 * tables (migration 0023), the fail-closed access port, the per-site `core.search/provider` setting,
 * plugin-contributed vendor providers and the vault credentials those vendors need.
 *
 * Built ONCE per composed `RouteDeps` (`deps.ts`'s `createSiteRouteDeps`), never per `createApp`:
 * the registry is mutable (plugin providers join it after boot) and every consumer — the public
 * `GET /api/search` route, the bus subscription, the serving process's maintenance loop and the
 * assistant's search tools — must see the same one.
 *
 * **Built-in provider.** The owner builds the in-process provider; until it exists the optional
 * `builtinProvider` port is empty, so the site's default `builtin` provider is simply unregistered.
 * That is the honest state, not an error: queries answer `unavailable/not_configured`, and the
 * boot rebuild still records a `building` target for `builtin`, so `search_status` shows
 * `registered: false` instead of pretending nothing was chosen.
 *
 * **Vendor credentials.** No new table: a vendor's key is a saved custom credential (Access Tokens →
 * "Add custom provider") labeled exactly {@link searchCredentialLabel} — `Search — <Provider
 * label>`, e.g. `Search — Meilisearch` — with `baseUrl` = the vendor's HTTPS endpoint (passed to
 * the provider as `host`) and the API key as the token (passed as `apiKey`). The same fixed-label
 * convention `boot/resolve-mailer.ts` uses for mail providers, for the same reason: the credential
 * store has no purpose column to key on. A provider receives only the keys it declares in
 * `credentialKeys`; one declaring any other key is not configured (logged).
 *
 * **Index names** come from this install's existing id (`deriveInstallationId`, derived from the site
 * key; the same id publish-trust advertises), so no new setting is persisted. A restore onto a
 * DIFFERENT site key derives a different id, so its index names change and a reindex
 * (`search_reindex`) refills them — which is also what keeps a restored copy running next to the
 * original from writing into the original's vendor index.
 *
 * **Site id.** v1 serves one workspace per content database, and `deps.ts` already reuses
 * `workspaceId` as the site id (ADR-041 §7); this module does the same, and `resolveSiteId` answers
 * `null` for any other workspace so a stray event can never write another site's documents.
 */

/** Exact prefix of the custom-credential label a vendor search provider's key is saved under. */
export const SEARCH_CREDENTIAL_LABEL_PREFIX = "Search — ";

/** Hard per-request budget handed to every provider (and the service's own deadline). */
export const SEARCH_PROVIDER_TIMEOUT_MS = 3000;

/**
 * The custom-credential label for a provider, e.g. `Search — Meilisearch`.
 * @complexity O(label length).
 */
export function searchCredentialLabel(required: { readonly providerLabel: string }, _optional: Record<string, never> = {}): string {
  return `${SEARCH_CREDENTIAL_LABEL_PREFIX}${required.providerLabel}`;
}

/** A saved credential as the vault returns it (`resolveCustomCredentialByLabel`'s relevant half). */
interface SearchVaultCredential {
  readonly baseUrl: string;
  readonly token: string;
}

/** Everything the runtime needs, as ports (the concrete binding is {@link bindSiteSearchPorts}). */
export interface SiteSearchPorts {
  readonly workspaceId: string;
  readonly siteId: string;
  readonly sources: readonly SearchDocumentSource[];
  readonly indexState: SearchIndexStatePort;
  readonly targets: SearchTargetPort;
  readonly access: SearchAccessPort;
  /** This install's stable id (rejects when the site key is missing). */
  installId(): Promise<string>;
  /** The saved credential with this exact label, or null when none is saved. May throw on decrypt. */
  resolveCredential(required: { readonly label: string }): Promise<SearchVaultCredential | null>;
  /** The guarded outbound client (Tovu's request-first shape; adapted for providers here). */
  readonly httpClient: HttpClientPort;
  /** Plugin-contributed vendor providers (`loadSearchProviderContributions` in production). */
  loadPluginProviders(): Promise<LoadedSearchProviders>;
  /** Whether a plugin is STILL active, from its durable activation record (re-read per call; fail closed). */
  isPluginActive(required: { readonly pluginId: string }): Promise<boolean>;
  /** A viewer's audiences from their member session cookie; `[]` for an anonymous viewer. */
  audiencesForSession(required: { readonly sessionToken?: string }): Promise<readonly string[]>;
  readProviderSetting(): Promise<string>;
  writeProviderSetting(required: { readonly principalId: string; readonly providerId: string }): Promise<void>;
  now(): number;
}

interface SiteSearchRuntimeOptional {
  /** The owner's in-process provider, registered as the core `builtin`. EMPTY today. */
  readonly builtinProvider?: SearchProvider;
  /** Opaque storage handle for in-process providers (`ctx.storage`); vendors ignore it. */
  readonly storage?: unknown;
  /** Awaited before plugin providers are offered (the boot settings-definition chain). */
  readonly settingsReady?: Promise<unknown>;
  readonly timeoutMs?: number;
  readonly log?: (message: string) => void;
}

/** What every consumer receives. */
export interface SiteSearchRuntime {
  readonly siteId: string;
  readonly workspaceId: string;
  readonly registry: SearchProviderRegistry;
  readonly service: SearchService;
  readonly indexer: SearchIndexer;
  /** Settles (never rejects) once plugin providers were offered to the registry. */
  readonly ready: Promise<void>;
  audiencesForSession(required: { readonly sessionToken?: string }): Promise<readonly string[]>;
  readProviderSetting(): Promise<string>;
  writeProviderSetting(required: { readonly principalId: string; readonly providerId: string }): Promise<void>;
}

const errorText = ({ error }: { error: unknown }, _optional = {}): string => (error instanceof Error ? error.message : String(error));

/** Tovu's guarded client is `send(request)`; Jini providers call `send({ request })`. */
function toProviderHttpClient(client: HttpClientPort): JiniHttpClientPort {
  return { send: ({ request }) => client.send(request) };
}

/**
 * Plugins may not register under `builtin`: the site default would then silently route every
 * document to a vendor the owner never chose. Refused here, before the registry sees it.
 * @complexity O(n) contributions.
 */
function withoutReservedIds(loaded: LoadedSearchProviders): LoadedSearchProviders {
  const reserved = loaded.items.filter(item => item.definition.id === BUILTIN_SEARCH_PROVIDER_ID);
  return {
    items: loaded.items.filter(item => item.definition.id !== BUILTIN_SEARCH_PROVIDER_ID),
    refusals: [
      ...loaded.refusals,
      ...reserved.map(item => `search provider '${item.definition.id}' from '${item.pluginId}' was not loaded: that id is reserved for the owner's built-in provider`),
    ],
  };
}

/** The declared credential keys from a saved credential, or why the provider is not configured. */
function pickCredentials(provider: SearchProvider, saved: SearchVaultCredential): Record<string, string> | string {
  const available: Record<string, string> = { host: saved.baseUrl, apiKey: saved.token };
  const unknown = provider.credentialKeys.find(key => !Object.hasOwn(available, key));
  if (unknown !== undefined) return `search provider '${provider.id}' declares credential key '${unknown}', which a saved credential cannot supply (only host and apiKey)`;
  return Object.fromEntries(provider.credentialKeys.map(key => {
    const value = available[key];
    if (value === undefined) throw new Error(`search provider '${provider.id}' has no value for credential '${key}'`);
    return [key, value];
  }));
}

/**
 * The per-target provider context resolver both the service and the indexer use: the provider's
 * declared credentials from the vault, this install's index name, the guarded client and the
 * deadline. `null` (not configured) for an unregistered provider, a missing credential or a missing
 * install id. Never throws: vault and install-id faults are logged.
 * @complexity At most one vault read per call; the install id is read once per resolver.
 */
export function createSearchContextResolver(
  required: Pick<SiteSearchPorts, "installId" | "resolveCredential" | "httpClient" | "now" | "isPluginActive"> & { readonly registry: SearchProviderRegistry; readonly log: (message: string) => void },
  optional: { readonly storage?: unknown; readonly timeoutMs?: number } = {},
): (input: { readonly target: SearchTarget; readonly workspaceId: string }) => Promise<SearchProviderContext | null> {
  const { registry, log } = required;
  const { storage, timeoutMs = SEARCH_PROVIDER_TIMEOUT_MS } = optional;
  const httpClient = toProviderHttpClient(required.httpClient);

  // Memoized: the id is a pure function of the site key, which cannot change while the process runs.
  // A missing key is logged once and leaves every target unconfigured (no index name to write to).
  let installId: Promise<string | null> | undefined;
  const readInstallId = () => {
    installId ??= required.installId().catch((error: unknown) => {
      log(`[site-search] this install has no id (${errorText({ error })}); search stays unconfigured until the site key is restored`);
      return null;
    });
    return installId;
  };

  const credentialsFor = (provider: SearchProvider) => searchCredentialsFor(required, provider, log);

  /**
   * A plugin's provider is usable only while the plugin is STILL active. Boot loading checked
   * activation once; the registry caches the provider for the process lifetime, so without this
   * recheck a plugin disabled afterwards would keep receiving vendor queries and content uploads.
   * Every provider call (query, write, reconcile, drop) resolves its context here first, so a
   * disabled plugin's provider is revoked at its very next use, and restored if it is re-enabled.
   */
  const pluginStillActive = createPluginActivityCheck(required, log);

  return async ({ target, workspaceId }) => {
    const registered = registry.get({ id: target.providerId });
    if (!registered || !(await pluginStillActive({ pluginId: registered.pluginId }))) return null;
    const { provider } = registered;
    const credentials = await credentialsFor(provider);
    if (credentials === null) return null;
    const id = await readInstallId();
    if (id === null) return null;
    return {
      workspaceId, siteId: target.siteId, mode: "live",
      indexName: searchIndexName({ installId: id, siteId: target.siteId, providerId: target.providerId, generation: target.generation }),
      credentials, httpClient, timeoutMs, now: required.now,
      ...(storage === undefined ? {} : { storage }),
    };
  };
}

/**
 * Build the site's search runtime: registry (built-in seed + plugin contributions), service and
 * indexer over the given ports.
 * @param required - The site's ports (see {@link SiteSearchPorts}).
 * @param optional.builtinProvider - The owner's provider; absent today, so `builtin` is unregistered.
 * @returns The runtime; plugin providers join the registry in the background (`ready`).
 * @throws {ProviderRegistryError} Only for a malformed `builtinProvider` (a boot-time programming error).
 * @complexity O(1) to build; each provider context costs at most one vault read.
 */
export function createSiteSearchRuntime(required: SiteSearchPorts, optional: SiteSearchRuntimeOptional = {}): SiteSearchRuntime {
  const { siteId, workspaceId } = required;
  const { builtinProvider, storage, settingsReady, timeoutMs = SEARCH_PROVIDER_TIMEOUT_MS, log = (message: string) => console.error(message) } = optional;
  const registry = createSearchProviderRegistry({}, builtinProvider ? { seed: [{ id: BUILTIN_SEARCH_PROVIDER_ID, provider: builtinProvider }] } : {});
  const contextFor = createSearchContextResolver({ ...required, registry, log }, { storage, timeoutMs });

  const ready = (async () => {
    // `ready` must never reject (every consumer awaits it). The settings chain reports its own
    // failure; plugin providers still load after it, whichever way it settled.
    await afterSettled({ promise: Promise.resolve(settingsReady) });
    try {
      const { refusals } = contributeProviders({ registry, loaded: withoutReservedIds(await required.loadPluginProviders()) });
      for (const refusal of refusals) log(`[site-search] ${refusal}`);
    } catch (error) {
      log(`[site-search] plugin search providers could not be loaded (${errorText({ error })}); only the built-in provider is available`);
    }
  })();

  const ports = { registry, targets: required.targets, state: required.indexState, contextFor };
  return {
    siteId, workspaceId, registry, ready,
    service: createSearchService({ ...ports, access: required.access }, { timeoutMs }),
    indexer: createSearchIndexer({
      ...ports, sources: required.sources, now: required.now,
      resolveSiteId: async ({ workspaceId: ws }) => (ws === workspaceId ? siteId : null),
    }),
    audiencesForSession: input => required.audiencesForSession(input),
    readProviderSetting: () => required.readProviderSetting(),
    writeProviderSetting: input => required.writeProviderSetting(input),
  };
}

/** The slice of the site event bus the indexer subscribes on. */
interface SiteSearchBus {
  subscribe(required: { eventName: string; handler: (event: SearchSourceEvent) => Promise<void> }): Promise<unknown>;
}

/**
 * Subscribe the indexer to every event its sources name. Each delivery waits for plugin providers
 * (so a vendor target is never written as "not configured" during boot), then re-loads and writes
 * the named document. Errors propagate on purpose: the outbox keeps the event and redelivers it.
 * No runtime (a composition without search) subscribes nothing.
 * @complexity O(e) subscriptions.
 */
export function subscribeSiteSearchIndexer(required: { readonly bus: SiteSearchBus; readonly runtime?: SiteSearchRuntime }, _optional: Record<string, never> = {}): void {
  const { bus, runtime } = required;
  if (!runtime) return;
  for (const eventName of runtime.indexer.eventNames) {
    void bus.subscribe({
      eventName,
      handler: async (event) => {
        await runtime.ready;
        await runtime.indexer.handleEvent({ event });
      },
    });
  }
}

/** Injected timers so tests control the schedule. */
export interface MaintenanceTimers {
  set(required: { run: () => void; ms: number }, optional?: Record<string, never>): unknown;
  clear(required: { handle: unknown }, optional?: Record<string, never>): void;
}

const defaultTimers: MaintenanceTimers = {
  set: ({ run, ms }, _options = {}) => {
    const handle = setTimeout(run, ms);
    // Never keeps the process alive on its own, like the outbox drainer's timer.
    handle.unref();
    return handle;
  },
  clear: ({ handle }, _options = {}) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface SiteSearchMaintenance {
  /** Stops scheduling and waits for a running pass. */
  stop(): Promise<void>;
}

interface SiteSearchMaintenanceOptional {
  /** Idle wait between passes (default 30 s). */
  readonly intervalMs?: number;
  /** Rows settled per pass (default 50). */
  readonly reconcileLimit?: number;
  /** Source pages backfilled per pass (default 5). */
  readonly pageBudget?: number;
  readonly timers?: MaintenanceTimers;
  readonly log?: (message: string, error?: unknown) => void;
  readonly reporter?: Pick<ErrorReporter, "record">;
}

/** First pass only: a site with no active and no building target starts filling its configured provider. */
async function ensureBootTarget(runtime: SiteSearchRuntime): Promise<void> {
  const { siteId, workspaceId } = runtime;
  const status = await runtime.service.status({ siteId });
  if (status.active !== null || status.building !== null) return;
  const providerId = await runtime.readProviderSetting();
  await runtime.indexer.startRebuild({ siteId, workspaceId, providerId });
}

/**
 * The serving process's search maintenance loop: once at boot it starts a rebuild for the configured
 * provider when the site has no target yet; every pass then settles indeterminate/failed writes
 * (`reconcile`) and continues the resumable backfill (`backfill`, which promotes a finished rebuild).
 * Budgets are bounded per pass; a failure is logged and retried after the idle interval, never thrown.
 * Only `createServingApp` starts it (the same ownership rule as the outbox drainer and trash sweeper).
 * @param required.runtime - Absent in a composition without search: a no-op handle.
 * @complexity Each pass: O(reconcileLimit) rows plus O(pageBudget) source pages.
 */
export function startSiteSearchMaintenance(required: { readonly runtime?: SiteSearchRuntime }, optional: SiteSearchMaintenanceOptional = {}): SiteSearchMaintenance {
  const { runtime } = required;
  if (!runtime) return { stop: async () => undefined };
  const { intervalMs = 30_000, reconcileLimit = 50, pageBudget = 5, timers = defaultTimers } = optional;
  const report = searchMaintenanceReporter({ reporter: optional.reporter, log: optional.log });
  const scope = { siteId: runtime.siteId, workspaceId: runtime.workspaceId };
  let stopped = false;
  let booted = false;
  let handle: unknown;
  let running: Promise<void> = Promise.resolve();

  const step = async ({ phase, run }: { phase: "boot rebuild" | "reconcile" | "backfill"; run: () => Promise<unknown> }): Promise<boolean> => {
    if (stopped) return false;
    try {
      await run();
      return true;
    } catch (error) {
      const label = phase === "boot rebuild" ? "boot-rebuild" : phase;
      report.record({ error, operation: `site.search.maintenance.${label}`, step: phase });
      return false;
    }
  };

  const pass = async (): Promise<void> => {
    await runtime.ready;
    // Retry boot setup until it succeeds, and let each subsequent phase make progress independently.
    if (!booted) booted = await step({ phase: "boot rebuild", run: () => ensureBootTarget(runtime) });
    await step({ phase: "reconcile", run: () => runtime.indexer.reconcile(scope, { limit: reconcileLimit }) });
    await step({ phase: "backfill", run: () => runtime.indexer.backfill(scope, { pageBudget }) });
  };
  const passOperation = "site.search.maintenance";
  const dispatch = (): void => {
    if (stopped) return;
    running = runDetached({ reporter: report, operation: passOperation, work: async () => {
      await runDetached({ reporter: report, operation: passOperation, work: pass });
      if (!stopped) handle = timers.set({ run: dispatch, ms: intervalMs });
    } });
  };
  void runDetached({ reporter: report, operation: passOperation, work: () => { handle = timers.set({ run: dispatch, ms: 0 }); } });

  return {
    async stop() {
      stopped = true;
      timers.clear({ handle });
      await running;
    },
  };
}

function searchMaintenanceReporter(
  { reporter, log }: Pick<SiteSearchMaintenanceOptional, "reporter" | "log">,
  _optional = {},
): Pick<ErrorReporter, "record"> {
  if (reporter) return reporter;
  return { record({ error, step, operation }) {
    const phase = operation === "site.search.maintenance" ? "maintenance pass" : step;
    const message = `[site-search] ${phase} failed; retrying after the idle interval`;
    // The compatibility logger must not prevent scheduling or change a phase's outcome.
    try {
      if (log) log(message, error);
      else console.error(message);
    } catch { /* Legacy logger failure is contained. */ }
    return { errorId: UNAVAILABLE_ERROR_ID };
  } };
}

/** The site's concrete pieces {@link bindSiteSearchPorts} turns into ports. */
interface SiteSearchBindings {
  readonly workspaceId: string;
  readonly kernel: ContentKernel;
  readonly now: () => number;
  readonly settingsRepo: SettingsRepoPort;
  /** The settings chokepoint deps (authorize + ledger), for the provider-setting write. */
  readonly settingsWriteDeps: SetValueRequired["deps"];
  readonly keyring: KeyringPort;
  /** `resolveCustomCredentialByLabel` bound to the site's credential repo and sealer. */
  resolveCredentialByLabel(required: { readonly workspaceId: string; readonly label: string }): Promise<{ readonly baseUrl: string; readonly connection: { readonly token: string } } | null>;
  /** `DefaultMemberAccessResolver.resolveContext` bound to the site's member repos. */
  resolveMemberContext(required: { readonly workspaceId: string; readonly sessionToken?: string; readonly nowIso: string }): Promise<MemberContext>;
  readonly httpClient: HttpClientPort;
  readonly loadContributions: LoadPluginContributions;
  /** The durable, fail-closed activation read (`resolveAgentPluginActivation(...).verdict === "active"`). */
  isPluginActive(required: { readonly pluginId: string }): Promise<boolean>;
}

/** The tables migrations 0027_search_index and 0028_search_index_retired create on the content database. */
const SEARCH_INDEX_TABLES: SearchIndexTables = {
  state: "search_index_state",
  watermarks: "search_index_watermarks",
  targets: "search_index_targets",
  retired: "search_index_retired",
};

// Older site schemas have no featured column. Preserve it when a row already supplies one.
const cmsSearchRules = createCmsSearchRules({ toPostRecord: row => toRecord({ row: { featured: undefined, ...row } }) });
/** The public URL a search hit links to: the sanitized public rendition, or the SVG passthrough. */
function mediaSearchPublicPath({ record }: { readonly record: MediaRecord }, _optional = {}): string {
  const contentType = record.source.contentType ?? "";
  const variant = contentType === "image/svg+xml"
    ? { kind: "original" as const, contentType }
    : { kind: "transform" as const, name: "public", version: 1, ext: "webp" };
  return mediaPublicPath({ key: mediaUrlKey(record), variant, sha256: record.source.sha256 });
}

/**
 * The media search ports over the content database. One publication rule ({@link isPublicSearchImage})
 * feeds both the source and the access port. Scan pages in id order with the last id as cursor.
 * @complexity scan O(n log n) per page over the workspace's rows (v1 media libraries are small).
 */
function bindMediaSearchPorts({ kernel, now }: { readonly kernel: ContentKernel; readonly now: () => number }, _optional = {}): MediaSearchPorts {
  const repo = new SqliteMediaRepo({ store: kernel });
  return {
    loadMedia: ({ workspaceId, id }) => repo.findById({ workspaceId, id }),
    scanMedia: async ({ workspaceId, limit }, optional = {}) => {
      const rows = (await repo.list({ workspaceId })).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      const after = optional.cursor === undefined ? rows : rows.filter(row => row.id > (optional.cursor ?? ""));
      const records = after.slice(0, limit);
      const last = records.at(-1);
      return after.length > limit && last !== undefined ? { records, nextCursor: last.id } : { records };
    },
    publicAccess: ({ record }) => isPublicSearchImage({ record }),
    publicPath: mediaSearchPublicPath,
    now,
  };
}

/**
 * Bind the site's content database, settings, vault, member sessions and plugin loader to the
 * runtime's ports.
 * @complexity O(1); every port defers its work to call time.
 */
export function bindSiteSearchPorts(required: SiteSearchBindings, _optional: Record<string, never> = {}): SiteSearchPorts {
  const { workspaceId, kernel, now } = required;
  const readSetting = readSearchProviderSetting({ settingsRepo: required.settingsRepo, getEffective });
  const writeSetting = writeSearchProviderSetting({ deps: required.settingsWriteDeps, writeSetting: set });
  const media = bindMediaSearchPorts({ kernel, now });
  return {
    workspaceId,
    // v1 topology: one workspace per content database, and the workspace id doubles as the site id.
    siteId: workspaceId,
    sources: [...createCmsSearchDocumentSources({ kernel, now, ...cmsSearchRules }), createMediaSearchSource(media)],
    ...createSqlSearchIndexStore({ kernel: schemaErasedKernel({ store: kernel }), now, tables: SEARCH_INDEX_TABLES }),
    // Each port drops collections it does not own, so the union keeps both rules fail-closed.
    // The agent-work pause hides an assistant-scheduled post from every public read; search must too,
    // or its title and text stay findable while the page itself answers 404.
    access: unionSearchAccessPorts({ ports: [
      createCmsSearchAccessPort({ kernel, now, ...cmsSearchRules }, { agentHold: sqlAgentPauseHoldStore({ kernel: kernel as KyselyKernel<unknown> }) }),
      createMediaSearchAccessPort(media),
    ] }),
    installId: () => deriveInstallationId({ keyring: required.keyring, workspaceId }),
    resolveCredential: async ({ label }) => {
      const resolved = await required.resolveCredentialByLabel({ workspaceId, label });
      return resolved === null ? null : { baseUrl: resolved.baseUrl, token: resolved.connection.token };
    },
    httpClient: required.httpClient,
    loadPluginProviders: () => loadSearchProviderContributions({ workspaceId }, { loadContributions: required.loadContributions }),
    isPluginActive: input => required.isPluginActive(input),
    audiencesForSession: async ({ sessionToken }) => memberSearchAudiences({
      context: await required.resolveMemberContext({ workspaceId, nowIso: new Date(now()).toISOString(), ...(sessionToken === undefined ? {} : { sessionToken }) }),
    }),
    readProviderSetting: () => readSetting({ workspaceId }),
    writeProviderSetting: async ({ principalId, providerId }) => {
      await writeSetting({ workspaceId, callerPrincipalId: principalId, providerId });
    },
    now,
  };
}

async function searchCredentialsFor(required: Parameters<typeof createSearchContextResolver>[0], provider: SearchProvider, log: Parameters<typeof createSearchContextResolver>[0]["log"]): Promise<Record<string, string> | null> {

    if (provider.credentialKeys.length === 0) return {};
    const label = searchCredentialLabel({ providerLabel: provider.label });
    let saved: SearchVaultCredential | null;
    try {
      saved = await required.resolveCredential({ label });
      if (saved === null) saved = await required.resolveCredential({ label: `Jini Search — ${provider.label}` });
      if (saved === null) saved = await required.resolveCredential({ label: `Tovu Search — ${provider.label}` });
    } catch (error) {
      log(`[site-search] the "${label}" credential could not be read (${errorText({ error })})`);
      return null;
    }
    if (saved === null) return null;
    const picked = pickCredentials(provider, saved);
    if (typeof picked === "string") {
      log(`[site-search] ${picked}`);
      return null;
    }
    return picked;
  
}

function createPluginActivityCheck(required: Parameters<typeof createSearchContextResolver>[0], log: Parameters<typeof createSearchContextResolver>[0]["log"]) {
  // Plugins whose provider was found disabled; only the transition is logged, not every call.
  const revoked = new Set<string>();
  return async ({ pluginId }: { pluginId: string | undefined }, _optional = {}): Promise<boolean> => {
    if (pluginId === undefined) return true;
    const active = await required.isPluginActive({ pluginId }).catch((error: unknown) => {
      log(`[site-search] the activation of plugin '${pluginId}' could not be read (${errorText({ error })}); its search provider is not used`);
      return false;
    });
    if (active === revoked.has(pluginId)) log(`[site-search] plugin '${pluginId}' is ${active ? "active again; its search provider is restored" : "no longer active; its search provider is revoked"}`);
    if (active) revoked.delete(pluginId);
    else revoked.add(pluginId);
    return active;
  };
}
