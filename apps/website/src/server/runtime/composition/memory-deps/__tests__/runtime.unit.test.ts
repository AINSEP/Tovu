import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryContentTypeRepo } from "@jini-ai/cms/content-types";
import { InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";
import { seededPosts, seededPresentation, seededWorkspace } from "../../../configuration/seed.js";
import { BUILT_IN_RUNTIME_SOURCES } from "../../built-in-plugin-sources.js";
import { RECHARTS_BROWSER_APPROVAL, RECHARTS_RUNTIME_SOURCE } from "../../charts-recharts-source.js";
import { TOVU_CORE_EXTENSION_CLAIMS } from "../../core-extension-claims.js";
import { createDeclaredContentTypePorts } from "../../declared-content-types.js";
import { composePluginRuntime } from "../../plugin-runtime.js";
import { createMemoryRuntime, type MemoryRuntimeRequired } from "../runtime.js";

type RuntimeInputs = Parameters<typeof composePluginRuntime>[0];

/** Recording the injected boundary still constructs the real plugin runtime and memory stores. */
function recordedRuntime({ options = {}, references }: Partial<MemoryRuntimeRequired> = {}, _optional = {}) {
  const seen: { inputs?: RuntimeInputs; pluginRuntime?: ReturnType<typeof composePluginRuntime> } = {};
  const unused = () => { throw new Error("A deferred memory-root reference was read during construction"); };
  const runtime = createMemoryRuntime({
    options, references: references ?? { routeDeps: unused, agentPluginLayout: unused, declaredContentTypes: unused },
  }, { composeRuntime: required => {
    seen.inputs = required;
    seen.pluginRuntime = composePluginRuntime(required);
    return seen.pluginRuntime;
  } });
  assert.ok(seen.inputs, "the phase must compose a plugin runtime");
  assert.equal(runtime.pluginRuntime, seen.pluginRuntime, "return the factory's original runtime");
  return { runtime, inputs: seen.inputs };
}

test("memory runtime seeds workspace, posts and presentation without reading deferred references", async () => {
  const { runtime } = recordedRuntime();
  assert.deepEqual(await runtime.workspaceRepo.findById({ id: seededWorkspace.id }), seededWorkspace);
  assert.deepEqual(await runtime.postRepo.findById({ workspaceId: seededWorkspace.id, id: seededPosts[0]!.id }), seededPosts[0]);
  assert.deepEqual(await runtime.presentationRepo.findByWorkspaceId({ workspaceId: seededWorkspace.id }), seededPresentation);
  assert.equal(Number.isFinite(runtime.clock.nowMs()), true, "runtime clocks expose milliseconds");
  assert.equal(Number.isFinite(Date.parse(runtime.clock.nowIso())), true, "CMS ports retain an ISO clock");
  assert.notEqual(runtime.idGen.newId(), runtime.idGen.newId(), "writes receive distinct identifiers");
});

test("memory runtime builds independent stores and plugin bindings for each root", async () => {
  const first = recordedRuntime().runtime;
  const second = recordedRuntime().runtime;
  for (const key of ["workspaceRepo", "postRepo", "presentationRepo", "settingsRepo", "mediaAccessEvidence", "toolAttemptAuditSink", "pluginActivationRepo", "pluginRuntime"] as const) {
    assert.notEqual(first[key], second[key], `${key} belongs to one root`);
  }
  const original = seededPosts[0]!;
  await first.postRepo.save({ ...original, title: "Changed in the first root", version: original.version + 1 });
  assert.equal((await first.postRepo.findById({ workspaceId: original.workspaceId, id: original.id }))?.title, "Changed in the first root");
  assert.equal((await second.postRepo.findById({ workspaceId: original.workspaceId, id: original.id }))?.title, original.title);
});

test("memory runtime binds the original stores, sources, approvals and claims without explicit absent overrides", () => {
  const { runtime, inputs } = recordedRuntime();
  assert.equal(inputs.activationRepo, runtime.pluginActivationRepo);
  assert.equal(inputs.clock, runtime.clock);
  assert.equal(inputs.workspaceId, seededWorkspace.id);
  assert.equal(inputs.sources, BUILT_IN_RUNTIME_SOURCES);
  assert.deepEqual(inputs.browserProviderApprovals, [RECHARTS_BROWSER_APPROVAL]);
  assert.deepEqual(inputs.bundledEnabledIds, [RECHARTS_RUNTIME_SOURCE.manifest.id]);
  assert.equal(inputs.coreClaims, TOVU_CORE_EXTENSION_CLAIMS);
  assert.equal(Object.hasOwn(inputs, "installDir"), false);
  assert.equal(Object.hasOwn(inputs, "failureThreshold"), false);
});

test("memory runtime forwards explicit plugin discovery and failure-threshold overrides", () => {
  const { inputs } = recordedRuntime({ options: { installDir: "/memory-runtime-plugins", pluginFailureThreshold: 3 } });
  assert.equal(inputs.installDir, "/memory-runtime-plugins");
  assert.equal(inputs.failureThreshold, 3);
});

test("memory runtime preserves rejection of an explicit zero failure threshold", () => {
  assert.throws(() => recordedRuntime({ options: { pluginFailureThreshold: 0 } }), {
    name: "RangeError", message: "plugin failure threshold must be a positive integer",
  });
});

test("memory runtime post writes invalidate the returned media evidence store", async () => {
  const { runtime } = recordedRuntime();
  const cache = runtime.mediaAccessEvidence.getCache({ postRepo: runtime.postRepo });
  cache.set(seededWorkspace.id, { expiresAt: Number.MAX_SAFE_INTEGER,
    value: Promise.resolve({ byAsset: new Map(), opaqueGated: new Set() }) });
  assert.equal(cache.size, 1, "the renderer's evidence cache starts populated");
  await runtime.postRepo.save({ ...seededPosts[0]!, title: "Changed media references" });
  assert.equal(cache.size, 0, "a different evidence instance in the post repo would leave stale render evidence");
});

test("memory runtime reads the current plugin host only when the runtime requests it", () => {
  const reads: string[] = [];
  let failure: Error | undefined;
  const unused = () => { throw new Error("An unrelated deferred reference was read"); };
  const { inputs } = recordedRuntime({ references: {
    routeDeps: () => { reads.push("host"); if (failure) throw failure; return {}; },
    agentPluginLayout: unused, declaredContentTypes: unused,
  } });
  assert.deepEqual(reads, []);
  assert.equal(inputs.getPluginHost?.(), undefined);
  failure = new Error("The current root is unavailable");
  assert.throws(() => inputs.getPluginHost?.(), error => error === failure);
  assert.deepEqual(reads, ["host", "host"], "each lookup reads the current root");
});

test("memory runtime defers declared content ports and writes to the bound content repository", async () => {
  const repo = new InMemoryContentTypeRepo();
  const outbox = new InMemoryOutbox();
  let builds = 0;
  const unused = () => { throw new Error("An unrelated deferred reference was read"); };
  const { runtime, inputs } = recordedRuntime({ references: {
    routeDeps: unused, agentPluginLayout: unused,
    declaredContentTypes: () => {
      builds += 1;
      return createDeclaredContentTypePorts({ repo, outbox, clock: runtime.clock, ids: runtime.idGen });
    },
  } });
  assert.equal(builds, 0);
  assert.ok(inputs.declaredContentTypes);
  const query = { workspaceId: seededWorkspace.id, key: "runtime_note" };
  assert.equal(await inputs.declaredContentTypes.findByKey(query), null);
  assert.deepEqual(await inputs.declaredContentTypes.register({ ...query, label: "Runtime note", fields: [], actorId: "plugin-runtime-note" }), { ok: true });
  const saved = await repo.findByKey(query);
  assert.equal(saved?.key, query.key, "deferred writes use the repository the routes will expose");
  assert.deepEqual(await inputs.declaredContentTypes.findByKey(query), saved);
  assert.equal(builds, 1, "the existing Jini deferred adapter binds once at first use");
});

test("memory runtime propagates runtime construction failures unchanged without reading deferred references", () => {
  const failure = new Error("Memory plugin runtime construction failed");
  const unused = () => { throw new Error("A deferred memory-root reference was read after failure"); };
  assert.throws(() => createMemoryRuntime({ options: {}, references: {
    routeDeps: unused, agentPluginLayout: unused, declaredContentTypes: unused,
  } }, { composeRuntime: () => { throw failure; } }), error => error === failure);
});
