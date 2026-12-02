/** Tovu's host projection composes real Jini state with fake detection effects. */
import assert from "node:assert/strict";
import test from "node:test";
import { AGENT_DEFS, createNativeAgentRuntime } from "@jini-ai/agent-runtime";
import type { DetectedAgent } from "@jini-ai/core/contracts/site/agent-runtime";
import { modelReasoningOptions } from "@jini-ai/agent-runtime/model-selection";
import { MODEL_NEGATIVE_TTL_MS } from "@jini-ai/agent-runtime/model-discovery";
import { createAssistantAgentInventory, createAssistantDetectionCache, type AssistantAgentDefs } from "../agents.js";

/** Keeps PATH absent; the injected probe supplies data without launching any native CLI. */
function inventoryFor(model: string) {
  const runtime = createNativeAgentRuntime({ env: { PATH: "/missing", HOME: "/missing" } });
  let probes = 0;
  const inventory = createAssistantAgentInventory({ runtime,
    detector: (input, options = {}) => runtime.detectAgents(input, { ...options,
      probeAgent: async ({ def }) => {
        probes++;
        return { ...def, available: true, path: "/fake/cli", models: [{ id: model, label: model }], modelsSource: "live" } as DetectedAgent;
      },
    }),
  });
  return { inventory, runtime, calls: () => probes };
}

test("owned inventories share settings/chat results within one host while two hosts stay isolated", async () => {
  const a = inventoryFor("model-a"); const b = inventoryFor("model-b");
  try {
    await a.inventory.listDetectedAssistantAgents();
    await b.inventory.listDetectedAssistantAgents();
    const aAgents = await a.inventory.listAssistantAgents({}, { waitForProbe: true });
    const bAgents = await b.inventory.listAssistantAgents({}, { waitForProbe: true });
    assert.deepEqual(aAgents.find(agent => agent.id === "kimi")?.models, [{ id: "model-a", label: "model-a" }]);
    assert.deepEqual(bAgents.find(agent => agent.id === "kimi")?.models, [{ id: "model-b", label: "model-b" }]);
    assert.deepEqual((await a.inventory.listDetectedAssistantAgents()).find(agent => agent.id === "kimi")?.models,
      aAgents.find(agent => agent.id === "kimi")?.models);
    assert.equal(a.calls(), AGENT_DEFS.length);
    assert.equal(b.calls(), AGENT_DEFS.length);
    assert.notEqual(a.runtime.state, b.runtime.state);
    await a.inventory.rescanAssistantAgents({}, { waitForProbe: true });
    assert.equal(a.calls(), AGENT_DEFS.length * 2);
    assert.equal(b.calls(), AGENT_DEFS.length);
    a.runtime.state.capabilities.set("kimi", { host: true });
    b.runtime.state.capabilities.set("kimi", { host: false });
    await a.inventory.dispose({});
    assert.equal(a.runtime.state.detections.size, 0);
    assert.equal(a.runtime.state.capabilities.size, 0);
    assert.deepEqual(b.runtime.state.capabilities.get("kimi"), { host: false });
  } finally { await Promise.all([a.inventory.dispose({}), b.inventory.dispose({})]); }
});

test("inventory disposal drains a queued background scan before clearing its runtime", async () => {
  const runtime = createNativeAgentRuntime({ env: { PATH: "/missing", HOME: "/missing" } });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const inventory = createAssistantAgentInventory({ runtime, detector: async () => {
    started(); await gate;
    runtime.state.capabilities.set("late-write", { host: true });
    return [];
  } });
  await inventory.listDetectedAssistantAgents();
  const disposal = inventory.dispose({});
  await ready;
  release();
  await disposal;
  assert.equal(runtime.state.capabilities.size, 0);
  await assert.rejects(runtime.detectAgents({}), { name: "InvalidStateError", message: "Agent runtime is disposed" });
});

