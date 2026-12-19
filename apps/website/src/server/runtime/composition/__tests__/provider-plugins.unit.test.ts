import { deferred } from "../../../../contracts/core/deferred.js";
import { describeFormCollectionProviders } from '@jini-ai/cms/forms';
import { createLipayFake } from "@jini-ai/commerce/payments/testkit";
import assert from "node:assert/strict";
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from "node:test";
import express from "express";
import { startTestServer } from "../../../__tests__/helpers/http-test-server.js";
import { applyRequestTracking, createClosingResponder } from "../../../inbound/shared/observability-middleware.js";
import { createTovuErrorReporter } from "../error-reporter.js";

import { createNoopTracker } from "@jini-ai/diagnostics/observability";
import {
  createNoopObservabilityPort,
  isNoopObservabilityPort,
  type ErrorReport,
  type ObservabilityPort,
} from "@jini-ai/core/contracts/observability";
import type { ProductAnalyticsPort, ProductEvent } from "@jini-ai/core/contracts/observability";
import type { ProductConsent, ProductProviderInput, ProductTelemetry } from '../product-telemetry.js';
import { createAiTraceRecorder } from "@jini-ai/core/contracts/ai-trace";
import { createPluginContributionRegistry } from "@jini-ai/plugins/host";
import {
  type PluginProviderFactory,
  type PluginProviderSettingField,
} from "@jini-ai/core/contracts/plugin-sdk";

import { attributionFor, bootProviderPlugins, legacyProviderCredentialCheck, PROVIDER_CONTRACTS, providerInputOf, type SiteIdentity } from "../provider-plugins.js";
import type { ProviderConfigSource, ProviderPluginConfig } from "@jini-ai/core/contracts/site/composition-provider-config-source";
import { processBuildRelease } from '../build-release.js';

/**
 * @file Provider-plugin selection at boot, with DI fakes only (no vendor SDK, no network): a fake
 * plugin runtime admits fake factories into a REAL contribution registry, and the REAL Jini provider
 * host initializes, validates, bounds and disposes them.
 */

type Calls = { inputs: Record<string, unknown>[]; disposed: number };

/** An observability port that records which signals reached it. */
function recordingObservability(seen: string[]): ObservabilityPort {
  const noop = createNoopObservabilityPort({});
  return { ...noop, supportsMetric: true, metric: (input) => { seen.push(`metric:${input.name}`); }, trackOperation: (input) => { seen.push(`op:${input.name}`); return noop.trackOperation(input); }, reportError: (report) => { seen.push(`error:${report.context.operation}`); } };
}

function fakeFactory({ calls, port }: { calls: Calls; port: unknown }): PluginProviderFactory {
  return (required) => { calls.inputs.push({ ...required }); return { port, dispose: () => { calls.disposed += 1; } }; };
}

/** Each plugin's declared settings (as its manifest would declare them). */
const SETTINGS: Record<string, readonly PluginProviderSettingField[]> = {
  "observability-opentelemetry": [{ name: "endpoint", label: "Endpoint", required: true }, { name: "headers", label: "Headers", secret: true }],
  "observability-sentry": [{ name: "dsn", label: "DSN", secret: true, required: true }, { name: "environment", label: "Environment" }],
  "analytics-posthog": [{ name: "host", label: "Host", required: true }, { name: "apiKey", label: "Key", secret: true, required: true }],
  "ai-trace-langfuse": [{ name: "baseUrl", label: "URL" }, { name: "publicKey", label: "Public key", required: true }, { name: "secretKey", label: "Secret key", secret: true, required: true }],
};
const ANY_SETTINGS: readonly PluginProviderSettingField[] = [{ name: "apiKey", label: "Key", secret: true, required: true }];

/** A runtime listing the installed + enabled plugins' declarations; `loadProviderPlugins` admits their factories. */
function fakeRuntime({ factories, installed }: { factories: Record<string, { contract: string; id: string; factory: PluginProviderFactory }>; installed: readonly string[] }) {
  const providerContributions = createPluginContributionRegistry({});
  const requested: string[][] = [];
  return {
    requested,
    runtime: {
      providerContributions,
      async listProviderPlugins() {
        return installed.filter((id) => factories[id]).map((pluginId) => ({ pluginId,
          providers: [{ contract: factories[pluginId]!.contract, id: factories[pluginId]!.id, contractVersion: 1 as const, settings: SETTINGS[pluginId] ?? ANY_SETTINGS }] }));
      },
      async loadProviderPlugins({ pluginIds }: { pluginIds: readonly string[] }) {
        requested.push([...pluginIds]);
        const loaded = pluginIds.filter((id) => installed.includes(id) && factories[id]);
        for (const pluginId of loaded) {
          const { contract, id, factory } = factories[pluginId]!;
          providerContributions.replace({ contributions: { pluginId, sdk: {} as never, routes: [], tools: [], widgets: [], providers: [{ contract, id, contractVersion: 1, factory }] } });
        }
        return loaded;
      },
    },
  };
}

const CONFIGS: Record<string, ProviderPluginConfig> = {
  "observability-opentelemetry": { settings: { endpoint: "https://otlp.example.test/otlp" }, secrets: { headers: "Authorization=Basic MTIzNDU2OmdsY190b2tlbg==" } },
  "observability-sentry": { settings: {}, secrets: { dsn: "https://public@sentry.example.test/1" } },
  "analytics-posthog": { settings: { host: "https://posthog.example.test" }, secrets: { apiKey: "phc_key" } },
  "ai-trace-langfuse": { settings: { baseUrl: "https://langfuse.example.test", publicKey: "pk-lf" }, secrets: { secretKey: "sk-lf" } },
};
/** A fake saved-settings source over a fixed table. */
const configOf = (configs: Record<string, ProviderPluginConfig>): ProviderConfigSource => ({
  scope: "site",
  usage: async ({ pluginId }) => ({ store: "site", usedByThisSite: Boolean(configs[pluginId]), usedBy: [] }),
  read: async ({ pluginId }) => configs[pluginId] ?? null,
  readSettings: async () => null,
  write: async () => {},
});
const SITE: SiteIdentity = { siteId: "site-123", siteSlug: "blog", environment: "local", projectId: "project-abc" };
const RELEASE = processBuildRelease({});
const OBS_ATTRIBUTION = attributionFor({ contract: "observability", site: SITE });
const consentAlways = { consent: () => true, consentRevision: () => 0 };
const quiet = () => {};

test('removing a shared config retires delivery before shutdown and regrant creates a live client', async () => {
  const delivered: string[] = [];
  const admitted: string[] = [];
  const signals: AbortSignal[] = [];
  const { runtime } = fakeRuntime({ installed: ['analytics-posthog'], factories: {
    'analytics-posthog': { contract: 'product_analytics', id: 'posthog', factory: (_input, options = {}) => {
      const signal = options.signal as AbortSignal;
      signals.push(signal);
      const queued: string[] = [];
      return { port: { capture: ({ name }: ProductEvent) => { queued.push(name); admitted.push(name); }, identify() {} },
        dispose: () => { if (!signal?.aborted) delivered.push(...queued); } };
    } },
  } });
  const configs = { ...CONFIGS };
  const shared = await bootProviderPlugins({ runtime, config: configOf(configs), serviceName: 'tovu', site: SITE, ...consentAlways }, { warn: quiet });
  shared.tracker.capture({ name: 'revoked_queue', userId: 'site:fixture' });
  assert.equal(admitted.includes('revoked_queue'), true);
  delete configs['analytics-posthog'];
  assert.equal(await shared.reapply({ pluginId: 'analytics-posthog' }), 'now');
  assert.equal(signals[0]?.aborted, true);
  assert.deepEqual(delivered, []);
  configs['analytics-posthog'] = CONFIGS['analytics-posthog']!;
  await shared.reapply({ pluginId: 'analytics-posthog' });
  assert.equal(signals[1]?.aborted, false);
  shared.tracker.capture({ name: 'regranted', userId: 'site:fixture' });
  await shared.dispose({});
  assert.deepEqual(delivered.filter(name => name !== 'provider_initialized'), ['regranted']);
});

test('cookie-consent adapter is mounted under base/<pluginId> only while its lease is current', async () => {
  const paths: string[] = [];
  const port = { capture() {}, identify() {}, consentAdapter: ({ path }: { path: string }) => { paths.push(path); return { adapter: { id: 'posthog', kind: 'consent-adapter', category: 'analytics', src: `${path}/a.mjs` } }; } };
  const { runtime } = fakeRuntime({ installed: ['analytics-posthog'], factories: {
    'analytics-posthog': { contract: 'product_analytics', id: 'posthog', factory: fakeFactory({ calls: { inputs: [], disposed: 0 }, port }) },
  } });
  const providers = await bootProviderPlugins({ runtime, config: configOf(CONFIGS), serviceName: 'tovu', site: SITE, ...consentAlways }, { warn: quiet });
  assert.deepEqual(providers.consentAdapters?.({ base: '/_consent/p' }).map(item => item.adapter.src), ['/_consent/p/analytics-posthog/a.mjs']);
  assert.deepEqual(paths, ['/_consent/p/analytics-posthog']);
  runtime.providerContributions.detach({ pluginId: 'analytics-posthog' });
  assert.deepEqual(providers.consentAdapters?.({ base: '/_consent/p' }), []);
  await providers.dispose({});
});

test('browser contribution comes only from a configured current analytics lease', async () => {
  const contribution = { source: 'function(){return function(mode){};}', origins: ['https://collector.example'], supportsStatic: false };
  let browserCalls = 0;
  const port: ProductAnalyticsPort = { capture() {}, identify() {}, browserAnalytics: () => { browserCalls++; return { ...contribution }; } };
  const { runtime } = fakeRuntime({ installed: ['analytics-posthog'], factories: {
    'analytics-posthog': { contract: 'product_analytics', id: 'posthog', factory: fakeFactory({ calls: { inputs: [], disposed: 0 }, port }) },
  } });
  const providers = await bootProviderPlugins({ runtime, config: configOf(CONFIGS), serviceName: 'tovu', site: SITE, ...consentAlways }, { warn: quiet });
  assert.deepEqual(providers.browserAnalytics?.({ surface: 'site' }), [{ ...contribution, configuration: {
    url: '/_jini/browser-analytics?surface=site', revision: createHash('sha256').update(JSON.stringify([contribution])).digest('hex'),
  } }]);
  const cached = providers.browserAnalytics!({ surface: 'site' });
  assert.equal(providers.browserAnalytics!({ surface: 'site' }), cached);
  assert.equal(browserCalls, 1, 'unchanged inventory reuses provider source and hashed revision');
  runtime.providerContributions.detach({ pluginId: 'analytics-posthog' });
  assert.deepEqual(providers.browserAnalytics?.({ surface: 'site' }), []);
  await providers.dispose({});
  const absent = await bootProviderPlugins({ runtime, config: configOf({}), serviceName: 'tovu', site: SITE, ...consentAlways }, { warn: quiet });
  assert.deepEqual(absent.browserAnalytics?.({ surface: 'admin' }), []);
  await absent.dispose({});
});

test('provider replacement changes the browser revision, removal withdraws it, and legacy controllers require restart', async () => {
  const configs = { ...CONFIGS };
  let live = true;
  const { runtime } = fakeRuntime({ installed: ['analytics-posthog'], factories: {
    'analytics-posthog': { contract: 'product_analytics', id: 'posthog', factory: (input) => ({
      port: { capture() {}, identify() {}, browserAnalytics: () => ({
        source: `function(){var key=${JSON.stringify(input.apiKey)};return function(mode){};}`,
        origins: [], supportsStatic: false, supportsLiveConsent: live,
      }) }, dispose() {},
    }) },
  } });
  const providers = await bootProviderPlugins({ runtime, config: configOf(configs), serviceName: 'tovu', site: SITE, ...consentAlways }, { warn: quiet });
  try {
    const first = providers.browserAnalytics!({ surface: 'site' })[0]!.configuration!.revision;
    configs['analytics-posthog'] = { settings: CONFIGS['analytics-posthog']!.settings, secrets: { apiKey: ['phc', 'replacement'].join('_') } };
    assert.equal(await providers.reapply({ pluginId: 'analytics-posthog' }), 'now');
    assert.notEqual(providers.browserAnalytics!({ surface: 'site' })[0]!.configuration!.revision, first);
    live = false;
    delete configs['analytics-posthog'];
    assert.equal(await providers.reapply({ pluginId: 'analytics-posthog' }), 'restart');
    assert.deepEqual(providers.browserAnalytics!({ surface: 'site' }), []);
  } finally { await providers.dispose({}); }
});

