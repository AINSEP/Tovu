import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { InMemoryPluginActivationRepo } from "@jini-ai/plugins/host";
import { openSqliteDatabase } from "#src/platform/db/kernel/drivers/sqlite-driver";
import { readTestTrace } from "#src/server/__tests__/helpers/sqlite-trace";
import { createTovuErrorReporter } from "../error-reporter.js";
import { composePluginRuntime } from "../plugin-runtime.js";
import { bootProviderPlugins } from "../provider-plugins.js";

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "tovu-tracing-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "trace.sqlite");
  const warnings: string[] = [];
  const clock = { nowMs: Date.now };
  async function boot(env: NodeJS.ProcessEnv, localFailureDataDir?: string) {
    const runtime = composePluginRuntime({ workspaceId: "ws", clock, activationRepo: new InMemoryPluginActivationRepo(), sources: [] });
    const ports = await bootProviderPlugins({
      runtime, localFailureDataDir, serviceName: "tovu", consent: () => false, consentRevision: () => 0,
      site: { siteId: "ws", siteSlug: "site", environment: "local", projectId: "ws" },
      config: { scope: "site", usage: async () => ({ store: "site", usedByThisSite: false, usedBy: [] }),
        read: async () => null, readSettings: async () => null, write: async () => {} },
    }, { env, warn: message => warnings.push(message) });
    t.after(async () => { await ports.dispose({}); await runtime.dispose({}); });
    const reporter = createTovuErrorReporter({ tracker: ports.tracker, clock, versions: { app: "1", jini: "1" }, logger: { warn() {}, error() {} } });
    return { ports, reporter };
  }
  return { dir, path, warnings, boot };
}

test("SQLite trace reads reporter incidents by ERR id with the same operation span, including unscoped incidents", async t => {
  const { path, boot, warnings } = fixture(t);
  const secret = "opaque-test-credential";
  const launch = ["desktop", "launch", "fixture"].join("-");
  const { ports, reporter } = await boot({ TOVU_AI_TRACE_PATH: path, TOVU_AI_TRACE_SCENARIO: "incident", TOVU_ADMIN_PASSWORD: secret, TOVU_DESKTOP_LAUNCH_COOKIE: launch });
  const tracker = ports.observability.trackOperation({ name: "assistant.run" });
  const ids = tracker.traceIds?.();
  const first = reporter.record({ error: new Error(secret), step: "Answer", operation: "assistant.run", tracker });
  tracker.end({ outcome: "failed", failed: true });
  const second = reporter.record({ error: new Error(launch), step: "Respond", operation: "http.request" });
  await ports.dispose({});
  assert.deepEqual(warnings, []);
  assert.ok(ids);
  for (const { errorId } of [first, second]) {
    assert.match(errorId, /^ERR-/);
    const { events } = await readTestTrace({ path, incidentId: errorId });
    const row = events.find(event => event.kind === "error");
    assert.equal(row?.error_id, errorId);
    assert.ok(row?.trace_id && row.span_id);
    assert.ok(events.some(event => event.kind === "span" && event.span_id === row.span_id && event.trace_id === row.trace_id));
    assert.equal(row.app, "tovu");
    assert.equal(row.scenario, "incident");
    assert.match(String(row.commit), /^(?:[a-f0-9]{7,40}|unknown)$/);
    assert.ok(!JSON.stringify(events).includes(secret));
    assert.ok(!JSON.stringify(events).includes(launch));
    if (errorId === first.errorId) assert.deepEqual({ traceId: row.trace_id, spanId: row.span_id }, ids);
  }
});

test("SQLite trace stays off without a path and in production, and starts only for an opted-in local boot", async t => {
  const { dir, path, boot } = fixture(t);
  for (const env of [{}, { TOVU_AI_TRACE_PATH: path, TOVU_RUNTIME_MODE: "production" },
    { TOVU_AI_TRACE_PATH: path, TOVU_PACKAGED_DESKTOP: "1" }]) {
    const { ports, reporter } = await boot(env);
    reporter.record({ error: new Error("probe"), operation: "http.request", step: "Read" });
    assert.equal(ports.aiTraceSink, undefined);
    await ports.dispose({});
    assert.deepEqual(readdirSync(dir), []);
  }
  const { ports, reporter } = await boot({ TOVU_AI_TRACE_PATH: path });
  reporter.record({ error: new Error("probe"), operation: "http.request", step: "Read" });
  await ports.dispose({});
  assert.ok(existsSync(path));
});

