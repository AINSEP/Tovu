import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { createContributionRegistry, type ToolExecutionContext, type ToolRegistration } from "@jini-ai/core";
import { InMemorySettingsRepo } from "../../features/settings/index.js";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { withConfirmingSurface } from "./fixtures/confirmed-registrations.js";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { createRouteDeps } from "../../server/runtime/composition/app.js";
import { isSiteSwitcherEnabled } from "../../platform/site-dir/index.js";
import type { DevRestartPort } from "@jini-ai/core/contracts/site/dev-supervisor-dev-restart";
import { devRestartPortFromEnv } from "../../platform/dev-supervisor/index.js";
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

function registration({ id }: { id: string }, _optional = {}): ToolRegistration {
  return {
    descriptor: { id, description: id, inputSchema: { type: "object", properties: {} },
      metadata: { approval: { class: "read", confirmation: "direct" } } },
    handler: async () => ({ ok: true }), policy: { authorize: () => "allow" },
  };
}

function deps(_required: object, _optional = {}): AssistantToolRegistryDeps {
  return toAssistantRegistryDeps({ routeDeps: createRouteDeps() });
}

// These cases describe the original assembler, including filtering before duplicate detection.
for (const phase of ["domain", "derived"] as const) {
  for (const policy of [undefined, { enabled: false, allowedToolIds: ["trash_purge_item"] },
    { enabled: true, allowedToolIds: [] }, { enabled: true, allowedToolIds: ["trash_purge_item"] }] satisfies (AssistantPermanentDeletesPolicy | undefined)[]) {
    test(`${phase} assembly filters forbidden and ungranted tools before collision checks: ${JSON.stringify(policy)}`, () => {
      const catalog = contributions({});
      const tools = [registration({ id: "pin_allowed" }), registration({ id: "workspace_delete" }),
        registration({ id: "workspace_delete" }), registration({ id: "collections_execute_cleanup" }),
        registration({ id: "trash_purge_item" })];
      if (phase === "domain") catalog.contributors.register({ contribution: { domain: "pins", risk: new Map(), build: () => tools } });
      else catalog.derivedContributors.register({ contribution: { domain: "pins", risk: new Map(), derive: () => tools } });
      const result = buildAssistantToolRegistrations(deps({}), { surfaces: undefined, options: {
        contributions: catalog, permanentDeletePolicy: policy, includeContentReadCollapse: false,
      } }).filter(tool => tools.some(original => original.descriptor.id === tool.descriptor.id));
      assert.deepEqual(result.map(tool => tool.descriptor.id), policy?.enabled && policy.allowedToolIds.includes("trash_purge_item")
        ? ["pin_allowed", "trash_purge_item"] : ["pin_allowed"]);
    });
  }
}