test("provider reporter feeds delivery status and diagnostic receipts follow live leases and consent", async () => {
  const warnings: string[] = [];
  const seen: string[] = [];
  let report!: (value: import("@jini-ai/diagnostics/observability").ProviderTelemetryReport) => void;
  let allowed = false;
  const { runtime } = fakeRuntime({ installed: ["observability-opentelemetry", "analytics-posthog"], factories: {
    "observability-opentelemetry": { contract: "observability", id: "trace", factory: (_input, options = {}) => {
      report = options.reportTelemetry as typeof report;
      return { port: recordingObservability(seen), dispose() {} };
    } },
    "analytics-posthog": { contract: "product_analytics", id: "events", factory: () => ({ port: {
      capture: (event: { name: string }) => { seen.push(`event:${event.name}`); }, identify() {},
    }, dispose() {} }) },
  } });
  const providers = await bootProviderPlugins({ runtime, config: configOf(CONFIGS), serviceName: "tovu", site: SITE,
    consent: () => allowed, consentRevision: () => 0 }, { warn: message => { warnings.push(message); }, info: quiet });
  assert.deepEqual(providers.telemetryStatus({}), [
    { providerId: "observability-opentelemetry/trace", lastExport: null, lastShutdown: null, exportEnabled: false },
    { providerId: "analytics-posthog/events", lastExport: null, lastShutdown: null },
  ]);
  report({ phase: "export", outcome: "failed", host: "collector.test", errorClass: "Error", statusCode: 401 });
  report({ phase: "export", outcome: "failed", host: "collector.test", errorClass: "Error", statusCode: 401 });
  assert.deepEqual(warnings, ["observability: observability-opentelemetry/trace export failed (Error, HTTP 401, host collector.test)"]);
  assert.equal(providers.telemetryStatus({})[0]!.lastExport!.outcome, "failed");
  assert.ok(providers.telemetryStatus({})[0]!.lastExport!.at);
  report({ phase: "export", outcome: "ok", host: "collector.test" });
  assert.equal(providers.telemetryStatus({})[0]!.lastExport!.outcome, "ok");
  const send = () => providers.sendTelemetryTest({ error: new Error("Tovu test error — safe to ignore") });
  assert.deepEqual(await send(), { providers: [{ providerId: "observability-opentelemetry/trace", signals: ["span", "metric", "error"] }] });
  allowed = true;
  assert.deepEqual(await send(), { providers: [
    { providerId: "observability-opentelemetry/trace", signals: ["span", "metric", "error"] },
    { providerId: "analytics-posthog/events", signals: ["analytics"] },
  ] });
  assert.deepEqual(seen, ["op:telemetry.test", "metric:telemetry.test", "error:telemetry.test", "op:telemetry.test", "metric:telemetry.test", "error:telemetry.test", "event:telemetry_test"]);
  await providers.dispose({});
  assert.deepEqual(await send(), { providers: [] });
});

test("nothing configured: nothing is loaded, telemetry is inert, application work survives, and AI tracing is off", async () => {
  const { runtime, requested } = fakeRuntime({ factories: {}, installed: [] });
  const warnings: string[] = [];
  const ports = await bootProviderPlugins({ runtime, config: configOf({}), serviceName: "tovu", site: SITE, ...consentAlways }, { warn: message => warnings.push(message) });
  assert.deepEqual(requested, []);
  assert.equal(isNoopObservabilityPort(ports.observability), true);
  assert.equal(await ports.tracker.capture({ name: "unconfigured", userId: "fixture" }), undefined);
  assert.equal(ports.tracker.error({ error: new Error("unconfigured") }), undefined);
  assert.equal(ports.tracker.metric({ name: "unconfigured", value: 1 }), undefined);
  assert.equal(ports.tracker.activeTraceIds?.({}), undefined);
  let runs = 0;
  assert.equal(await ports.tracker.trace({ name: "unconfigured", run: span => {
    runs++;
    span.setOutcome({ outcome: "completed", failed: false });
    return "application result";
  } }), "application result");
  assert.equal(runs, 1);
  const failure = new Error("application failure");
  await assert.rejects(ports.tracker.trace({ name: "unconfigured.failure", run: () => { throw failure; } }), error => error === failure);
  assert.deepEqual(warnings, []);
  assert.equal(ports.aiTraceSink, undefined);
  await ports.dispose({});
});

test("installed + enabled + configured OTel and Sentry: mapped inputs, one fanned-out port, both disposed", async () => {
  const otel: Calls = { inputs: [], disposed: 0 }, sentry: Calls = { inputs: [], disposed: 0 };
  const otelSignals: string[] = [];
  const sentrySignals: string[] = [];
  const { runtime, requested } = fakeRuntime({ installed: ["observability-opentelemetry", "observability-sentry"], factories: {
    "observability-opentelemetry": { contract: "observability", id: "opentelemetry", factory: fakeFactory({ calls: otel, port: recordingObservability(otelSignals) }) },
    "observability-sentry": { contract: "observability", id: "sentry", factory: fakeFactory({ calls: sentry, port: recordingObservability(sentrySignals) }) },
  } });
  const ports = await bootProviderPlugins({ runtime, config: configOf(CONFIGS), serviceName: "tovu", site: SITE, ...consentAlways }, { warn: quiet });
  assert.deepEqual(requested, [["observability-opentelemetry"], ["observability-sentry"]]);
  assert.deepEqual(otel.inputs, [{ serviceName: "tovu", release: RELEASE, environment: SITE.environment, attribution: OBS_ATTRIBUTION, endpoint: "https://otlp.example.test/otlp", headers: "Authorization=Basic MTIzNDU2OmdsY190b2tlbg==" }]);
  assert.deepEqual(sentry.inputs, [{ serviceName: "tovu", release: RELEASE, environment: SITE.environment, attribution: OBS_ATTRIBUTION, dsn: "https://public@sentry.example.test/1" }]);
  ports.observability.trackOperation({ name: "publish" }).end({ outcome: "completed", failed: false });
  assert.deepEqual(otelSignals, ["op:publish"]);
  assert.deepEqual(sentrySignals, ["op:publish"]);
  await ports.dispose({});
  await ports.dispose({});
  assert.deepEqual([otel.disposed, sentry.disposed], [1, 1]);
});

for (const throwing of [false, true]) {
  test(`independent providers receive the same incident once when the first exporter ${throwing ? "throws" : "succeeds"}`, async t => {
    type Report = Parameters<ObservabilityPort["reportError"]>[0];
    const first: Report[] = [];
    const second: Report[] = [];
    const noop = createNoopObservabilityPort({});
    const { runtime } = fakeRuntime({
      installed: ["observability-opentelemetry", "observability-sentry"],
      factories: {
        "observability-opentelemetry": { contract: "observability", id: "opentelemetry", factory: () => ({
          port: { ...noop, reportError(report: Report) {
            first.push(report);
            if (throwing) throw new Error("exporter unavailable");
            return true;
          } },
          dispose() {},
        }) },
        "observability-sentry": { contract: "observability", id: "sentry", factory: () => ({
          port: { ...noop, reportError(report: Report) { second.push(report); return true; } },
          dispose() {},
        }) },
      },
    });
    const ports = await bootProviderPlugins({ runtime, config: configOf(CONFIGS), serviceName: "tovu", site: SITE, ...consentAlways }, { warn: quiet, env: {} });
    t.after(() => ports.dispose({}));
    const incident = { error: new Error("failed"), context: { operation: "telemetry.test", incidentId: "ERR-00000000-0000-4000-8000-000000000001" } };
    ports.observability.reportError(incident);
    assert.deepEqual(first, [incident]);
    assert.deepEqual(second, [incident]);
  });
}

test("retiring a provider inside one delivery leaves the other destination live", async t => {
  const retired: string[] = [], survivor: string[] = [];
  let disposalCount = 0;
  const { runtime } = fakeRuntime({
    installed: ["observability-opentelemetry", "observability-sentry"],
    factories: {
      "observability-opentelemetry": { contract: "observability", id: "opentelemetry", factory: () => ({
        port: { ...recordingObservability(survivor), reportError({ context }: ErrorReport) {
          survivor.push(context.operation);
          runtime.providerContributions.detach({ pluginId: "observability-sentry" });
          return true;
        } },
        dispose() {},
      }) },
      "observability-sentry": { contract: "observability", id: "sentry", factory: () => ({
        port: recordingObservability(retired), dispose() { disposalCount += 1; },
      }) },
    },
  });
  const ports = await bootProviderPlugins({ runtime, config: configOf(CONFIGS), serviceName: "tovu", site: SITE, ...consentAlways }, { warn: quiet, env: {} });
  t.after(() => ports.dispose({}));
  for (const operation of ["telemetry.test", "public.http"]) {
    ports.observability.reportError({ error: new Error("failed"), context: { operation } });
  }
  await ports.dispose({});
  assert.deepEqual(survivor, ["telemetry.test", "public.http"]);
  assert.deepEqual(retired, []);
  assert.equal(disposalCount, 1);
});

type Delivery = "accepts" | "declines" | "throws";

async function incidentFixture({ t, delivery }: { t: test.TestContext; delivery: Delivery }, _optional = {}) {
  const reports: ErrorReport[] = [];
  const host: unknown[][] = [];
  const { runtime } = fakeRuntime({
    installed: ["observability-opentelemetry"], factories: {
      "observability-opentelemetry": { contract: "observability", id: "opentelemetry", factory: () => ({
        port: { ...createNoopObservabilityPort({}), reportError(report: ErrorReport) {
          reports.push(report);
          if (delivery === "throws") throw new Error("destination disconnected");
          return delivery === "accepts";
        } },
        dispose() {},
      }) },
    },
  });
  const providers = await bootProviderPlugins({ runtime, config: configOf(CONFIGS), serviceName: "tovu", site: SITE, ...consentAlways }, { warn: quiet, env: {} });
  t.after(() => providers.dispose({}));
  const reporter = createTovuErrorReporter({ tracker: providers.tracker, clock: { nowMs: () => 0 }, versions: { app: "1", jini: "1" },
    logger: { error: (...args) => { host.push(args); }, warn: (...args) => { host.push(args); } } });
  const app = express();
  applyRequestTracking({ app, deps: { tracker: providers.tracker } });
  app.get("/api/recorded", (_req, _res, next) => {
    const error = new Error("private cause");
    reporter.record({ error, operation: "public.http", step: "Read public page" });
    next(error);
  });
  app.get("/api/ancillary", (_req, _res, next) => {
    reporter.record({ error: new Error("prefetch"), operation: "public.http", step: "Prefetch public page" });
    next(new Error("render"));
  });
  const afterHeaders = deferred<() => void>();
  app.get("/api/stream", (_req, res, next) => {
    res.status(200).write("prefix");
    afterHeaders.resolve(() => next(new Error("stream")));
  });
  app.use(createClosingResponder({ reporter }, { surface: "api" }));
  return { base: await startTestServer(app, t), afterHeaders, host, reports };
}

for (const delivery of ["accepts", "declines", "throws"] as const) {
  test(`local HTTP incidents keep their reference when the provider ${delivery}`, async t => {
    const { base, afterHeaders, host, reports } = await incidentFixture({ t, delivery });
    const first = await fetch(`${base}/api/recorded`);
    assert.equal(first.status, 500);
    const recorded = await first.json() as { errorId: string };
    assert.equal(reports.length, 1);
    assert.equal(host.length, 1);
    assert.equal(reports[0]!.context.attributes?.incidentId, recorded.errorId);
    assert.ok(JSON.stringify(host[0]).includes(recorded.errorId), "the host retained the wire reference");

    const second = await fetch(`${base}/api/ancillary`);
    assert.equal(second.status, 500);
    const terminal = await second.json() as { errorId: string };
    assert.equal(reports.length, 3);
    assert.equal(host.length, 3);
    assert.notEqual(reports[1]!.context.attributes?.incidentId, terminal.errorId);
    assert.equal(reports[2]!.context.attributes?.incidentId, terminal.errorId);
    assert.ok(JSON.stringify(host[2]).includes(terminal.errorId), "the unrelated incident did not claim the terminal reference");

    const stream = await fetch(`${base}/api/stream`);
    const reader = stream.body!.getReader();
    assert.equal(new TextDecoder().decode((await reader.read()).value), "prefix");
    (await afterHeaders.promise)();
    await assert.rejects(() => reader.read(), TypeError);
    assert.equal(reports.length, 4);
    assert.equal(host.length, 4);
    const streamIncident = reports[3]!.context.attributes?.incidentId;
    assert.match(String(streamIncident), /^ERR-/);
    assert.ok(JSON.stringify(host[3]).includes(String(streamIncident)), "the stream incident was retained after headers");
  });
}