test("SQLite trace refuses app database names and existing application tables before migration", async t => {
  const { dir, boot, warnings } = fixture(t);
  const custom = join(dir, "custom.sqlite");
  openSqliteDatabase(custom).exec("CREATE TABLE posts (id INTEGER)").close();
  for (const name of ["content.db", "chat.db", "project.db", "custom.sqlite"]) {
    const { ports } = await boot({ TOVU_AI_TRACE_PATH: join(dir, name) });
    assert.equal(ports.aiTraceSink, undefined);
    assert.match(warnings.at(-1) ?? "", /TOVU_AI_TRACE_PATH.*separate.*database/i);
    await ports.dispose({});
  }
  assert.equal(warnings.length, 4);
  assert.deepEqual(readdirSync(dir), ["custom.sqlite"]);
  const db = openSqliteDatabase(custom, { readonly: true });
  try { assert.equal(db.pragma("user_version", { simple: true }), 0); } finally { db.close(); }
});

test("packaged site recording keeps masked errors only, independently of the development trace", async t => {
  const { dir, path, boot } = fixture(t);
  const secret = "fixture-private-access-value";
  const { ports, reporter } = await boot({ TOVU_PACKAGED_DESKTOP: "1", TOVU_ADMIN_PASSWORD: secret, TOVU_AI_TRACE_PATH: path }, dir);
  assert.equal(ports.aiTraceSink, undefined);
  ports.observability.trackOperation({ name: "site.success" }).end({ outcome: "success", failed: false });
  await ports.observability.reportError({ error: new Error("fixture warning"), context: { operation: "site.warning", level: "warning" } });
  const principalId = "ff9d6bee-f69a-4d12-8c8a-0cdbe2a7d5c1";
  reporter.record({ error: new Error(`Could not read the site using ${secret}`), operation: "site.failure", step: "Read" }, {
    attributes: { principalId },
  });
  await ports.dispose({});
  assert.equal(existsSync(path), false);
  const file = openSqliteDatabase(join(dir, "failure-records", "errors.sqlite"), { readonly: true });
  try {
    const rows = file.prepare("SELECT operation, message, attributes FROM errors").all();
    assert.equal(rows.length, 1);
    assert.match(JSON.stringify(rows), /Could not read the site/);
    assert.doesNotMatch(JSON.stringify(rows), /fixture-private-access-value|fixture warning/);
    assert.ok(!JSON.stringify(rows).includes(principalId), "failure rows omit principal identifiers");
    for (const table of ["spans", "runs", "turns", "tool_calls"]) {
      assert.deepEqual(file.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get(), { count: 0 });
    }
  } finally { file.close(); }
});

test("switching installed recording off prevents new rows and still expires old rows on the next launch", async t => {
  const { dir, boot } = fixture(t);
  const first = await boot({ TOVU_PACKAGED_DESKTOP: "1" }, dir);
  for (const message of ["expired fixture", "engine-expired fixture", "current fixture"]) {
    first.reporter.record({ error: new Error(message), operation: "site.failure", step: "Read" });
  }
  await first.ports.dispose({});
  const path = join(dir, "failure-records", "errors.sqlite");
  const file = openSqliteDatabase(path);
  try {
    const age = file.prepare("UPDATE errors SET occurred_at = ? WHERE message = ?");
    age.run(Date.now() - 61 * 86400000, "expired fixture");
    age.run(Date.now() - 31 * 86400000, "engine-expired fixture");
  } finally { file.close(); }
  const next = await boot({ TOVU_PACKAGED_DESKTOP: "1", TOVU_DESKTOP_FAILURE_RECORDS: "0" }, dir);
  next.reporter.record({ error: new Error("disabled fixture"), operation: "site.failure", step: "Read" });
  await next.ports.dispose({});
  const read = openSqliteDatabase(path, { readonly: true });
  try { assert.deepEqual(read.prepare("SELECT message FROM errors").all(), [{ message: "current fixture" }]); }
  finally { read.close(); }
});

test("a production server keeps queryable masked failure records with no setting, and they can be switched off", async t => {
  const { dir, boot } = fixture(t);
  const off = await boot({ TOVU_RUNTIME_MODE: "production", TOVU_DESKTOP_FAILURE_RECORDS: "0" }, dir);
  off.reporter.record({ error: new Error("disabled fixture"), operation: "site.failure", step: "Read" });
  await off.ports.dispose({});
  assert.deepEqual(readdirSync(dir), []);
  assert.equal(off.ports.savedReportReader, undefined);

  const on = await boot({ TOVU_RUNTIME_MODE: "production" }, dir);
  const { errorId } = on.reporter.record({ error: new Error("publish fixture"), operation: "site.failure", step: "Read" });
  await on.ports.dispose({});
  const file = openSqliteDatabase(join(dir, "failure-records", "errors.sqlite"), { readonly: true });
  try { assert.deepEqual(file.prepare("SELECT error_id FROM errors").all(), [{ error_id: errorId }]); }
  finally { file.close(); }
  const saved = await on.ports.savedReportReader?.readError?.({ errorId });
  assert.equal(saved?.outcome, "found");
  assert.equal(saved?.row?.operation, "site.failure");
});