test("an injected def registry's failureHints bridge is projected only for the def that declares it", async () => {
  const runtime = createNativeAgentRuntime({ env: { PATH: "/missing", HOME: "/missing" } });
  const hints = [{ category: "auth" as const, patterns: ["Incorrect API key"], hint: "Replace the key and retry." }];
  const [first, second] = AGENT_DEFS;
  assert.ok(first && second, "the runtime ships at least two defs");
  const defs: AssistantAgentDefs = [{ ...first, failureHints: hints }, second];
  const inventory = createAssistantAgentInventory({ runtime, defs,
    detector: async () => defs.map(def => ({ ...def, available: false, models: def.fallbackModels, modelsSource: "fallback" }) as DetectedAgent) });
  try {
    const agents = await inventory.listAssistantAgents({}, { waitForProbe: true });
    assert.deepEqual(agents.map(agent => agent.id), [first.id, second.id], "only the injected registry is projected");
    assert.deepEqual(agents[0]?.failureHints, hints);
    assert.equal(Object.hasOwn(agents[1] ?? {}, "failureHints"), false, "a def without hints carries no failureHints key");
  } finally { await inventory.dispose({}); }
});

test("a non-waiting Rescan returns the retained inventory immediately while the forced scan is pending", async () => {
  const runtime = createNativeAgentRuntime({ env: { PATH: "/missing", HOME: "/missing" } });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let scans = 0;
  const inventory = createAssistantAgentInventory({ runtime, detector: async () => {
    scans++;
    if (scans === 1) return [];
    await gate;
    const [def] = AGENT_DEFS;
    assert.ok(def);
    return [{ ...def, available: false, models: def.fallbackModels, modelsSource: "fallback" } as DetectedAgent];
  } });
  try {
    await inventory.listAssistantAgents({}, { waitForProbe: true });
    const during = await inventory.rescanAssistantAgents({});
    assert.equal(inventory.assistantAgentDiscoveryPending({}), true, "the forced scan is still in flight");
    assert.deepEqual(during, [], "the retained (first-scan) inventory is returned without waiting");
    release();
    const after = await inventory.listAssistantAgents({}, { waitForProbe: true });
    assert.deepEqual(after.map(agent => agent.id), [AGENT_DEFS[0]?.id], "the forced scan's result replaces the retained one once settled");
    assert.equal(scans, 2, "Rescan forced exactly one additional scan");
  } finally { release(); await inventory.dispose({}); }
});

test("with no detector and no test prober, the inventory delegates to the runtime's own detector", async () => {
  // PATH points nowhere, so the runtime's real detection resolves every def as absent without spawning.
  const runtime = createNativeAgentRuntime({ env: { PATH: "/missing", HOME: "/missing" } });
  const inventory = createAssistantAgentInventory({ runtime });
  try {
    const agents = await inventory.listAssistantAgents({}, { waitForProbe: true });
    assert.ok(agents.length > 0);
    for (const agent of agents) {
      assert.equal(agent.available, false, `${agent.id} must be unavailable with an empty PATH`);
      assert.equal(agent.discoveryPending, false);
      assert.match(agent.diagnostic ?? "", /\S/, `${agent.id} must explain why it is unavailable`);
    }
    assert.ok(runtime.state.detections.size > 0, "the runtime's own detector recorded its detections");
  } finally { await inventory.dispose({}); }
});

test("site inventory retains per-model effort metadata and suffix ownership for the shared picker", async () => {
  const base = AGENT_DEFS.find(def => def.id === "codex");
  assert.ok(base);
  const high = [{ id: "high", label: "High" }];
  const advertised = [{ id: "default", label: "Default" }, { id: "low", label: "Low" }, ...high];
  const models = [
    { id: "narrowed", label: "Narrowed", reasoning: high },
    { id: "empty", label: "Empty", reasoning: [] },
    { id: "inherited", label: "Inherited" },
  ];
  const defs: AssistantAgentDefs = [
    { ...base, id: "effort", reasoningOptions: advertised, fallbackModels: models },
    { ...base, id: "suffix", reasoningInModelId: { levels: high }, fallbackModels: models },
  ];
  const runtime = createNativeAgentRuntime({ env: { PATH: "/missing", HOME: "/missing" } });
  const inventory = createAssistantAgentInventory({ runtime, defs,
    detector: async () => defs.map(def => ({ ...def, available: false, models: def.fallbackModels, modelsSource: "fallback" }) as DetectedAgent) });
  try {
    const initial = await inventory.listAssistantAgents();
    const settled = await inventory.listAssistantAgents({}, { waitForProbe: true });
    for (const agents of [initial, settled]) {
      const [effort, suffix] = agents;
      assert.ok(effort && suffix);
      assert.deepEqual(effort.models, models);
      assert.equal(Object.hasOwn(effort, "reasoningInModelId"), false);
      assert.deepEqual(modelReasoningOptions({ agent: effort, model: effort.models?.[0] }), [advertised[0], ...high]);
      assert.deepEqual(modelReasoningOptions({ agent: effort, model: effort.models?.[1] }), [advertised[0]]);
      assert.deepEqual(modelReasoningOptions({ agent: effort, model: effort.models?.[2] }), advertised);
      assert.deepEqual(suffix.reasoningInModelId, { levels: high });
      assert.deepEqual(modelReasoningOptions({ agent: suffix, model: suffix.models?.[0] }), []);
    }
  } finally { await inventory.dispose({}); }
});

