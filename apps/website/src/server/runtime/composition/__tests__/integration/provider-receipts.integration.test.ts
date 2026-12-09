import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { AggregationTemporality, InMemoryMetricExporter, PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { createAiTraceRecorder } from "@jini-ai/core/contracts/ai-trace";
import type { PluginProviderContribution, PluginProviderDeclaration, PluginSdk } from "@jini-ai/core/contracts/plugin-sdk";
import { portFake } from "#src/server/__tests__/helpers/port-fake";
import { createPluginContributionRegistry } from "@jini-ai/plugins/host";
import type { ProviderPluginConfig } from "@jini-ai/core/contracts/site/composition-provider-config-source";
import { bootProviderPlugins, type ProviderPluginRuntime, type SiteIdentity } from "../../provider-plugins.js";

const SITE = { siteId: "receipt-site", siteSlug: "receipt-blog", environment: "production", projectId: "receipt-project" } as const;
const CONFIG: Record<string, ProviderPluginConfig> = {
  "observability-opentelemetry": { settings: { endpoint: "https://otel.invalid", auth: "none" }, secrets: {} },
  "observability-sentry": { settings: {}, secrets: { dsn: "https://public@sentry.invalid/1" } },
  "analytics-posthog": { settings: { host: "https://analytics.invalid" }, secrets: { apiKey: "phc_fixture" } },
  "ai-trace-langfuse": { settings: {}, secrets: { publicKey: "pk-fixture", secretKey: "sk-fixture" } },
};

interface InstalledProvider {
  pluginId: string;
  providers: PluginProviderDeclaration[];
  setup: (sdk: PluginSdk) => void;
  adapterOptions: Record<string, unknown>;
  factoryInput?: Record<string, unknown>;
}

async function installedProvider({ pluginId, adapterOptions, factoryInput }: Pick<InstalledProvider, "pluginId" | "adapterOptions" | "factoryInput">, _optional = {}): Promise<InstalledProvider> {
  const manifestUrl = import.meta.resolve(`@jini-ai/provider-plugins/${pluginId}`);
  const manifest = JSON.parse(await readFile(new URL(manifestUrl), "utf8")) as { contributes: { providers: PluginProviderDeclaration[] } };
  const plugin = await import(new URL("./server/index.mjs", manifestUrl).href) as { default: { definition: { setup: InstalledProvider["setup"] } } };
  return { pluginId, providers: manifest.contributes.providers, setup: plugin.default.definition.setup, adapterOptions, factoryInput };
}

function providerRuntime({ installed }: { installed: InstalledProvider[] }, _optional = {}): ProviderPluginRuntime {
  const providerContributions = createPluginContributionRegistry({});
  return {
    providerContributions,
    listProviderPlugins: async () => installed.map(({ pluginId, providers }) => ({ pluginId, providers })),
    async loadProviderPlugins({ pluginIds }) {
      for (const { pluginId, setup, adapterOptions, factoryInput } of installed.filter(plugin => pluginIds.includes(plugin.pluginId))) {
        const providers: PluginProviderContribution[] = [];
        const sdk = portFake<PluginSdk>({ providers: { register: ({ factory, ...declaration }: PluginProviderContribution) => {
          providers.push({ ...declaration, factory: (input, options) => factory({ ...input, ...factoryInput }, { ...options, ...adapterOptions }) });
        } } });
        setup(sdk);
        providerContributions.replace({ contributions: { pluginId, sdk, routes: [], tools: [], widgets: [], providers } });
      }
      return pluginIds;
    },
  };
}

function recordingOtel(_required = {}, _optional = {}) {
  const spans = new InMemorySpanExporter();
  const metrics = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  const reader = new PeriodicExportingMetricReader({ exporter: metrics });
  return { spans, metrics, reader, adapterOptions: { spanProcessors: [new SimpleSpanProcessor(spans)], metricReaders: [reader] } };
}

type SentryContent = { transaction?: string; tags?: Record<string, string> };
type SentryItem = [{ type: string }, SentryContent];
function recordingSentry(_required = {}, _optional = {}) {
  const items: SentryItem[] = [];
  const transport = () => ({
    send: async ([, received]: [unknown, SentryItem[]]) => { items.push(...received); return { statusCode: 200 }; },
    flush: async () => true,
  });
  return { items, adapterOptions: { transport } };
}

function recordingPostHog(_required = {}, _optional = {}) {
  const events: { event: string; distinct_id: string }[] = [];
  const fetch = async (_url: string, { body }: { body: string | Buffer }) => {
    const raw = Buffer.from(body);
    const text = raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw).toString("utf8") : raw.toString("utf8");
    events.push(...(JSON.parse(text) as { batch: typeof events }).batch);
    return { status: 200, text: async () => "{}", json: async () => ({}) };
  };
  return { events, adapterOptions: { fetch } };
}

