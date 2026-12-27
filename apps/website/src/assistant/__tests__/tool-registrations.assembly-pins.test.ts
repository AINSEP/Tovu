import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { createContributionRegistry, type ToolRegistration } from "@jini-ai/core";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { createRouteDeps } from "../../server/runtime/composition/app.js";
import { isSiteSwitcherEnabled } from "../../platform/site-dir/index.js";
import type { DevRestartPort } from "@jini-ai/core/contracts/site/dev-supervisor-dev-restart";
import { devRestartPortFromEnv } from "../../platform/dev-supervisor/dev-restart.js";
import { testToolReporter } from "./helpers/tool-reporter.js";
import { toAssistantRegistryDeps } from "./fixtures/registry-deps.js";
import { buildAssistantToolRegistrations, type AssistantToolRegistryDeps } from "../tool-registrations.js";
import type { AssistantToolContributions, ToolContributor, DerivedToolContributor } from "../tool-registrations.js";
import type { AssistantPermanentDeletesPolicy } from "@jini-ai/core/contracts/site/headless-assistant-permanent-deletes-policy";

function contributions(_required: object, _optional = {}): AssistantToolContributions {
  return {
    contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: ToolContributor }) => contribution.domain }),
    derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: DerivedToolContributor }) => contribution.domain }),
  };
}

// `owner` lets a test tell rows apart by what their handler returns: assembly wraps every handler
// (target scoping, 2184d37a9d), so a row's handler is no longer reference-equal to the one registered.
function registration({ id }: { id: string }, { owner }: { owner?: string } = {}): ToolRegistration {
  return {
    descriptor: { id, description: id, inputSchema: { type: "object", properties: {} },
      metadata: { approval: { class: "read", confirmation: "direct" } } },
    handler: async () => ({ ok: true, ...(owner === undefined ? {} : { owner }) }), policy: { authorize: () => "allow" },
  };
}

function deps(_required: object, _optional = {}): AssistantToolRegistryDeps {
  return toAssistantRegistryDeps({ routeDeps: createRouteDeps() });
}

// These cases describe the original assembler, including filtering before duplicate detection.
for (const phase of ["domain", "derived"] as const) {
  for (const policy of [undefined, { enabled: false, allowedToolIds: ["trash_purge_item"] },
    { enabled: true, allowedToolIds: [] }, { enabled: true, allowedToolIds: ["trash_purge_item"] }] satisfies (AssistantPermanentDeletesPolicy | undefined)[]) {
    test(`${phase} assembly filters forbidden and ungranted tools before collision checks: ${JSON.stringify(policy)}`, testContext => {
      const catalog = contributions({});
      const reporter = testToolReporter();
      const record = testContext.mock.method(reporter, "record");
      const tools = [registration({ id: "pin_allowed" }), registration({ id: "workspace_delete" }),
        registration({ id: "workspace_delete" }), registration({ id: "collections_execute_cleanup" }),
        registration({ id: "trash_purge_item" })];
      if (phase === "domain") catalog.contributors.register({ contribution: { domain: "pins", risk: new Map(), build: () => tools } });
      else catalog.derivedContributors.register({ contribution: { domain: "pins", risk: new Map(), derive: () => tools } });
      const result = buildAssistantToolRegistrations(deps({}), { surfaces: undefined, options: {
        reporter, contributions: catalog, permanentDeletePolicy: policy, includeContentReadCollapse: false,
      } }).filter(tool => tools.some(original => original.descriptor.id === tool.descriptor.id));
      assert.equal(record.mock.callCount(), 0);
      assert.deepEqual(result.map(tool => tool.descriptor.id), policy?.enabled && policy.allowedToolIds.includes("trash_purge_item")
        ? ["pin_allowed", "trash_purge_item"] : ["pin_allowed"]);
    });
  }
}

for (const phase of ["domain", "derived"] as const) {
  test(`${phase} collisions keep the first owner and later sibling, reporting each rejected row safely`, async t => {
    const catalog = contributions({});
    const reporter = testToolReporter();
    const record = t.mock.method(reporter, "record");
    // Built from parts so the secret scanner does not flag this fake key shape.
    const secret = ["tovu", "ak", "0123456789ab"].join("_") + "." + "a1-b_".repeat(5);
    const id = `pin_shared_${secret}`;
    const first = registration({ id }, { owner: "first" });
    const duplicate = registration({ id }, { owner: "duplicate" });
    const sibling = registration({ id: "pin_sibling" }, { owner: "sibling" });
    const rows = [duplicate, registration({ id }, { owner: "second duplicate" }), sibling];
    catalog.contributors.register({ contribution: { domain: `first_${secret}`, risk: new Map(), build: () => [first] } });
    const source = { domain: `second_${secret}`, risk: new Map() };
    if (phase === "domain") catalog.contributors.register({ contribution: { ...source, build: () => rows } });
    else catalog.derivedContributors.register({ contribution: { ...source, derive: () => rows } });

    // No batch tools: default read batching wraps each handler in an `items` adapter, and this
    // pin is about which owner's handler survives the collision, compared by identity.
    const result = buildAssistantToolRegistrations(deps({}), { options: { contributions: catalog, reporter, batchableTools: [] } });
    assert.deepEqual(result.filter(row => [id, "pin_sibling"].includes(row.descriptor.id)).map(row => row.handler),
      [first.handler, sibling.handler]);
    assert.equal(record.mock.callCount(), 2);
    for (const { arguments: [incident] } of record.mock.calls) {
      assert.equal(incident.step, "Duplicate command");
      assert.match(String(incident.error), /pin_shared_.*first_.*second_/);
      assert.equal(String(incident.error).split("[REDACTED:tovu_api_key]").length - 1, 3);
      assert.ok(!String(incident.error).includes(secret));
    }
  });
}

