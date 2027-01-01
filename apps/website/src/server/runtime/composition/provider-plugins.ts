import type { PluginDiscoveryRecord } from "@jini-ai/core/contracts/site/host-node";
import { createFormCollectionRegistry, type FormCollectionRegistry } from "@jini-ai/cms/forms";
import { type FormCollectionProvider } from "@jini-ai/core/contracts/forms";
import { leasedProviderItem, type LoadedProviderItem } from "@jini-ai/commerce/payments/kernel";
import { createAsyncLocalSpanScope, createTracker, createTrackerWarning, createTelemetryTestProbe } from "@jini-ai/observability/node";
import type { ConsentPluginContribution } from '@jini-ai/core/contracts/headless/site-cookie-consent';
import { createHash } from 'node:crypto';
import { createTelemetryDeliveryMonitor, describeTelemetryFailure, type ProviderTelemetryReport, type TelemetryTestResult } from "@jini-ai/observability";
import type { ObservabilityReader } from "@jini-ai/core/contracts/observability-module";
import type { Tracker } from "@jini-ai/core/contracts/site/diagnostics-observability";
import { combineObservabilityPorts } from "@jini-ai/observability";
import { createAiGenerationSink, createNoopProductAnalytics, fanOutProductAnalytics, withProductAnalyticsGuards, type ProductAnalyticsConsent, type ProductAnalyticsConsentRevision } from "@jini-ai/analytics/product";
import {
  type ProductAnalyticsPort,
  type BrowserAnalyticsContribution,
  createNoopObservabilityPort,
  type ObservabilityPort,
} from "@jini-ai/core/contracts/observability";
import { createFanOutAiTraceSink, type AiTraceSink } from "@jini-ai/core/contracts/ai-trace";
import { createPluginProviderHost, isProviderSettingRequired, type PluginContributionRegistry, type PluginProviderLease } from "@jini-ai/plugins/host";
import {
  pluginProviderStartupGuidance,
  type PluginProviderDeclaration,
} from "@jini-ai/core/contracts/plugin-sdk";

import type { ProviderConfigSource, ProviderPluginConfig } from "@jini-ai/core/contracts/site/composition-provider-config-source";
import { bootProductTelemetryFromEnv, type ProductTelemetry, type ProductTelemetryOptions } from './product-telemetry.js';
import { resolveTovuObservabilityExport } from './observability-export.js';
import { installedSiteFailureRecords } from './local-failure-records.js';
import { initializeTrace, traceObservability, tracePath, TRACE_PROVIDER } from './sqlite-trace.js';
import { processBuildRelease } from './build-release.js';
import { PROVIDER_CONTRACTS } from "./provider-contracts.js";
export { PROVIDER_CONTRACTS } from "./provider-contracts.js";

/**
 * @file Provider plugins at boot (provider wave 2, 2026-10-25): observability, product analytics and
 * AI tracing come from Jini's first-party provider plugins (`@jini-ai/provider-plugins`), never from
 * vendor SDKs in Tovu core. Replaces the env-driven `require()` of an OTel adapter that lived in
 * `platform/observability`: an install pays for an SDK only when the provider plugin is INSTALLED +
 * ENABLED + CONFIGURED, and every other contract keeps its existing noop.
 *
 * Configuration: each provider plugin DECLARES its settings in its manifest (public + secret fields;
 * `PluginProviderDeclaration.settings`), the owner fills them on the plugin's settings card in the
 * admin (Plugins → the plugin → Settings), and they are saved sealed through `ProviderConfigSource`
 * (`provider-config-source.ts`: the project store when one is configured, else the site vault). A
 * provider is "configured" when every required declared field has a value; its saved values are its
 * factory's required args, plus host identity (`serviceName`) and site attribution (`attributionFor`). Never env, files, logs or chat. Tovu
 * boot holds no per-vendor mapping: everything it needs to know comes from the manifest; the
 * settings adapter alone normalizes retired persisted choices before they reach this boundary.
 *
 * Order: initialized (awaited, each bounded by the provider host's timeout) before the composition
 * root decorates kernels and HTTP clients, so application work never starts on a half-built port.
 * Disposed with the site store. Disabling or quarantining a provider plugin retires its contribution
 * generation, which disposes its resources; its port then goes inert (`gatedPort`) until it is reapplied.
 */

export type ProviderContract = "observability" | "product_analytics" | "ai_trace" | "form_collection";

/** Which site sends every signal (owner 2026-10-25): sites of one project can share one backend. */
export interface SiteIdentity {
  readonly siteId: string;
  readonly siteSlug: string;
  readonly environment: "local" | "desktop" | "production";
  readonly projectId: string;
}

/**
 * The neutral `attribution` factory input (`@jini-ai/provider-plugins`) for one contract: Tovu names
 * the keys per contract, never per vendor — observability uses OpenTelemetry's resource conventions
 * (`deployment.environment` + `tovu.*`), product analytics event properties plus a `site` group, AI
 * traces metadata plus a `site:<slug>` tag.
 * @complexity O(1).
 */
export function attributionFor({ contract, site }: { contract: ProviderSlotContract; site: SiteIdentity }, { release = processBuildRelease({}) }: { release?: string } = {}): Readonly<Record<string, unknown>> {
  if (contract === "payments") return {};
  if (contract === "observability") {
    return { attributes: { "tovu.site.id": site.siteId, "tovu.site.slug": site.siteSlug, "deployment.environment": site.environment, "tovu.project.id": site.projectId, "service.version": release } };
  }
  const attributes = { site_id: site.siteId, site_slug: site.siteSlug, environment: site.environment, project_id: site.projectId, release };
  return contract === "product_analytics" ? { attributes, groups: { site: site.siteId } } : { attributes, tags: [`site:${site.siteSlug}`] };
}

