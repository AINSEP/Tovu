import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { createTracker } from "@jini-ai/observability/node";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

import { instrumentStorageKernel } from "@jini-ai/observability";
import {
  createNoopObservabilityPort,
  isNoopObservabilityPort,
  type ObservabilityPort,
} from "@jini-ai/core/contracts/observability";
import { createApp } from "#src/server/runtime/composition/app";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { NO_THEME_ID } from "#src/contracts/core/theme-ids";
import { readLocalFailureRecord } from "#src/cli/commands/failure-record";
import { createSiteRouteDeps } from "#src/server/runtime/composition/deps";
import type { CreateSiteRouteDepsOverrides } from "#src/server/runtime/composition/site-deps/overrides";
import { getServerLogBuffer, setServerLogTraceReader } from "#src/platform/server-logs/index";
import { createFormCollectionRegistry, type HtmlFormDefinitionRecord } from "@jini-ai/cms/forms";
import { CORE_RESOLVERS } from "@jini-ai/cms/widgets/resolvers";

/**
 * @file The real composition root (`deps.ts`) decorates its storage kernels with the observability
 * port that provider-plugin selection returns (`provider-plugins.ts`). Configured (a fake selection
 * here; no vendor): the content and chat kernels' queries reach that port, and its teardown runs
 * with the store. Nothing configured (the real selection, no provider plugin installed): the port is
 * the no-op one and the content kernel is left undecorated.
 *
 * "Undecorated" is read through `instrumentStorageKernel`'s own contract — a kernel that is already
 * decorated is left alone — by decorating it again with a recording probe port: the probe records
 * queries only when nothing decorated the kernel first.
 */

async function siteDeps(t: TestContext, overrides: Partial<CreateSiteRouteDepsOverrides> = {}, prepareDir?: (dir: string) => void) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-deps-otel-"));
  prepareDir?.(dir);
  const siteBinding = { dir, name: "observability-fixture", dirOverridden: true, switcherCompatible: false };
  let close = async () => {};
  let ready: Promise<unknown> | undefined;
  t.after(async () => {
    try { await ready; }
    finally {
      try { await close(); }
      finally { fs.rmSync(dir, { recursive: true, force: true }); }
    }
  });
  const deps = await createSiteRouteDeps({}, { dbPath: path.join(dir, "content.db"), overrides: {
    ...overrides, siteBinding, onStoreOpened: ({ store }, _optional = {}) => { close = () => store.close(); },
  } });
  ready = deps.pluginRuntimeReady;
  assert.equal(deps.siteBinding.dir, dir, "all boot writes stay inside the disposable site");
  assert.equal(fs.readFileSync(path.join(dir, ".form-files-protected-v1"), "utf8"), "complete\n");
  await deps.identityReady;
  return deps;
}

/** A non-no-op port that only counts DB queries. */
function probePort(): { port: ObservabilityPort; queries: () => number } {
  let count = 0;
  const noop = createNoopObservabilityPort({});
  const port: ObservabilityPort = { ...noop, trackDbQuery: (input) => { count += 1; return noop.trackDbQuery(input); } };
  return { port, queries: () => count };
}

test("a configured provider selection: content and chat kernels are decorated with its port, which RouteDeps carries", async (t) => {
  const tables = new Set<string>();
  const noop = createNoopObservabilityPort({});
  const port: ObservabilityPort = { ...noop, trackDbQuery: (input) => {
    const tracker = noop.trackDbQuery(input);
    return { ...tracker, end: (outcome) => { if (outcome.table) tables.add(outcome.table); tracker.end(outcome); } };
  } };
  let disposed = 0;
  const diagnostics: Error[] = [];
  const deps = await siteDeps(t, { bootProviderPlugins: async () => ({ observability: port, tracker: createTracker({ observability: port }),
    paymentProviders: () => [],
    telemetryStatus: () => [], sendTelemetryTest: async ({ error }) => { diagnostics.push(error); return { providers: [] }; },
    aiTraceSink: undefined, reapply: async () => "now", appliesAt: () => "now", dispose: async () => { disposed += 1; } }) });

  assert.deepEqual(await deps.sendTelemetryTest?.({}), { providers: [] });
  assert.equal(diagnostics[0]?.message, "Tovu test error — safe to ignore");

  assert.equal(deps.observability, port);
  assert.equal(isNoopObservabilityPort(deps.observability), false);
  const probe = probePort();
  const kernel = deps.contentKernel;
  assert.ok(kernel, "site deps carry a content kernel");
  instrumentStorageKernel({ kernel, observability: probe.port });
  await kernel.run((db) => db.selectFrom("posts").select("id").limit(1).execute());
  assert.equal(probe.queries(), 0, "the content kernel was already decorated by the composition root");
  await deps.chatRunLedger.unlessSettled({ run: { conversationId: "conv-otel", messageId: "msg-otel", runId: "run-otel" }, write: async () => undefined });
  assert.ok(tables.has("posts"), `content kernel query tracked: ${[...tables].join(", ")}`);
  assert.ok(tables.has("ai_chat_messages"), `chat kernel query tracked: ${[...tables].join(", ")}`);
  assert.equal(disposed, 0);
});

