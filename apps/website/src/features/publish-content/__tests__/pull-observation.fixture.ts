import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { createToolRegistry, type SurfaceEmission } from "@jini-ai/core";
import { createNoopObservabilityPort, type ErrorReport, type ObservabilityPort, type OperationTrackingInput, type OperationTrackingOutcome } from "@jini-ai/core/contracts/observability";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { createTracker } from "@jini-ai/diagnostics/observability/node";
import { createSurfaceExchangeStore, SURFACE_EXCHANGE_ID_PARAM } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createAssistantToolExecutor } from "#src/assistant/tool-recovery-preset";
import { createTovuErrorReporter } from "#src/server/runtime/composition/error-reporter";
import { buildPublishContentRegistrations } from "../tool-registrations.js";
import { fixture, packed, OWNER } from "./pull-tool-fixture.js";

export const EXECUTE = "publish_content_execute_pull";
export const PLAN = "publish_content_plan_pull";

function recordingProvider(_required = {}, { broken }: { broken?: "start" | "end" } = {}) {
  const scope = new AsyncLocalStorage<string>();
  const operations: Array<{ input: OperationTrackingInput; parent: string | undefined; ends: OperationTrackingOutcome[] }> = [];
  const reports: ErrorReport[] = [];
  const port: ObservabilityPort = { ...createNoopObservabilityPort({}), reportError: report => { reports.push(report); }, trackOperation(input) {
    const entry = { input, parent: scope.getStore(), ends: [] as OperationTrackingOutcome[] };
    operations.push(entry);
    if (input.name === "site.import" && broken === "start") throw new Error("private-provider-canary");
    return { run: work => scope.run(input.name, work), end(outcome) {
      entry.ends.push(outcome);
      if (input.name === "site.import" && broken === "end") throw new Error("private-provider-canary");
    } };
  } };
  return { port, reports, current: () => scope.getStore(), imports: () => operations.filter(entry => entry.input.name === "site.import") };
}

/** Delegates to the real reporter while exposing the value reaching the owning boundary. */
function reporterProbe({ reporter, originals }: { reporter: ErrorReporter; originals: unknown[] }, _optional = {}): ErrorReporter {
  return { record: (required, optional) => { originals.push(required.error); return reporter.record(required, optional); },
    describe: (required, optional) => { originals.push(required.error); return reporter.describe(required, optional); } };
}

export async function pullObservationFixture(_required = {}, { broken, disabled = false, unconfigured = false }: { broken?: "start" | "end"; disabled?: boolean; unconfigured?: boolean } = {}) {
  const f = await fixture([packed("private-item-canary", "private-title-canary")]);
  const observed = recordingProvider({}, { broken }), logs: unknown[] = [], originals: unknown[] = [], effects: string[] = [];
  const effectScopes: Array<string | undefined> = [];
  const observability = disabled ? createNoopObservabilityPort({}) : observed.port;
  const tracker = createTracker({ observability }, { warn: () => {} });
  const reporter = reporterProbe({ originals, reporter: createTovuErrorReporter({ tracker, clock: f.deps.clock, versions: { app: "test", jini: "0.x" },
    logger: { warn: (...args) => { logs.push(args); }, error: (...args) => { logs.push(args); } } }) });
  const deps = { ...f.deps, ...(unconfigured ? {} : { observability }) };
  const capture = deps.dbOps.captureRestorePoint;
  deps.dbOps = { ...deps.dbOps, captureRestorePoint: async required => {
    effects.push("capture"); effectScopes.push(observed.current()); return capture(required);
  } };
  const apply = deps.publishContentApplyPort.applyReport;
  deps.publishContentApplyPort = { applyReport: async required => {
    effects.push("apply"); effectScopes.push(observed.current()); return apply(required);
  } };
  const surfaceExchanges = createSurfaceExchangeStore({ clock: deps.clock, scheduler: createTimeoutScheduler({}), idGenerator: deps.idGen, defaultChannel: "mcp-ui" });
  const registrations = buildPublishContentRegistrations({ routeDeps: deps, surfaces: { surfaceExchanges } });
  const registry = createToolRegistry({});
  for (const registration of registrations) registry.register(registration);
  const executor = createAssistantToolExecutor({ registry, surfaceExchanges, reporter, observability });
  const call = ({ toolId, input }: { toolId: string; input: unknown }, { onSurface }: { onSurface?: (surface: SurfaceEmission) => Promise<void> } = {}) =>
    executor.execute({ principal: { id: OWNER }, run: { id: "private-run-canary" }, toolId, input }, { ...(onSurface ? { emitSurface: onSurface } : {}) });
  const plan = await call({ toolId: PLAN, input: { peerId: "live" } });
  assert.equal(plan.status, "completed", JSON.stringify(plan));
  const bundleId = (plan.output as { bundleId: string }).bundleId;
  assert.deepEqual(observed.imports(), [], "planning never applies content");
  return { ...f, deps, registrations, call, bundleId, surfaceExchanges, effects, effectScopes, observed, logs, originals };
}

export function answerPull({ h, surface, decision }: { h: Awaited<ReturnType<typeof pullObservationFixture>>; surface: SurfaceEmission; decision: "confirm" | "cancel" }, _optional = {}) {
  const html = (surface.payload.resource as { resource: { text: string } }).resource.text;
  const match = html.match(new RegExp(`${SURFACE_EXCHANGE_ID_PARAM}"\\s*:\\s*"([^"]+)"`));
  assert.ok(match, "the real confirmation surface must carry an exchange");
  assert.deepEqual(h.surfaceExchanges.deliver({ exchangeId: match[1]!, principalId: OWNER, params: { decision } }, { toolId: EXECUTE }), { ok: true });
}

export async function executePull({ h }: { h: Awaited<ReturnType<typeof pullObservationFixture>> }, { decision = "confirm" }: { decision?: "confirm" | "cancel" } = {}) {
  return h.call({ toolId: EXECUTE, input: { bundleId: h.bundleId } }, { onSurface: async surface => {
    assert.deepEqual(h.observed.imports(), [], "a displayed confirmation is not an import");
    answerPull({ h, surface, decision });
  } });
}

export function assertImport({ h, outcome }: { h: Awaited<ReturnType<typeof pullObservationFixture>>; outcome: OperationTrackingOutcome }, _optional = {}) {
  assert.deepEqual(h.observed.imports(), [{ input: { name: "site.import" }, parent: "tool.call", ends: [outcome] }]);
  assert.doesNotMatch(JSON.stringify(h.observed.imports()), /private-|bundleId|confirmationToken|peerId|title|principal/);
}