/** One installed + enabled plugin's provider declarations, read from its manifest (no code runs). */
export interface ProviderPluginDeclarations {
  readonly pluginId: string;
  readonly providers: readonly PluginProviderDeclaration[];
}

/**
 * Whether a provider key was saved the retired way: wave 2 stored it as an API credential labelled
 * `plugin:<plugin id>`, which boot no longer reads. Matched by label on the non-decrypting listing,
 * so no secret is ever opened; the admin settings card turns a match into a re-entry notice.
 * @complexity O(n) in the workspace's (small) credential count.
 */
export function legacyProviderCredentialCheck(
  required: { listLabels: () => Promise<readonly { label: string }[]> },
  _optional: Record<string, never> = {},
): (input: { pluginId: string }) => Promise<boolean> {
  return async ({ pluginId }) => (await required.listLabels()).some((row) => row.label === `plugin:${pluginId}`);
}

/**
 * The factory input a provider's saved settings make, or undefined when it is not configured: no row
 * saved, no declared settings, or a required declared field without a value. Stateless form collection
 * providers initialize with empty input; their public endpoint stays on the form. Only declared names pass.
 * A blank public field takes the plugin's declared `default` (e.g. its vendor's cloud host).
 * @complexity O(f) declared fields.
 * @overallScore 96 — Recommended: only the stateless collection contract bypasses saved settings.
 */
export function providerInputOf({ declaration, saved }: { declaration: PluginProviderDeclaration; saved: ProviderPluginConfig | null }, _optional = {}): Readonly<Record<string, string>> | undefined {
  const fields = declaration.settings ?? [];
  // Collection plans are stateless; public per-form config stays in the form definition.
  if (declaration.contract === "form_collection" && fields.length === 0) return {};
  if (!saved || fields.length === 0) return undefined;
  const defaults = Object.fromEntries(fields.flatMap((field) => !field.secret && field.default ? [[field.name, field.default]] : []));
  const values: Record<string, string | undefined> = { ...defaults, ...Object.fromEntries(Object.entries(saved.settings).filter(([, value]) => value.trim() !== "")), ...saved.secrets };
  const present = ({ name }: { name: string }, _optional = {}) => (values[name] ?? "").trim() !== "";
  if (fields.some((field) => isProviderSettingRequired({ field, values }) && !present({ name: field.name }))) return undefined;
  return Object.fromEntries(fields.flatMap((field) => {
    const value = values[field.name];
    return value !== undefined && value.trim() !== "" ? [[field.name, value]] : [];
  }));
}

export interface ProviderPluginRuntime {
  readonly discoverPlugins?: () => Promise<readonly PluginDiscoveryRecord[]>;
  readonly providerContributions: PluginContributionRegistry;
  /** Installed + enabled plugins that declare providers, from their manifests; no plugin code runs. */
  listProviderPlugins(required: Record<string, never>, optional?: Record<string, never>): Promise<readonly ProviderPluginDeclarations[]>;
  /** `timeoutMs` bounds each plugin's import + setup; a plugin past it is revoked and left on the noop. */
  loadProviderPlugins(required: { pluginIds: readonly string[] }, optional?: { timeoutMs?: number }): Promise<readonly string[]>;
}

export interface ProviderPluginPorts {
  /** Discovery also sees disabled plugins that have no live payment lease. */
  readonly installedPayments?: () => Promise<readonly { pluginId: string; id: string; name: string }[]>;
  readonly formCollectionProviders?: () => FormCollectionRegistry;
  /** Current guarded payment leases from this same host; never initializes a second host. */
  paymentProviders(required: Record<string, never>, optional?: Record<string, never>): readonly LoadedProviderItem[];
  readonly browserAnalytics?: (required: { surface: 'site' | 'admin' }) => readonly BrowserAnalyticsContribution[];
  /** Cookie-consent adapters of the attached analytics plugins, each mounted under `base/<pluginId>`. */
  readonly consentAdapters?: (required: { base: string }) => readonly ConsentPluginContribution[];
  readonly observability: ObservabilityPort;
  readonly tracker: Tracker;
  /** Used only after the public boundary has validated the visitor's consent proof. */
  readonly visitorTracker?: Tracker;
  observabilityEnabled?: () => boolean;
  telemetryStatus(required: Record<string, never>): (ReturnType<ReturnType<typeof createTelemetryDeliveryMonitor>["read"]>[number] & { exportEnabled?: boolean })[];
  sendTelemetryTest(required: { error: Error }, optional?: Record<string, never>): Promise<TelemetryTestResult>;
  /** Undefined when neither a trace nor analytics provider is declared; slots can activate live. */
  readonly aiTraceSink: AiTraceSink | undefined;
  readonly savedReportReader?: ObservabilityReader;
  readonly traceDiagnostics?: NonNullable<Awaited<ReturnType<typeof initializeTrace>>>["diagnostics"];
  appliesAt(required: { pluginId: string }, optional?: Record<string, never>): "now" | "restart" | "failed";
  reapply(required: { pluginId: string }, optional?: Record<string, never>): Promise<import("@jini-ai/plugins/host").PluginProviderApplyResult>;
  /** Idempotent; bounded per resource by the provider host. */
  dispose(required: Record<string, never>, optional?: Record<string, never>): Promise<void>;
}

