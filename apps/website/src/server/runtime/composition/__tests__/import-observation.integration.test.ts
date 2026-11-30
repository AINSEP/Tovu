import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import test from "node:test";
import type { OperationTrackingInput, OperationTrackingOutcome, ObservabilityPort } from "@jini-ai/core/contracts/observability";
import { createNoopObservabilityPort } from "@jini-ai/core/contracts/observability";
import { PUBLISH_CONTENT_ARTIFACT_FORMAT_VERSION, stageBundle } from "@jini-ai/cms/publish/transfer";
import { CONTENT_HASH_VERSION } from "@jini-ai/cms/publish/content/content-hash";
import { PluginHookFailedError } from "@jini-ai/plugins/host";
import { DatabaseDiskSpaceError } from "@jini-ai/db/sqlite";
import { buildGatewayDeps } from "#src/contracts/core/gated-mutations/composition";
import { dispatchJsonRequest } from "#src/server/__tests__/helpers/in-process-http";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { routeApp } from "#src/server/inbound/admin-http/routes/publish-content/__tests__/route-fixture";
import { createRouteDeps } from "../app.js";
import { registerPublishContentImportRoutes } from "../modules/publish-content-import.js";

const BASE = "/api/admin/v1/workspaces/workspace-local/publish-content";

function recordingPort(_required: Record<string, never> = {}, { broken }: { broken?: "start" | "end" } = {}) {
  const scope = new AsyncLocalStorage<string>();
  const operations: Array<{ input: OperationTrackingInput; parent: string | undefined; ends: OperationTrackingOutcome[] }> = [];
  const port: ObservabilityPort = { ...createNoopObservabilityPort({}), trackOperation(input) {
    const entry = { input, parent: scope.getStore(), ends: [] as OperationTrackingOutcome[] };
    operations.push(entry);
    if (input.name === "site.import" && broken === "start") throw new Error("private-provider-canary");
    return { run: work => scope.run(input.name, work), end(outcome) {
      entry.ends.push(outcome);
      if (input.name === "site.import" && broken === "end") throw new Error("private-provider-canary");
    } };
  } };
  return { port, current: () => scope.getStore(), imports: () => operations.filter(entry => entry.input.name === "site.import") };
}

function fixture({ port }: { port: ObservabilityPort }, _optional = {}) {
  const base = createRouteDeps(), authorize = async () => ({ allowed: true, reason: "fixture" });
  const deps = { ...base, authorize, observability: port,
    gatedMutations: { gatewayDeps: buildGatewayDeps({ clock: base.clock, idGen: base.idGen, authorize }) } };
  const incidents = createRouteIncidentReporter();
  const app = routeApp(({ app, deps }) => registerPublishContentImportRoutes({ app, deps,
    errors: { ...incidents.errors, observability: port } }), deps);
  const post = ({ step, body }: { step: string; body: unknown }, _options = {}) =>
    dispatchJsonRequest(app, "POST", `${BASE}/import/${step}`, body);
  return { deps, incidents, post, app };
}

async function confirmed({ h }: { h: ReturnType<typeof fixture> }, { unsupportedFormat = false }: { unsupportedFormat?: boolean } = {}) {
  const staged = await stageBundle({ deps: { repo: h.deps.publishContentBundleRepo, clock: h.deps.clock, idGen: h.deps.idGen },
    input: { workspaceId: h.deps.workspaceId, sourcePrincipalId: "private-peer-canary",
      artifactFormatVersion: PUBLISH_CONTENT_ARTIFACT_FORMAT_VERSION + Number(unsupportedFormat), hashVersion: CONTENT_HASH_VERSION, entities: [], blobManifest: [] } });
  const plan = await h.post({ step: "plan", body: { bundleId: staged.bundleId } });
  assert.equal(plan.status, 200, JSON.stringify(plan.body));
  const planned = plan.body as { planId: string; planHash: string };
  const confirm = await h.post({ step: "confirm", body: { planId: planned.planId, planHash: planned.planHash } });
  assert.equal(confirm.status, 200, JSON.stringify(confirm.body));
  return { bundleId: staged.bundleId, confirmationToken: (confirm.body as { confirmationToken: string }).confirmationToken };
}

