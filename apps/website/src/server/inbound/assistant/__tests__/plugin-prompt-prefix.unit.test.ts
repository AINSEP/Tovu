import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { getAgentDef } from "@jini-ai/agent-runtime";
import { type PromptAugmenter } from "@jini-ai/core/contracts/agents";
import { statementsFor, captureDaemonRun, daemonInitializer, evaluateDaemonExpression } from "./helpers/daemon-source.js";
import { buildBaseSystemOverlay, buildAssistantSubagentsOverlay } from "../assistant-system-overlay.js";
import { buildAssistantRuntimeGuidance } from "../assistant-runtime-guidance.js";
import { buildAssistantFilesystemNotices } from "../assistant-filesystem-notices.js";
import { assistantCliPermissions } from "@tovu/contracts/assistant-native-fallbacks";
import test from "node:test";

import { createInMemoryEventLog, createRunLifecycle } from "@jini-ai/daemon";
import { failRunBeforeStart } from "@jini-ai/daemon/session-coordination";

import { assemblePromptWithPluginPrefix } from "../plugin-prompt-assembly.js";

/** Prompt assembly and launch use the site-prepared prefix; filesystem resolution is tested at preflight. */
async function newRealLifecycleWithRun() {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  await lifecycle.rehydrate({});
  const { run } = await lifecycle.start({ contextRef: "plugin-prompt-prefix.unit.test" });
  return { lifecycle, run };
}

test("assemblePromptWithPluginPrefix leaves the base prompt untouched when the prefix is empty (the common no-plugin-pinned case)", () => {
  assert.equal(assemblePromptWithPluginPrefix({ basePrompt: "what should I write next?", pluginPromptPrefix: "" }), "what should I write next?");
});

test("assemblePromptWithPluginPrefix prepends a non-empty prefix with exactly one blank-line separator", () => {
  const result = assemblePromptWithPluginPrefix({ basePrompt: "what should I write next?", pluginPromptPrefix: "<<AGENT_PLUGIN pluginId=\"ui-ux-design\">>..." });
  assert.equal(result, "<<AGENT_PLUGIN pluginId=\"ui-ux-design\">>...\n\nwhat should I write next?");
});

test("a live preflight refusal fails the daemon run and emits the explanation before end", async () => {
  const { lifecycle, run } = await newRealLifecycleWithRun();
  await assert.rejects(captureDaemonRun({ prompt: "go", pluginRefIds: ["missing"] }, {
    runId: run.id, lifecycle,
    bindings: {
      failRunBeforeStart,
      siteTools: { start: async () => {}, preflight: async () => ({ prefix: null, refusalPrefix: "", pluginIds: [] }),
        withRun: ({ fn }: { fn: () => unknown }) => fn(), finish() {} },
    },
  }), { message: "onStarted did not call the executor" });
  assert.equal((await lifecycle.get({ runId: run.id }))?.state, "failed");
  const kinds: string[] = [], errors: unknown[] = [];
  await lifecycle.stream({ runId: run.id, onEvent: event => {
    kinds.push(event.kind);
    if (event.kind === "error") errors.push(event.payload);
  } });
  assert.deepEqual(kinds.slice(-2), ["error", "end"]);
  assert.deepEqual(errors, [{ message: "The assistant could not start: a selected Agent Plugin could not be loaded.",
    failure: { code: "AGENT_EXECUTION_FAILED", runId: run.id, vendorMessage: "The assistant could not start: a selected Agent Plugin could not be loaded." } }]);
});

test("a refused pick tells the chat which plugin and why, with keys and local paths masked", async () => {
  const { lifecycle, run } = await newRealLifecycleWithRun();
  const appKey = `tovu_ak_0123456789ab.${'S'.repeat(32)}`;
  const pinRefusal = `Agent Plugin 'missing' is not installed: ${appKey} at /Users/someone/site/plugins`;
  await assert.rejects(captureDaemonRun({ prompt: "go", pluginRefIds: ["missing"] }, {
    runId: run.id, lifecycle,
    bindings: {
      failRunBeforeStart,
      siteTools: { start: async () => {}, preflight: async () => ({ prefix: null, refusalPrefix: "", pluginIds: [], pinRefusal }),
        withRun: ({ fn }: { fn: () => unknown }) => fn(), finish() {} },
    },
  }), { message: "onStarted did not call the executor" });
  const errors: string[] = [];
  await lifecycle.stream({ runId: run.id, onEvent: event => {
    if (event.kind === "error") errors.push((event.payload as { message: string }).message);
  } });
  assert.equal(errors.length, 1);
  assert.match(errors[0]!, /could not be loaded\.\nAgent Plugin 'missing' is not installed: /);
  for (const secret of ['S'.repeat(32), '/Users/someone']) assert.equal(errors[0]!.includes(secret), false, secret);
});

