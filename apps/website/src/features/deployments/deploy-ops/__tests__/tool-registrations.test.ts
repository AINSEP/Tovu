// The shipped bundle includes hosting packages supplied by the selected Jini plugin subpaths.
import "#src/features/agent-plugins/__tests__/fixtures/composed-bundle-env";
import { bundledAgentPluginsDir } from "#src/platform/site-dir/index";
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildDeployOpsRegistrations } from "../tool-registrations.js";
import { bindDeployOpsRuntime } from "../run-ops.js";
import { waitForDeployOps } from "@jini-ai/devops/deploy";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import type { HttpRequest } from "@jini-ai/core/primitives";
import { fixture, execution } from "./example-ops-fixture.js";
import { AT } from "./module-fixture.js";

test("observation schemas accept bounded opaque and numeric run IDs and refuse path fragments", async () => {
  const f = await fixture();
  const tools = buildDeployOpsRegistrations(f.deps);
  for (const id of ["deployment_ops_status", "deployment_ops_logs", "deployment_ops_wait"]) {
    const schema = tools.find(tool => tool.descriptor.id === id)!.descriptor.inputSchema as any;
    assert.equal(schema.properties.runId.type, "string");
    const pattern = new RegExp(schema.properties.runId.pattern);
    for (const runId of ["dep-abc123", "550e8400-e29b-41d4-a716-446655440000", "42", "A" + "_".repeat(127)]) assert.equal(pattern.test(runId), true, runId);
    for (const runId of ["../x", "a/b", "a".repeat(129), "", "_abc", "-abc"]) assert.equal(pattern.test(runId), false, runId);
  }
  const deploy = tools.find(tool => tool.descriptor.id === "deployment_ops_deploy")!;
  assert.equal((deploy.descriptor.inputSchema as any).properties.ref.description, "Branch, tag or commit, as the platform supports; the hosting plugin's skill says which.");
});

for (const runId of ["dep-abc123", "550e8400-e29b-41d4-a716-446655440000", "42"]) {
  test(`deploy run ID ${runId} reaches status and wait unchanged`, async () => {
    const f = await fixture();
    const loaded = f.registry.get("example-host")!;
    const observed: string[] = [];
    const platform = { ...loaded, module: { ...loaded.module,
      deploy: async () => ({ platform: "example-host", target: "shop", started: true, summary: "Accepted", runId }),
      status: async (_ctx: unknown, input: { target: string; runId?: string }) => {
        assert.equal(input.runId, runId);
        observed.push(input.runId!);
        return { platform: "example-host", target: input.target, state: "healthy" as const, summary: "Deployed", items: [], checkedAt: AT };
      },
    } };
    f.deps.loadDeployOps = async () => ({ ...f.registry, get: () => platform });
    const tools = new Map(buildDeployOpsRegistrations(f.deps).map(tool => [tool.descriptor.id, tool]));
    const deployed = await tools.get("deployment_ops_deploy")!.handler(execution({ platform: "example-host", target: "shop" })) as { runId: string };
    assert.equal(deployed.runId, runId);
    const input = { platform: "example-host", target: "shop", runId: deployed.runId };
    assert.equal((await tools.get("deployment_ops_status")!.handler(execution(input)) as { state: string }).state, "healthy");
    const waited = await tools.get("deployment_ops_wait")!.handler(execution({ ...input, until: "finished", timeoutSeconds: 10 })) as { reached: boolean; polls: number };
    assert.equal(waited.reached, true);
    assert.equal(waited.polls, 1);
    assert.deepEqual(observed, [runId, runId]);
    assert.deepEqual(f.calls, []);
  });
}