export interface BootProviderPluginsRequired {
  /** Build identity supplied once by the host; defaults to this running product's manifest. */
  readonly release?: string;
  readonly localFailureDataDir?: string;
  readonly processRole?: 'server' | 'daemon';
  readonly runtime: ProviderPluginRuntime;
  /** Saved settings per plugin. Read failures are treated as "not configured". */
  readonly config: ProviderConfigSource;
  readonly serviceName: string;
  /** Carried by every signal as the factory's `attribution` input. */
  readonly site: SiteIdentity;
  readonly consent: ProductAnalyticsConsent;
  readonly consentRevision: ProductAnalyticsConsentRevision;
}

export interface BootProviderPluginsOptional {
  readonly env?: NodeJS.ProcessEnv;
  readonly productTelemetry?: ProductTelemetryOptions;
  readonly initializeTimeoutMs?: number;
  readonly warn?: (message: string) => void;
  readonly info?: (message: string) => void;
}

type ProviderSlotContract = ProviderContract | "payments";
type ProviderSlot = { pluginId: string; contract: ProviderSlotContract; id: string;
  declaration: PluginProviderDeclaration; label?: string; lease?: PluginProviderLease; retirement: AbortController; input?: string; initializationObserved?: boolean };
type PortBinding = Pick<ProviderSlot, 'pluginId' | 'id' | 'lease'>;

/** An absent input is already inert; a configured input must also retain a current generation. */
function unchangedSlot({ slot, signature }: { slot: ProviderSlot; signature: string | undefined }, _optional = {}): boolean {
  if (signature !== slot.input) return false;
  return signature === undefined || slot.lease?.isCurrent({}) === true;
}

/** Legacy browser contributors cannot promise retirement of downloaded SDKs on a live change. */
function browserNeedsRestart({ slot, saved }: { slot: ProviderSlot; saved: ProviderPluginConfig | null }, _optional = {}): boolean {
  if (slot.contract !== 'product_analytics' || !slot.lease) return false;
  const input = providerInputOf({ declaration: slot.declaration, saved });
  if (unchangedSlot({ slot, signature: input === undefined ? undefined : JSON.stringify(input) })) return false;
  const port = slot.lease.port as ProductAnalyticsPort;
  try {
    return (['site', 'admin'] as const).some(surface => {
      const browser = port.browserAnalytics?.({ surface });
      return browser !== undefined && browser.supportsLiveConsent !== true;
    });
  } catch { return true; }
}
const KNOWN_CONTRACTS = new Set<string>(["observability", "product_analytics", "ai_trace", "form_collection", "payments"]);

/** Each contract's inert behavior, used once a lease is retired. */
const NOOP_PORTS: Readonly<Record<ProviderContract, () => object>> = {
  form_collection: () => ({ plan: () => ({ kind: "unavailable", code: "provider_unavailable", message: "This form cannot send answers because its selected form provider is unavailable." }) }),
  observability: () => createNoopObservabilityPort({}),
  product_analytics: () => createNoopProductAnalytics({}),
  ai_trace: (): AiTraceSink => ({ record() {}, flush: async () => {}, shutdown: async () => {} }),
};

/**
 * Disable/quarantine retires a lease and disposes its resources, but composed ports were built at
 * boot: every call re-checks `isCurrent()` first so a retired lease admits no new work (Jini's lease
 * contract) and the call takes the contract's noop path instead. Methods the port lacks (e.g. an AI
 * trace sink without `flush`) take the noop path too.
 * @complexity O(m) at boot for m contract methods; O(1) per gated call.
 */
function gatedPort({ slot, contract, testProbe }: { slot: PortBinding; contract: ProviderContract; testProbe: ReturnType<typeof createTelemetryTestProbe> }): unknown {
  const noop = NOOP_PORTS[contract]() as Record<string, (...args: unknown[]) => unknown>;
  const names = Object.keys(noop).filter(name => typeof noop[name] === "function");
  // Keep the optional hook available before attachment; every call follows the current slot.
  if (contract === "product_analytics") names.push("captureAiGeneration", "browserAnalytics");
  if (contract === "form_collection") names.push("describe");
  const browserCache = new Map<string, { lease: unknown; contribution: unknown }>();
  const gated = Object.fromEntries(names.map((name) => [name, (...args: unknown[]) => {
    const lease = slot.lease;
    const port = lease?.port as Record<string, unknown> | undefined;
    const live = port?.[name];
    if (!lease?.isCurrent({}) || !port || typeof live !== "function") return noop[name]?.(...args);
    if (name === 'browserAnalytics') {
      return cachedBrowserAnalytics({ lease, port, live, args, browserCache });
    }
    const result = live.apply(port, args);
    testProbe.accepted({ providerId: `${slot.pluginId}/${slot.id}`, method: name, input: args[0], supportsMetric: port.supportsMetric === true });
    return result;
  }]));
  if (contract === "observability") Object.defineProperty(gated, "supportsMetric", {
    get: () => slot.lease?.isCurrent({}) === true && (slot.lease.port as ObservabilityPort).supportsMetric === true,
  });
  if (contract === "product_analytics") Object.assign(gated, { consentAdapter: gatedConsentAdapter({ slot }) });
  if (contract === "product_analytics") Object.defineProperty(gated, "includeAiContent", {
    get: () => slot.lease?.isCurrent({}) === true && (slot.lease.port as ProductAnalyticsPort).includeAiContent === true,
  });
  if (contract === "ai_trace") Object.defineProperty(gated, "capture", {
    get: () => slot.lease?.isCurrent({}) ? (slot.lease.port as AiTraceSink).capture : "metadata",
  });
  return gated;
}