function recordingLangfuse(_required = {}, _optional = {}) {
  const traces: Record<string, unknown>[] = [], generations: Record<string, unknown>[] = [];
  const client = {
    trace: (body: Record<string, unknown>) => traces.push(body),
    generation: (body: Record<string, unknown>) => generations.push(body),
    span() {}, flushAsync: async () => {}, shutdownAsync: async () => {},
  };
  return { traces, generations, adapterOptions: { client } };
}

function bootInstalledProviders(
  { installed, site }: { installed: InstalledProvider[]; site: SiteIdentity },
  { consent = () => false }: { consent?: () => boolean } = {},
): ReturnType<typeof bootProviderPlugins> {
  return bootProviderPlugins({
    runtime: providerRuntime({ installed }), serviceName: "tovu-provider-receipt-test", site,
    consent, consentRevision: () => Number(consent()),
    config: { scope: "site", read: async ({ pluginId }) => CONFIG[pluginId] ?? null, readSettings: async () => null,
      usage: async () => ({ store: "site", usedByThisSite: true, usedBy: [] }), write: async () => {} },
  }, { env: { TOVU_TELEMETRY_FORCE_ENABLE: "1" }, warn() {}, info() {} });
}

async function installedOtelSite({ site }: { site: SiteIdentity }, _optional = {}) {
  const otel = recordingOtel({});
  const installed = await installedProvider({ pluginId: "observability-opentelemetry", adapterOptions: otel.adapterOptions });
  const providers = await bootInstalledProviders({ installed: [installed], site });
  return { otel, providers };
}

function exportedRequests({ otel }: { otel: ReturnType<typeof recordingOtel> }, _optional = {}) {
  return otel.spans.getFinishedSpans().map(span => [
    span.resource.attributes["tovu.site.id"], span.attributes["http.request.id"],
    span.attributes["http.route"], span.attributes["http.status_code"],
  ]);
}

async function receiptFixture(_required = {}, _optional = {}) {
  const otel = recordingOtel({});
  const sentry = recordingSentry({});
  const posthog = recordingPostHog({});
  const langfuse = recordingLangfuse({});
  const installed = await Promise.all([
    installedProvider({ pluginId: "observability-opentelemetry", adapterOptions: otel.adapterOptions }),
    // The package defaults to error-only sampling. Enable its real transaction path for this contract.
    installedProvider({ pluginId: "observability-sentry", adapterOptions: sentry.adapterOptions, factoryInput: { tracesSampleRate: 1 } }),
    installedProvider({ pluginId: "analytics-posthog", adapterOptions: posthog.adapterOptions }),
    installedProvider({ pluginId: "ai-trace-langfuse", adapterOptions: langfuse.adapterOptions }),
  ]);
  let consent = false;
  const providers = await bootInstalledProviders({ installed, site: SITE }, { consent: () => consent });
  return { providers, otel, sentry, posthog, langfuse, grantConsent: () => { consent = true; } };
}

function assertOtel({ otel }: Pick<Awaited<ReturnType<typeof receiptFixture>>, "otel">, _optional = {}): void {
  const spans = otel.spans.getFinishedSpans().filter(span => span.name === "telemetry.test");
  assert.deepEqual(spans.map(span => span.resource.attributes["tovu.site.id"]), [SITE.siteId, SITE.siteId]);
  assert.deepEqual(spans.map(span => span.events.map(event => event.name)), [["exception"], ["exception"]]);
  const metrics = otel.metrics.getMetrics().flatMap(metrics => metrics.scopeMetrics.flatMap(scope => scope.metrics));
  assert.deepEqual(metrics.filter(metric => metric.descriptor.name === "telemetry.test").flatMap(metric => metric.dataPoints.map(point => point.value)), [2]);
}