test("no provider plugin installed: the port is the no-op one and the content kernel is left undecorated", async (t) => {
  const deps = await siteDeps(t);

  assert.equal(isNoopObservabilityPort(deps.observability), true);
  const probe = probePort();
  const kernel = deps.contentKernel;
  assert.ok(kernel, "site deps carry a content kernel");
  instrumentStorageKernel({ kernel, observability: probe.port });
  await kernel.run((db) => db.selectFrom("posts").select("id").limit(1).execute());
  // Only the probe decorated the kernel, so it saw the query (a `run` may issue more than one).
  assert.ok(probe.queries() >= 1, "only the probe decorated the content kernel");
});

test("server logs read the selected provider's current trace at each append and omit it outside the scope", async (t) => {
  t.after(() => setServerLogTraceReader({ traceIds: () => undefined }));
  let active: { traceId: string; spanId: string } | undefined;
  const port: ObservabilityPort = { ...createNoopObservabilityPort({}), activeTraceIds: () => active };
  await siteDeps(t, { bootProviderPlugins: async () => ({ observability: port, tracker: createTracker({ observability: port }),
    paymentProviders: () => [], telemetryStatus: () => [], sendTelemetryTest: async () => ({ providers: [] }),
    aiTraceSink: undefined, reapply: async () => "now", appliesAt: () => "now", dispose: async () => {} }) });
  const buffer = getServerLogBuffer();
  active = { traceId: "trace-first", spanId: "span-first" };
  const first = buffer.append({ level: "info", source: "server", message: "first traced operation" });
  active = { traceId: "trace-second", spanId: "span-second" };
  const second = buffer.append({ level: "info", source: "server", message: "second traced operation" });
  active = undefined;
  const outside = buffer.append({ level: "info", source: "server", message: "outside tracing scope" });

  assert.deepEqual([first, second, outside].map(({ traceId, spanId }) => ({ traceId, spanId })), [
    { traceId: "trace-first", spanId: "span-first" }, { traceId: "trace-second", spanId: "span-second" },
    { traceId: undefined, spanId: undefined },
  ]);
  assert.deepEqual(buffer.entries().filter(entry => [first.seq, second.seq, outside.seq].includes(entry.seq)), [first, second, outside]);
});

test("a provider without activeTraceIds leaves server log trace fields absent", async (t) => {
  t.after(() => setServerLogTraceReader({ traceIds: () => undefined }));
  const port = createNoopObservabilityPort({});
  // A preceding trace reader must be replaced even when this provider offers no tracing reader.
  setServerLogTraceReader({ traceIds: () => ({ traceId: "previous-site", spanId: "previous-span" }) });
  const { activeTraceIds: _reader, ...withoutTracing } = port;
  await siteDeps(t, { bootProviderPlugins: async () => ({ observability: withoutTracing, tracker: createTracker({ observability: withoutTracing }),
    paymentProviders: () => [], telemetryStatus: () => [], sendTelemetryTest: async () => ({ providers: [] }),
    aiTraceSink: undefined, reapply: async () => "now", appliesAt: () => "now", dispose: async () => {} }) });

  const entry = getServerLogBuffer().append({ level: "info", source: "server", message: "provider without tracing" });
  assert.deepEqual({ traceId: entry.traceId, spanId: entry.spanId }, { traceId: undefined, spanId: undefined });
  assert.equal(Object.hasOwn(entry, "traceId"), false);
  assert.equal(Object.hasOwn(entry, "spanId"), false);
});