for (const agentId of ['claude', 'codex'] as const) test(`${agentId} launch carries plugin guidance exactly once through its declared carrier`, async () => {
  const capabilities = new AsyncLocalStorage<ReturnType<typeof assistantCliPermissions>['capabilities']>();
  const native = new AsyncLocalStorage<boolean>();
  const runtime = new AsyncLocalStorage();
  const prefix = 'BEGIN_PRIMARY\n' + 'complete guidance '.repeat(600) + '\nEND_PRIMARY';
  const custom = 'CUSTOM_INSTRUCTIONS_SENTINEL';
  const augmenter = evaluateDaemonExpression<PromptAugmenter>(daemonInitializer("assistantPromptAugmenter", statementsFor("agent-daemon-scope-runtime.ts", "createScopePromptAugmenter")), {
    getAgentDef, buildBaseSystemOverlay, buildAssistantSubagentsOverlay, buildAssistantRuntimeGuidance,
    buildAssistantFilesystemNotices, assistantCliPermissions, bashProhibitionEnabled: false,
    assistantCliCapabilitiesContext: capabilities,
    assistantNativeToolsContext: native, assistantRuntimeGuidanceContext: runtime,
    customInstructionsCache: { readOverlay: () => custom },
  });
  let system = '';
  const captured = await captureDaemonRun({ prompt: 'USER_REQUEST' }, {
    request: { agentId },
    observeLaunch: () => { system = augmenter.systemOverlay!({ agentId, turnIndex: 0 }) ?? ""; },
    bindings: {
      assistantCliCapabilitiesContext: capabilities,
      assistantNativeToolsContext: native, assistantRuntimeGuidanceContext: runtime,
      getAgentDef: ({ id }: { id: string }) => ({ ...getAgentDef({ id })!, mcpIsolation: { perRun: 'fixture@2026-11-05' } }),
      siteTools: { start: async () => {}, preflight: async () => ({ prefix, refusalPrefix: '', pluginIds: ['ui-ux-design'] }), withRun: ({ fn }: { fn: () => unknown }) => fn(), finish() {} },
    },
  });
  assert.equal((system + captured.prompt).split(prefix).length - 1, 1);
  assert.equal(system.split(custom).length - 1, 1);
  assert.match(buildAssistantSubagentsOverlay({ capabilities: assistantCliPermissions({ enabled: true }).capabilities }), /plugins loaded after preflight/);
  assert.equal(system.split(buildBaseSystemOverlay({ bashProhibitionEnabled: false }, { nativeToolAccess: false, messageRelayEnabled: agentId === 'codex' })).length - 1, 1);
  assert.equal(system.includes(prefix), false);
  assert.equal(captured.prompt.includes(prefix), true);
});



// Only the CLIs the site assistant still runs: the rest would load personal MCP servers and are refused.
for (const agentId of ['aider', 'codex']) test(`${agentId} keeps pinned text in the prompt without relying on child IDs or MCP`, async () => {
  const prefix = 'PINNED_BEGIN\n' + 'theme '.repeat(1000) + '\nPINNED_END';
  const captured = await captureDaemonRun({ prompt: 'USER_REQUEST', pluginRefIds: ['tovu-theme'], agentPluginState: { decision: null, excluded: [] } }, { request: { agentId }, bindings: {
    ...(agentId !== 'codex' ? { routeDeps: { ownerPrincipalId: Promise.resolve('daemon-test-principal') }, env: {}, readAssistantCliPermissions: async () => assistantCliPermissions({ enabled: true }) } : {}),
    siteTools: { start: async () => {}, preflight: async () => ({ prefix, refusalPrefix: '', pluginIds: [] }),
      // argv-bound agents prepare through the offer path: its `prefix` carries the pins only.
      offerPluginGuidance: async () => ({ prefix, refusalPrefix: '', pluginIds: [], offer: null }), commitPluginGuidance: async () => ({ pluginIds: [] }), withRun: ({ fn }: { fn: () => unknown }) => fn(), finish() {} },
  } });
  assert.ok(captured.prompt.includes(prefix));
  assert.equal(captured.prompt.split(prefix).length - 1, 1);
  assert.ok(captured.prompt.includes('USER_REQUEST'));
});