test("five read-only tools, the deploy tool and the two secret writers are wired with platform enum from registry", async () => {
  const f = await fixture();
  const registrations = buildDeployOpsRegistrations(f.deps);
  assert.deepEqual(registrations.map(r => ({ id: r.descriptor.id, readOnly: r.descriptor.readOnly })), [
    { id: "deployment_ops_status", readOnly: true }, { id: "deployment_ops_logs", readOnly: true }, { id: "deployment_ops_wait", readOnly: true }, { id: "deployment_ops_list_targets", readOnly: true }, { id: "deployment_ops_deploy", readOnly: false },
    { id: "deployment_ops_list_secrets", readOnly: true }, { id: "deployment_ops_set_secret", readOnly: false }, { id: "deployment_ops_unset_secret", readOnly: false },
  ]);
  const secretTools = ["deployment_ops_list_secrets", "deployment_ops_set_secret", "deployment_ops_unset_secret"];
  for (const r of registrations) assert.deepEqual((r.descriptor.inputSchema as any).properties.platform.enum, secretTools.includes(r.descriptor.id) ? ["example-host"] : ["example-host", "example-observer", "example-pipeline"]);
});
test("secret tools advertise only platforms whose loaded adapter implements secrets", async () => {
  const f = await fixture();
  const tools = new Map(buildDeployOpsRegistrations(f.deps).map(r => [r.descriptor.id, r.descriptor]));
  for (const id of ["deployment_ops_list_secrets", "deployment_ops_set_secret", "deployment_ops_unset_secret"]) {
    assert.ok(tools.get(id)!.description);
    // Jini 0.7.43 puts unset_secret's platform list after its host-supplied first line, so the
    // list is pinned by exact text and count rather than by sitting at the end.
    assert.equal(tools.get(id)!.description!.split(" Platforms: example-host (Example Host).").length, 2);
    assert.doesNotMatch(tools.get(id)!.description!, /example-observer|Example Observer|example-pipeline|Example Pipeline/);
  }
  assert.ok(tools.get("deployment_ops_status")!.description);
  assert.match(tools.get("deployment_ops_status")!.description!, /Platforms: example-host \(Example Host\), example-observer \(Example Observer\), example-pipeline \(Example Pipeline\)\./);
  const observeOnly = { ...f.registry, list: () => f.registry.list().filter(p => p.descriptor.id === "example-observer") };
  const listSecrets = buildDeployOpsRegistrations({ ...f.deps, deployOpsRegistry: observeOnly }).find(r => r.descriptor.id === "deployment_ops_list_secrets")!.descriptor;
  assert.deepEqual((listSecrets.inputSchema as any).properties.platform.enum, []);
  assert.ok(listSecrets.description);
  assert.match(listSecrets.description, / Platforms: none available; enable a hosting plugin under Agent Plugins\.$/);
});
test("schemas follow a narrowed or empty loaded registry rather than bundled platform ids", async () => {
  const f = await fixture();
  const platform = { ...f.registry.get("example-host")!, descriptor: { ...f.registry.get("example-host")!.descriptor, id: "example", label: "Example" } };
  for (const platforms of [[platform], []]) {
    const registry = { ...f.registry, list: () => platforms };
    for (const r of buildDeployOpsRegistrations({ ...f.deps, deployOpsRegistry: registry })) {
      assert.deepEqual((r.descriptor.inputSchema as any).properties.platform.enum, platforms.length ? ["example"] : []);
    }
  }
});
test("every tool denies permission before registry or credential requests", async () => {
  const f = await fixture();
  let reads = 0;
  const deps = { ...f.deps, authorize: async () => ({ allowed: false, reason: "denied" }), loadDeployOps: async () => { reads++; return f.registry; } };
  for (const r of buildDeployOpsRegistrations(deps)) await assert.rejects(r.handler(execution({ platform: "example-host", target: "shop", until: "healthy" })), { message: `principal 'principal' is not authorized for '${["deployment_ops_deploy", "deployment_ops_set_secret", "deployment_ops_unset_secret"].includes(r.descriptor.id) ? "custom-credentials.write" : "custom-credentials.read"}' (denied)` });
  assert.deepEqual(f.calls, []); assert.equal(reads, 0);
});
test("handlers exercise status, logs and targets; invalid limits and timeouts are refused", async () => {
  const f = await fixture(); const tools = new Map(buildDeployOpsRegistrations(f.deps).map(r => [r.descriptor.id, r]));
  assert.deepEqual(await tools.get("deployment_ops_status")!.handler(execution({ platform: "example-host", target: "shop" })), { platform: "example-host", target: "shop", state: "unknown", summary: "0 instances: unknown", items: [], checkedAt: AT });
  assert.deepEqual(await tools.get("deployment_ops_logs")!.handler(execution({ platform: "example-host", target: "shop" })), { platform: "example-host", target: "shop", lines: [], truncated: false });
  assert.deepEqual(await tools.get("deployment_ops_list_targets")!.handler(execution({ platform: "example-host" })), { platform: "example-host", targets: [] });
  for (const limit of [0, 501, 1.5, "2"]) await assert.rejects(tools.get("deployment_ops_logs")!.handler(execution({ platform: "example-host", target: "shop", limit })), { message: "limit must be an integer from 1 to 500." });
  for (const timeoutSeconds of [9, 301, 10.5, "10"]) await assert.rejects(tools.get("deployment_ops_wait")!.handler(execution({ platform: "example-host", target: "shop", until: "healthy", timeoutSeconds })), { message: "timeoutSeconds must be an integer from 10 to 300." });
});
test("unsupported listing, unknown platforms and invalid handler input refuse before HTTP", async () => {
  const f = await fixture();
  const tools = new Map(buildDeployOpsRegistrations(f.deps).map(r => [r.descriptor.id, r]));
  for (const [id, input, message] of [
    ["deployment_ops_list_targets", { platform: "example-observer" }, "Deployment ops platform 'example-observer' does not support listing targets. Supply a target for deployment_ops_status."],
    ["deployment_ops_status", { platform: "missing", target: "shop" }, "Unknown deployment ops platform 'missing'. Choose: example-host, example-observer, example-pipeline."],
    ["deployment_ops_logs", { platform: "example-host", target: "" }, "target must be a non-empty string of at most 200 characters."],
    ["deployment_ops_status", { platform: "example-host", target: "shop", method: "POST" }, "Unexpected deployment ops input 'method'."],
    ["deployment_ops_wait", { platform: "example-host", target: "shop", until: "ready" }, "until must be 'healthy' or 'finished'."],
  ] as const) {
    await assert.rejects(tools.get(id)!.handler(execution(input)), { name: "ToolInputError", message });
  }
  assert.deepEqual(f.calls, []);
});
function fakeClock() { let now = 0; const sleeps: number[] = []; return { sleeps, now: () => now, sleep: async (ms: number) => { sleeps.push(ms); now += ms; } }; }
const status = (state: string) => ({ platform: "example", target: "shop", state, summary: state, items: [], checkedAt: AT });
test("wait reaches healthy on poll three with exact result and sleeps", async () => {
  const clock = fakeClock(); let polls = 0;
  assert.deepEqual(await waitForDeployOps({ deps: { status: async () => status(++polls === 3 ? "healthy" : "deploying") as any, clock }, until: "healthy" }, { timeoutSeconds: 25 }), { reached: true, waitedSeconds: 20, polls: 3, last: status("healthy") });
  assert.deepEqual(clock.sleeps, [10000, 10000]);
});
test("timeout returns false and never sleeps beyond its deadline; unknown is not finished", async () => {
  const clock = fakeClock();
  assert.deepEqual(await waitForDeployOps({ deps: { status: async () => status("unknown") as any, clock }, until: "finished" }, { timeoutSeconds: 25 }), { reached: false, waitedSeconds: 25, polls: 3, last: status("unknown") });
  assert.deepEqual(clock.sleeps, [10000, 10000, 5000]);
});
for (const state of ["healthy", "failing", "stopped"]) test(`finished recognizes terminal ${state}`, async () => {
  assert.deepEqual(await waitForDeployOps({ deps: { status: async () => status(state) as any, clock: fakeClock() }, until: "finished" }, { timeoutSeconds: 10 }), { reached: true, waitedSeconds: 0, polls: 1, last: status(state) });
});
test("abort stops waiting without another poll; already aborted calls never request", async () => {
  const controller = new AbortController(); let polls = 0;
  const clock = { now: () => 0, sleep: async () => { controller.abort(); } };
  await assert.rejects(waitForDeployOps({ deps: { status: async () => { polls++; return status("deploying") as any; }, clock }, until: "healthy" }, { timeoutSeconds: 10, signal: controller.signal }), { name: "ToolInputError", message: "Deployment ops wait was aborted." });
  assert.equal(polls, 1);
  const f = await fixture();
  await assert.rejects(buildDeployOpsRegistrations(f.deps)[2]!.handler(execution({ platform: "example-host", target: "shop", until: "healthy" }, controller.signal)), { name: "ToolInputError", message: "Deployment ops wait was aborted." });
  assert.deepEqual(f.calls, []);
});
test("wait cancels an in-flight poll promptly and starts no later requests", async () => {
  const controller = new AbortController();
  let received: AbortSignal | undefined; let polls = 0;
  const waiting = waitForDeployOps({ deps: { status: async signal => { received = signal; polls++; controller.abort(); return new Promise(() => {}); }, clock: fakeClock() }, until: "healthy" }, { timeoutSeconds: 10, signal: controller.signal });
  await assert.rejects(waiting, { name: "ToolInputError", message: "Deployment ops wait was aborted." });
  assert.equal(received!.aborted, true); assert.equal(polls, 1);
});
test("handler wait propagates signal, default poll interval, and returns actual observations", async () => {
  const f = await fixture(); let calls = 0; const clock = fakeClock();
  f.deps.deployOpsHttpClient = { send: async (request: any) => { f.calls.push(request); calls++; return { status: 200, headers: {}, bodyText: JSON.stringify([{ id: "m1", state: calls === 3 ? "running" : "starting" }]) }; } };
  const deps = { ...f.deps, waitClock: clock };
  const result = await buildDeployOpsRegistrations(deps)[2]!.handler(execution({ platform: "example-host", target: "shop", until: "healthy", timeoutSeconds: 25 }));
  assert.deepEqual(result, { reached: true, waitedSeconds: 20, polls: 3, last: { platform: "example-host", target: "shop", state: "healthy", summary: "1 instances: healthy", items: [{ id: "m1", state: "running" }], checkedAt: AT } });
  assert.deepEqual(clock.sleeps, [10000, 10000]); assert.equal(f.audit.entries.length, 3);
});
test("a stalled first poll still returns a timeout result at the deadline", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0; let received: AbortSignal | undefined;
  const initial = { ...status("unknown"), summary: "No status received before timeout." } as any;
  const waiting = waitForDeployOps({ deps: { initial, clock: { now: () => now, sleep: async () => { throw new Error("unexpected sleep"); } }, status: async signal => { received = signal; return new Promise(() => {}); } }, until: "healthy" }, { timeoutSeconds: 10 });
  now = 10000; t.mock.timers.tick(10000);
  assert.deepEqual(await waiting, { reached: false, waitedSeconds: 10, polls: 1, last: { platform: "example", target: "shop", state: "unknown", summary: "No status received before timeout.", items: [], checkedAt: AT } });
  assert.equal(received!.aborted, true);
});