test("the composed form widget reads the current provider registry after boot and after provider withdrawal", async (t) => {
  t.after(() => setServerLogTraceReader({ traceIds: () => undefined }));
  let registry = createFormCollectionRegistry({});
  const plans: unknown[] = [];
  registry.contribute({ pluginId: "fixture-forms", definition: { id: "remote", provider: { plan: input => {
    plans.push(input);
    return { kind: "post", action: input.config.url!, external: true,
      capabilities: { answers: "Remote inbox", validation: "Remote validation", spamProtection: "Remote protection" } };
  } } } });
  const port = createNoopObservabilityPort({});
  const deps = await siteDeps(t, { bootProviderPlugins: async () => ({ observability: port, tracker: createTracker({ observability: port }),
    formCollectionProviders: () => registry, paymentProviders: () => [], telemetryStatus: () => [], sendTelemetryTest: async () => ({ providers: [] }),
    aiTraceSink: undefined, reapply: async () => "now", appliesAt: () => "now", dispose: async () => {} }) });
  const definition: HtmlFormDefinitionRecord = { id: "provider-form", workspaceId: deps.workspaceId, name: "Launch", slug: "launch",
    status: "active", version: 1, createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z",
    fields: [], notify: { enabled: false, recipients: [] }, provider: { id: "remote", config: { url: "https://forms.example/launch" } } };
  await deps.formDefinitionRepo.create(definition);
  const resolver = CORE_RESOLVERS["contact-form"]!;
  const widgets = [{ id: "provider-widget", widgetType: "contact-form" as const, config: { formDefinitionId: "provider-form" } }];
  const context = { workspaceId: deps.workspaceId, preview: false };

  const first = (await resolver.resolveMany(widgets, context)).get("provider-widget");
  assert.ok(first?.ok);
  assert.deepEqual(first.ir.props.collectionPlan, { kind: "post", action: "https://forms.example/launch", external: true,
    capabilities: { answers: "Remote inbox", validation: "Remote validation", spamProtection: "Remote protection" } });
  assert.deepEqual(plans, [{ slug: "launch", config: { url: "https://forms.example/launch" } }]);
  registry = createFormCollectionRegistry({});
  const withdrawn = (await resolver.resolveMany(widgets, context)).get("provider-widget");
  assert.ok(withdrawn?.ok);
  assert.deepEqual(withdrawn.ir.props.collectionPlan, { kind: "unavailable", code: "provider_unavailable",
    message: "This form cannot send answers because its remote form provider is unavailable." });
  assert.equal(plans.length, 1);
});

test("a composed form widget without a provider registry preserves an unavailable remote selection", async (t) => {
  t.after(() => setServerLogTraceReader({ traceIds: () => undefined }));
  const port = createNoopObservabilityPort({});
  const deps = await siteDeps(t, { bootProviderPlugins: async () => ({ observability: port, tracker: createTracker({ observability: port }),
    paymentProviders: () => [], telemetryStatus: () => [], sendTelemetryTest: async () => ({ providers: [] }),
    aiTraceSink: undefined, reapply: async () => "now", appliesAt: () => "now", dispose: async () => {} }) });
  const definition: HtmlFormDefinitionRecord = { id: "missing-provider-form", workspaceId: deps.workspaceId, name: "Contact", slug: "contact",
    status: "active", version: 1, createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z",
    fields: [], notify: { enabled: false, recipients: [] }, provider: { id: "remote", config: {} } };
  await deps.formDefinitionRepo.create(definition);

  const result = (await CORE_RESOLVERS["contact-form"]!.resolveMany(
    [{ id: "missing-provider-widget", widgetType: "contact-form", config: { formDefinitionId: "missing-provider-form" } }],
    { workspaceId: deps.workspaceId, preview: false },
  )).get("missing-provider-widget");

  assert.ok(result?.ok);
  assert.deepEqual(result.ir.props.collectionPlan, { kind: "unavailable", code: "provider_unavailable",
    message: "This form cannot send answers because its remote form provider is unavailable." });
  const saved = await deps.formDefinitionRepo.findById({ workspaceId: deps.workspaceId, id: "missing-provider-form" });
  assert.ok(saved && "provider" in saved);
  assert.deepEqual(saved.provider, { id: "remote", config: {} });
});

