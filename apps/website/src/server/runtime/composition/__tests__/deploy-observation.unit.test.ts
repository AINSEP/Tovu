import assert from "node:assert/strict";
import test from "node:test";
import type { OperationTrackingInput, OperationTrackingOutcome, ObservabilityPort } from "@jini-ai/core/contracts/observability";
import { createNoopObservabilityPort } from "@jini-ai/core/contracts/observability";
import type { DeployOpsDeployResult } from "@jini-ai/devops/deploy";
import { bindDeployOpsRuntime, runDeploy, type DeployOpsToolDeps } from "../../../../features/deployments/deploy-ops/run-ops.js";
import { fixture, execution } from "../../../../features/deployments/deploy-ops/__tests__/example-ops-fixture.js";
import { buildDeployOpsRegistrations } from "../../../../features/deployments/deploy-ops/tool-registrations.js";

function recordingPort(_required: Record<string, never> = {}, _optional = {}) {
  const starts: OperationTrackingInput[] = [], ends: OperationTrackingOutcome[] = [], reports: unknown[] = [];
  let inside = false;
  const port: ObservabilityPort = { ...createNoopObservabilityPort({}), reportError: report => { reports.push(report); },
    trackOperation: input => {
      starts.push(input);
      return { run: work => { inside = true; try { return work(); } finally { inside = false; } }, end: outcome => { ends.push(outcome); } };
    } };
  return { port, starts, ends, reports, inside: () => inside };
}

const result: DeployOpsDeployResult = { platform: "example-host", target: "private-target", started: true, summary: "accepted" };

test("the deploy binding scopes dispatch once and labels acceptance without exporting deployment inputs", async () => {
  const observed = recordingPort();
  const runtime = bindDeployOpsRuntime({ workspaceId: "private-site", observability: observed.port } as DeployOpsToolDeps);
  assert.ok(runtime.observeDeploy, "the P4 reporter now exists; deploy observation must be bound");
  let calls = 0;
  const actual = await runtime.observeDeploy({ providerId: "private-provider", work: async () => {
    calls++;
    assert.equal(observed.inside(), true);
    return result;
  } });
  assert.equal(actual, result);
  assert.equal(calls, 1);
  assert.deepEqual(observed.starts, [{ name: "site.deploy" }]);
  assert.deepEqual(observed.ends, [{ outcome: "accepted", failed: false }]);
  assert.deepEqual(observed.reports, []);
});

test("a deployment that is not started retains its result and ends as not_started", async () => {
  const observed = recordingPort();
  const runtime = bindDeployOpsRuntime({ workspaceId: "w", observability: observed.port } as DeployOpsToolDeps);
  assert.ok(runtime.observeDeploy);
  const declined = { ...result, started: false };
  assert.equal(await runtime.observeDeploy({ work: async () => declined }), declined);
  assert.deepEqual(observed.ends, [{ outcome: "not_started", failed: true }]);
});

test("deploy observation rethrows the original failure for the owning reporter and ends once", async () => {
  const observed = recordingPort();
  const runtime = bindDeployOpsRuntime({ workspaceId: "w", observability: observed.port } as DeployOpsToolDeps);
  assert.ok(runtime.observeDeploy);
  const failure = new Error("private-deployment-canary");
  await assert.rejects(runtime.observeDeploy({ work: async () => { throw failure; } }), error => error === failure);
  assert.deepEqual(observed.ends, [{ outcome: "failed", failed: true }]);
  assert.deepEqual(observed.reports, [], "the existing caller's P4 reporter owns the incident");
});

test("the real deploy runner observes an already cancelled dispatch without loading a provider", async () => {
  const observed = recordingPort();
  const f = await fixture();
  let loaded = 0;
  const deps = { ...f.deps, observability: observed.port, loadDeployOps: async () => { loaded++; return f.registry; } };
  await assert.rejects(runDeploy({ deps, input: { platform: "example-host", target: "private-target" } },
    { signal: AbortSignal.abort() }), { name: "ToolInputError" });
  assert.equal(loaded, 0);
  assert.deepEqual(observed.starts, [{ name: "site.deploy" }]);
  assert.deepEqual(observed.ends, [{ outcome: "cancelled", failed: false }]);
});