test("configured but not installed or not enabled: that contract stays on the noop and its factory never runs", async () => {
  const calls: Calls = { inputs: [], disposed: 0 };
  const { runtime } = fakeRuntime({ installed: [], factories: { "observability-opentelemetry": { contract: "observability", id: "opentelemetry", factory: fakeFactory({ calls, port: recordingObservability([]) }) } } });
  const ports = await bootProviderPlugins({ runtime, config: configOf(CONFIGS), serviceName: "tovu", site: SITE, ...consentAlways }, { warn: quiet });
  assert.equal(isNoopObservabilityPort(ports.observability), true);
  assert.deepEqual(calls.inputs, []);
});

test("unreadable saved settings are treated as not configured, with a warning naming the plugin", async () => {
  const warnings: string[] = [];
  const calls: Calls = { inputs: [], disposed: 0 };
  const { runtime, requested } = fakeRuntime({ installed: ["observability-opentelemetry"], factories: { "observability-opentelemetry": { contract: "observability", id: "opentelemetry", factory: fakeFactory({ calls, port: recordingObservability([]) }) } } });
  const ports = await bootProviderPlugins({ runtime, config: { ...configOf({}), read: async () => { throw new Error("vault locked"); } }, serviceName: "tovu", site: SITE, ...consentAlways }, { warn: (message) => warnings.push(message) });
  assert.deepEqual(requested, []);
  assert.equal(isNoopObservabilityPort(ports.observability), false);
  assert.deepEqual(warnings, ["provider plugin 'observability-opentelemetry' did not initialize: Error"]);
});

test("installed + enabled but unconfigured (or missing a required field): never loaded; contracts Tovu does not host are skipped", async () => {
  const calls: Calls = { inputs: [], disposed: 0 };
  const { runtime, requested } = fakeRuntime({ installed: ["observability-opentelemetry", "unhosted-example"], factories: {
    "observability-opentelemetry": { contract: "observability", id: "opentelemetry", factory: fakeFactory({ calls, port: recordingObservability([]) }) },
    "unhosted-example": { contract: "unhosted", id: "example", factory: fakeFactory({ calls, port: {} }) },
  } });
  const config = configOf({ "observability-opentelemetry": { settings: { endpoint: "  " }, secrets: { headers: "a=b" } }, "unhosted-example": { settings: {}, secrets: { apiKey: "sk" } } });
  const ports = await bootProviderPlugins({ runtime, config, serviceName: "tovu", site: SITE, ...consentAlways }, { warn: quiet });
  assert.deepEqual(requested, []);
  assert.equal(isNoopObservabilityPort(ports.observability), false);
  assert.deepEqual(calls.inputs, []);
});

test("providerInputOf: only declared names pass, blanks are dropped, and a required blank means not configured", () => {
  const declaration = { contract: "observability", id: "x", contractVersion: 1 as const, settings: SETTINGS["observability-opentelemetry"]! };
  assert.equal(providerInputOf({ declaration, saved: null }), undefined);
  assert.equal(providerInputOf({ declaration: { ...declaration, settings: [] }, saved: CONFIGS["observability-opentelemetry"]! }), undefined);
  assert.equal(providerInputOf({ declaration: { contract: "observability", id: "x", contractVersion: 1 }, saved: CONFIGS["observability-opentelemetry"]! }), undefined);
  assert.equal(providerInputOf({ declaration, saved: { settings: {}, secrets: { headers: "a=b" } } }), undefined);
  assert.deepEqual(providerInputOf({ declaration, saved: { settings: { endpoint: "https://c", extra: "dropped" }, secrets: { headers: "" } } }), { endpoint: "https://c" });
});

test("providerInputOf: a blank public field takes the plugin's declared default; a saved value wins", () => {
  const declaration = { contract: "product_analytics", id: "x", contractVersion: 1 as const, settings: [
    { name: "host", label: "Host", required: true, default: "https://us.example.test" }, { name: "apiKey", label: "Key", secret: true, required: true }] };
  assert.deepEqual(providerInputOf({ declaration, saved: { settings: { host: " " }, secrets: { apiKey: "k" } } }), { host: "https://us.example.test", apiKey: "k" });
  assert.deepEqual(providerInputOf({ declaration, saved: { settings: {}, secrets: { apiKey: "k" } } }), { host: "https://us.example.test", apiKey: "k" });
  assert.deepEqual(providerInputOf({ declaration, saved: { settings: { host: "https://eu.example.test" }, secrets: { apiKey: "k" } } }), { host: "https://eu.example.test", apiKey: "k" });
  assert.equal(providerInputOf({ declaration, saved: { settings: {}, secrets: {} } }), undefined);
});

test("a throwing factory and an invalid port each leave only their own contract on the noop", async () => {
  const warnings: string[] = [];
  const seen: string[] = [];
  const good: Calls = { inputs: [], disposed: 0 };
  const { runtime } = fakeRuntime({ installed: ["observability-opentelemetry", "observability-sentry", "analytics-posthog"], factories: {
    "observability-opentelemetry": { contract: "observability", id: "opentelemetry", factory: () => { throw new Error("bad endpoint https://secret@collector.example"); } },
    "observability-sentry": { contract: "observability", id: "sentry", factory: fakeFactory({ calls: good, port: recordingObservability(seen) }) },
    "analytics-posthog": { contract: "product_analytics", id: "posthog", factory: fakeFactory({ calls: good, port: { capture: "nope" } }) },
  } });
  const ports = await bootProviderPlugins({ runtime, config: configOf(CONFIGS), serviceName: "tovu", site: SITE, ...consentAlways }, { warn: (message) => warnings.push(message) });
  assert.ok(!warnings.join("\n").includes("secret@"), "an SDK error message never reaches the log");
  ports.observability.trackOperation({ name: "still-works" }).end({ outcome: "completed", failed: false });
  assert.deepEqual(seen, ["op:still-works"]);
  assert.notEqual(ports.tracker, createNoopTracker({}), "the stable wrapper can become active later");
  assert.deepEqual(warnings, [
    "provider plugin 'observability-opentelemetry' did not initialize: Error",
    "provider plugin 'analytics-posthog' did not initialize: PluginProviderError",
  ]);
  await ports.dispose({});
  assert.equal(good.disposed, 2);
});

test("the provider deadline retires a late factory exactly once while the survivor keeps delivering", { timeout: 5_000 }, async t => {
  // Jini 0.7.5 owns the timers and exports no scheduler.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const started = deferred<void>();
  const late = deferred<Awaited<ReturnType<PluginProviderFactory>>>();
  const disposed = deferred<void>();
  const retiredSignals: string[] = [];
  const survivorSignals: string[] = [];
  let lateDisposals = 0;
  const { runtime } = fakeRuntime({
    installed: ["observability-opentelemetry", "observability-sentry"],
    factories: {
      "observability-opentelemetry": { contract: "observability", id: "opentelemetry", factory: () => {
        started.resolve();
        return late.promise;
      } },
      "observability-sentry": { contract: "observability", id: "sentry", factory: () => ({
        port: recordingObservability(survivorSignals), dispose() {},
      }) },
    },
  });
  const boot = bootProviderPlugins({ runtime, config: configOf(CONFIGS), serviceName: "tovu", site: SITE, ...consentAlways }, { warn: quiet, env: {} });
  await started.promise;
  // Both providers boot concurrently. Let the survivor finish and clear its timer before expiring the late factory.
  await new Promise<void>(resolve => setImmediate(resolve));
  t.mock.timers.tick(10_000);
  const ports = await boot;
  t.after(() => ports.dispose({}));
  const report = { error: new Error("diagnostic"), context: { operation: "before.late" } };
  ports.observability.reportError(report);
  assert.deepEqual(survivorSignals, ["error:before.late"]);
  late.resolve({ port: recordingObservability(retiredSignals), dispose: () => { lateDisposals += 1; disposed.resolve(); } });
  await disposed.promise;
  ports.observability.reportError({ ...report, context: { operation: "after.late" } });
  await ports.dispose({});
  assert.deepEqual(retiredSignals, []);
  assert.deepEqual(survivorSignals, ["error:before.late", "error:after.late"]);
  assert.equal(lateDisposals, 1);
});