function cachedBrowserAnalytics({ lease, port, live, args, browserCache }: {
  lease: NonNullable<ProviderSlot["lease"]>; port: Record<string, unknown>; live: Function;
  args: unknown[]; browserCache: Map<string, { lease: unknown; contribution: unknown }>;
}): unknown {
  const surface = (args[0] as { surface: string }).surface;
  const cached = browserCache.get(surface);
  if (cached?.lease === lease) return cached.contribution;
  const contribution = live.apply(port, args);
  browserCache.set(surface, { lease, contribution });
  return contribution;
}

/** The current plugin's cookie-consent contribution. Each plugin's assets live under its own id, so two
 * plugins never collide; a detached slot or a plugin without the hook contributes nothing. @complexity O(1). */
function gatedConsentAdapter({ slot }: { slot: PortBinding }, _optional = {}): (required: { base: string }) => unknown {
  return ({ base }) => {
    const port = slot.lease?.isCurrent({}) ? slot.lease.port as { consentAdapter?: (required: { path: string }) => unknown } : undefined;
    return typeof port?.consentAdapter === 'function' ? port.consentAdapter({ path: `${base}/${slot.pluginId}` }) : undefined;
  };
}

/** Form collection follows the same guarded leases as other contracts, in an isolated domain registry.
 * @complexity O(p) time/space for declared collection providers; no I/O.
 * Existing leases can retire or reapply; newly enabled collection providers join this inventory. */
function formRegistryFor({ slots, testProbe }: { slots: readonly ProviderSlot[]; testProbe: ReturnType<typeof createTelemetryTestProbe> }): FormCollectionRegistry {
  const registry = createFormCollectionRegistry({});
  for (const slot of slots.filter(slot => slot.contract === "form_collection")) {
    const provider = gatedPort({ slot, contract: "form_collection", testProbe }) as FormCollectionProvider;
    // Retain the public name after retirement; the disabled selection still needs readable guidance.
    try {
      const label = provider.describe?.()?.label;
      if (typeof label === 'string') slot.label = label;
    } catch { /* unavailable metadata keeps its last known name */ }
    registry.contribute({ pluginId: slot.pluginId, definition: { id: slot.id, label: slot.label, provider } });
  }
  return registry;
}

/** Composes guarded analytics, trace destinations and independent observability without vendor knowledge.
 * @complexity O(p + s) at boot for p analytics providers and s trace sinks; no external I/O. */
function composePorts({ leases, consent, consentRevision, site, warn, product }: { warn: (message: string) => void; leases: ReadonlyMap<ProviderContract, unknown[]>; consent: ProductAnalyticsConsent; consentRevision: ProductAnalyticsConsentRevision; site: SiteIdentity; product?: ProductTelemetry }) {
  const analytics = (leases.get("product_analytics") ?? []) as ProductAnalyticsPort[];
  const sinks = [...(leases.get("ai_trace") ?? [])] as AiTraceSink[];
  const failed = createTrackerWarning({}, { warn });
  const inner = fanOutProductAnalytics({ ports: analytics }, { onFailure: failed });
  // Jini snapshots capability flags at construction; the site wrappers must follow live opt-ins.
  const productAnalytics = analytics.length === 0 ? createNoopProductAnalytics({}) : {
    ...withProductAnalyticsGuards({ inner, consent }, { consentRevision }),
    get includeAiContent() { return inner.includeAiContent === true; },
  };
  // Site-scoped operator activity: consent is the site's telemetry setting; no synthetic person
  // identity or prompt-derived id is needed. The plugin attaches the same site group as other events.
  const generations = createAiGenerationSink({ analytics: productAnalytics, userId: `site:${site.siteId}` });
  if (generations) sinks.push({ ...generations, get capture() { return productAnalytics.includeAiContent === true ? "full" : "metadata"; } });
  const siteObservability = combineObservabilityPorts({ ports: (leases.get("observability") ?? []) as ObservabilityPort[] }, { onFailure: failed });
  // Product consent is install-level, outside the site's guard. Browser SDKs, visitor activity
  // and AI generations retain only the site branch; product never accepts their content/identity.
  const observability = product ? combineObservabilityPorts({ ports: [siteObservability, product.observability] }, { onFailure: failed }) : siteObservability;
  const trackerAnalytics = product ? fanOutProductAnalytics({ ports: [productAnalytics, product.productAnalytics] }, { onFailure: failed }) : productAnalytics;
  const browserCache = new Map<string, { inputs: readonly BrowserAnalyticsContribution[]; output: readonly BrowserAnalyticsContribution[] }>();
  return {
    observability,
    // Optional and untyped on the Jini port: a plugin without it (or one that throws) adds nothing.
    consentAdapters: (required: { base: string }): readonly ConsentPluginContribution[] => analytics.flatMap(port => {
      const build = (port as { consentAdapter?: (input: { base: string }) => ConsentPluginContribution | undefined }).consentAdapter;
      try { const contribution = typeof build === 'function' ? build.call(port, required) : undefined; return contribution ? [contribution] : []; }
      catch { failed(); return []; }
    }),
    browserAnalytics: (required: { surface: 'site' | 'admin' }): readonly BrowserAnalyticsContribution[] => {
      const contributions = analytics.flatMap(port => {
        try { const contribution = port.browserAnalytics?.(required); return contribution ? [contribution] : []; }
        catch { failed(); return []; }
      });
      const cached = browserCache.get(required.surface);
      if (cached && cached.inputs.length === contributions.length && contributions.every((item, index) => item === cached.inputs[index])) return cached.output;
      // One revision for the complete inventory: retiring any provider invalidates every old SDK.
      // Cache by live lease contributions; polls never rebuild source or rehash unchanged providers.
      const revision = createHash('sha256').update(JSON.stringify(contributions)).digest('hex');
      const output = contributions.map(contribution => ({ ...contribution, configuration: {
        url: `/_jini/browser-analytics?surface=${required.surface}`, revision,
      } }));
      browserCache.set(required.surface, { inputs: contributions, output });
      return output;
    },
    tracker: createTracker({ observability, productAnalytics: trackerAnalytics }, { warn }),
    // A site's "send test error" exercises the site's own providers, never Tovu's product branch.
    siteTracker: product ? createTracker({ observability: siteObservability, productAnalytics }, { warn }) : undefined,
    // Public callers own visitor proof checks; the owner's admin preference cannot veto them.
    visitorTracker: createTracker({ observability: siteObservability, productAnalytics: withProductAnalyticsGuards({ inner, consent: () => true }) }, { warn }),
    shutdownGenerations: () => generations?.shutdown?.(),
    aiTraceSink: sinks.length === 0 ? undefined : {
      ...createFanOutAiTraceSink({ sinks }),
      get capture() { return sinks.some((sink) => sink.capture === "full") ? "full" as const : "metadata" as const; },
    },
  };
}

