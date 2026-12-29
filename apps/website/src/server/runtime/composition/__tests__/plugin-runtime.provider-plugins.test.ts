import assert from "node:assert/strict";
import test from "node:test";

import { InMemoryPluginActivationRepo } from "@jini-ai/plugins/host";
import {
  createNoopObservabilityPort,
  isNoopObservabilityPort,
} from "@jini-ai/core/contracts/observability";
import type { PluginProviderFactory } from "@jini-ai/core/contracts/plugin-sdk";
import { definePlugin } from "@tovu/sdk";
import { WORD_COUNT_MANIFEST } from "#src/features/plugin-runtime/built-ins/word-count/index";

import { composePluginRuntime, type PluginRuntimeSource } from "../plugin-runtime.js";
import { bootProviderPlugins } from "../provider-plugins.js";
import { assertReporterDiagnostics, recordingComposedReporter } from "#src/server/__tests__/helpers/composed-reporter-probe";

/**
 * @file Provider plugins through Tovu's REAL plugin runtime and Jini's real loader + provider host:
 * a compiled-in source stands in for an installed provider plugin (its code is a fake factory, no
 * vendor). Proves the boot-only load path, that boot re-attach and enable never reload a provider
 * plugin, and that disabling one disposes what it initialized.
 */

const clock = { nowMs: () => 0 };
const PROVIDER_MANIFEST = { ...WORD_COUNT_MANIFEST, id: "obs-fake", tier: "tier-3" as const, extensions: { tovu: { id: "tovu/obs-fake", provides: [] } },
  hooks: [], fields: [], capabilities: ["providers.register"], contributes: { providers: [{ contract: "observability", id: "fake", contractVersion: 1 as const, settings: [{ name: "endpoint", label: "Endpoint", required: true }] }] } };

function fixture({ enabled = true, setupThrows = false, setupGate, reporter }: { enabled?: boolean; setupThrows?: boolean; setupGate?: Promise<void>; reporter?: Parameters<typeof composePluginRuntime>[0]["reporter"] } = {}) {
  const events: string[] = [];
  let markSetupStarted!: () => void;
  const setupStarted = new Promise<void>(resolve => { markSetupStarted = resolve; });
  const repo = new InMemoryPluginActivationRepo();
  const source: PluginRuntimeSource = { source: "built-in", entryPath: "/unused/index.mjs", manifest: PROVIDER_MANIFEST,
    importModule: async () => ({ default: definePlugin({ async setup(sdk) {
      events.push("setup");
      markSetupStarted();
      if (setupThrows) throw new Error("setup failed");
      if (setupGate) await setupGate;
      const factory: PluginProviderFactory = (required) => {
        events.push(`factory:${String(required.endpoint)}`);
        return { port: { ...createNoopObservabilityPort({}) }, dispose: () => { events.push("dispose"); } };
      };
      sdk.providers.register({ contract: "observability", id: "fake", contractVersion: 1, factory });
    } }) }) };
  const runtime = composePluginRuntime({ workspaceId: "ws", clock, activationRepo: repo, sources: [source], ...(reporter ? { reporter } : {}) });
  const ready = repo.save({ workspaceId: "ws", pluginId: "obs-fake", version: PROVIDER_MANIFEST.version, enabled, updatedAt: "2026-10-25" });
  return { events, repo, runtime, ready, setupStarted };
}

const boot = (runtime: ReturnType<typeof composePluginRuntime>, configured = true) => bootProviderPlugins({
  runtime, config: { scope: "site", usage: async () => ({ store: "site", usedByThisSite: configured, usedBy: [] }), readSettings: async () => null, write: async () => {},
    read: async () => configured ? { settings: { endpoint: "https://collector.example.test" }, secrets: {} } : null },
  serviceName: "tovu", site: { siteId: "ws", siteSlug: "s", environment: "local", projectId: "ws" }, consent: () => false, consentRevision: () => 0,
}, { warn: () => {} });

test("installed + enabled + configured: loaded once at boot, initialized, then retired by disable", async () => {
  const { events, runtime, ready } = fixture();
  await ready;
  const ports = await boot(runtime);
  assert.equal(isNoopObservabilityPort(ports.observability), false);
  assert.deepEqual(events, ["setup", "factory:https://collector.example.test"]);
  await runtime.attachEnabledPluginsAtBoot();
  assert.deepEqual(events, ["setup", "factory:https://collector.example.test"], "boot re-attach leaves the loaded provider alone");
  // An explicit enable attaches the plugin again and retires the old instance; the site
  // composition then calls `reapply`, which builds the port from the new one.
  await runtime.onPluginEnabled("obs-fake");
  for (let i = 0; i < 20 && !events.includes("dispose"); i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events, ["setup", "factory:https://collector.example.test", "setup", "dispose"]);
  assert.equal(runtime.pluginLoadedVersion({ id: "obs-fake" }), PROVIDER_MANIFEST.version);
  runtime.onPluginDisabled("obs-fake");
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events, ["setup", "factory:https://collector.example.test", "setup", "dispose"]);
  await ports.dispose({});
  assert.equal(events.filter((event) => event === "dispose").length, 1);
});