test("installed provider receipts match independent SDK deliveries and site consent", { timeout: 20_000 }, async t => {
  const { providers, otel, sentry, posthog, langfuse, grantConsent } = await receiptFixture({});
  t.after(() => providers.dispose({}));
  const canary = ["ghp_", "abcdefghijklmnopqrstuvwxyz", "0123456789"].join("");
  const expectedObservability = [
    { providerId: "observability-opentelemetry/opentelemetry", signals: ["span", "metric", "error"] },
    { providerId: "observability-sentry/sentry", signals: ["span", "error"] },
  ];
  assert.deepEqual((await providers.sendTelemetryTest({ error: new Error(canary) })).providers, expectedObservability);
  grantConsent();
  assert.deepEqual((await providers.sendTelemetryTest({ error: new Error(canary) })).providers, [
    ...expectedObservability, { providerId: "analytics-posthog/posthog", signals: ["analytics"] },
  ]);
  await otel.reader.forceFlush();
  assertOtel({ otel });
  assert.equal(langfuse.traces.length, 0, "the diagnostics receipt did not send a Langfuse trace");
  assert.ok(providers.aiTraceSink, "configured Langfuse sink is mounted");
  const recorder = createAiTraceRecorder({ sink: providers.aiTraceSink, runId: "receipt-ai-run", agentId: "test" }, { capture: "metadata", now: () => 0 });
  recorder.start({ input: canary });
  recorder.observe({ type: "text_delta", delta: canary });
  recorder.observe({ type: "usage", usage: { input_tokens: 4, output_tokens: 2 }, stopReason: "end_turn" });
  recorder.finish({ outcome: "succeeded" });
  await providers.dispose({});
  assert.deepEqual(langfuse.traces.map(trace => trace.id), ["receipt-ai-run", "receipt-ai-run"]);
  assert.deepEqual(langfuse.generations.map(generation => generation.traceId), ["receipt-ai-run"]);
  assert.equal(JSON.stringify([langfuse.traces, langfuse.generations]).includes(canary), false);
  assert.deepEqual(sentry.items.filter(([item, payload]) => item.type === "transaction" && payload.transaction === "telemetry.test").map(([, payload]) => payload.tags?.["tovu.site.id"]), [SITE.siteId, SITE.siteId]);
  assert.equal(sentry.items.filter(([item, payload]) => item.type === "event" && payload.tags?.operation === "telemetry.test").length, 2);
  assert.equal(JSON.stringify(sentry.items).includes(canary), false);
  assert.deepEqual(posthog.events.filter(event => event.event === "telemetry_test").map(event => event.distinct_id), [`site:${SITE.siteId}`]);
});

test("installed exporters keep two sites independent when their requests finish out of order", async t => {
  const siteA = await installedOtelSite({ site: SITE });
  t.after(() => siteA.providers.dispose({}));
  const siteBIdentity = { ...SITE, siteId: "second-site", siteSlug: "second-blog" };
  const siteB = await installedOtelSite({ site: siteBIdentity });
  t.after(() => siteB.providers.dispose({}));
  const first = siteA.providers.observability.trackRequest({ method: "GET", path: "/first" }, { requestId: "first-request" });
  const second = siteB.providers.observability.trackRequest({ method: "POST", path: "/second" }, { requestId: "second-request" });

  second.end({ routePattern: "/second", statusCode: 503 });
  assert.deepEqual(exportedRequests({ otel: siteA.otel }), []);
  assert.deepEqual(exportedRequests({ otel: siteB.otel }), [[siteBIdentity.siteId, "second-request", "/second", 503]]);
  first.end({ routePattern: "/first", statusCode: 200 });
  assert.deepEqual(exportedRequests({ otel: siteA.otel }), [[SITE.siteId, "first-request", "/first", 200]]);
  assert.deepEqual(exportedRequests({ otel: siteB.otel }), [[siteBIdentity.siteId, "second-request", "/second", 503]]);
});