test("detection refreshes at the earliest available catalog expiry and serves retained models during refresh", { timeout: 2_000 }, async (t) => {
  let now = Date.parse("2026-10-01T00:00:00.000Z");
  t.mock.method(Date, "now", () => now);
  const base = AGENT_DEFS.find(def => def.id === "claude");
  assert.ok(base);
  const defs: AssistantAgentDefs = [30_000, 10_000, 20_000].map(ttl => ({ ...base, id: `ttl-${ttl}` }));
  const runtime = createNativeAgentRuntime({ env: { PATH: "/missing", HOME: "/missing" } });
  const calls: { input: unknown; options: unknown }[] = [];
  const cache = createAssistantDetectionCache({ runtime, defs, detector: async (input, options) => {
    calls.push({ input, options });
    return defs.map((def, index): DetectedAgent => {
      const models = [{ id: `scan-${calls.length}`, label: "Discovered model" }];
      return { ...def, available: true, path: "/fake/cli", models, modelsSource: "live", modelCatalog: {
        models, source: "rpc", freshness: "fresh", coverage: "account", diagnostics: [], launchFingerprint: def.id,
        fetchedAt: new Date(now).toISOString(), expiresAt: new Date(now + [30_000, 10_000, 20_000][index]!).toISOString(),
      } };
    });
  } });
  try {
    await cache.read({});
    await cache.settled({});
    const first = await cache.read({});
    assert.deepEqual(first.map(agent => agent.models), Array(3).fill([{ id: "scan-1", label: "Discovered model" }]));
    now += 9_999;
    assert.strictEqual(await cache.read({}), first);
    assert.equal(cache.isPending({}), false, "no refresh before the earliest catalog expires");
    now++;
    assert.strictEqual(await cache.read({}), first, "the expiry-triggered request still serves retained models");
    assert.equal(cache.isPending({}), true);
    await cache.settled({});
    const refreshed = await cache.read({});
    assert.deepEqual(refreshed.map(agent => agent.models), Array(3).fill([{ id: "scan-2", label: "Discovered model" }]));
    assert.deepEqual(calls, [{ input: {}, options: { force: false } }, { input: {}, options: { force: false } }]);
  } finally { await cache.settled({}); await runtime.dispose({}); }
});

test("expired catalogs on unavailable agents do not expire available catalog-free detections", { timeout: 2_000 }, async (t) => {
  let now = Date.parse("2026-10-01T00:00:00.000Z");
  t.mock.method(Date, "now", () => now);
  const base = AGENT_DEFS.find(def => def.id === "claude");
  assert.ok(base);
  const defs: AssistantAgentDefs = [{ ...base, id: "offline" }, { ...base, id: "catalog-free" }];
  const runtime = createNativeAgentRuntime({ env: { PATH: "/missing", HOME: "/missing" } });
  let probes = 0;
  const cache = createAssistantDetectionCache({ runtime, defs, detector: async () => {
    probes++;
    const models = [{ id: "retained", label: "Retained" }];
    return defs.map((def): DetectedAgent => ({ ...def, available: def.id === "catalog-free", models, modelsSource: "fallback",
      ...(def.id === "offline" ? { modelCatalog: {
        models, source: "rpc", freshness: "fresh", coverage: "account", diagnostics: [], launchFingerprint: "offline",
        fetchedAt: "2026-09-01T00:00:00.000Z", expiresAt: "2026-09-01T00:01:00.000Z",
      } } : {}),
    }));
  } });
  try {
    await cache.read({});
    await cache.settled({});
    const first = await cache.read({});
    assert.equal(cache.isPending({}), false);
    assert.deepEqual(first.map(agent => ({ id: agent.id, available: agent.available })), [
      { id: "offline", available: false }, { id: "catalog-free", available: true },
    ]);
    now += 365 * 24 * 60 * 60_000;
    assert.strictEqual(await cache.read({}), first);
    assert.equal(cache.isPending({}), false, "neither detection contributes a model catalog expiry");
    assert.equal(probes, 1);
  } finally { await cache.settled({}); await runtime.dispose({}); }
});