test("not configured: the plugin's code is never imported and its stable port is inert", async () => {
  const { events, runtime, ready } = fixture();
  await ready;
  const ports = await boot(runtime, false);
  assert.equal(isNoopObservabilityPort(ports.observability), false, "a declared slot retains a stable facade for live apply");
  ports.observability.trackRequest({ method: "GET", path: "/probe" }).end({ statusCode: 200, routePattern: "/probe" });
  ports.observability.reportError({ error: new Error("probe"), context: { operation: "probe" } });
  assert.deepEqual(events, []);
  await ports.dispose({});
});

test("runtime disposal drains an in-flight plugin setup and rejects later attachments", async () => {
  let release!: () => void;
  const setupGate = new Promise<void>(resolve => { release = resolve; });
  const { events, runtime, ready, setupStarted } = fixture({ setupGate });
  await ready;
  const loading = runtime.loadProviderPlugins({ pluginIds: ["obs-fake"] });
  // setup must actually be in flight when shutdown begins; no wall-clock timing assumption.
  await setupStarted;
  let disposed = false;
  const disposal = runtime.dispose({}).then(() => { disposed = true; });
  await Promise.resolve();
  assert.equal(disposed, false);
  release();
  await Promise.all([loading, disposal]);
  assert.equal(disposed, true);
  // The generation that finished before shutdown stays reported as loaded (Jini 0.7.43 skips a re-attach when the
  // version is already live); what must never happen again is another setup or a new attachment.
  assert.deepEqual(await runtime.loadProviderPlugins({ pluginIds: ["obs-fake"] }), ["obs-fake"]);
  await assert.rejects(runtime.onPluginEnabled("obs-fake"), { name: "PluginSnapshotLifecycleError", message: "SNAPSHOTS_CLOSED" });
  assert.equal(events.filter(event => event === "setup").length, 1);
});

test("configured but disabled: never imported; the noop stays", async () => {
  const { events, runtime, ready } = fixture({ enabled: false });
  await ready;
  const ports = await boot(runtime);
  assert.equal(isNoopObservabilityPort(ports.observability), true);
  assert.deepEqual(events, []);
});

test("a provider plugin whose setup fails is logged and left on the noop; boot continues", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const { reporter, records } = recordingComposedReporter();
  const { events, runtime, ready } = fixture({ setupThrows: true, reporter });
  await ready;
  assert.deepEqual(await runtime.loadProviderPlugins({ pluginIds: ["obs-fake"] }), []);
  assert.deepEqual(events, ["setup"]);
  // Why: Jini 0.7.43 logs fixed words only; the cause (Jini's own load reason; the setup callback's message stays inside Jini) goes to the reporter's incident record, with its error id on the line. The composed reporter files an unlisted operation under application.error.
  assert.match(String(warn.mock.calls[0]?.arguments[0]), /^\[plugin-runtime\] provider plugin 'obs-fake' failed to load\. Its provider remains unavailable\. \(error ERR-[0-9A-F]{4}(?:-[0-9A-F]{4}){3}\)$/);
  assertReporterDiagnostics({ records, operation: "Load provider plugin", diagnostics: [/plugin 'obs-fake' failed to load \(PLUGIN_SETUP_FAILED\)/] });
  assert.deepEqual(runtime.providerContributions.list({}), []);
});

test("loadProviderPlugins ignores ids it was not asked for and plugins that declare no providers", async () => {
  const { events, runtime, ready } = fixture();
  await ready;
  assert.deepEqual(await runtime.loadProviderPlugins({ pluginIds: [] }), []);
  assert.deepEqual(await runtime.loadProviderPlugins({ pluginIds: ["other"] }), []);
  assert.deepEqual(events, []);
});

test("a provider plugin whose import/setup stalls is bounded: boot continues, and its late setup can never publish a provider", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const { reporter, records } = recordingComposedReporter();
  let release!: () => void;
  const { events, runtime, ready } = fixture({ setupGate: new Promise<void>((resolve) => { release = resolve; }), reporter });
  await ready;
  assert.deepEqual(await runtime.loadProviderPlugins({ pluginIds: ["obs-fake"] }, { timeoutMs: 20 }), []);
  assert.match(String(warn.mock.calls[0]?.arguments[0]), /^\[plugin-runtime\] provider plugin 'obs-fake' failed to load\. Its provider remains unavailable\. \(error ERR-[0-9A-F]{4}(?:-[0-9A-F]{4}){3}\)$/);
  // Why: the log line carries fixed words; the timeout wording reaches the operator through the incident record.
  assertReporterDiagnostics({ records, operation: "Load provider plugin", diagnostics: [/The provider plugin did not start before its deadline\./] });
  release();
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events, ["setup"]);
  assert.deepEqual(runtime.providerContributions.list({}), [], "the revoked selection admits nothing after the deadline");
  assert.equal(runtime.pluginLoadedVersion({ id: "obs-fake" }), undefined);
});

test("listProviderPlugins: only enabled plugins here that declare providers, with their declarations (no code runs)", async () => {
  const { events, runtime, ready, repo } = fixture();
  await ready;
  assert.deepEqual(await runtime.listProviderPlugins({}), [{ pluginId: "obs-fake", providers: PROVIDER_MANIFEST.contributes.providers }]);
  await repo.save({ workspaceId: "ws", pluginId: "obs-fake", version: PROVIDER_MANIFEST.version, enabled: false, updatedAt: "2026-10-26" });
  assert.deepEqual(await runtime.listProviderPlugins({}), []);
  assert.deepEqual(events, []);
});