for (const phase of ["domain", "derived"] as const) {
  test(`${phase} collision preserves the exact owner diagnostic`, () => {
    const catalog = contributions({});
    const tool = registration({ id: "pin_shared" });
    catalog.contributors.register({ contribution: { domain: "first", risk: new Map(), build: () => [tool] } });
    if (phase === "domain") catalog.contributors.register({ contribution: { domain: "second", risk: new Map(), build: () => [tool] } });
    else catalog.derivedContributors.register({ contribution: { domain: "second", risk: new Map(), derive: () => [tool] } });
    assert.throws(() => buildAssistantToolRegistrations(deps({}), { surfaces: undefined, options: { contributions: catalog } }), {
      message: `tool-registrations.ts: 'pin_shared' is registered by both the first ${phase === "domain" ? "and second domains" : "domain and second's post-processing pass"} — one tool id must resolve to exactly one handler`,
    });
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

test("admin assistant registrations authorize the invoking principal against the active workspace on every call", async () => {
  const calls: unknown[] = [];
  const routeDeps: AssistantToolRegistryDeps = { ...deps({}), authorize: async input => {
    calls.push(input);
    return { allowed: input.principalId === 'permitted', reason: 'matched' };
  } };
  const tools = buildAssistantToolRegistrations(routeDeps, { options: { includeContentReadCollapse: false } });
  for (const id of ['assistant_admin_screen_link', 'search_components', 'describe_component', 'assistant_demo_image']) {
    const tool = tools.find(entry => entry.descriptor.id === id)!;
    for (const principalId of ['permitted', 'refused']) {
      assert.equal(await tool.policy.authorize({ principal: { id: principalId }, run: { id: 'admin-run' }, tool: tool.descriptor, input: {} }),
        principalId === 'permitted' ? 'allow' : 'deny');
    }
  }
  assert.deepEqual(calls, Array.from({ length: 4 }, () => [
    { workspaceId: routeDeps.workspaceId, principalId: 'permitted', permission: 'admin.assistant.use' },
    { workspaceId: routeDeps.workspaceId, principalId: 'refused', permission: 'admin.assistant.use' },
  ]).flat());
});

test("a missing chart-provider read refuses the assembled catalog instead of advertising shipped providers", async () => {
  const routeDeps = { ...deps({}), chartProviderSnapshot: undefined };
  const tool = buildAssistantToolRegistrations(routeDeps).find(entry => entry.descriptor.id === 'search_components')!;
  await assert.rejects(tool.handler({ executionId: 'chart-exec', principal: { id: 'owner' }, run: { id: 'chart-run' },
    signal: new AbortController().signal, input: { query: 'chart' } }), {
    name: 'Error', message: 'The component catalog is unavailable right now.',
  });
});

test("the assembled chart read waits for both readiness ports and forwards a provider failure unchanged", async () => {
  let pluginsReady!: () => void;
  let titleReady!: () => void;
  const calls: unknown[] = [];
  const failure = new Error('provider snapshot unavailable');
  const routeDeps: AssistantToolRegistryDeps = { ...deps({}),
    pluginRuntimeReady: new Promise<void>(resolve => { pluginsReady = resolve; }),
    siteTitleReady: new Promise<void>(resolve => { titleReady = resolve; }),
    chartProviderSnapshot: async args => { calls.push(args); throw failure; },
  };
  const tool = buildAssistantToolRegistrations(routeDeps).find(entry => entry.descriptor.id === 'search_components')!;
  const pending = tool.handler({ executionId: 'chart-ready', principal: { id: 'owner' }, run: { id: 'chart-run' },
    signal: new AbortController().signal, input: { query: 'chart' } });
  const rejected = assert.rejects(pending, error => error === failure);
  try {
    assert.deepEqual(calls, []);
    pluginsReady();
    await Promise.resolve();
    assert.deepEqual(calls, []);
  } finally {
    pluginsReady();
    titleReady();
    await rejected;
  }
  assert.deepEqual(calls, [{}]);
});

function approvalLocaleRepo({ value }: { value: string | number }, _optional = {}) {
  return new InMemorySettingsRepo({ definitions: [{
    settingId: 'gap-locale', workspaceId: null, namespace: 'core.language', key: 'locale', ownerKind: 'core', ownerId: null,
    schema: typeof value === 'string' ? { type: 'string' } : { type: 'number' }, defaultValue: value,
    version: 1, scopes: 7, secret: false, status: 'active', aliasOfNamespace: null, aliasOfKey: null, coercionTag: null,
    createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z',
  }] });
}

for (const scenario of [
  { name: 'Spanish setting', value: 'es', confirm: 'Confirmar' },
  { name: 'non-string setting', value: 42, confirm: 'Confirm' },
  { name: 'missing definition', value: null, confirm: 'Confirm' },
  { name: 'missing repository', value: undefined, confirm: 'Confirm' },
]) test(`assembled approval uses ${scenario.name} and executes only after confirmation`, async () => {
  const routeDeps = { ...deps({}), settingsRepo: scenario.value == null ? new InMemorySettingsRepo({}) : approvalLocaleRepo({ value: scenario.value }) };
  if (scenario.value === undefined) Reflect.deleteProperty(routeDeps, 'settingsRepo');
  const catalog = contributions({});
  const executed: unknown[] = [];
  const proposal: ToolRegistration = { ...registration({ id: 'gap_external_publish' }),
    descriptor: { id: 'gap_external_publish', inputSchema: { type: 'object' }, metadata: { approval: { class: 'publish', confirmation: 'policy' } } },
    handler: async ctx => { executed.push(ctx.input); return { published: 'post-9' }; },
  };
  catalog.contributors.register({ contribution: { domain: 'gap-locale', risk: new Map(), build: () => [proposal] } });
  const surfaces = { surfaceExchanges: createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: 'mcp-ui' }) };
  const tool = buildAssistantToolRegistrations(routeDeps, { surfaces, options: { contributions: catalog } }).find(entry => entry.descriptor.id === 'gap_external_publish')!;
  const cards: string[] = [];
  const ctx: ToolExecutionContext = { executionId: 'locale-exec', principal: { id: 'owner' }, run: { id: 'locale-run' }, signal: new AbortController().signal, input: { id: 'post-9' } };
  const result = await withConfirmingSurface({ registration: tool, surfaces }).handler(ctx, { emitSurface: async emission => {
    assert.deepEqual(executed, []);
    cards.push((emission.payload as { resource: { resource: { text: string } } }).resource.resource.text);
  } });
  assert.deepEqual(result, { published: 'post-9' });
  assert.equal(cards.length, 1);
  assert.match(cards[0]!, new RegExp(`data-mcpui-action="confirm"[^>]*>${scenario.confirm}</button>`));
  assert.deepEqual(executed, [{ id: 'post-9' }]);
  assert.equal(surfaces.surfaceExchanges.size(), 0);
});

test("a peer resolver that identifies the target as current retains the local handler without a cross-site audit", async () => {
  const resolved: unknown[] = [];
  const audits: unknown[] = [];
  const routeDeps: AssistantToolRegistryDeps = { ...deps({}), ownerPrincipalId: Promise.resolve('owner'),
    toolAttemptAuditSink: { append: async event => { audits.push(event); } }, peerSiteReads: {
    readDomains: new Set(['gap-read']), isCurrentSite: () => false, close: async () => {},
    resolve: async ({ siteName, toolId, callerPrincipalId }) => { resolved.push({ siteName, toolId, callerPrincipalId }); return 'current'; },
  } };
  const catalog = contributions({});
  catalog.contributors.register({ contribution: { domain: 'gap-read', risk: new Map(), build: () => [{
    ...registration({ id: 'gap_current_read' }), descriptor: { ...registration({ id: 'gap_current_read' }).descriptor, readOnly: true },
    handler: async ctx => ({ site: 'active', input: ctx.input }),
  }] } });
  const tool = buildAssistantToolRegistrations(routeDeps, { options: { contributions: catalog } }).find(entry => entry.descriptor.id === 'gap_current_read')!;
  const result = await tool.handler({ executionId: 'current-exec', principal: { id: 'owner' }, run: { id: 'current-run' },
    signal: new AbortController().signal, input: { site: 'renamed-active', slug: 'contact' } });
  assert.deepEqual(result, { site: 'active', input: { slug: 'contact' } });
  assert.deepEqual(resolved, [{ siteName: 'renamed-active', toolId: 'gap_current_read', callerPrincipalId: 'owner' }]);
  assert.deepEqual(audits, []);
});

test("a read added by the host target adapter has no implicit cross-site domain grant", async () => {
  const resolutions: unknown[] = [];
  const routeDeps: AssistantToolRegistryDeps = { ...deps({}), ownerPrincipalId: Promise.resolve('owner'), peerSiteReads: {
    readDomains: new Set(['gap-read']), isCurrentSite: () => false, close: async () => {},
    resolve: async args => { resolutions.push(args); return 'current'; },
  } };
  const extra: ToolRegistration = { ...registration({ id: 'gap_unowned_read' }),
    descriptor: { ...registration({ id: 'gap_unowned_read' }).descriptor, readOnly: true },
    handler: async ctx => ({ local: ctx.input }),
  };
  const catalog: AssistantToolContributions = { ...contributions({}), contentTargetInputs: ({ registrations }) => [...registrations, extra] };
  const tool = buildAssistantToolRegistrations(routeDeps, { options: { contributions: catalog } }).find(entry => entry.descriptor.id === 'gap_unowned_read')!;
  const ctx: ToolExecutionContext = { executionId: 'unowned-exec', principal: { id: 'owner' }, run: { id: 'unowned-run' }, signal: new AbortController().signal, input: { slug: 'contact' } };
  assert.deepEqual(await tool.handler(ctx), { local: { slug: 'contact' } });
  await assert.rejects(tool.handler({ ...ctx, input: { site: 'B', slug: 'contact' } }), {
    name: 'ToolInputError', message: "gap_unowned_read can't read another site yet.",
  });
  assert.deepEqual(resolutions, []);
});