test("a failed detection refresh retains good models and retries at the negative-cache deadline", { timeout: 2_000 }, async (t) => {
  let now = Date.parse("2026-10-01T00:00:00.000Z");
  t.mock.method(Date, "now", () => now);
  const base = AGENT_DEFS.find(def => def.id === "claude");
  assert.ok(base);
  const runtime = createNativeAgentRuntime({ env: { PATH: "/missing", HOME: "/missing" } });
  const calls: { input: unknown; options: unknown }[] = [];
  const cache = createAssistantDetectionCache({ runtime, defs: [base], detector: async (input, options) => {
    calls.push({ input, options });
    if (calls.length === 2) throw new Error("temporary detector failure");
    return [{ ...base, available: true, path: "/fake/cli", modelsSource: "live",
      models: [{ id: calls.length === 1 ? "before-failure" : "recovered", label: "Discovered" }],
    }];
  } });
  try {
    await cache.read({});
    await cache.settled({});
    const first = await cache.read({});
    assert.deepEqual(first.find(agent => agent.id === "claude")?.models, [{ id: "before-failure", label: "Discovered" }]);
    await cache.read({ force: true });
    await cache.settled({});
    assert.strictEqual(await cache.read({}), first, "a failed scan must preserve the last good snapshot");
    now += MODEL_NEGATIVE_TTL_MS - 1;
    assert.strictEqual(await cache.read({}), first);
    assert.equal(cache.isPending({}), false, "failure cooldown prevents another scan before its deadline");
    now++;
    assert.strictEqual(await cache.read({}), first);
    assert.equal(cache.isPending({}), true);
    await cache.settled({});
    assert.deepEqual((await cache.read({})).find(agent => agent.id === "claude")?.models, [{ id: "recovered", label: "Discovered" }]);
    assert.deepEqual(calls, [
      { input: {}, options: { force: false } }, { input: {}, options: { force: true } }, { input: {}, options: { force: false } },
    ]);
  } finally { await cache.settled({}); await runtime.dispose({}); }
});

test("settled inventory preserves detected version, authentication, and reasoning options for the matching agent", { timeout: 2_000 }, async () => {
  const base = AGENT_DEFS.find(def => def.id === "claude");
  assert.ok(base);
  const defs: AssistantAgentDefs = ["with-metadata", "without-metadata"].map(id => ({ ...base, id,
    reasoningOptions: [{ id: "static-effort", label: "Static effort" }],
  }));
  const runtime = createNativeAgentRuntime({ env: { PATH: "/missing", HOME: "/missing" } });
  const inventory = createAssistantAgentInventory({ runtime, defs, detector: async () => defs.map((def): DetectedAgent => ({
    ...def, available: true, path: "/fake/cli", models: [{ id: "detected-model", label: "Detected model" }], modelsSource: "live",
    ...(def.id === "with-metadata" ? { version: "9.8.7", authStatus: "missing" as const,
      reasoningOptions: [{ id: "detected-effort", label: "Detected effort" }],
    } : {}),
  })) });
  try {
    const agents = await inventory.listAssistantAgents({}, { waitForProbe: true });
    assert.deepEqual(agents.map(agent => agent.id), ["with-metadata", "without-metadata"]);
    const withMetadata = agents.find(agent => agent.id === "with-metadata");
    const withoutMetadata = agents.find(agent => agent.id === "without-metadata");
    assert.ok(withMetadata && withoutMetadata);
    assert.equal(withMetadata.version, "9.8.7");
    assert.equal(withMetadata.authStatus, "missing");
    assert.deepEqual(withMetadata.reasoningOptions, [{ id: "detected-effort", label: "Detected effort" }]);
    assert.equal(withMetadata.discoveryPending, false);
    assert.equal(Object.hasOwn(withoutMetadata, "version"), false);
    assert.equal(Object.hasOwn(withoutMetadata, "authStatus"), false);
    assert.deepEqual(withoutMetadata.reasoningOptions, [{ id: "static-effort", label: "Static effort" }]);
  } finally { await inventory.dispose({}); }
});