function assertImport({ observed, outcome }: { observed: ReturnType<typeof recordingPort>; outcome: OperationTrackingOutcome }, _optional = {}) {
  assert.deepEqual(observed.imports(), [{ input: { name: "site.import" }, parent: "http.route", ends: [outcome] }]);
}

test("content import scopes capabilities, restore-point capture and application until it settles", async () => {
  const observed = recordingPort(), h = fixture({ port: observed.port });
  const input = await confirmed({ h });
  assert.deepEqual(observed.imports(), [], "plan and confirm must not claim application work");
  const capabilities = h.deps.dbOps.getCapabilities.bind(h.deps.dbOps);
  const capture = h.deps.dbOps.captureRestorePoint.bind(h.deps.dbOps);
  h.deps.dbOps = { ...h.deps.dbOps, getCapabilities: async () => {
    assert.equal(observed.current(), "site.import"); return capabilities();
  }, captureRestorePoint: async args => {
    assert.equal(observed.current(), "site.import"); return capture(args);
  } };
  let release!: () => void, entered!: () => void, calls = 0;
  const held = new Promise<void>(resolve => { release = resolve; }), reached = new Promise<void>(resolve => { entered = resolve; });
  h.deps.publishContentApplyPort = { applyReport: async ({ restorePointId, report }) => {
    calls++; assert.equal(observed.current(), "site.import");
    assert.ok((await h.deps.restorePointsRepo.list()).some(row => row.id === restorePointId));
    entered(); await held;
    return { report, runId: "private-run-canary", changeSetIds: [], retiredChangeSetIds: [], repointChangeSetIds: [],
      menuLinksUpdated: 0, menuLinksNotUpdated: [], verificationProblems: [] };
  } };
  const running = h.post({ step: "execute", body: input });
  try {
    assert.equal(await Promise.race([reached.then(() => "apply"), running.then(() => "settled")]), "apply");
    assert.equal(observed.imports().length, 1);
    assert.deepEqual(observed.imports()[0]?.ends, []);
  } finally { release(); }
  const response = await running;
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal((response.body as { runId: string }).runId, "private-run-canary");
  assert.equal(calls, 1);
  assertImport({ observed, outcome: { outcome: "completed", failed: false } });
  assert.deepEqual(h.incidents.entries, []);
  assert.doesNotMatch(JSON.stringify(observed.imports()), /private-(peer|run)-canary|confirmationToken|bundleId/);
});

test("an expired import token keeps its exact refusal and ends once without an incident", async () => {
  const observed = recordingPort(), h = fixture({ port: observed.port });
  const response = await h.post({ step: "execute", body: { bundleId: "private-bundle-canary", confirmationToken: "private-token-canary" } });
  assert.deepEqual(response, { status: 409, body: { code: "TOKEN_EXPIRED", error: "confirmation token was not found" } });
  assertImport({ observed, outcome: { outcome: "refused", failed: false } });
  assert.deepEqual(h.incidents.entries, []);
  assert.deepEqual(h.incidents.reports, []);
  assert.doesNotMatch(JSON.stringify(observed.imports()), /private-(bundle|token)-canary/);
});

test("an unavailable restore point remains an import refusal before applying anything", async () => {
  const observed = recordingPort(), h = fixture({ port: observed.port });
  h.deps.dbOps = { ...h.deps.dbOps, getCapabilities: async () => ({ restorePoint: { costClass: "unavailable", kind: "file-snapshot" } }),
    captureRestorePoint: async () => { assert.fail("a refused import must never capture or apply"); } };
  const response = await h.post({ step: "execute", body: { bundleId: "b", confirmationToken: "t" } });
  assert.equal(response.status, 409);
  assert.equal((response.body as { code: string }).code, "RESTORE_POINT_UNAVAILABLE");
  assertImport({ observed, outcome: { outcome: "refused", failed: false } });
  assert.deepEqual(h.incidents.entries, []);
});