test("an admitted admin route tracks completion and records its failing operation once", async t => {
  const { createApp, createRouteDeps } = await import("../app.js");
  const { bootAuthenticated } = await import("#src/server/__tests__/helpers/http-test-server");
  const completed: import("@jini-ai/core/contracts/observability").OperationTrackingOutcome[] = [];
  const reports: import("@jini-ai/core/contracts/observability").ErrorReport[] = [];
  const obs: ObservabilityPort = {
    ...createNoopObservabilityPort({}),
    trackOperation(input) {
      return { run: work => work(), end: outcome => {
        if (input.attributes?.["http.route"] === "/api/admin/v1/workspaces/:workspaceId/presentation") completed.push(outcome);
      } };
    },
    reportError: report => { reports.push(report); },
  };
  const deps = createRouteDeps();
  deps.observability = obs;
  deps.tracker = createTracker({ observability: obs });
  const { baseUrl, cookie } = await bootAuthenticated(createApp(deps), t);
  const read = () => fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/presentation`, { headers: { cookie } });
  const success = await read();
  assert.equal(success.status, 200);
  await success.text();
  t.mock.method(deps.presentationRepo, "findByWorkspaceId", async () => { throw new Error("private route operation"); });
  const failure = await read();
  assert.equal(failure.status, 500);
  const { errorId } = await failure.json();
  assert.deepEqual(completed.map(({ outcome, failed }) => ({ outcome, failed })), [
    { outcome: "completed", failed: false }, { outcome: "failed", failed: true },
  ]);
  assert.equal(reports.length, 1);
  assert.equal(reports[0]?.context.attributes?.incidentId, errorId);
});

function useProductionMode({ t }: { t: TestContext }) {
  const mode = process.env.TOVU_RUNTIME_MODE;
  const password = process.env.TOVU_ADMIN_PASSWORD;
  process.env.TOVU_RUNTIME_MODE = "production";
  process.env.TOVU_ADMIN_PASSWORD = "production-route-fixture-owner";
  t.after(() => {
    if (mode === undefined) delete process.env.TOVU_RUNTIME_MODE;
    else process.env.TOVU_RUNTIME_MODE = mode;
    if (password === undefined) delete process.env.TOVU_ADMIN_PASSWORD;
    else process.env.TOVU_ADMIN_PASSWORD = password;
  });
}

test("a production route failure is saved with the code and the same reference returned over HTTP", async t => {
  useProductionMode({ t });
  const deps = await siteDeps(t);
  await deps.pluginRuntimeReady;
  await deps.presentationRepo.save({ workspaceId: deps.workspaceId, activeThemeId: NO_THEME_ID, updatedAt: deps.clock.nowIso() });
  const getEffective = deps.getEffective;
  deps.getEffective = async (input, options) => {
    // Throw inside the renderer, after the presentation middleware has selected the theme.
    if (input.namespace === "site.assistant" && input.key === "widget") {
      const email = ["fixture.reader", "example.invalid"].join("@");
      throw Object.assign(new Error(`Could not render for ${email}`), { code: "EIO" });
    }
    return getEffective(input, options);
  };
  const base = await startTestServer(createApp(deps), t);
  const response = await fetch(base);
  assert.equal(response.status, 500);
  const errorId = (await response.text()).match(/ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}/)?.[0];
  assert.ok(errorId, "the HTTP failure displays an incident reference");
  await deps.flushTelemetry?.();
  const found = await readLocalFailureRecord({ dir: deps.siteBinding.dir, errorId });
  assert.equal(found.outcome, "found");
  assert.equal(found.row?.errorId, errorId);
  assert.equal(found.row?.operation, "public.home.render");
  assert.equal(found.row?.code, "EIO");
  assert.match(found.row?.message ?? "", /Could not render/);
  assert.doesNotMatch(found.row?.message ?? "", /fixture\.reader/);
});

test("production serves health checks when the failure record directory is read-only", {
  skip: process.geteuid?.() === 0 && "Root can write through mode 0500, so this fixture cannot enforce read-only storage.",
}, async t => {
  useProductionMode({ t });
  const deps = await siteDeps(t, {}, dir => {
    const folder = path.join(dir, "failure-records");
    fs.mkdirSync(folder, { mode: 0o500 });
    t.after(() => fs.chmodSync(folder, 0o700));
  });
  await deps.pluginRuntimeReady;
  const base = await startTestServer(createApp(deps), t);
  const health = await fetch(base + "/healthz");
  assert.equal(health.status, 200);
  await health.text();
  await deps.flushTelemetry?.();
  assert.deepEqual(fs.readdirSync(path.join(deps.siteBinding.dir, "failure-records")), []);
});

async function recordedSite(t: TestContext) {
  let dir = "";
  const { bootProviderPlugins } = await import("../provider-plugins.js");
  const deps = await siteDeps(t, { bootProviderPlugins: (required, options) =>
    bootProviderPlugins(required, { ...options, env: { TOVU_AI_TRACE_PATH: path.join(dir, "trace.sqlite") } }) }, root => { dir = root; });
  await deps.pluginRuntimeReady;
  const span = deps.observability.trackOperation({ name: "fixture.render" });
  span.end({ outcome: "failed", failed: true });
  await deps.flushTelemetry?.();
  assert.ok(fs.existsSync(path.join(dir, "trace.sqlite")), "The trace should be stored on disk");
  return deps;
}

test("the timing routes read the opted-in site trace and respect the time window", async t => {
  const { bootAuthenticated } = await import("#src/server/__tests__/helpers/http-test-server");
  const deps = await recordedSite(t);
  const { baseUrl, cookie } = await bootAuthenticated(createApp(deps), t);
  async function read(suffix: string) {
    const response = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/system/timings${suffix}`, { headers: { cookie } });
    assert.equal(response.status, 200, suffix);
    return response.json();
  }
  const report = await read("?kind=operation&since=0");
  assert.equal(report.recording, true);
  assert.equal(report.rows.find((row: { name: string }) => row.name === "fixture.render")?.failed, 1);
  assert.deepEqual((await read(`?since=${Date.now() + 60000}`)).rows, []);
  const { examples } = await read("/examples?kind=operation&name=fixture.render");
  assert.equal(examples.length, 1);
  const { spans } = await read(`/spans?traceId=${examples[0].traceId}`);
  assert.equal(spans[0].name, "fixture.render");
  assert.equal((await read("/launches")).launches.length, 1);
});