test('missing deploy credential is returned as a card diagnostic before HTTP', async () => {
  const f = await fixture({ labels: [] });
  const status = buildDeployOpsRegistrations(f.deps).find(r => r.descriptor.id === 'deployment_ops_status')!;
  const result = await status.handler(execution({ platform: 'example-host', target: 'shop' })) as { credentialSetup: unknown };
  assert.deepEqual(result.credentialSetup, {
    setupToolId: 'credential_save', remedyToolId: 'credential_save', prefill: { kind: 'api', label: 'example-host', baseUrl: 'https://api.example-host.dev', category: 'ops' },
    hint: 'A missing or rejected credential may be fixed by saving it through the secure card.',
  });
  assert.deepEqual(f.calls, []);
});

test("hermetic catalog discovers platform enums from all bundled packages", async () => {
  const { getDeployOpsAgentToolCatalog } = await import("../agent-tools.js");
  const { readBundledDeployOpsDescriptors } = await import("../registry.js");
  const catalog = getDeployOpsAgentToolCatalog();
  const status = catalog.find(tool => tool.name === "deployment_ops_status")!;
  // Which vendors ship is the plugins' business; core proves the default reader is the bundled tree's.
  const bundled = readBundledDeployOpsDescriptors({ sourceRoot: bundledAgentPluginsDir() }).map(d => d.id);
  assert.ok(bundled.length > 0);
  assert.deepEqual((status.inputSchema.properties as { platform: { enum: string[] } }).platform.enum, bundled);
});