test("a returned whole-report refusal remains the route's result and is not labelled completed", async () => {
  const observed = recordingPort(), h = fixture({ port: observed.port }), input = await confirmed({ h });
  h.deps.publishContentApplyPort = { applyReport: async () => ({
    report: { refused: true, refusalReason: "private-refusal-canary", rows: [], applyOrder: [] },
    runId: "refused-run", changeSetIds: [], retiredChangeSetIds: [], repointChangeSetIds: [],
    menuLinksUpdated: 0, menuLinksNotUpdated: [], verificationProblems: [],
  }) };
  const response = await h.post({ step: "execute", body: input });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal((response.body as { report: { refused: boolean } }).report.refused, true);
  assertImport({ observed, outcome: { outcome: "refused", failed: false } });
  assert.doesNotMatch(JSON.stringify(observed.imports()), /private-refusal-canary/);
  assert.deepEqual(h.incidents.entries, []);
});

test("a verified refused plan is labelled refused when the real apply port omits the report", async () => {
  const observed = recordingPort(), h = fixture({ port: observed.port });
  const input = await confirmed({ h }, { unsupportedFormat: true });
  const response = await h.post({ step: "execute", body: input });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const body = response.body as { runId: string; report?: unknown };
  assert.equal(body.report, undefined, "preserve the real abandoned-run response shape");
  const run = await h.deps.publishContentRunRepo.findById({ workspaceId: h.deps.workspaceId, id: body.runId });
  assert.ok(run);
  assert.equal(run.phase, "abandoned");
  assertImport({ observed, outcome: { outcome: "refused", failed: false } });
  assert.deepEqual(h.incidents.entries, []);
});

test("a plugin refusal keeps its 500 envelope and logs its cause once", async t => {
  const warnings = t.mock.method(console, "warn", () => {});
  const observed = recordingPort(), h = fixture({ port: observed.port }), input = await confirmed({ h });
  h.deps.publishContentApplyPort = { applyReport: async () => {
    throw new PluginHookFailedError("seo", "private-plugin-failure-canary", { refusedItemRef: "post:p-2" });
  } };
  const response = await h.post({ step: "execute", body: input });
  assert.equal(response.status, 500);
  assert.equal((response.body as { code: string }).code, "PLUGIN_HOOK_FAILED");
  assertImport({ observed, outcome: { outcome: "failed", failed: true } });
  assert.equal(warnings.mock.calls.filter(call => String(call.arguments[0]).includes("hook refused a request")).length, 1);
  assert.deepEqual(h.incidents.entries, [], "the existing plugin envelope retains incident ownership");
  assert.doesNotMatch(JSON.stringify(response.body), /private-plugin-failure-canary/);
});

test("a full disk preserves the shared 507 refusal without failing the import operation", async () => {
  const observed = recordingPort(), h = fixture({ port: observed.port }), input = await confirmed({ h });
  const error = new DatabaseDiskSpaceError({ freeBytes: 0, requiredBytes: 1024 });
  // The memory adapter's methods live on its prototype; spreading it alone drops getCapabilities.
  h.deps.dbOps = { ...h.deps.dbOps, getCapabilities: h.deps.dbOps.getCapabilities.bind(h.deps.dbOps),
    captureRestorePoint: async () => { throw error; } };
  const response = await h.post({ step: "execute", body: input });
  assert.deepEqual(response, { status: 507, body: { code: "INSUFFICIENT_STORAGE", error: error.message } });
  assertImport({ observed, outcome: { outcome: "refused", failed: false } });
  assert.deepEqual(h.incidents.entries, []);
  assert.deepEqual(h.incidents.reports, []);
});

for (const phase of ["capabilities", "apply"] as const) {
  test(`an import ${phase} failure preserves the original error for one route incident`, async () => {
    const observed = recordingPort(), h = fixture({ port: observed.port }), failure = new Error("private-import-failure-canary");
    const input = phase === "apply" ? await confirmed({ h }) : { bundleId: "b", confirmationToken: "t" };
    if (phase === "capabilities") h.deps.dbOps = { ...h.deps.dbOps, getCapabilities: async () => { throw failure; } };
    else h.deps.publishContentApplyPort = { applyReport: async () => { throw failure; } };
    const response = await h.post({ step: "execute", body: input });
    assert.equal(response.status, 500);
    assertImport({ observed, outcome: { outcome: "failed", failed: true } });
    assert.equal(h.incidents.entries.length, 1);
    assert.equal(h.incidents.reports.length, 1);
    assert.equal(h.incidents.reports[0]?.error, failure);
    assert.equal((response.body as { errorId: string }).errorId, h.incidents.entries[0]?.meta?.errorId);
    assert.doesNotMatch(JSON.stringify(response.body), /private-import-failure-canary/);
  });
}