test("derived passes see the same domain-only snapshot and preserve registration order", () => {
  const catalog = contributions({});
  const first = registration({ id: "pin_first" });
  const second = registration({ id: "pin_second" });
  const snapshots: (readonly ToolRegistration[])[] = [];
  catalog.contributors.register({ contribution: { domain: "first", risk: new Map(), build: () => [first, second] } });
  for (const id of ["pin_derived_one", "pin_derived_two"]) {
    catalog.derivedContributors.register({ contribution: { domain: id, risk: new Map(), derive: ({ registrations }) => {
      snapshots.push(registrations);
      return [registration({ id })];
    } } });
  }
  const result = buildAssistantToolRegistrations(deps({}), { surfaces: undefined, options: { contributions: catalog, includeContentReadCollapse: false } });
  assert.equal(snapshots.length, 2);
  assert.equal(snapshots[0], snapshots[1]);
  assert.deepEqual(snapshots[0]!.slice(-2), [first, second]);
  assert.ok(!snapshots[0]!.some(tool => tool.descriptor.id.startsWith("pin_derived")));
  assert.deepEqual(result.slice(-4).map(tool => tool.descriptor.id), ["pin_first", "pin_second", "pin_derived_one", "pin_derived_two"]);
});

const fakeRestart: DevRestartPort = { requestRestart: () => undefined };
const fakeSwitcher = () => false;
for (const scenario of [
  { label: "default", switcher: undefined, restart: undefined, expectedSwitcher: isSiteSwitcherEnabled, expectedRestart: devRestartPortFromEnv() },
  { label: "null", switcher: fakeSwitcher, restart: null, expectedSwitcher: fakeSwitcher, expectedRestart: null },
  { label: "fake", switcher: fakeSwitcher, restart: fakeRestart, expectedSwitcher: fakeSwitcher, expectedRestart: fakeRestart },
]) {
  test(`dependency enrichment preserves caller overrides and fail-closed reads: ${scenario.label}`, () => {
    const catalog = contributions({});
    const original = deps({});
    original.isSiteSwitcherEnabled = scenario.switcher;
    original.devRestart = scenario.restart;
    let currentWorkspace = "first";
    const source = new Proxy(original, { get: (target, key, receiver) => {
      if (key === "workspaceId") return currentWorkspace;
      if (key === "missingPinField") throw new Error("missing peer dependency");
      return Reflect.get(target, key, receiver);
    } });
    let built: AssistantToolRegistryDeps | undefined;
    let builtSurfaces: AssistantSurfaceDeps | undefined;
    catalog.contributors.register({ contribution: { domain: "capture", risk: new Map(), build: (enriched, surfaces) => {
      built = enriched; builtSurfaces = surfaces; return [];
    } } });
    buildAssistantToolRegistrations(source, { surfaces: undefined, options: { contributions: catalog } });
    assert.ok(built);
    assert.notEqual(built, source);
    assert.equal(built.isSiteSwitcherEnabled, scenario.expectedSwitcher);
    assert.equal(built.devRestart === null, scenario.expectedRestart === null);
    assert.equal(typeof built.devRestart?.requestRestart, typeof scenario.expectedRestart?.requestRestart);
    assert.equal(built.devRestart?.canSwitchSite, scenario.expectedRestart?.canSwitchSite);
    if (scenario.label !== "default") assert.equal(built.devRestart, scenario.expectedRestart);
    assert.equal(original.isSiteSwitcherEnabled, scenario.switcher);
    assert.equal(original.devRestart, scenario.restart);
    currentWorkspace = "second";
    assert.equal(built.workspaceId, "second");
    assert.throws(() => Reflect.get(built!, "missingPinField"), /missing peer dependency/);
    assert.ok(builtSurfaces?.surfaceExchanges);
  });
}

test("assembly without contributed registries retains the static assistant tools", () => {
  const result = buildAssistantToolRegistrations(deps({}), { surfaces: undefined, options: { includeContentReadCollapse: false } });
  assert.ok(result.some(tool => tool.descriptor.id === "assistant_demo_choices"));
  assert.ok(result.some(tool => tool.descriptor.id === "tool_gaps_list"));
});
