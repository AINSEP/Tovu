import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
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
  async function boot(env: NodeJS.ProcessEnv) {
    const runtime = composePluginRuntime({ workspaceId: "ws", clock, activationRepo: new InMemoryPluginActivationRepo(), sources: [] });
    const ports = await bootProviderPlugins({
      runtime, serviceName: "tovu", consent: () => false, consentRevision: () => 0,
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