test("read-only failure storage warns once while production telemetry stays usable", {
  skip: process.geteuid?.() === 0 && "Root can write through mode 0500, so this fixture cannot enforce read-only storage.",
}, async t => {
  const { dir, boot, warnings } = fixture(t);
  const folder = join(dir, "failure-records");
  mkdirSync(folder);
  chmodSync(folder, 0o500);
  const engineWarnings: string[] = [];
  const warn = console.warn;
  t.mock.method(console, "warn", (message: string) => {
    if (message.includes("OBSERVABILITY_SQLITE_UNAVAILABLE")) engineWarnings.push(message);
    else warn(message);
  });
  try {
    const { ports, reporter } = await boot({ TOVU_RUNTIME_MODE: "production" }, dir);
    for (const operation of ["http.request", "assistant.run"]) {
      const { errorId } = reporter.record({ error: new Error("read-only fixture"), operation, step: "Read" });
      assert.match(errorId, /^ERR-/);
    }
    await ports.dispose({});
    const storageWarnings = [...warnings.filter(message => message.includes("local failure records")), ...engineWarnings];
    assert.equal(storageWarnings.length, 1);
    assert.deepEqual(readdirSync(folder), []);
  } finally {
    chmodSync(folder, 0o700);
  }
});

test("the server binds launch identity, process data and a crash report to the local trace reader", async t => {
  const { path, boot } = fixture(t);
  const { ports } = await boot({ TOVU_AI_TRACE_PATH: path });
  const trace = ports.traceDiagnostics;
  assert.ok(trace, "an opted-in trace exposes a saved-report reader and crash hook");
  assert.equal(trace.reportCrash({ error: new Error("trace test crash"), reason: "uncaughtException" })?.saved, true);
  await ports.dispose({});

  const { launches } = await trace.reader.readLaunches();
  assert.equal(launches.length, 1);
  assert.match(launches[0]?.appVersion ?? "", /^\d+\.\d+\.\d+/);
  assert.match(launches[0]?.commit ?? "", /^(?:[a-f0-9]{7,64}|unknown)$/);
  // The fatal writer saves synchronously to its crash file. A clean boot imports that file.
  const restarted = await boot({ TOVU_AI_TRACE_PATH: path });
  await restarted.ports.dispose({});
  const { rows: crashes } = await trace.reader.readCrashes();
  assert.equal(crashes.length, 1);
  assert.equal(crashes[0]?.launchId, launches[0]?.launchId);
  const { rows: samples } = await trace.reader.readResourceSamples();
  assert.ok(samples.some(sample => sample.pid === process.pid && (sample.rss ?? 0) > 0), "a process sample records its pid and RSS");
});

test("a wrapped failure keeps the cause and aggregate locations under one saved reference", async t => {
  const { path, boot } = fixture(t);
  const { ports, reporter } = await boot({ TOVU_AI_TRACE_PATH: path });
  function readRecord() { return new TypeError("private input"); }
  function readIndex() { return new RangeError("private index"); }
  const error = new AggregateError([readIndex()], "Page unavailable", { cause: readRecord() });
  const { errorId } = reporter.record({ error, step: "Render", operation: "public.home.render" });
  await ports.dispose({});
  const { events } = await readTestTrace({ path, incidentId: errorId });
  const rows = events.filter(event => event.kind === "error");
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.error_id, errorId);
  const stack = String(rows[0]?.stack);
  assert.match(stack, /TypeError[\s\S]*readRecord/);
  assert.match(stack, /RangeError[\s\S]*readIndex/);
  assert.doesNotMatch(stack, /private input|private index/);
});

test("a rejected boot after site admission saves its cause before exit", async t => {
  const { reportFatalBootFailure } = await import("../../boot/process-error-guards.js");
  const { dir, boot } = fixture(t);
  const { reporter, ports } = await boot({ TOVU_RUNTIME_MODE: "production" }, dir);
  const exitCode = await new Promise<number>(exit => {
    reportFatalBootFailure({ error: new Error("Could not prepare the site") }, {
      incidents: { reporter, flush: () => ports.dispose({}) }, log: () => {}, exit,
    });
  });
  assert.equal(exitCode, 1);
  const file = openSqliteDatabase(join(dir, "failure-records", "errors.sqlite"), { readonly: true });
  try {
    assert.deepEqual(file.prepare("SELECT operation, message FROM errors").all(), [
      { operation: "server.boot", message: "Could not prepare the site" },
    ]);
  } finally { file.close(); }
});