test("the assistant timing tool reads the same failed operation from the site", async t => {
  const { buildObservabilityRegistrations } = await import("@jini-ai/observability/tool-registrations");
  const deps = await recordedSite(t);
  const tool = buildObservabilityRegistrations(deps).find(entry => entry.descriptor.id === "observability_read_timings");
  assert.ok(tool, "The timing tool should be registered");
  const result = await tool.handler({ principal: { id: await deps.ownerPrincipalId }, input: { kinds: ["operation"], nameContains: "fixture.render", limit: 1 },
    signal: new AbortController().signal } as never) as { rows: { name: string; failed: number }[] };
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0]?.name, "fixture.render");
  assert.equal(result.rows[0]?.failed, 1);
});

test("a failed home content lookup saves exactly the incident shown on the visitor page", async t => {
  useProductionMode({ t });
  const deps = await siteDeps(t);
  await deps.pluginRuntimeReady;
  await deps.presentationRepo.save({ workspaceId: deps.workspaceId, activeThemeId: NO_THEME_ID, updatedAt: deps.clock.nowIso() });
  const { openSqliteDatabase } = await import("#src/platform/db/kernel/drivers/sqlite-driver");
  const content = openSqliteDatabase(path.join(deps.siteBinding.dir, "empty.sqlite"));
  t.after(() => content.close());
  deps.postRepo.findBySlug = async () => {
    content.prepare("SELECT slug FROM missing_pages").get();
    return null;
  };
  const base = await startTestServer(createApp(deps), t);
  const response = await fetch(base);
  assert.equal(response.status, 500);
  const html = await response.text();
  assert.doesNotMatch(html, /missing_pages/);
  const errorId = html.match(/ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}/)?.[0];
  assert.ok(errorId, "The visitor page should include an incident reference");
  await deps.flushTelemetry?.();
  const file = openSqliteDatabase(path.join(deps.siteBinding.dir, "failure-records", "errors.sqlite"), { readonly: true });
  try {
    const rows = file.prepare<[], { error_id: string; message: string }>("SELECT error_id, message FROM errors").all();
    assert.equal(rows.length, 1);
    assert.match(rows[0]?.message ?? "", /missing_pages/);
    assert.equal(rows[0]?.error_id, errorId);
  } finally { file.close(); }
});