test("first-turn redesign retains the required plugin instruction when optional guidance is dropped", async () => {
  const captured = await captureDaemonRun({ prompt: "Redesign this site" }, {
    request: { agentId: "codex" },
    bindings: {
      getAgentDef: ({ id }: { id: string }) => ({
        ...getAgentDef({ id })!, argvPromptPosition: "last", mcpIsolation: { perRun: "fixture@2026-11-05" },
      }),
      siteTools: {
        start: async () => {},
        preflight: async () => ({ prefix: "", refusalPrefix: "", pluginIds: [] }),
        offerPluginGuidance: async () => ({ prefix: "", refusalPrefix: "", pluginIds: [], offer: {
          offerId: "design", fullSections: [{ pluginId: "optional", text: "OPTIONAL" }],
          fullPrefix: "OPTIONAL", catalogPrefix: "CATALOG",
        } }),
        withRun: ({ fn }: { fn: () => unknown }) => fn(),
        finish() {},
      },
    },
  });
  const selection = (captured as { argvPromptVariants?: { candidates: readonly { id: string; prompt: string }[] } }).argvPromptVariants;
  const base = selection?.candidates.find(candidate => candidate.id === "base");
  assert.ok(base, "The base prompt is available for prefix comparison");
  assert.match(selection?.candidates.find(candidate => candidate.id === "full")?.prompt ?? "", /OPTIONAL/);
  assert.doesNotMatch(base.prompt, /OPTIONAL|CATALOG/);
  assert.match(base.prompt, /Load ui-ux-design and tovu-theme before building/);
  assert.match(captured.prompt, /Load ui-ux-design and tovu-theme before building/);
});

test("the in-app launch removes a leading dispatch marker and retains the request", async () => {
  const captured = await captureDaemonRun({ prompt: "<<SUBAGENT_DISPATCH>>\n\nRedesign this site" });
  assert.doesNotMatch(captured.prompt, /<<SUBAGENT_DISPATCH>>/);
  assert.match(captured.prompt, /Redesign this site/);
});

test("redesign instructions omit plugins excluded from the conversation", async () => {
  const prompt = "Redesign this site";
  const one = await captureDaemonRun({ prompt, agentPluginState: { decision: null, excluded: ["tovu-theme"] } });
  assert.match(one.prompt, /Load ui-ux-design before building/);
  assert.doesNotMatch(one.prompt, /tovu-theme/);
  const both = await captureDaemonRun({ prompt, agentPluginState: { decision: null, excluded: ["tovu-theme", "ui-ux-design"] } });
  assert.doesNotMatch(both.prompt, /load_agent_plugin|ui-ux-design|tovu-theme/);
});

test("a cold start also strips the leading dispatch marker from the selected history", async () => {
  const captured = await captureDaemonRun({
    prompt: "Latest message", coldStartContext: "<<SUBAGENT_DISPATCH>>\nEarlier context\nLatest message",
  }, { bindings: { agentCarriesOwnMemory: () => true } });
  assert.match(captured.prompt, /Earlier context/);
  assert.doesNotMatch(captured.prompt, /<<SUBAGENT_DISPATCH>>/);
});

test("a dispatch marker without a request fails before launch", async () => {
  await assert.rejects(captureDaemonRun({ prompt: "<<SUBAGENT_DISPATCH>>\n  " }, {
    bindings: { console: { error() {}, warn() {}, log() {} } },
  }), { message: "The assistant could not start: the request was malformed." });
});
