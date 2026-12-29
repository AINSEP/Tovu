import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
/** Regression for serve's bundled charts warning: exercise activation, admission and failure isolation. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createApp, createRouteDeps } from "../app.js";
import { dispatchHttpRequest } from "#src/server/__tests__/helpers/in-process-http";
import { createSystemClock } from "@jini-ai/platform/system";
import { InMemoryPluginActivationRepo } from "@jini-ai/plugins/host";
import { composePluginRuntime } from "../plugin-runtime.js";
import { RECHARTS_BROWSER_APPROVAL, RECHARTS_RUNTIME_SOURCE } from "#plugin-adapters/default-chart";

// Written before updating the approval. The old pin names an absent next.2 payload, so the
// no-warning and admitted-provider assertions fail with the lockfile's next.3 installation.
test("the locked bundled chart initializes once without warnings, and repeated reads use the admitted snapshot", async t => {
  const warnings = t.mock.method(console, "warn", () => {});
  const repo = new InMemoryPluginActivationRepo();
  let imports = 0;
  const runtime = composePluginRuntime({ workspaceId: "serve-regression", clock: createSystemClock(), activationRepo: repo,
    sources: [{ ...RECHARTS_RUNTIME_SOURCE, importModule: async () => { imports++; return RECHARTS_RUNTIME_SOURCE.importModule(); } }],
    browserProviderApprovals: [RECHARTS_BROWSER_APPROVAL], bundledEnabledIds: ["charts-recharts"] });
  t.after(() => runtime.dispose({}));
  await runtime.attachEnabledPluginsAtBoot();
  assert.deepEqual(warnings.mock.calls, [], "bundled admission must succeed with the locked package");
  assert.equal((await repo.getActivation({ workspaceId: "serve-regression", pluginId: "charts-recharts" }))?.enabled, true);
  const snapshot = runtime.browserProviders({});
  assert.equal(snapshot.providers[0]?.declaration.id, "plugin.recharts");
  for (let request = 0; request < 3; request++) assert.deepEqual(runtime.browserProviders({}), snapshot);
  assert.equal(imports, 1, "reading charts never initializes the plugin again");
});

test("a missing bundled payload settles boot without an activation or repeated initialization on reads", async t => {
  const dir = mkdtempSync(path.join(tmpdir(), "tovu-chart-boot-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const warnings = t.mock.method(console, "warn", () => {});
  const repo = new InMemoryPluginActivationRepo();
  let imports = 0;
  const runtime = composePluginRuntime({ workspaceId: "serve-regression", clock: createSystemClock(), activationRepo: repo,
    sources: [{ ...RECHARTS_RUNTIME_SOURCE, sourceDir: path.join(dir, "missing"), entryPath: path.join(dir, "missing/server/index.mjs"),
      importModule: async () => { imports++; return RECHARTS_RUNTIME_SOURCE.importModule(); } }],
    browserProviderApprovals: [RECHARTS_BROWSER_APPROVAL], bundledEnabledIds: ["charts-recharts"] });
  t.after(() => runtime.dispose({}));
  const pluginRuntimeReady = runtime.attachEnabledPluginsAtBoot();
  await pluginRuntimeReady;
  assert.equal(await repo.getActivation({ workspaceId: "serve-regression", pluginId: "charts-recharts" }), null);
  assert.equal(warnings.mock.calls.length, 1, "one failed boot attempt, with no request-driven retry");
  for (let request = 0; request < 3; request++) assert.deepEqual(runtime.browserProviders({}).providers, []);
  assert.equal(imports, 0, "unverified bytes are never imported");
  assert.equal(warnings.mock.calls.length, 1);
  // A failed chart default must not become a per-request readiness barrier. Exercise the
  // real HTTP composition, with this failed runtime's readiness and browser snapshot.
  const deps = createRouteDeps();
  await deps.pluginRuntimeReady;
  deps.pluginRuntimeReady = pluginRuntimeReady;
  deps.browserProviders = runtime.browserProviders;
  const bootWork: Promise<void>[] = [];
  const app = createApp(deps, { onBootWork: ({ work }) => bootWork.push(work) });
  try {
    for (let request = 0; request < 2; request++) {
      const response = await dispatchHttpRequest({ app, method: "GET", url: "/healthz" });
      assert.equal(response.status, 200);
    }
  } finally {
    await Promise.allSettled(bootWork);
  }
  assert.equal(imports, 0);
});