test("product analytics: consent first; a revoke that lands while consent is being read drops the event", async () => {
  const captured: string[] = [];
  const port: ProductAnalyticsPort = { capture: (event) => { captured.push(`${event.name}:${event.userId}`); }, identify: () => {} };
  const { runtime } = fakeRuntime({ installed: ["analytics-posthog"], factories: { "analytics-posthog": { contract: "product_analytics", id: "posthog", factory: fakeFactory({ calls: { inputs: [], disposed: 0 }, port }) } } });
  let revision = 0;
  let answer: (allowed: boolean) => void = () => {};
  const ports = await bootProviderPlugins({ runtime, config: configOf(CONFIGS), serviceName: "tovu", site: SITE,
    consent: () => new Promise<boolean>((resolve) => { answer = resolve; }), consentRevision: () => revision }, { warn: quiet });
  ports.tracker.capture({ name: "post_published", userId: "p-1" });
  revision += 1; // the operator revoked consent while the read was in flight
  answer(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(captured, []);
  ports.tracker.capture({ name: "post_published", userId: "p-1" });
  answer(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(captured, ["post_published:p-1"]);
  ports.tracker.capture({ name: "post_published", userId: "p-1" }, { properties: { email: "x" } });
  answer(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(captured, ["post_published:p-1"], "PII-shaped properties are refused by the guard");
});

test("AI trace: a configured sink receives recorded events through the fan-out", async () => {
  const recorded: unknown[] = [];
  const sink = { record: (event: unknown) => { recorded.push(event); } };
  const calls: Calls = { inputs: [], disposed: 0 };
  const { runtime } = fakeRuntime({ installed: ["ai-trace-langfuse"], factories: { "ai-trace-langfuse": { contract: "ai_trace", id: "langfuse", factory: fakeFactory({ calls, port: sink }) } } });
  const ports = await bootProviderPlugins({ runtime, config: configOf(CONFIGS), serviceName: "tovu", site: SITE, ...consentAlways }, { warn: quiet });
  assert.deepEqual(calls.inputs, [{ serviceName: "tovu", release: RELEASE, environment: SITE.environment, attribution: attributionFor({ contract: "ai_trace", site: SITE }), publicKey: "pk-lf", secretKey: "sk-lf", baseUrl: "https://langfuse.example.test" }]);
  const event = { kind: "run_finished", traceId: "t", at: 0, outcome: "succeeded", error: null, totals: { turns: 0, toolCalls: 0, toolErrors: 0, inputTokens: null, outputTokens: null, costUsd: null } } as const;
  ports.aiTraceSink!.record(event);
  assert.deepEqual(recorded, [event]);
});

test("disabling a provider plugin (its contribution detached) disposes its resources", async () => {
  const calls: Calls = { inputs: [], disposed: 0 };
  const { runtime } = fakeRuntime({ installed: ["observability-sentry"], factories: { "observability-sentry": { contract: "observability", id: "sentry", factory: fakeFactory({ calls, port: recordingObservability([]) }) } } });
  const ports = await bootProviderPlugins({ runtime, config: configOf(CONFIGS), serviceName: "tovu", site: SITE, ...consentAlways }, { warn: quiet });
  runtime.providerContributions.detach({ pluginId: "observability-sentry" });
  for (let i = 0; i < 20 && calls.disposed === 0; i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.disposed, 1);
  await ports.dispose({});
  assert.equal(calls.disposed, 1, "teardown is idempotent");
});

test("two product-analytics providers both receive each allowed event", async () => {
  const seen: string[] = [];
  const port = (tag: string): ProductAnalyticsPort => ({ capture: (event) => { seen.push(`${tag}:${event.name}`); }, identify: (identity) => { seen.push(`${tag}:id:${identity.userId}`); } });
  const { runtime } = fakeRuntime({ installed: ["a", "b"], factories: {
    a: { contract: "product_analytics", id: "a", factory: fakeFactory({ calls: { inputs: [], disposed: 0 }, port: port("a") }) },
    b: { contract: "product_analytics", id: "b", factory: () => ({ port: { capture: () => { throw new Error("down"); }, identify: () => { throw new Error("down"); } }, dispose: () => {} }) },
  } });
  const ports = await bootProviderPlugins({ runtime, config: configOf({ a: { settings: {}, secrets: { apiKey: "k" } }, b: { settings: {}, secrets: { apiKey: "k" } } }), serviceName: "tovu", site: SITE, ...consentAlways }, { warn: quiet });
  ports.tracker.capture({ name: "theme_changed", userId: "p-2" });
  // Identity fan-out is covered at its new owner, analytics/product-fanout.test.ts.
  assert.deepEqual(seen, ["a:provider_initialized", "a:provider_initialized", "a:theme_changed"]);
});

const HOSTILE = [undefined, null, [], {}, 0, Number.NaN, "", "  ", true, "port", () => {}];
for (const contract of PROVIDER_CONTRACTS) {
  test(`${contract.contract} validator refuses hostile values and accepts a full port`, () => {
    for (const value of HOSTILE) assert.equal(typeof contract.validate({ provider: value }), "string", `refused ${String(value)}`);
    const full = contract.contract === "form_collection" ? { plan() {} } : contract.contract === "payments" ? createLipayFake({ now: () => 1000 }).provider : contract.contract === "observability" ? createNoopObservabilityPort({}) : contract.contract === "product_analytics" ? { capture() {}, identify() {} } : { record() {} };
    assert.equal(contract.validate({ provider: full }), undefined);
  });
}

test("the observability validator refuses a port missing any single signal", () => {
  const observability = PROVIDER_CONTRACTS.find((contract) => contract.contract === "observability")!;
  for (const name of ["trackRequest", "trackDbQuery", "trackOutboundCall", "trackAgentRun", "trackOperation", "reportError"]) {
    const port = { ...createNoopObservabilityPort({}), [name]: undefined };
    assert.equal(observability.validate({ provider: port }), "not an ObservabilityPort", name);
  }
  // Contract v1 providers without metrics remain valid; the gate supplies the noop.
  assert.equal(observability.validate({ provider: { ...createNoopObservabilityPort({}), metric: undefined } }), undefined);
});

test("without a warn sink, a provider failure (even a non-Error rejection) goes to the console", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const { runtime } = fakeRuntime({ installed: ["observability-sentry"], factories: { "observability-sentry": { contract: "observability", id: "sentry", factory: () => Promise.reject("refused") } } });
  const ports = await bootProviderPlugins({ runtime, config: configOf(CONFIGS), serviceName: "tovu", site: SITE, ...consentAlways });
  assert.equal(isNoopObservabilityPort(ports.observability), false);
  assert.deepEqual(warn.mock.calls.map((call) => call.arguments[0]), ["[provider-plugins] provider plugin 'observability-sentry' did not initialize: string"]);
});

test("a provider whose dispose fails is reported by phase through the warn sink", async () => {
  const warnings: string[] = [];
  const { runtime } = fakeRuntime({ installed: ["observability-sentry"], factories: { "observability-sentry": { contract: "observability", id: "sentry", factory: () => ({ port: recordingObservability([]), dispose: () => { throw new Error("close failed"); } }) } } });
  const ports = await bootProviderPlugins({ runtime, config: configOf(CONFIGS), serviceName: "tovu", site: SITE, ...consentAlways }, { warn: (message) => warnings.push(message) });
  await ports.dispose({});
  for (let i = 0; i < 20 && warnings.length === 0; i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(warnings, ["provider plugin 'observability-sentry' dispose failed"]);
});

test("a retired lease is never called again: after disable every contract's composed port is inert (noop)", async () => {
  const seen: string[] = [];
  const calls: Calls = { inputs: [], disposed: 0 };
  const sinkEvents: unknown[] = [];
  const analytics: ProductAnalyticsPort = { capture: (event) => { seen.push(`capture:${event.name}`); }, identify: () => { seen.push("identify"); } };
  const { runtime } = fakeRuntime({ installed: ["observability-sentry", "analytics-posthog", "ai-trace-langfuse"], factories: {
    "observability-sentry": { contract: "observability", id: "sentry", factory: fakeFactory({ calls, port: recordingObservability(seen) }) },
    "analytics-posthog": { contract: "product_analytics", id: "posthog", factory: fakeFactory({ calls, port: analytics }) },
    "ai-trace-langfuse": { contract: "ai_trace", id: "langfuse", factory: fakeFactory({ calls, port: { record: (event: unknown) => { sinkEvents.push(event); } } }) },
  } });
  const ports = await bootProviderPlugins({ runtime, config: configOf(CONFIGS), serviceName: "tovu", site: SITE, ...consentAlways }, { warn: quiet });
  const event = { kind: "run_finished", traceId: "t", at: 0, outcome: "succeeded", error: null, totals: { turns: 0, toolCalls: 0, toolErrors: 0, inputTokens: null, outputTokens: null, costUsd: null } } as const;
  ports.observability.trackOperation({ name: "before" }).end({ outcome: "ok", failed: false });
  ports.tracker.capture({ name: "before", userId: "p-1" });
  ports.aiTraceSink!.record(event);
  assert.deepEqual(seen, ["capture:provider_initialized", "capture:provider_initialized", "capture:provider_initialized", "op:before", "capture:before"]);
  assert.equal(sinkEvents.length, 1);
  for (const pluginId of ["observability-sentry", "analytics-posthog", "ai-trace-langfuse"]) runtime.providerContributions.detach({ pluginId });
  // Synchronously after detach — before the host's queued disposal — the lease is already not current.
  ports.observability.trackOperation({ name: "after" }).end({ outcome: "ok", failed: false });
  ports.observability.reportError({ error: new Error("x"), context: { operation: "after" } } as never);
  ports.tracker.capture({ name: "after", userId: "p-1" });
  ports.aiTraceSink!.record(event);
  await ports.aiTraceSink!.flush?.();
  assert.deepEqual(seen, ["capture:provider_initialized", "capture:provider_initialized", "capture:provider_initialized", "op:before", "capture:before"]);
  assert.equal(sinkEvents.length, 1);
  await ports.dispose({});
});

test("site attribution: each contract's factory receives the site in that contract's terms", () => {
  assert.deepEqual(attributionFor({ contract: "observability", site: SITE }), { attributes: {
    "tovu.site.id": "site-123", "tovu.site.slug": "blog", "deployment.environment": "local", "tovu.project.id": "project-abc", "service.version": RELEASE } });
  const attributes = { site_id: "site-123", site_slug: "blog", environment: "local", project_id: "project-abc", release: RELEASE };
  assert.deepEqual(attributionFor({ contract: "product_analytics", site: SITE }), { attributes, groups: { site: "site-123" } });
  assert.deepEqual(attributionFor({ contract: "ai_trace", site: SITE }), { attributes, tags: ["site:blog"] });
});

test("legacyProviderCredentialCheck: matches only the retired `plugin:<id>` label, from the non-decrypting listing", async () => {
  const check = legacyProviderCredentialCheck({ listLabels: async () => [{ label: "plugin:observability-opentelemetry" }, { label: "Stripe" }] });
  assert.equal(await check({ pluginId: "observability-opentelemetry" }), true);
  assert.equal(await check({ pluginId: "analytics-posthog" }), false);
  assert.equal(await check({ pluginId: "observability" }), false, "a prefix is not a match");
});

test("analytics-only AI capability records generations, reuses consent revocation and goes inert on disable", async () => {
  const events: unknown[] = [];
  const port: ProductAnalyticsPort = { capture() {}, identify() {}, includeAiContent: true, captureAiGeneration: (event) => { events.push(event); } };
  const { runtime } = fakeRuntime({ installed: ["analytics-posthog"], factories: { "analytics-posthog": { contract: "product_analytics", id: "posthog", factory: fakeFactory({ calls: { inputs: [], disposed: 0 }, port }) } } });
  let revision = 0;
  let approve!: (allowed: boolean) => void;
  const ports = await bootProviderPlugins({ runtime, config: configOf(CONFIGS), serviceName: "tovu", site: SITE,
    consent: () => new Promise<boolean>((resolve) => { approve = resolve; }), consentRevision: () => revision }, { warn: quiet });
  assert.equal(ports.aiTraceSink?.capture, "full");
  const run = (runId: string) => {
    const recorder = createAiTraceRecorder({ sink: ports.aiTraceSink!, runId, agentId: "fixture" }, { provider: "fixture", model: "fixture-model" });
    recorder.start({ input: "Hello" });
    recorder.observe({ type: "usage", usage: { input_tokens: 3, output_tokens: 1 } });
    recorder.finish({ outcome: "succeeded" });
  };
  run("stale"); revision++; approve(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events, []);
  run("allowed"); approve(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(events.length, 1);
  assert.equal((events[0] as { userId: string }).userId, "site:site-123");
  run("detached");
  runtime.providerContributions.detach({ pluginId: "analytics-posthog" });
  approve(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(events.length, 1, "an approval resolving after disable cannot reach the vendor");
  await ports.dispose({});
  run("disposed");
  assert.equal(events.length, 1);
});

test("analytics providers have independent content policies and one failure cannot block another generation destination", async () => {
  const received: unknown[] = [];
  const makePort = (includeAiContent: boolean): ProductAnalyticsPort => ({ capture() {}, identify() {}, includeAiContent, captureAiGeneration: (event) => { received.push(event); } });
  const { runtime } = fakeRuntime({ installed: ["full", "broken", "metadata"], factories: {
    full: { contract: "product_analytics", id: "full", factory: () => ({ port: makePort(true), dispose() {} }) },
    broken: { contract: "product_analytics", id: "broken", factory: () => ({ port: { ...makePort(false), captureAiGeneration() { throw new Error("offline"); } }, dispose() {} }) },
    metadata: { contract: "product_analytics", id: "metadata", factory: () => ({ port: makePort(false), dispose() {} }) },
  } });
  const config = configOf(Object.fromEntries(["full", "broken", "metadata"].map((id) => [id, { settings: {}, secrets: { apiKey: "fixture" } }])));
  const ports = await bootProviderPlugins({ runtime, config, serviceName: "tovu", site: SITE, ...consentAlways }, { warn: quiet });
  const recorder = createAiTraceRecorder({ sink: ports.aiTraceSink!, runId: "r", agentId: "fixture" });
  recorder.start({ input: "Hello" });
  recorder.observe({ type: "text_delta", delta: "Welcome" });
  recorder.finish({ outcome: "succeeded" });
  assert.deepEqual(received.map((event) => {
    const generation = event as { userId: string; input?: string; output?: string };
    return { userId: generation.userId, input: generation.input, output: generation.output };
  }), [
    { userId: "site:site-123", input: "Hello", output: "Welcome" },
    { userId: "site:site-123", input: undefined, output: undefined },
  ]);
  await ports.dispose({});
});

test("optional AI capability validation rejects malformed hooks and content policies", () => {
  const contract = PROVIDER_CONTRACTS.find((entry) => entry.contract === "product_analytics")!;
  for (const extra of [{ captureAiGeneration: "wrong" }, { includeAiContent: "true" }]) {
    assert.equal(contract.validate({ provider: { capture() {}, identify() {}, ...extra } }), "not a ProductAnalyticsPort");
  }
});


test("an unconfigured slot becomes live without replacing captured ports; rotation, detach, failure and retry use the same lifecycle", async () => {
  const seen: string[] = []; let saved: ProviderPluginConfig | null = null; let disposed = 0;
  const factory: PluginProviderFactory = input => {
    if (input.apiKey === "refuse") throw new TypeError(["fake", "sensitive"].join("_"));
    const name = String(input.apiKey);
    return { port: { capture() { seen.push(name); }, identify() {} }, dispose() { disposed++; } };
  };
  const { runtime } = fakeRuntime({ installed: ["analytics-posthog"], factories: { "analytics-posthog": { contract: "product_analytics", id: "posthog", factory } } });
  const warnings: string[] = [];
  const ports = await bootProviderPlugins({ runtime, config: { ...configOf({}), read: async () => saved }, serviceName: "test", site: SITE, ...consentAlways }, { warn: message => warnings.push(message) });
  const captured = ports.tracker;
  const event = { name: "probe", userId: "owner" };
  captured.capture(event); assert.deepEqual(seen, []);
  saved = { settings: { host: "https://collector.example.test" }, secrets: { apiKey: ["fake", "first"].join("_") } };
  assert.equal(await ports.reapply({ pluginId: "analytics-posthog" }), "now");
  captured.capture(event); assert.deepEqual(seen, [saved.secrets.apiKey, saved.secrets.apiKey]);
  assert.equal(await ports.reapply({ pluginId: "analytics-posthog" }), "now");
  assert.equal(disposed, 0, "unchanged settings do not reinitialize");
  saved = { ...saved, secrets: { apiKey: ["fake", "second"].join("_") } };
  await ports.reapply({ pluginId: "analytics-posthog" });
  captured.capture(event); assert.equal(seen[2], saved.secrets.apiKey); assert.equal(seen[3], saved.secrets.apiKey); assert.equal(disposed, 1);
  saved = null; await ports.reapply({ pluginId: "analytics-posthog" });
  captured.capture(event); assert.equal(seen.length, 4); assert.equal(disposed, 2);
  saved = { settings: { host: "https://collector.example.test" }, secrets: { apiKey: "refuse" } };
  assert.equal((await ports.reapply({ pluginId: "analytics-posthog" }) as { appliesAt: string }).appliesAt, "failed");
  assert.equal(ports.appliesAt({ pluginId: "analytics-posthog" }), "failed");
  captured.capture(event); assert.equal(seen.length, 4);
  assert.deepEqual(warnings, ["provider plugin 'analytics-posthog' did not initialize: TypeError"]);
  saved = { ...saved, secrets: { apiKey: ["fake", "recovered"].join("_") } };
  assert.equal(await ports.reapply({ pluginId: "analytics-posthog" }), "now");
  captured.capture(event); assert.equal(seen[4], saved.secrets.apiKey); assert.equal(seen[5], saved.secrets.apiKey);
  await ports.dispose({}); assert.equal(disposed, 3);
});

test("AI generation recording follows live attachment and content-policy rotation, including pending consent", async () => {
  const events: { input?: string }[] = [];
  const fullKey = ["fake", "full"].join("_");
  let saved: ProviderPluginConfig | null = null;
  const { runtime } = fakeRuntime({ installed: ["analytics-posthog"], factories: {
    "analytics-posthog": { contract: "product_analytics", id: "posthog", factory: (input) => ({
      port: { capture() {}, identify() {}, includeAiContent: input.apiKey === fullKey,
        captureAiGeneration: (event: { input?: string }) => { events.push(event); } }, dispose() {},
    }) },
  } });
  const approvals: Array<(allowed: boolean) => void> = [];
  const approve = (allowed: boolean) => { for (const resolve of approvals.splice(0)) resolve(allowed); };
  const ports = await bootProviderPlugins({ runtime, config: { ...configOf({}), read: async () => saved }, serviceName: "test", site: SITE,
    consent: () => new Promise<boolean>((resolve) => { approvals.push(resolve); }), consentRevision: () => 0 }, { warn: quiet });
  const sink = ports.aiTraceSink!;
  const run = (runId: string) => {
    const recorder = createAiTraceRecorder({ sink, runId, agentId: "fixture" });
    recorder.start({ input: "Hello" });
    recorder.observe({ type: "usage", usage: { input_tokens: 3, output_tokens: 1 } });
    recorder.finish({ outcome: "succeeded" });
  };
  assert.equal(sink.capture, "metadata");
  saved = { settings: { host: "https://collector.example.test" }, secrets: { apiKey: fullKey } };
  await ports.reapply({ pluginId: "analytics-posthog" });
  assert.equal(sink.capture, "full");
  run("full"); approve(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(events[0]?.input, "Hello");
  run("pending");
  saved = { ...saved, secrets: { apiKey: ["fake", "metadata"].join("_") } };
  await ports.reapply({ pluginId: "analytics-posthog" });
  assert.equal(sink.capture, "metadata");
  approve(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(events.length, 2);
  assert.equal("input" in events[1]!, false, "the current provider policy strips content approved after rotation");
  saved = null;
  await ports.reapply({ pluginId: "analytics-posthog" });
  run("detached"); approve(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(events.length, 2);
  await ports.dispose({});
});

test('visitor events follow visitor proof and revocation even when owner admin telemetry is off', async () => {
  const { captureVisitorEvent } = await import('@jini-ai/analytics/site/visitor-analytics');
  const events: import('@jini-ai/core/contracts/observability').ProductEvent[] = [];
  const { runtime } = fakeRuntime({ installed: ['analytics-posthog'], factories: {
    'analytics-posthog': { contract: 'product_analytics', id: 'posthog', factory: fakeFactory({ calls: { inputs: [], disposed: 0 },
      port: { capture: (event: import('@jini-ai/core/contracts/observability').ProductEvent) => { events.push(event); }, identify() {} } }) },
  } });
  const providers = await bootProviderPlugins({ runtime, config: configOf(CONFIGS), serviceName: 'tovu', site: SITE,
    consent: () => false, consentRevision: () => 0 }, { warn: quiet });
  let granted = false, current = true;
  const deps = { tracker: providers.tracker, visitorTracker: providers.visitorTracker, idGen: { newId: () => 'request' },
    visitorAnalyticsProof: async () => granted ? { receiptId: 'fixture-receipt', policyVersion: '1' } : undefined,
    visitorAnalyticsDeliveryAllowed: async () => current };
  const capture = () => captureVisitorEvent({ deps, request: {} as import('express').Request, name: 'site_pageview' });
  try {
    await providers.tracker.capture({ name: 'admin_opened', userId: 'owner' });
    await capture(); assert.deepEqual(events, []);
    granted = true; await capture();
    current = false; await capture();
    assert.deepEqual(events, [{ name: 'site_pageview', userId: 'visitor:request' }]);
    await providers.visitorTracker!.capture({ name: 'site_search_performed', userId: 'visitor:request' }, { properties: { email: 'private' } });
    assert.equal(events.length, 1, 'visitor analytics retains the shared PII guard');
  } finally { await providers.dispose({}); }
});

test('enabled reflects configured current observability leases rather than inert wrappers', async () => {
  let saved: ProviderPluginConfig | null = null;
  const { runtime } = fakeRuntime({ installed: ['observability-sentry'], factories: {
    'observability-sentry': { contract: 'observability', id: 'sentry', factory: fakeFactory({ calls: { inputs: [], disposed: 0 }, port: recordingObservability([]) }) },
  } });
  const providers = await bootProviderPlugins({ runtime, config: { ...configOf({}), read: async () => saved }, serviceName: 'tovu', site: SITE, ...consentAlways }, { warn: quiet });
  try {
    assert.equal(providers.observabilityEnabled!(), false);
    saved = CONFIGS['observability-sentry']!;
    await providers.reapply({ pluginId: 'observability-sentry' });
    assert.equal(providers.observabilityEnabled!(), true);
    runtime.providerContributions.detach({ pluginId: 'observability-sentry' });
    assert.equal(providers.observabilityEnabled!(), false);
  } finally { await providers.dispose({}); }
});

test('a later contract failure records failure for all rolled-back slots and never publishes stale success', async () => {
  const contributions = createPluginContributionRegistry({});
  const events: import('@jini-ai/core/contracts/observability').ProductEvent[] = [];
  const settings = [{ name: 'apiKey', label: 'Key', required: true }];
  const analytics = { contract: 'product_analytics', id: 'analytics', contractVersion: 1 as const, settings };
  const first = { contract: 'observability', id: 'first', contractVersion: 1 as const, settings };
  const second = { contract: 'ai_trace', id: 'second', contractVersion: 1 as const, settings };
  let disposed = 0;
  const runtime = {
    providerContributions: contributions,
    listProviderPlugins: async () => [{ pluginId: 'healthy', providers: [analytics] }, { pluginId: 'mixed', providers: [first, second] }],
    loadProviderPlugins: async ({ pluginIds }: { pluginIds: readonly string[] }) => {
      for (const pluginId of pluginIds) contributions.replace({ contributions: { pluginId, sdk: {} as never, routes: [], tools: [], widgets: [], providers: pluginId === 'healthy'
        ? [{ ...analytics, factory: () => ({ port: { capture: (event: import('@jini-ai/core/contracts/observability').ProductEvent) => { events.push(event); }, identify() {} }, dispose() {} }) }]
        : [{ ...first, factory: () => ({ port: recordingObservability([]), dispose() { disposed++; } }) },
          { ...second, factory: () => { throw new Error('refused'); } }] } });
      return pluginIds;
    },
  };
  const providers = await bootProviderPlugins({ runtime, config: configOf({ healthy: { settings: { apiKey: 'fixture' }, secrets: {} }, mixed: { settings: { apiKey: 'fixture' }, secrets: {} } }),
    serviceName: 'tovu', site: SITE, ...consentAlways }, { warn: quiet });
  try {
    assert.deepEqual(events.filter(event => event.properties?.providerId !== 'analytics'), [
      { name: 'provider_initialized', userId: 'site:site-123', properties: { contract: 'observability', providerId: 'first', outcome: 'failure', reasonClass: 'initialization_failed' } },
      { name: 'provider_initialized', userId: 'site:site-123', properties: { contract: 'ai_trace', providerId: 'second', outcome: 'failure', reasonClass: 'initialization_failed' } },
    ]);
    assert.equal(disposed, 1);
    assert.equal(providers.observabilityEnabled!(), false);
  } finally { await providers.dispose({}); }
});


test("provider loading reuses current registrations, reloads retired ones and recovers from refused admission", async () => {
  const calls: Calls = { inputs: [], disposed: 0 };
  const { runtime, requested } = fakeRuntime({ installed: ["observability-sentry"], factories: {
    "observability-sentry": { contract: "observability", id: "sentry", factory: fakeFactory({ calls, port: recordingObservability([]) }) },
  } });
  const load = runtime.loadProviderPlugins;
  let admitted = true;
  runtime.loadProviderPlugins = input => admitted ? load(input) : Promise.resolve([]);
  const warnings: string[] = [];
  const ports = await bootProviderPlugins({ runtime, config: configOf(CONFIGS), serviceName: "test", site: SITE, ...consentAlways }, { warn: message => warnings.push(message) });
  try {
    assert.deepEqual(requested, [["observability-sentry"]]);
    assert.equal(await ports.reapply({ pluginId: "observability-sentry" }), "now");
    assert.deepEqual(requested, [["observability-sentry"]], "a current registration is reused");
    assert.equal(calls.inputs.length, 1);
    runtime.providerContributions.detach({ pluginId: "observability-sentry" });
    admitted = false;
    assert.equal((await ports.reapply({ pluginId: "observability-sentry" }) as { appliesAt: string }).appliesAt, "failed");
    assert.equal(ports.observabilityEnabled!(), false);
    assert.equal(calls.disposed, 1);
    assert.deepEqual(warnings, ["provider plugin 'observability-sentry' did not initialize: Error"]);
    admitted = true;
    assert.equal(await ports.reapply({ pluginId: "observability-sentry" }), "now");
    assert.deepEqual(requested, [["observability-sentry"], ["observability-sentry"]]);
    assert.equal(calls.inputs.length, 2);
    assert.equal(ports.observabilityEnabled!(), true);
    assert.equal(await ports.reapply({ pluginId: "unknown" }), "restart");
  } finally { await ports.dispose({}); }
  assert.equal(calls.disposed, 2);
  assert.equal(await ports.reapply({ pluginId: "observability-sentry" }), "restart");
});


test('runtime returns explicit plugin-safe guidance while keeping SDK errors and retired ports private', async () => {
  const cause = new Error('https://credential@private.example/sdk');
  // A plugin artifact bundles its own copy of the error class, so the host must match it by shape.
  const bundledCopy = Object.assign(new Error('The exporter could not start.', { cause }), {
    name: 'PluginProviderStartupError', reason: 'The exporter could not start.', action: 'Correct the endpoint and save again.' });
  const { runtime } = fakeRuntime({ installed: ['observability-sentry'], factories: {
    'observability-sentry': { contract: 'observability', id: 'sentry', factory: () => { throw bundledCopy; } },
  } });
  const ports = await bootProviderPlugins({ runtime, config: configOf(CONFIGS), serviceName: 'test', site: SITE, ...consentAlways }, { warn: () => {} });
  try {
    const result = await ports.reapply({ pluginId: 'observability-sentry' });
    assert.deepEqual(result, { appliesAt: 'failed', reason: 'The exporter could not start.', action: 'Correct the endpoint and save again.' });
    assert.doesNotMatch(JSON.stringify(result), /credential|private/);
    assert.equal(ports.observabilityEnabled!(), false);
  } finally { await ports.dispose({}); }
});

test('env unset: site tracker/visitor/error/browser/AI behavior matches the existing port snapshot and product loader is untouched', async () => {
  const siteEvents: ProductEvent[] = [], operations: string[] = [];
  let productLoads = 0;
  const browser = { source: 'function(){return function(){};}', origins: [], supportsStatic: false };
  const { runtime } = fakeRuntime({ installed: ['site-events', 'site-errors'], factories: {
    'site-events': { contract: 'product_analytics', id: 'events', factory: () => ({ port: {
      capture: (event: ProductEvent) => { siteEvents.push(event); }, identify() {}, browserAnalytics: () => browser,
    }, dispose() {} }) },
    'site-errors': { contract: 'observability', id: 'errors', factory: () => ({ port: recordingObservability(operations), dispose() {} }) },
  } });
  const configs = configOf({ 'site-events': { settings: {}, secrets: { apiKey: 'FAKE_SITE_EVENTS_KEY' } }, 'site-errors': { settings: {}, secrets: { apiKey: 'FAKE_SITE_ERRORS_KEY' } } });
  const ports = await bootProviderPlugins({ runtime, config: configs, serviceName: 'tovu', site: SITE, ...consentAlways }, {
    env: {}, warn: quiet, productTelemetry: { loadProviders: async () => { productLoads++; throw new Error('unexpected product load'); } },
  });
  try {
    siteEvents.length = 0;
    await ports.tracker.capture({ name: 'unknown_site_event', userId: 'owner' }, { properties: { route: '/admin/pages/site-slug' } });
    await ports.visitorTracker!.capture({ name: 'form_submitted', userId: 'visitor' });
    ports.tracker.error({ error: new Error('fake error') }, { context: { operation: 'fake.error' } });
    const work = await ports.tracker.trace({ name: 'fake.work', run: async () => 42 });
    assert.deepEqual({ siteEvents, operations, work, aiTraceSink: ports.aiTraceSink && { capture: ports.aiTraceSink.capture }, enabled: ports.observabilityEnabled!(), productLoads }, {
      siteEvents: [
        { name: 'unknown_site_event', userId: 'owner', properties: { route: '/admin/pages/site-slug' } },
        { name: 'form_submitted', userId: 'visitor' },
      ], operations: ['error:fake.error', 'op:fake.work'], work: 42, aiTraceSink: { capture: 'metadata' }, enabled: true, productLoads: 0,
    });
    assert.deepEqual(ports.browserAnalytics!({ surface: 'admin' }), [{ ...browser, configuration: {
      url: '/_jini/browser-analytics?surface=admin', revision: createHash('sha256').update(JSON.stringify([browser])).digest('hex'),
    } }]);
  } finally { await ports.dispose({}); }
});

test('env configured: product catalog projection is independent from site consent; browser/AI/visitor stay site-only and both resources dispose', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'tovu-compose-product-'));
  const configPath = path.join(root, 'fake-config.json');
  await writeFile(configPath, JSON.stringify({ observability: { plugin: 'fake-errors', input: { key: 'FAKE_ERROR_KEY' } }, productAnalytics: { plugin: 'fake-usage', input: { apiKey: 'FAKE_PRODUCT_KEY' } } }));
  const install = '00000000-0000-4000-8000-000000000001';
  let siteAllowed = true, productConsent: ProductConsent = { crashes: false, usage: false, installationId: null };
  const siteEvents: ProductEvent[] = [], productEvents: ProductEvent[] = [], generations: unknown[] = [], productInputs: ProductProviderInput[] = [];
  const siteErrors: string[] = [], productErrors: unknown[] = [];
  let siteDisposed = 0, productDisposed = 0;
  const { runtime } = fakeRuntime({ installed: ['site-events', 'site-errors'], factories: {
    'site-events': { contract: 'product_analytics', id: 'events', factory: () => ({ port: {
      capture: (event: ProductEvent) => { siteEvents.push(event); }, identify() {}, includeAiContent: true,
      captureAiGeneration: (event: unknown) => { generations.push(event); },
    }, dispose() { siteDisposed++; } }) },
    'site-errors': { contract: 'observability', id: 'errors', factory: () => ({ port: recordingObservability(siteErrors), dispose() { siteDisposed++; } }) },
  } });
  const configs = configOf({ 'site-events': { settings: {}, secrets: { apiKey: 'FAKE_SITE_KEY' } }, 'site-errors': { settings: {}, secrets: { apiKey: 'FAKE_SITE_ERROR_KEY' } } });
  const raw: ProductTelemetry = { observability: { ...createNoopObservabilityPort({}), reportError: report => { productErrors.push(report); } },
    productAnalytics: { capture: event => { productEvents.push(event); }, identify() { assert.fail('no product identify'); },
      captureAiGeneration() { assert.fail('no product AI content'); }, browserAnalytics() { assert.fail('no product browser contribution'); } },
    async dispose() { productDisposed++; } };
  const ports = await bootProviderPlugins({ runtime, config: configs, serviceName: 'tovu', site: SITE, processRole: 'daemon',
    consent: () => siteAllowed, consentRevision: () => 0 }, {
    env: { TOVU_PRODUCT_TELEMETRY_CONFIG: configPath, TOVU_PRODUCT_TELEMETRY_PREFS: path.join(root, 'unused-prefs.json'), TOVU_PRODUCT_RELEASE: 'tovu-desktop@0.0.0-test' },
    warn: quiet, productTelemetry: { readConsent: () => productConsent, loadProviders: async input => { productInputs.push(input); return raw; } },
  });
  try {
    siteEvents.length = 0;
    const event: ProductEvent = { name: 'site_created', userId: 'principal', properties: { templateKind: 'default', targetSiteId: 'private-site', source: 'admin' } };
    await ports.tracker.capture({ name: event.name, userId: event.userId }, { properties: event.properties });
    ports.tracker.error({ error: new Error('site error') }, { context: { operation: 'site.error' } });
    assert.deepEqual(siteEvents, [event]); assert.deepEqual(productEvents, []);
    assert.deepEqual(siteErrors, ['error:site.error']); assert.deepEqual(productErrors, []);
    siteAllowed = false; productConsent = { crashes: true, usage: true, installationId: install };
    await ports.tracker.capture({ name: event.name, userId: event.userId }, { properties: event.properties });
    ports.tracker.error({ error: new Error('product error') }, { context: { operation: 'product.error' } });
    assert.deepEqual(siteEvents, [event]);
    assert.deepEqual(productEvents, [{ name: 'site_created', userId: install, properties: { templateKind: 'default', source: 'admin' } }]);
    assert.equal(productErrors.length, 1);
    assert.deepEqual(siteErrors, ['error:site.error', 'error:product.error'], 'site observability remains independent of site analytics consent');
    assert.equal(productInputs[0]!.attribution.attributes.process, 'daemon');
    siteAllowed = true;
    const eventsToProject: ProductEvent[] = [event,
      { name: 'not_cataloged', userId: 'principal', properties: { arbitrary: 'private text' } },
      { name: 'form_submitted', userId: 'visitor', properties: { formId: 'private-form' } },
      { name: 'site_created', userId: 'principal', properties: { templateKind: 'private free text' } },
    ];
    siteEvents.length = 0; productEvents.length = 0;
    for (const item of eventsToProject) await ports.tracker.capture({ name: item.name, userId: item.userId }, { properties: item.properties });
    assert.deepEqual(siteEvents, eventsToProject, 'site gets every original event, identity and property');
    assert.deepEqual(productEvents, [
      { name: 'site_created', userId: install, properties: { templateKind: 'default', source: 'admin' } },
      // The second explicit site_created keeps its event but drops the unknown enum property.
      { name: 'site_created', userId: install, properties: {} },
    ]);
    await ports.tracker.capture({ name: 'admin_pageview', userId: 'principal' }, { properties: { route: '/admin/pages/about-us' } });
    assert.deepEqual(productEvents[2], { name: 'admin_screen_viewed', userId: install, properties: { screen: '/admin/pages' } });
    assert.deepEqual(siteEvents.at(-1), { name: 'admin_pageview', userId: 'principal', properties: { route: '/admin/pages/about-us' } });
    assert.deepEqual(ports.browserAnalytics!({ surface: 'admin' }), []);
    const recorder = createAiTraceRecorder({ sink: ports.aiTraceSink!, runId: 'private-run', agentId: 'fixture' }, { provider: 'fixture', model: 'fixture-model' });
    recorder.start({ input: 'private prompt' });
    recorder.observe({ type: 'usage', usage: { input_tokens: 3, output_tokens: 1 } });
    recorder.finish({ outcome: 'succeeded' });
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(generations.length > 0);
    assert.equal(productEvents.length, 3);
    await ports.visitorTracker!.capture({ name: 'assistant_message_sent', userId: 'visitor' }, { properties: { chatSurface: 'public', inputKind: 'text' } });
    assert.equal(productEvents.length, 3, 'visitor consent cannot authorize install product events');
    const productErrorCount = productErrors.length;
    await ports.sendTelemetryTest!({ error: new Error('Tovu test error — safe to ignore') });
    assert.equal(siteErrors.at(-1), 'error:telemetry.test');
    assert.equal(productErrors.length, productErrorCount, "a site's telemetry test never reaches the product branch");
    await ports.dispose({}); await ports.dispose({});
    assert.deepEqual({ siteDisposed, productDisposed }, { siteDisposed: 2, productDisposed: 1 });
  } finally { await ports.dispose({}); await rm(root, { recursive: true, force: true }); }
});

test("diagnostic receipts exclude noop metrics from Sentry and PostHog while retaining OTel metrics", async () => {
  const seen: string[] = [];
  const { runtime } = fakeRuntime({ installed: ["observability-opentelemetry", "observability-sentry", "analytics-posthog"], factories: {
    "observability-opentelemetry": { contract: "observability", id: "otel", factory: () => ({ port: recordingObservability(seen), dispose() {} }) },
    "observability-sentry": { contract: "observability", id: "sentry", factory: () => ({ port: {
      ...recordingObservability(seen), supportsMetric: false, metric() {},
    }, dispose() {} }) },
    "analytics-posthog": { contract: "product_analytics", id: "posthog", factory: () => ({ port: { capture() {}, identify() {}, metric() {} }, dispose() {} }) },
  } });
  const providers = await bootProviderPlugins({ runtime, config: configOf(CONFIGS), serviceName: "tovu", site: SITE, ...consentAlways }, { warn: quiet, info: quiet });
  try {
    assert.equal(providers.observability.supportsMetric, true);
    const receipt = await providers.sendTelemetryTest({ error: new Error("diagnostic") });
    assert.deepEqual(receipt.providers, [
      { providerId: "observability-opentelemetry/otel", signals: ["span", "metric", "error"] },
      { providerId: "observability-sentry/sentry", signals: ["span", "error"] },
      { providerId: "analytics-posthog/posthog", signals: ["analytics"] },
    ]);
  } finally { await providers.dispose({}); }
  assert.equal(providers.observability.supportsMetric, false);
});

test('1: saved provider environment wins over the host default; blank uses host and release stays host-owned', async () => {
  const release = 'tovu@1.2.3+abcdef0';
  const seen: string[] = [];
  const events: ProductEvent[] = [];
  const observability: Calls = { inputs: [], disposed: 0 }, analytics: Calls = { inputs: [], disposed: 0 };
  const { runtime } = fakeRuntime({ installed: ['observability-sentry', 'analytics-posthog'], factories: {
    'observability-sentry': { contract: 'observability', id: 'errors', factory: fakeFactory({ calls: observability, port: recordingObservability(seen) }) },
    'analytics-posthog': { contract: 'product_analytics', id: 'events', factory: fakeFactory({ calls: analytics, port: {
      capture(event: ProductEvent) { events.push(event); }, identify() {},
    } }) },
  } });
  // Declare conflicting metadata as settings so this checks precedence, not filtering.
  const hostRuntime = { ...runtime, async listProviderPlugins() {
    return (await runtime.listProviderPlugins()).map(plugin => ({ ...plugin, providers: plugin.providers.map(provider => ({ ...provider,
      settings: [...provider.settings, { name: 'release', label: 'Release' },
        ...(provider.settings.some(field => field.name === 'environment') ? [] : [{ name: 'environment', label: 'Environment' }])],
    })) }));
  } };
  const configs = {
    'observability-sentry': { settings: { release: 'saved@0.0.0', environment: 'saved-environment' }, secrets: { dsn: 'https://public@sentry.example.test/1' } },
    'analytics-posthog': { settings: { host: 'https://posthog.example.test', release: 'saved@0.0.0', environment: 'saved-environment' }, secrets: { apiKey: 'phc_key' } },
  };
  const ports = await bootProviderPlugins({ runtime: hostRuntime, config: configOf(configs), serviceName: 'tovu', release, site: SITE, ...consentAlways }, { warn: quiet, info: quiet });
  try {
    assert.deepEqual(observability.inputs, [{
      dsn: 'https://public@sentry.example.test/1', serviceName: 'tovu', release, environment: 'saved-environment',
      attribution: { attributes: { 'tovu.site.id': 'site-123', 'tovu.site.slug': 'blog', 'deployment.environment': 'local',
        'tovu.project.id': 'project-abc', 'service.version': release } },
    }]);
    assert.deepEqual(analytics.inputs, [{
      host: 'https://posthog.example.test', apiKey: 'phc_key', serviceName: 'tovu', release, environment: 'saved-environment',
      attribution: { attributes: { site_id: 'site-123', site_slug: 'blog', environment: 'local', project_id: 'project-abc', release }, groups: { site: 'site-123' } },
    }]);
    events.length = 0;
    await ports.tracker.capture({ name: 'site_created', userId: 'operator-123' }, { properties: { source: 'admin' } });
    ports.tracker.metric({ name: 'process.count', value: 2 }, { kind: 'gauge' });
    ports.tracker.error({ error: new Error('safe diagnostic') }, { context: { operation: 'fixture.failure' } });
    const result = await ports.tracker.trace({ name: 'fixture.work', run: span => {
      span.setOutcome({ outcome: 'completed', failed: false });
      return 'application result';
    } });
    assert.equal(result, 'application result');
    assert.deepEqual(events, [{ name: 'site_created', userId: 'operator-123', properties: { source: 'admin' } }]);
    assert.deepEqual(seen, ['metric:process.count', 'error:fixture.failure', 'op:fixture.work']);
    configs['observability-sentry'].settings.environment = '';
    configs['analytics-posthog'].settings.environment = '';
    assert.equal(await ports.reapply({ pluginId: 'observability-sentry' }), 'now');
    assert.equal(await ports.reapply({ pluginId: 'analytics-posthog' }), 'now');
    for (const calls of [observability, analytics]) {
      assert.equal(calls.inputs.length, 2);
      assert.equal(calls.inputs[1]!.environment, 'local');
      assert.equal(calls.inputs[1]!.release, release);
    }
  } finally { await ports.dispose({}); }
  assert.deepEqual([observability.disposed, analytics.disposed], [2, 2]);
});

test('active trace IDs follow only the current observability lease and remain optional for legacy providers', async () => {
  const trace = { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16) };
  let reads = 0;
  const calls: Calls = { inputs: [], disposed: 0 };
  const { runtime } = fakeRuntime({ installed: ['observability-opentelemetry'], factories: {
    'observability-opentelemetry': { contract: 'observability', id: 'otel', factory: fakeFactory({ calls, port: {
      ...recordingObservability([]), activeTraceIds() { reads++; return trace; },
    } }) },
  } });
  const ports = await bootProviderPlugins({ runtime, config: configOf(CONFIGS), serviceName: 'tovu', site: SITE, ...consentAlways }, { warn: quiet, info: quiet });
  try {
    assert.deepEqual(ports.observability.activeTraceIds?.(), trace);
    assert.deepEqual(ports.tracker.activeTraceIds?.(), trace);
    assert.equal(reads, 2);
    runtime.providerContributions.detach({ pluginId: 'observability-opentelemetry' });
    assert.equal(ports.observability.activeTraceIds?.(), undefined);
    assert.equal(ports.tracker.activeTraceIds?.(), undefined);
    assert.equal(reads, 2, 'retired providers cannot expose stale scope IDs');
  } finally { await ports.dispose({}); }
  assert.equal(ports.tracker.activeTraceIds?.(), undefined);
  assert.equal(reads, 2);

  const legacyPort = { ...recordingObservability([]) };
  delete legacyPort.activeTraceIds;
  const legacy = fakeRuntime({ installed: ['observability-sentry'], factories: {
    'observability-sentry': { contract: 'observability', id: 'legacy', factory: fakeFactory({ calls: { inputs: [], disposed: 0 }, port: legacyPort }) },
  } });
  const legacyPorts = await bootProviderPlugins({ runtime: legacy.runtime, config: configOf(CONFIGS), serviceName: 'tovu', site: SITE, ...consentAlways }, { warn: quiet, info: quiet });
  try { assert.equal(legacyPorts.tracker.activeTraceIds?.(), undefined); }
  finally { await legacyPorts.dispose({}); }
});

test('site factories receive the export decision as an option, never a saved setting or an analytics gate', async () => {
  for (const force of [undefined, '1']) {
    const options: Record<string, unknown>[] = [];
    const seen: string[] = [];
    const { runtime } = fakeRuntime({ installed: ['observability-sentry', 'analytics-posthog'], factories: {
      'observability-sentry': { contract: 'observability', id: 'sentry', factory: (_input, optional = {}) => {
        options.push({ ...optional }); return { port: recordingObservability(seen), dispose() {} };
      } },
      'analytics-posthog': { contract: 'product_analytics', id: 'posthog', factory: (_input, optional = {}) => {
        assert.equal(Object.hasOwn(optional, 'exportEnabled'), false, 'analytics keeps its existing policy');
        return { port: { capture() {}, identify() {} }, dispose() {} };
      } },
    } });
    const providers = await bootProviderPlugins({ runtime, config: configOf(CONFIGS), serviceName: 'tovu',
      site: { ...SITE, environment: 'production' }, ...consentAlways }, {
      env: { NODE_ENV: 'production', TOVU_RUNTIME_MODE: 'production', FLY_APP_NAME: 'fixture', TOVU_TELEMETRY_FORCE_ENABLE: force }, warn: quiet,
    });
    try {
      assert.equal(options[0]!.exportEnabled, force === '1', 'checkout denial beats production hints');
      assert.equal(providers.telemetryStatus({}).find(row => row.providerId === 'observability-sentry/sentry')?.exportEnabled, force === '1');
      providers.tracker.error({ error: Object.assign(new Error('browser failure'), { name: 'AdminBrowserError' }) }, { context: { operation: 'admin.browser.error' } });
      assert.ok(seen.includes('error:admin.browser.error'), 'local handoff stays active');
      await providers.reapply({ pluginId: 'observability-sentry' });
      assert.equal(options.length, 1, 'unchanged settings retain the same guarded lease');
    } finally { await providers.dispose({}); }
  }
});

test('stateless form collection provider is trusted, selected and retired without site secrets', async () => {
  const calls: Calls = { inputs: [], disposed: 0 };
  const description = { label: 'Example', fields: [], answers: 'Example inbox', validation: 'Example validation', frameOrigins: [] };
  const plan = { kind: 'post', action: 'https://forms.example.test/submit', external: true, capabilities: { answers: 'Example inbox', validation: 'Example validation', spamProtection: 'Example protection' } };
  SETTINGS['forms-example'] = [];
  const { runtime, requested } = fakeRuntime({ installed: ['forms-example'], factories: {
    'forms-example': { contract: 'form_collection', id: 'example', factory: fakeFactory({ calls, port: { plan: () => plan, describe: () => description } }) },
  } });
  const providers = await bootProviderPlugins({ runtime, config: configOf({}), serviceName: 'tovu', site: SITE, ...consentAlways }, { warn: quiet });
  assert.deepEqual(requested, [['forms-example']]);
  const port = providers.formCollectionProviders?.().get({ id: 'example' })?.provider;
  assert.deepEqual(port?.plan({ slug: 'contact', config: {} }), plan);
  assert.deepEqual(port?.describe?.(), description);
  assert.equal(calls.inputs.length, 1);
  runtime.providerContributions.detach({ pluginId: 'forms-example' });
  assert.equal(port?.describe?.(), undefined, 'retired leases do not expose stale settings');
  const unavailable = describeFormCollectionProviders({ providers: providers.formCollectionProviders!() }).find(provider => provider.id === 'example');
  assert.equal(unavailable?.label, 'Example');
  assert.match(unavailable?.message ?? '', /plugin.*(disabled|unavailable).*enable/i);
  assert.deepEqual(port?.plan({ slug: 'contact', config: {} }), { kind: 'unavailable', code: 'provider_unavailable', message: 'This form cannot send answers because its selected form provider is unavailable.' });
  await providers.dispose({});
  assert.equal(calls.disposed, 1);
  delete SETTINGS['forms-example'];
});

test('payment providers use the shared host and disappear on detach', async () => {
  const fake = createLipayFake({ now: () => 1000 });
  const calls = { inputs: [], disposed: 0 } as Calls;
  const { runtime } = fakeRuntime({ installed: ['payments-example'], factories: {
    'payments-example': { contract: 'payments', id: fake.provider.id, factory: fakeFactory({ calls, port: fake.provider }) },
  } });
  const providers = await bootProviderPlugins({ runtime, config: configOf({ 'payments-example': { settings: {}, secrets: { apiKey: 'test-only' } } }), serviceName: 'tovu', site: SITE, ...consentAlways }, { warn: quiet });
  try {
    const current = providers.paymentProviders({});
    assert.equal(current.length, 1);
    assert.deepEqual(calls.inputs[0]?.attribution, {});
    assert.equal(current[0]?.pluginId, 'payments-example');
    assert.equal(current[0]?.module.id, fake.provider.id);
    runtime.providerContributions.detach({ pluginId: 'payments-example' });
    assert.deepEqual(providers.paymentProviders({}), []);
  } finally { await providers.dispose({}); }
});


test('enabling a form provider after boot updates the same live host', async () => {
  const installed: string[] = [];
  const calls: Calls = { inputs: [], disposed: 0 };
  SETTINGS['forms-late'] = [];
  const { runtime, requested } = fakeRuntime({ installed, factories: {
    'forms-late': { contract: 'form_collection', id: 'late', factory: fakeFactory({ calls, port: {
      describe: () => ({ label: 'Late forms', fields: [], answers: 'Remote inbox', validation: 'Remote checks', frameOrigins: [] }),
      plan: () => ({ kind: 'unavailable', code: 'invalid_configuration', message: 'Choose a public form.' }),
    } }) },
  } });
  const providers = await bootProviderPlugins({ runtime, config: configOf({}), serviceName: 'tovu', site: SITE, ...consentAlways }, { warn: quiet });
  try {
    assert.equal(providers.formCollectionProviders!().has({ id: 'late' }), false);
    installed.push('forms-late');
    const load = runtime.loadProviderPlugins.bind(runtime);
    let refuse = true;
    runtime.loadProviderPlugins = input => refuse ? Promise.resolve([]) : load(input);
    assert.equal((await providers.reapply({ pluginId: 'forms-late' }) as { appliesAt: string }).appliesAt, 'failed');
    assert.equal(providers.formCollectionProviders!().has({ id: 'late' }), false, 'refused admission must not publish a selectable provider');
    refuse = false;
    assert.equal(await providers.reapply({ pluginId: 'forms-late' }), 'now');
    assert.equal(providers.formCollectionProviders!().has({ id: 'late' }), true);
    assert.equal(describeFormCollectionProviders({ providers: providers.formCollectionProviders!() }).find(item => item.id === 'late')?.available, true);
    assert.equal(await providers.reapply({ pluginId: 'forms-late' }), 'now');
    assert.equal(calls.inputs.length, 1, 'repeated refresh must not initialize a second provider');
    assert.deepEqual(requested, [['forms-late']]);
  } finally { await providers.dispose({}); delete SETTINGS['forms-late']; }
});

test('malformed provider metadata cannot replace a readable fallback label', async () => {
  const calls: Calls = { inputs: [], disposed: 0 };
  SETTINGS['forms-malformed'] = [];
  const { runtime } = fakeRuntime({ installed: ['forms-malformed'], factories: {
    'forms-malformed': { contract: 'form_collection', id: 'malformed', factory: fakeFactory({ calls, port: {
      describe: () => ({ label: 77, fields: [], answers: '', validation: '', frameOrigins: [] }),
      plan: () => ({ kind: 'unavailable', code: 'invalid_configuration', message: 'Choose a public form.' }),
    } }) },
  } });
  const providers = await bootProviderPlugins({ runtime, config: configOf({}), serviceName: 'tovu', site: SITE, ...consentAlways }, { warn: quiet });
  try {
    const description = describeFormCollectionProviders({ providers: providers.formCollectionProviders!() }).find(item => item.id === 'malformed');
    assert.equal(description?.label, 'malformed');
    assert.equal(description?.available, false);
  } finally { await providers.dispose({}); delete SETTINGS['forms-malformed']; }
});


test('form provider stays listed after its first initialization fails and recovers on reapply', async () => {
  let ready = false;
  SETTINGS['forms-recover'] = [];
  const { runtime } = fakeRuntime({ installed: ['forms-recover'], factories: {
    'forms-recover': { contract: 'form_collection', id: 'recover', factory: () => {
      if (!ready) throw new Error('temporary initialization failure');
      return { port: {
        describe: () => ({ label: 'Recovered forms', fields: [], answers: 'Remote inbox', validation: 'Remote checks', frameOrigins: [] }),
        plan: () => ({ kind: 'post', action: 'https://forms.example.test/submit', external: true, capabilities: { answers: 'Remote', validation: 'Remote', spamProtection: 'Remote' } }),
      }, dispose() {} };
    } },
  } });
  const providers = await bootProviderPlugins({ runtime, config: configOf({}), serviceName: 'tovu', site: SITE, ...consentAlways }, { warn: quiet });
  try {
    const before = describeFormCollectionProviders({ providers: providers.formCollectionProviders!() }).find(item => item.id === 'recover');
    assert.equal(before?.label, 'recover');
    assert.equal(before?.available, false);
    assert.match(before?.message ?? '', /unavailable/i);
    ready = true;
    assert.equal(await providers.reapply({ pluginId: 'forms-recover' }), 'now');
    const after = describeFormCollectionProviders({ providers: providers.formCollectionProviders!() }).find(item => item.id === 'recover');
    assert.equal(after?.label, 'Recovered forms');
    assert.equal(after?.available, true);
  } finally { await providers.dispose({}); delete SETTINGS['forms-recover']; }
});

const TRACKER_WARNING = '[tracker] a telemetry provider failed; application work continues';
const HEALTHY_ANALYTICS = { settings: {}, secrets: { apiKey: 'key-b' } };

test('a throwing cookie-consent hook drops only its own contribution and warns once', async () => {
  const healthy = { adapter: { id: 'healthy', kind: 'consent-adapter', category: 'analytics', src: '/healthy.mjs' } };
  const { runtime } = fakeRuntime({ installed: ['analytics-posthog', 'analytics-healthy'], factories: {
    'analytics-posthog': { contract: 'product_analytics', id: 'posthog', factory: fakeFactory({ calls: { inputs: [], disposed: 0 },
      port: { capture() {}, identify() {}, consentAdapter: () => { throw new Error('adapter broke'); } } }) },
    'analytics-healthy': { contract: 'product_analytics', id: 'healthy', factory: fakeFactory({ calls: { inputs: [], disposed: 0 },
      port: { capture() {}, identify() {}, consentAdapter: () => healthy } }) },
  } });
  const warnings: string[] = [];
  const providers = await bootProviderPlugins({ runtime, config: configOf({ ...CONFIGS, 'analytics-healthy': HEALTHY_ANALYTICS }), serviceName: 'tovu', site: SITE, ...consentAlways },
    { warn: message => { warnings.push(message); } });
  try {
    assert.deepEqual(providers.consentAdapters?.({ base: '/_consent' }), [healthy]);
    assert.deepEqual(warnings, [TRACKER_WARNING]);
  } finally { await providers.dispose({}); }
});

test('a throwing browser hook drops only its own SDK, warns once, and a live change of that provider requires restart', async () => {
  const contribution = { source: 'function(){return function(mode){};}', origins: [], supportsStatic: false, supportsLiveConsent: true };
  const configs: Record<string, ProviderPluginConfig> = { ...CONFIGS, 'analytics-healthy': HEALTHY_ANALYTICS };
  const { runtime } = fakeRuntime({ installed: ['analytics-posthog', 'analytics-healthy'], factories: {
    'analytics-posthog': { contract: 'product_analytics', id: 'posthog', factory: fakeFactory({ calls: { inputs: [], disposed: 0 },
      port: { capture() {}, identify() {}, browserAnalytics: () => { throw new Error('sdk broke'); } } }) },
    'analytics-healthy': { contract: 'product_analytics', id: 'healthy', factory: fakeFactory({ calls: { inputs: [], disposed: 0 },
      port: { capture() {}, identify() {}, browserAnalytics: () => contribution } }) },
  } });
  const warnings: string[] = [];
  const providers = await bootProviderPlugins({ runtime, config: configOf(configs), serviceName: 'tovu', site: SITE, ...consentAlways },
    { warn: message => { warnings.push(message); } });
  try {
    assert.deepEqual(providers.browserAnalytics?.({ surface: 'admin' }), [{ ...contribution, configuration: {
      url: '/_jini/browser-analytics?surface=admin', revision: createHash('sha256').update(JSON.stringify([contribution])).digest('hex'),
    } }]);
    assert.deepEqual(warnings, [TRACKER_WARNING]);
    configs['analytics-posthog'] = { settings: CONFIGS['analytics-posthog']!.settings, secrets: { apiKey: 'key-c' } };
    assert.equal(await providers.reapply({ pluginId: 'analytics-posthog' }), 'restart', 'an unreadable browser hook cannot promise live retirement');
  } finally { await providers.dispose({}); }
});

test('an admitted plugin that never registers its declared provider fails with generic guidance; unknown plugins report now', async () => {
  const { runtime } = fakeRuntime({ installed: ['observability-sentry'], factories: {
    'observability-sentry': { contract: 'observability', id: 'sentry', factory: fakeFactory({ calls: { inputs: [], disposed: 0 }, port: recordingObservability([]) }) },
  } });
  runtime.loadProviderPlugins = async ({ pluginIds }) => [...pluginIds];
  const warnings: string[] = [];
  const ports = await bootProviderPlugins({ runtime, config: configOf(CONFIGS), serviceName: 'tovu', site: SITE, ...consentAlways }, { warn: message => { warnings.push(message); } });
  try {
    assert.equal(ports.appliesAt({ pluginId: 'observability-sentry' }), 'failed');
    assert.deepEqual(await ports.reapply({ pluginId: 'observability-sentry' }), {
      appliesAt: 'failed', reason: 'The provider could not initialize.', action: 'Check the plugin settings and installation, then save again.' });
    assert.equal(ports.observabilityEnabled!(), false);
    assert.deepEqual(warnings, ["provider plugin 'observability-sentry' did not initialize: Error", "provider plugin 'observability-sentry' did not initialize: Error"]);
    assert.equal(ports.appliesAt({ pluginId: 'never-installed' }), 'now');
  } finally { await ports.dispose({}); }
});

test('without an info sink, a factory info message goes to the console', async (t) => {
  const info = t.mock.method(console, 'info', () => {});
  const { runtime } = fakeRuntime({ installed: ['analytics-posthog'], factories: {
    'analytics-posthog': { contract: 'product_analytics', id: 'posthog', factory: (_input, optional = {}) => {
      (optional.info as (message: string) => void)('posthog ready');
      return { port: { capture() {}, identify() {} }, dispose() {} };
    } },
  } });
  const providers = await bootProviderPlugins({ runtime, config: configOf(CONFIGS), serviceName: 'tovu', site: SITE, ...consentAlways }, { warn: quiet });
  try {
    assert.deepEqual(info.mock.calls.map(call => call.arguments), [['posthog ready']]);
  } finally { await providers.dispose({}); }
});

test('a payments port the plugin corrupts after admission is withheld from checkout', async () => {
  const fake = createLipayFake({ now: () => 1000 });
  const port: Record<string, unknown> = { ...fake.provider };
  const { runtime } = fakeRuntime({ installed: ['payments-example'], factories: {
    'payments-example': { contract: 'payments', id: fake.provider.id, factory: fakeFactory({ calls: { inputs: [], disposed: 0 }, port }) },
  } });
  const providers = await bootProviderPlugins({ runtime, config: configOf({ 'payments-example': { settings: {}, secrets: { apiKey: 'test-only' } } }), serviceName: 'tovu', site: SITE, ...consentAlways }, { warn: quiet });
  try {
    assert.deepEqual(providers.paymentProviders({}).map(item => item.pluginId), ['payments-example']);
    delete port.createIntent;
    assert.deepEqual(providers.paymentProviders({}), []);
  } finally { await providers.dispose({}); }
});

test('an unconfigured trace slot stays inert, becomes live after save, and stops delivering after detach', async () => {
  const calls: string[] = [];
  let saved: ProviderPluginConfig | null = null;
  const { runtime } = fakeRuntime({ installed: ['ai-trace-langfuse'], factories: {
    'ai-trace-langfuse': { contract: 'ai_trace', id: 'langfuse', factory: () => ({
      port: { capture: 'full', record: (event: { traceId: string }) => { calls.push(`record:${event.traceId}`); },
        flush: async () => { calls.push('flush'); }, shutdown: async () => { calls.push('shutdown'); } },
      dispose: () => { calls.push('dispose'); },
    }) },
  } });
  const config = { ...configOf({}), read: async () => saved };
  const providers = await bootProviderPlugins({ runtime, config, serviceName: 'tovu', site: SITE, ...consentAlways }, { env: {}, warn: quiet });
  const sink = providers.aiTraceSink!;
  const event = { kind: 'run_finished', traceId: 'trace-a', at: 0, outcome: 'succeeded', error: null,
    totals: { turns: 0, toolCalls: 0, toolErrors: 0, inputTokens: null, outputTokens: null, costUsd: null } } as const;
  try {
    sink.record(event);
    await sink.flush?.();
    await sink.shutdown?.();
    assert.equal(sink.capture, 'metadata');
    assert.deepEqual(calls, []);
    saved = CONFIGS['ai-trace-langfuse']!;
    assert.equal(await providers.reapply({ pluginId: 'ai-trace-langfuse' }), 'now');
    assert.equal(sink.capture, 'full');
    sink.record(event);
    await sink.flush?.();
    await sink.shutdown?.();
    assert.deepEqual(calls, ['record:trace-a', 'flush', 'shutdown']);
    runtime.providerContributions.detach({ pluginId: 'ai-trace-langfuse' });
    sink.record({ ...event, traceId: 'trace-b' });
    await sink.flush?.();
    await sink.shutdown?.();
    assert.equal(sink.capture, 'metadata');
    assert.deepEqual(calls.filter(call => call !== 'dispose'), ['record:trace-a', 'flush', 'shutdown']);
  } finally { await providers.dispose({}); }
  assert.equal(calls.filter(call => call === 'dispose').length, 1);
});