test("the catalog enumerates every platform of every package under the source root it reads", async () => {
  const { getDeployOpsAgentToolCatalog } = await import("../agent-tools.js");
  const { readBundledDeployOpsDescriptors } = await import("../registry.js");
  const sourceRoot = fileURLToPath(new URL("./fixtures/", import.meta.url));
  const catalog = getDeployOpsAgentToolCatalog(undefined, { readBundledDescriptors: () => readBundledDeployOpsDescriptors({ sourceRoot }) });
  const status = catalog.find(tool => tool.name === "deployment_ops_status")!;
  assert.deepEqual((status.inputSchema.properties as { platform: { enum: string[] } }).platform.enum, ["example-host", "example-observer", "example-pipeline"]);
  assert.match(status.description, /Platforms: example-host \(Example Host\), example-observer \(Example Observer\), example-pipeline \(Example Pipeline\)\./);
});

test("an unreadable bundled plugin tree yields a catalog with no platforms instead of failing module load", async () => {
  const { getDeployOpsAgentToolCatalog } = await import("../agent-tools.js");
  const roots: string[] = [];
  const catalog = getDeployOpsAgentToolCatalog(undefined, { readBundledDescriptors: ({ sourceRoot }) => { roots.push(sourceRoot); throw new Error("EACCES"); } });
  assert.deepEqual(roots, [bundledAgentPluginsDir()]);
  const status = catalog.find(tool => tool.name === "deployment_ops_status")!;
  assert.deepEqual((status.inputSchema.properties as { platform: { enum: string[] } }).platform.enum, []);
  assert.match(status.description, /Platforms: none available; enable a hosting plugin under Agent Plugins\./);
});