function providerHost({ runtime, warn, timeoutMs }: {
  runtime: ProviderPluginRuntime; warn: (message: string) => void; timeoutMs?: number;
}) {
  return createPluginProviderHost({ contributions: runtime.providerContributions, contracts: PROVIDER_CONTRACTS }, {
    initializeTimeoutMs: timeoutMs,
    onError: ({ pluginId, phase }) => warn(`provider plugin '${pluginId}' ${phase} failed`),
  });
}

/** The memory root hands out the same guarded ports before its plugin readiness barrier resolves. */
function tracePorts(input: Parameters<typeof initializeTrace>[0], testProbe: ReturnType<typeof createTelemetryTestProbe>) {
  const ai: PortBinding = { ...TRACE_PROVIDER };
  const obs: PortBinding = { ...TRACE_PROVIDER };
  const ready = initializeTrace(input).then(trace => {
    if (trace) { ai.lease = trace.ai; obs.lease = trace.observability; }
    return trace;
  });
  const port = gatedPort({ slot: obs, contract: "observability", testProbe }) as ObservabilityPort;
  return {
    ready,
    aiTraceSink: gatedPort({ slot: ai, contract: "ai_trace", testProbe }) as AiTraceSink,
    observability: traceObservability({ port }),
  };
}

export function memoryTrace({ runtime, env }: { runtime: ProviderPluginRuntime; env: NodeJS.ProcessEnv }, _optional = {}) {
  const warn = (message: string) => console.warn(message);
  const path = tracePath({ env, warn });
  if (!path) return;
  const host = providerHost({ runtime, warn });
  const { ready, observability: port, aiTraceSink } = tracePorts({
    path, env, registry: runtime.providerContributions, host, warn, secrets: [],
  }, createTelemetryTestProbe({}));
  // An incident can precede the first turn while the in-memory root is still booting.
  let starting = true;
  void ready.then(() => { starting = false; });
  const observability: ObservabilityPort = { ...port, reportError: report =>
    starting ? ready.then(() => port.reportError(report)) : port.reportError(report) };
  async function flushTelemetry() {
    const trace = await ready;
    await trace?.dispose();
    await host.dispose({});
  }
  return { ready, ports: { aiTraceSink, observability, tracker: createTracker({ observability }), flushTelemetry } };
}

function isTelemetrySlot(slot: ProviderSlot): slot is ProviderSlot & { contract: ProviderContract } { return slot.contract !== 'payments'; }

/** One slot per provider declaration whose contract this host knows; unknown contracts are skipped. */
async function listKnownSlots({ runtime }: { runtime: BootProviderPluginsRequired["runtime"] }, _optional = {}): Promise<ProviderSlot[]> {
  return (await runtime.listProviderPlugins({})).flatMap(({ pluginId, providers }) =>
    // This package is selected exclusively by the host, even if a site installed a copy.
    providers.filter(declaration => pluginId !== TRACE_PROVIDER.pluginId && KNOWN_CONTRACTS.has(declaration.contract)).map(declaration => ({ pluginId,
      contract: declaration.contract as ProviderSlotContract, id: declaration.id, declaration, retirement: new AbortController() })));
}

/**
 * Selects, loads and initializes provider plugins, then composes one port per contract.
 * @param required Plugin runtime, saved-settings source, service identity and the operator's telemetry consent.
 * @param optional Initialization bound (also bounds each plugin's import + setup), warning sink.
 * @returns Ports (noop where nothing is configured) and the shared teardown. Never throws for a
 *   provider failure: that contract stays on its noop and the reason is logged.
 * @complexity O(p) settings reads plus one load and one bounded initialization per configured provider.
 */