for (const broken of ["start", "end"] as const) {
  test(`an import provider ${broken} failure cannot replace the ceremony refusal or repeat work`, async () => {
    const observed = recordingPort({}, { broken }), h = fixture({ port: observed.port });
    let calls = 0;
    const capabilities = h.deps.dbOps.getCapabilities.bind(h.deps.dbOps);
    h.deps.dbOps = { ...h.deps.dbOps, getCapabilities: async () => { calls++; return capabilities(); } };
    const response = await h.post({ step: "execute", body: { bundleId: "b", confirmationToken: "t" } });
    assert.deepEqual(response, { status: 409, body: { code: "TOKEN_EXPIRED", error: "confirmation token was not found" } });
    assert.equal(calls, 1);
    assert.equal(observed.imports().length, 1);
    assert.deepEqual(h.incidents.entries, []);
  });
}

for (const mode of ["start", "end", "disabled"] as const) {
  test(`import telemetry ${mode} preserves a successful application and runs it once`, async () => {
    const observed = mode === "disabled" ? recordingPort() : recordingPort({}, { broken: mode });
    const h = fixture({ port: mode === "disabled" ? createNoopObservabilityPort({}) : observed.port });
    const input = await confirmed({ h });
    let calls = 0;
    h.deps.publishContentApplyPort = { applyReport: async ({ report }) => {
      calls++;
      return { report, runId: "run-once", changeSetIds: [], retiredChangeSetIds: [], repointChangeSetIds: [],
        menuLinksUpdated: 0, menuLinksNotUpdated: [], verificationProblems: [] };
    } };
    const response = await h.post({ step: "execute", body: input });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.equal((response.body as { runId: string }).runId, "run-once");
    assert.equal(calls, 1);
    assert.equal(observed.imports().length, mode === "disabled" ? 0 : 1);
    assert.deepEqual(h.incidents.entries, []);
  });
}

for (const broken of ["start", "end"] as const) {
  test(`an import provider ${broken} failure preserves the original application incident`, async () => {
    const observed = recordingPort({}, { broken }), h = fixture({ port: observed.port });
    const failure = new Error("private-application-canary");
    let calls = 0;
    h.deps.dbOps = { ...h.deps.dbOps, getCapabilities: async () => { calls++; throw failure; } };
    const response = await h.post({ step: "execute", body: { bundleId: "b", confirmationToken: "t" } });
    assert.equal(response.status, 500);
    assert.equal(calls, 1);
    assert.equal(observed.imports().length, 1);
    assert.equal(h.incidents.entries.length, 1);
    assert.equal(h.incidents.reports.length, 1);
    assert.equal(h.incidents.reports[0]?.error, failure);
    assert.equal((response.body as { errorId: string }).errorId, h.incidents.entries[0]?.meta?.errorId);
    assert.doesNotMatch(JSON.stringify(response.body), /private-(application|provider)-canary/);
  });
}

test("two sites send their named import operations only to their own provider", async () => {
  const first = recordingPort(), second = recordingPort();
  const a = fixture({ port: first.port }), b = fixture({ port: second.port });
  const body = { bundleId: "b", confirmationToken: "t" };
  assert.equal((await a.post({ step: "execute", body })).status, 409);
  assert.equal(first.imports().length, 1);
  assert.equal(second.imports().length, 0);
  assert.equal((await b.post({ step: "execute", body })).status, 409);
  assert.equal(first.imports().length, 1);
  assert.equal(second.imports().length, 1);
});

test("import admission refusals never start named application work", async () => {
  const observed = recordingPort(), h = fixture({ port: observed.port });
  assert.equal((await h.post({ step: "execute", body: {} })).status, 400);
  assert.equal((await dispatchJsonRequest(h.app, "POST", `${BASE.replace("/workspace-local/", "/another-site/")}/import/execute`,
    { bundleId: "b", confirmationToken: "t" })).status, 404);
  h.deps.gatedMutations.gatewayDeps.authorize = async () => ({ allowed: false, reason: "fixture" });
  assert.equal((await h.post({ step: "execute", body: { bundleId: "b", confirmationToken: "t" } })).status, 403);
  assert.deepEqual(observed.imports(), []);
  assert.deepEqual(h.incidents.entries, []);
});