test("the real deploy runner includes a registry failure and preserves the thrown object", async () => {
  const observed = recordingPort();
  const f = await fixture(), failure = new Error("private-registry-canary");
  const deps = { ...f.deps, observability: observed.port, loadDeployOps: async () => { throw failure; } };
  await assert.rejects(runDeploy({ deps, input: { platform: "private-provider", target: "private-target" } }), error => error === failure);
  assert.deepEqual(observed.starts, [{ name: "site.deploy" }]);
  assert.deepEqual(observed.ends, [{ outcome: "failed", failed: true }]);
  assert.deepEqual(observed.reports, []);
});

for (const broken of ["start", "end"] as const) {
  test(`a deploy telemetry ${broken} failure cannot replace accepted dispatch or repeat work`, async () => {
    let calls = 0;
    const observability: ObservabilityPort = { ...createNoopObservabilityPort({}), trackOperation() {
      if (broken === "start") throw new Error("private-provider-canary");
      return { run: work => work(), end() { throw new Error("private-provider-canary"); } };
    } };
    const runtime = bindDeployOpsRuntime({ workspaceId: "w", observability } as DeployOpsToolDeps);
    assert.ok(runtime.observeDeploy);
    assert.equal(await runtime.observeDeploy({ work: async () => { calls++; return result; } }), result);
    assert.equal(calls, 1);
  });
}

test("a deploy binding without a provider still dispatches and preserves failures", async () => {
  const runtime = bindDeployOpsRuntime({ workspaceId: "w" } as DeployOpsToolDeps);
  assert.ok(runtime.observeDeploy);
  assert.equal(await runtime.observeDeploy({ work: async () => result }), result);
  const failure = new Error("dispatch failed");
  await assert.rejects(runtime.observeDeploy({ work: async () => { throw failure; } }), error => error === failure);
});

for (const caller of ["direct", "tool"] as const) {
  test(`the ${caller} deploy entry point scopes one real dispatch until the adapter settles`, async () => {
    const observed = recordingPort(), f = await fixture();
    const loaded = f.registry.get("example-host");
    assert.ok(loaded);
    let release!: () => void, entered!: () => void, calls = 0;
    const held = new Promise<void>(resolve => { release = resolve; });
    const reached = new Promise<void>(resolve => { entered = resolve; });
    const platform = { ...loaded, module: { ...loaded.module, deploy: async () => {
      calls++;
      entered();
      await held;
      return result;
    } } };
    const registry = { ...f.registry, get: (id: string) => id === "example-host" ? platform : undefined, list: () => [platform] };
    const deps = { ...f.deps, observability: observed.port, deployOpsRegistry: registry, loadDeployOps: async () => registry };
    const input = { platform: "example-host", target: "private-target", ref: "private-ref" };
    const tool = buildDeployOpsRegistrations(deps).find(entry => entry.descriptor.id === "deployment_ops_deploy");
    assert.ok(tool);
    const running = caller === "direct" ? runDeploy({ deps, input }) : tool.handler(execution(input));
    // Race against failure too, so a regression that refuses before the adapter cannot hang the test.
    const stage = await Promise.race([reached.then(() => "adapter"), running.then(() => "settled")]);
    try {
      assert.equal(stage, "adapter", "dispatch must reach the adapter before settling");
      assert.deepEqual(observed.starts, [{ name: "site.deploy" }]);
      assert.deepEqual(observed.ends, []);
    } finally { release(); }
    assert.deepEqual(await running, result);
    assert.equal(calls, 1);
    assert.deepEqual(observed.ends, [{ outcome: "accepted", failed: false }]);
    assert.deepEqual(observed.reports, []);
  });
}