export async function bootProviderPlugins(required: BootProviderPluginsRequired, optional: BootProviderPluginsOptional = {}): Promise<ProviderPluginPorts> {
  const prelude = createProviderPluginPrelude(required, optional);
  const slots = await listKnownSlots({ runtime: required.runtime });
  const state = createProviderPluginState(required, optional, { ...prelude, slots });

  const leases = telemetryLeases(state);
  await Promise.all([...new Set(state.slots.map(slot => slot.pluginId))].map(pluginId => reapply(state, { pluginId })));
  const { trace, failureRecords } = await addLocalTrace(state, { leases, env: optional.env ?? process.env, registry: required.runtime.providerContributions });
  // Declared collection choices remain visible even when their first initialization failed.
  state.formCollectionRegistry = formRegistryFor({ slots: state.slots, testProbe: state.testProbe });
  const product = await bootProductTelemetryFromEnv({ env: state.optional.env, processRole: state.required.processRole }, { warn: state.warn, ...state.optional.productTelemetry });
  const { shutdownGenerations, siteTracker, ...ports } = composePorts({ leases, consent: state.required.consent, consentRevision: state.required.consentRevision, site: state.required.site, warn: state.warn, product });
  state.tracker = ports.tracker;
  // Boot settles before a tracker exists. Flush only through the healthy, consenting facade;
  // local diagnostics remain authoritative when analytics itself failed to initialize.
  for (const event of state.initializations) void state.tracker.capture({ name: event.name, userId: event.userId }, { properties: event.properties });
  state.initializations.length = 0;
  let disposal: Promise<void> | undefined;
  return { ...ports, savedReportReader: failureRecords?.reader ?? trace?.diagnostics.reader,
    traceDiagnostics: trace?.diagnostics, formCollectionProviders: () => state.formCollectionRegistry,
    paymentProviders: () => currentPaymentProviders(state),
    installedPayments: async () => {
      const plugins = await required.runtime.discoverPlugins?.() ?? [];
      return plugins.flatMap(plugin => (plugin.manifest?.contributes?.providers ?? [])
        .filter(provider => provider.contract === "payments")
        .map(provider => ({ pluginId: plugin.id, id: provider.id, name: plugin.name })));
    },
    telemetryStatus: () => telemetryStatusOf(state),
    observabilityEnabled: () => failureRecords?.enabled || trace?.observability.isCurrent({}) || state.slots.some(slot => slot.contract === "observability" && slot.lease?.isCurrent({}) === true),
    sendTelemetryTest: ({ error }) => state.testProbe.send({ tracker: siteTracker ?? ports.tracker, error, userId: `site:${state.required.site.siteId}` }),
    reapply: input => reapply(state, input), appliesAt: ({ pluginId }) => state.applied.get(pluginId) ?? "now",
    async dispose() {
      state.closed = true;
      // A concurrent fatal flush must await the same drain already started by store teardown.
      disposal ??= Promise.all(state.queues.values()).then(async () => {
        await trace?.dispose();
        await Promise.all([shutdownGenerations(), state.host.dispose({}), product?.dispose(), failureRecords?.close()]);
      });
      await disposal;
    } };
}

/** One gated port per telemetry slot, grouped by contract; delivery status is tracked for the exporting ones. */
function telemetryLeases(state: ProviderPluginState): Map<ProviderContract, unknown[]> {
  const leases = new Map<ProviderContract, unknown[]>();
  for (const slot of state.slots.filter(isTelemetrySlot)) {
    if (slot.contract === "observability" || slot.contract === "product_analytics") state.delivery.register({ providerId: `${slot.pluginId}/${slot.id}` });
    leases.set(slot.contract, [...(leases.get(slot.contract) ?? []), gatedPort({ slot, contract: slot.contract, testProbe: state.testProbe })]);
  }
  return leases;
}

/** Start the site's own SQLite trace, when it has a path, ahead of the provider leases.
 * Failure records share the teardown. */
async function addLocalTrace(
  state: ProviderPluginState,
  { leases, env, registry }: { leases: Map<ProviderContract, unknown[]>; env: NodeJS.ProcessEnv; registry: BootProviderPluginsRequired["runtime"]["providerContributions"] },
) {
  const secrets = [...state.secrets];
  const local = state.path ? tracePorts({
    path: state.path, env, registry,
    host: state.host, warn: state.warn, secrets, processRole: state.required.processRole,
  }, state.testProbe) : undefined;
  const failureRecords = installedSiteFailureRecords({ dataDir: state.required.localFailureDataDir, env }, { secrets });
  state.secrets.clear();
  const trace = await local?.ready;
  if (failureRecords?.enabled) leases.set("observability", [...(leases.get("observability") ?? []), failureRecords.port]);
  if (local && trace) {
    // Fan-out takes trace IDs from the first provider that has them.
    leases.set("observability", [local.observability, ...(leases.get("observability") ?? [])]);
    leases.set("ai_trace", [local.aiTraceSink, ...(leases.get("ai_trace") ?? [])]);
  }
  return { trace, failureRecords };
}

function currentPaymentProviders(state: ProviderPluginState) {
  return state.slots.flatMap(slot => {
    if (slot.contract !== "payments" || !slot.lease?.isCurrent({})) return [];
    const item = leasedProviderItem({ pluginId: slot.pluginId, lease: slot.lease });
    return "problem" in item ? [] : [item];
  });
}

function telemetryStatusOf(state: ProviderPluginState) {
  return state.delivery.read({}).map(status => ({ ...status,
    ...(state.slots.some(slot => slot.contract === 'observability' && `${slot.pluginId}/${slot.id}` === status.providerId) ? { exportEnabled: state.exportEnabled } : {}),
  }));
}