test("deploy transport forwards the response ceiling and signal and preserves transport truncation", async () => {
  const f = await fixture();
  const signal = new AbortController().signal;
  const sent: HttpRequest[] = [];
  const runtime = bindDeployOpsRuntime({ ...f.deps, deployOpsHttpClient: { send: async request => {
    sent.push(request);
    return { status: 200, headers: {}, bodyText: "clipped", bodyTruncated: true };
  } } });
  const result = await runtime.credentials.request({ workspaceId: "ws", label: "ops", method: "GET", url: "https://api.example-host.dev/v1/targets", maxResponseBytes: 1234 }, { signal });
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.maxResponseBytes, 1234);
  assert.equal(sent[0]?.signal, signal);
  assert.equal(result.bodyTruncated, true);
});

test("secret removal rechecks permission after the card before confirming or deleting", async () => {
  const f = await fixture();
  const events: string[] = [];
  let answered = false;
  const store = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const registrations = buildDeployOpsRegistrations({ ...f.deps,
    authorize: async ({ permission }) => { events.push(permission); return { allowed: !answered, reason: "denied" }; },
    deployOpsHttpClient: { send: async request => {
      events.push(request.method);
      return { status: 200, headers: {}, bodyText: JSON.stringify({ secrets: [{ name: "OLD_KEY", digest: "version-one" }] }) };
    } },
  }, { surfaceExchanges: store, assertChatDeleteAllowed: async () => {} });
  const unset = registrations.find(registration => registration.descriptor.id === "deployment_ops_unset_secret")!;
  await assert.rejects(unset.handler(execution({ platform: "example-host", target: "shop", name: "OLD_KEY" }), { emitSurface: async () => {
    events.push("card");
    answered = true;
    const exchangeId = store.findTypedAnswerTarget({ principalId: "principal", toolId: "deployment_ops_unset_secret" })!;
    assert.deepEqual(store.deliver({ exchangeId, principalId: "principal", params: { decision: "confirm" } }, { toolId: "deployment_ops_unset_secret" }), { ok: true });
  } }), /not authorized/);
  assert.deepEqual(events, ["custom-credentials.write", "GET", "card", "custom-credentials.write"]);
});