function createProviderPluginPrelude(required: BootProviderPluginsRequired, optional: BootProviderPluginsOptional) {


  const release = required.release ?? processBuildRelease({});
  const exportEnabled = resolveTovuObservabilityExport({ env: optional.env });
  // Factory options are host-owned; analytics and AI tracing retain their existing policies.
  // Each initialization gets its own span scope; the analytics provider reports delivery failures through diagnostics' classifier.
  const exportOptions = (contract: ProviderSlotContract) => contract === 'observability'
    ? { exportEnabled, scope: createAsyncLocalSpanScope({}), includeExceptionText: false }
    : contract === 'product_analytics' ? { describeTelemetryFailure } : {};
  const warn = optional.warn ?? ((message: string) => console.warn(`[provider-plugins] ${message}`));
  const delivery = createTelemetryDeliveryMonitor({ warn });
  const testProbe = createTelemetryTestProbe({});
  const timeoutMs = optional.initializeTimeoutMs ?? 10_000;
  const path = required.site.environment === "production" ? undefined : tracePath({ env: optional.env ?? process.env, warn });
  return { release, exportEnabled, exportOptions, warn, delivery, testProbe, timeoutMs, path };
}

function createProviderPluginState(required: BootProviderPluginsRequired, optional: BootProviderPluginsOptional, setup: ReturnType<typeof createProviderPluginPrelude> & { slots: ProviderSlot[] }) {
  const { warn, timeoutMs } = setup;

  let formCollectionRegistry = createFormCollectionRegistry({});
  const loaded = new Set<string>();
  const host = providerHost({ runtime: required.runtime, warn, timeoutMs });
  const queues = new Map<string, Promise<import("@jini-ai/plugins/host").PluginProviderApplyResult>>();
  const applied = new Map<string, "now" | "restart" | "failed">();
  const tracker = undefined as Tracker | undefined;
  const initializations: import('@jini-ai/core/contracts/observability').ProductEvent[] = [];
  let closed = false;
  return { required, optional, ...setup, secrets: new Set<string>(), formCollectionRegistry, loaded, host, queues, applied, tracker, initializations, closed };
}

type ProviderPluginState = Awaited<ReturnType<typeof createProviderPluginState>>;

  function initialization(state: ProviderPluginState, { slot, outcome, reasonClass }: { slot: ProviderSlot; outcome: 'success' | 'failure' | 'noop'; reasonClass: 'ready' | 'not_configured' | 'initialization_failed' }): void {
    slot.initializationObserved = true;
    const event = { name: 'provider_initialized', userId: `site:${state.required.site.siteId}`,
      properties: { contract: slot.contract, providerId: slot.id, outcome, reasonClass } };
    if (state.tracker) void state.tracker.capture({ name: event.name, userId: event.userId }, { properties: event.properties });
    else state.initializations.push(event);
  }

  /** Extracted from replaceSlot to keep its complexity down: true when the saved config is unchanged. */
  function noteUnchangedSlot(state: ProviderPluginState, { slot, signature }: { slot: ProviderSlot; signature: string | undefined }, _optional = {}): boolean {
    if (!unchangedSlot({ slot, signature })) return false;
    if (!slot.initializationObserved) initialization(state, { slot, outcome: 'noop', reasonClass: 'not_configured' });
    return true;
  }

  async function replaceSlot(state: ProviderPluginState, { slot, saved }: { slot: ProviderSlot; saved: ProviderPluginConfig | null }, _optional = {}): Promise<void> {
    const input = providerInputOf({ declaration: slot.declaration, saved });
    const signature = input === undefined ? undefined : JSON.stringify(input);
    if (noteUnchangedSlot(state, { slot, signature })) return;
    const old = slot.lease;
    // Reconfiguration/revocation drops queued exports before SDK shutdown can flush the old key.
    slot.retirement.abort();
    const retirement = new AbortController();
    slot.retirement = retirement;
    try {
      const lease = input ? await state.host.initialize({ contract: slot.contract, id: slot.id,
        // Host environment is only a default: a card's saved environment (Sentry) wins, and a blank one
        // is already dropped by providerInputOf. Release stays host-owned; no card declares it.
        input: { environment: state.required.site.environment, ...input, serviceName: state.required.serviceName, release: state.release,
          attribution: attributionFor({ contract: slot.contract, site: state.required.site }, { release: state.release }) } }, {
        factoryOptions: {
          ...state.exportOptions(slot.contract),
          signal: retirement.signal,
          reportTelemetry: (report: ProviderTelemetryReport) => state.delivery.report({ providerId: `${slot.pluginId}/${slot.id}`, report }),
          info: state.optional.info ?? ((message: string) => console.info(message)),
        },
      }) : undefined;
      if (input && !lease) throw new Error("ProviderUnavailable");
      slot.lease = lease;
      slot.input = signature;
    } catch (error) {
      // A removed or changed key must never keep sending through the previous lease.
      slot.lease = undefined;
      slot.input = undefined;
      throw error;
    } finally { await old?.dispose({}); }
  }

  /** Success reflects the complete plugin, since a later failure retires every earlier lease.
   * @complexity O(s * f) for s slots with f declared settings; O(s) pending observations. */
  async function applySlots(state: ProviderPluginState, { selected, saved }: { selected: ProviderSlot[]; saved: ProviderPluginConfig | null }): Promise<void> {
    const changed: ProviderSlot[] = [];
    for (const slot of selected) {
      const input = providerInputOf({ declaration: slot.declaration, saved });
      if (!unchangedSlot({ slot, signature: input === undefined ? undefined : JSON.stringify(input) })) changed.push(slot);
      await replaceSlot(state, { slot, saved });
    }
    for (const slot of changed) noteSlotInitialization(state, slot);
  }

  /** Reuse a current registration, otherwise admit the configured plugin through the runtime owner.
   * @throws Error when admission fails; apply owns retiring all of the plugin's leases.
   * @complexity O(s * f + r) for selected slots, fields and registered contributions; one bounded load.
   */
  async function ensureLoaded(state: ProviderPluginState, { pluginId, selected, saved }: { pluginId: string; selected: readonly ProviderSlot[]; saved: ProviderPluginConfig | null }, _optional = {}): Promise<void> {
    if (!selected.some(slot => providerInputOf({ declaration: slot.declaration, saved }))) return;
    if (state.loaded.has(pluginId) && state.required.runtime.providerContributions.list({}).some(snapshot => snapshot.pluginId === pluginId)) return;
    const admitted = await state.required.runtime.loadProviderPlugins({ pluginIds: [pluginId] }, { timeoutMs: state.timeoutMs });
    if (!admitted.includes(pluginId)) throw new Error("ProviderUnavailable");
    state.loaded.add(pluginId);
  }

  /** Re-read only on a newly enabled plugin; stateless collection declarations join the existing host.
   * @complexity O(p + s) manifest metadata once per new plugin, with no per-request reads. */
  async function selectSlots(state: ProviderPluginState, { pluginId }: { pluginId: string }): Promise<ProviderSlot[]> {
    let selected = state.slots.filter(slot => slot.pluginId === pluginId);
    if (selected.length === 0) {
      // The runtime already applies enabled-plugin changes here. Collection providers are stateless,
      // so admit their new declarations through the same loader and host rather than requiring reboot.
      const plugin = (await state.required.runtime.listProviderPlugins({})).find(item => item.pluginId === pluginId);
      selected = (plugin?.providers ?? []).filter(declaration => declaration.contract === 'form_collection').map(declaration => ({
        pluginId, contract: 'form_collection' as const, id: declaration.id, declaration, retirement: new AbortController(),
      }));
      state.slots.push(...selected);
    }
    return selected;
  }

  /** Apply one saved snapshot, retiring every selected lease on failure and logging only its class.
   * @returns Live-apply timing; missing slots and closed hosts require restart; initialization/admission failures carry safe guidance.
   * @complexity O(s * f + r) slot settings/registrations plus bounded provider load and initialization.
   */
  async function apply(state: ProviderPluginState, { pluginId }: { pluginId: string }, _optional = {}): Promise<import("@jini-ai/plugins/host").PluginProviderApplyResult> {
    if (state.closed) return "restart";
    let selected: ProviderSlot[] = [];
    try {
      selected = await selectSlots(state, { pluginId });
      if (selected.length === 0) return "restart";
      const saved = await state.required.config.read({ pluginId });
      collectBootSecrets(state, { saved });
      const restartBrowser = selected.some(slot => browserNeedsRestart({ slot, saved }));
      await ensureLoaded(state, { pluginId, selected, saved });
      await applySlots(state, { selected, saved });
      if (selected.some(slot => slot.contract === "form_collection")) state.formCollectionRegistry = formRegistryFor({ slots: state.slots, testProbe: state.testProbe });
      return restartBrowser ? 'restart' : 'now';
    } catch (error) {
      return retireFailedApply(state, { pluginId, selected, error });
    }
  }

  /** Before the tracker exists, a local trace must redact every saved secret it could see. */
  function collectBootSecrets(state: ProviderPluginState, { saved }: { saved: ProviderPluginConfig | null }): void {
    if (!state.path || state.tracker || !saved) return;
    for (const value of Object.values(saved.secrets)) if (value) state.secrets.add(value);
  }

  /** Retire every selected lease of a failed apply and log only the failure's class. */
  async function retireFailedApply(state: ProviderPluginState, { pluginId, selected, error }: { pluginId: string; selected: ProviderSlot[]; error: unknown }) {
    for (const slot of selected) initialization(state, { slot, outcome: 'failure', reasonClass: 'initialization_failed' });
    const retired = selected.map(slot => { slot.retirement.abort(); const lease = slot.lease; slot.lease = undefined; slot.input = undefined; return lease; });
    await Promise.all(retired.map(lease => lease?.dispose({})));
    // Class only: an SDK's construction error can quote the endpoint or DSN it was given.
    // Names are allowlisted too: custom Error.name values can themselves contain credentials.
    state.warn(`provider plugin '${pluginId}' did not initialize: ${error instanceof Error ? describeTelemetryFailure({ error }).errorClass : typeof error}`);
    return { appliesAt: "failed" as const, ...(pluginProviderStartupGuidance({ error })
      ?? { reason: "The provider could not initialize.", action: "Check the plugin settings and installation, then save again." }) };
  }

  function reapply(state: ProviderPluginState, input: { pluginId: string }): Promise<import("@jini-ai/plugins/host").PluginProviderApplyResult> {
    const next = (state.queues.get(input.pluginId) ?? Promise.resolve("now" as const)).then(() => apply(state, input));
    const recorded = next.then(result => { state.applied.set(input.pluginId, typeof result === "string" ? result : result.appliesAt); return result; });
    state.queues.set(input.pluginId, recorded);
    return recorded;
  }
function noteSlotInitialization(state: ProviderPluginState, slot: ProviderSlot): void {
  initialization(state, { slot, outcome: slot.lease ? 'success' : 'noop', reasonClass: slot.lease ? 'ready' : 'not_configured' });
}
