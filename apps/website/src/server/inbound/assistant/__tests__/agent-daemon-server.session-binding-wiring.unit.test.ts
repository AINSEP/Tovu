import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { daemonFunction, statementsFor } from "./helpers/daemon-source.js";
import { createRunStartHandler, type RunStartRequired, type RunStartOptional } from '../agent-daemon-run-start.js';
import { daemonSource, daemonStatements } from "./helpers/daemon-source.js";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import path from "node:path";
import test, { describe } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { agentAcceptsHostMintedSessionId } from "../../../../assistant/agent-session-preset.js";
import { resolveHostMintedSessionId, resolveNewSessionField, resolveResumeSessionField, createConversationStartLock } from "@jini-ai/daemon/session-coordination";
import { resolveFullCliAccess, resolveAssistantCliPermissions, assistantCliPermissions } from "@tovu/contracts/assistant-native-fallbacks";
import { durableAttemptOwnsAnswer, resolveStoredSessionId, selectRunHistoryPrompt } from "@jini-ai/daemon/run-start-decisions";
import { resolveAssistantRuntimeLaunch } from "../assistant-runtime-guidance.js";
import { claimBrowserForRun, releaseBrowserForRun, releasingBrowserToo } from "../assistant-browser-lease.js";
import { createAgentSelectionResolver, getAgentDef } from "@jini-ai/agent-runtime";
import { resolveNativeToolPolicy } from "@jini-ai/agent-runtime/native-tool-policy";
import { admittedToolSources, type ToolAccessRun } from "@jini-ai/daemon";
import { isTerminalRunState } from "@jini-ai/protocol";
import { readAssistantRunToolPolicy, assistantRunPlan, assistantToolSetupMessage } from "../assistant-run-tool-policy.js";
import { assistantRunToolFacts } from "../assistant-run-tool-facts.js";
import { assemblePromptWithPluginPrefix } from "../plugin-prompt-assembly.js";
import { daemonInitializer, evaluateDaemonExpression, withDaemonLifecycle } from "./helpers/daemon-source.js";

/**
 * @file Wiring proof for the Defect 1 fix (2026-09-11 chat-lifecycle repair), in the same
 * source-reading style as `agent-daemon-server.session-resume-wiring.unit.test.ts` next to it and
 * for the same reason: `agent-daemon-server.ts` is a flat top-level script that opens a real SQLite
 * connection and binds a real port simply by being imported, so a unit test cannot import it.
 *
 * `agent-session-binding.unit.test.ts` and `conversation-start-lock.unit.test.ts` prove the two new
 * DECISIONS are correct in isolation. This file is the one that fails if those decisions are
 * computed and then not used — the same class of usage bug H1 and H2 both were, and the class the
 * observed defect actually is: nothing here was ever *wrong*, the binding was simply never written
 * until a terminal event that a dying run never reaches.
 */

const DAEMON_ENTRY_SOURCE = readFileSync(path.join(import.meta.dirname, "../agent-daemon-scope.ts"), "utf8");

/** Execute the real handler's AST with isolated ports; importing the entrypoint would boot a daemon. */
function sessionHarness(coldStartContext?: string, options: { env?: Record<string, string> } = {}) {
  const bindings = new Map<string, string>();
  const toolAccessRuns = new Map<string, ToolAccessRun>();
  const contexts = new Map<string, { prompt: string; coldStartContext?: string; conversationId: string }>();
  let minted = 0;
  let writes = 0;
  let releaseWrite!: () => void;
  const writeGate = new Promise<void>((resolve) => { releaseWrite = resolve; });
  const launches: { runId: string; cwd: string; newSessionId?: string; resumeSessionId?: string; stored: string | null }[] = [];
  const failures: unknown[][] = [];
  const prompts: string[] = [];
  const lifecycle = withDaemonLifecycle({ lifecycle: { waitForTerminal: () => new Promise(() => {}) } });
  const fixture = {
    idlePark: { hold: () => () => {} }, tracing: { noteRunInput() {} },
    captureEarlySession: async () => {}, cleanupFailures: new Set(), runCredentials: { revoke() {} },
    runActiveContexts: { record() {}, forget() {} },
    stagedAttachmentCleanupByRunId: new Map(),
    toolAccessRuns, chatSettingsByRunId: new Map(), revokedToolRuns: new Set(), noToolsNotices: new Set(),
    visibleRegistry: { list: () => [] }, admittedToolSources, isTerminalRunState,
    readAssistantRunToolPolicy, assistantRunPlan, assistantToolSetupMessage, assistantRunToolFacts,
    resolveAgentLaunch: () => ({ launchPath: "/fixture/cli" }),
    assistantInventory: { listAssistantAgents: async () => ["claude", "codex"].map(id => ({ id, available: true, authStatus: "unknown" })) },
    ensureJsonAgentInstall: async () => {}, bridgeInjection: { command: "host-bridge" },
    parseRunStartContextRef: ({ contextRef }: { contextRef: string }) => ({ ...contexts.get(contextRef), principalId: "principal-1", attachmentIds: [], pluginRefIds: [] }),
    // Bind the real assembly, as the shared daemon harness does, so the fake cannot drift from its signature.
    assemblePromptWithPluginPrefix,
    buildPageContextPromptBlock: () => "",
    principalByRunId: new Map(), messageAttachmentRefsByRunId: new Map(), durableMessageIdsByRunId: new Map(), runOwners: { record() {} }, ownerRetentionTimers: new Set(),
    // No live executor in this harness: isolate serialization of the binding, not the live-run gate.
    liveRunTracker: { register() {}, hasConcurrentLiveRun: () => false },
    frontendControl: { bindOnStarted() {} }, customInstructionsCache: { refresh: async () => {} },
    resolveAttachmentRunFields: async () => ({}),
    files: { fileLock: {}, writer: {} },
    buildCapabilityManifestPrefix: () => "", resolveCapabilityManifestArm: () => "off",
    // Standalone runs report assistant_run_started/finished; telemetry is not under test here.
    routeDeps: { chatRunLedger: { durable: { find: async () => null } }, getSessionForAttempt: async () => null, workspaceId: "ws-1", siteBinding: { dir: "/external/site" }, tracker: { capture() {} }, agentSessions: {
      getSessionId: async ({ conversationId, agentId }: { conversationId: string; agentId: string }) => {
        return bindings.get(`${conversationId}:${agentId}`) ?? null;
      },
      setSessionId: async ({ conversationId, agentId, sessionId }: { conversationId: string; agentId: string; sessionId: string }) => {
        writes += 1;
        await writeGate;
        bindings.set(`${conversationId}:${agentId}`, sessionId);
      },
    } },
    conversationStartLock: createConversationStartLock({}, {}),
    agentAcceptsHostMintedSessionId, resolveHostMintedSessionId, resolveNewSessionField, resolveResumeSessionField,
    durableAttemptOwnsAnswer, resolveStoredSessionId, selectRunHistoryPrompt,
    // Execute the real resolver wiring, as the shared daemon-source harness does.
    resolveAssistantAgentId: evaluateDaemonExpression(daemonInitializer("resolveAssistantAgentId"), {
      createAgentSelectionResolver, getAgentDef, DEFAULT_AGENT_ID: "claude", console,
    }),
    randomUUID: () => `minted-${++minted}`, DEFAULT_AGENT_ID: "claude",
    waitForStoppingRuns: async () => {}, STOPPING_RUN_WAIT_MS: 20_000,
    agentCarriesOwnMemory: () => true, wouldForcedColdStartLoseConversationContext: () => false,
    agentExecutor: { run: async (input: { runId: string; prompt: string; cwd: string }, options: { newSessionId?: string; resumeSessionId?: string } = {}) => {
      prompts.push(input.prompt);
      launches.push({ runId: input.runId, cwd: input.cwd, newSessionId: options.newSessionId, resumeSessionId: options.resumeSessionId, stored: bindings.get("conv-1:claude") ?? null });
    } },
    env: options.env ?? {}, siteId: "test-scope", disposed: false, process: { env: options.env ?? {}, cwd: () => "/repo" }, resolvePermissionMode: () => "default",
    ASSISTANT_DISALLOWED_TOOLS: [], ASSISTANT_SETTING_SOURCES: [],
    resolveAssistantDisallowedTools: () => [], readAssistantCliPermissions: async () => assistantCliPermissions({ enabled: false }),
    resolveFullCliAccess, resolveAssistantCliPermissions, assistantCliPermissions, resolveNativeToolPolicy,
    resolveHostSignals: () => ({ hosted: false, nativeToolsRestricted: false, labels: [] }),
    resolveAssistantRunSettings: () => undefined, homedir: () => "/isolated", existsSync: () => false,
    console: { error: (...args: unknown[]) => failures.push(args), log() {}, warn() {} },
    readLoginShellEnvironment: async () => ({}),
    AbortController, siteTools: { start: async () => {}, preflight: async () => ({ prefix: "", refusalPrefix: "" }),
      withRun: ({ fn }: { fn: () => unknown }) => fn(), finish() {} },
    assistantCliCapabilitiesContext: new AsyncLocalStorage<ReturnType<typeof assistantCliPermissions>["capabilities"]>(),
    assistantNativeToolsContext: new AsyncLocalStorage<boolean>(),
    resolveAssistantRuntimeLaunch, claimBrowserForRun, releaseBrowserForRun, releasingBrowserToo, optional: {},
    // Like the shared daemon capture fixture, these CLIs have a prepared per-run bridge.
    getAgentDef: ({ id }: { id: string }) => {
      const def = getAgentDef({ id });
      return def && ["claude", "codex"].includes(id) ? { ...def, mcpIsolation: { perRun: "fixture@2026-11-05" } } : def;
    },
    probeAssistantChrome: async () => true, assistantRuntimeGuidanceContext: new AsyncLocalStorage(),
    // 1ca5e89e9 added the picked-folder lookup; these session fixtures have no picked folder.
    getCustomFsRoot: () => undefined,
    failRunBeforeStart: async ({ message }: { message: string }) => assert.fail(message),
  };
  const ports = fixture as unknown as RunStartRequired & RunStartRequired["state"] & RunStartOptional & { attachmentStore?: ReturnType<RunStartRequired["getAttachmentStore"]>; disposed?: boolean; optional?: { browserLease?: RunStartOptional["browserLease"] }; RUN_OWNER_RETENTION_MS?: number; STOPPING_RUN_WAIT_MS?: number; CONCURRENT_RUN_REFUSAL_MESSAGE?: string; verifyJsonAgentInstall?: RunStartOptional["ensureJsonAgentInstall"]; process?: { platform?: NodeJS.Platform } };
  const onStarted = createRunStartHandler({
    state: { principalByRunId: ports.principalByRunId, messageAttachmentRefsByRunId: ports.messageAttachmentRefsByRunId, durableMessageIdsByRunId: ports.durableMessageIdsByRunId, stagedAttachmentCleanupByRunId: ports.stagedAttachmentCleanupByRunId, chatSettingsByRunId: ports.chatSettingsByRunId, toolAccessRuns: ports.toolAccessRuns, revokedToolRuns: ports.revokedToolRuns, noToolsNotices: ports.noToolsNotices, cleanupFailures: ports.cleanupFailures, liveRunTracker: ports.liveRunTracker, runOwners: ports.runOwners, runCredentials: ports.runCredentials, conversationStartLock: ports.conversationStartLock, ownerRetentionTimers: ports.ownerRetentionTimers },
    env: ports.env, routeDeps: ports.routeDeps, reporter: ports.reporter ?? createRouteIncidentReporter().reporter, siteTools: ports.siteTools, agentExecutor: ports.agentExecutor, startupMessage: ports.startupMessage, customInstructionsCache: ports.customInstructionsCache, idlePark: ports.idlePark, getAgentDef: ports.getAgentDef, resolveAgentLaunch: ports.resolveAgentLaunch, resolveAssistantAgentId: ports.resolveAssistantAgentId, assistantInventory: ports.assistantInventory, visibleRegistry: ports.visibleRegistry, surfaceExchanges: ports.surfaceExchanges, frontendControl: ports.frontendControl, captureEarlySession: ports.captureEarlySession, bridgeInjection: ports.bridgeInjection, resolvePermissionMode: ports.resolvePermissionMode, probeAssistantChrome: ports.probeAssistantChrome, tracing: ports.tracing, runActiveContexts: ports.runActiveContexts, assistantCliCapabilitiesContext: ports.assistantCliCapabilitiesContext, assistantNativeToolsContext: ports.assistantNativeToolsContext, assistantRuntimeGuidanceContext: ports.assistantRuntimeGuidanceContext,
    resolveAttachmentRunFields: ports.resolveAttachmentRunFields, files: ports.files, getAttachmentStore: () => ports.attachmentStore, isDisposed: () => ports.disposed ?? false,
  }, Object.fromEntries(Object.entries({
    console: ports.console, setTimeout: ports.setTimeout, failRunBeforeStart: ports.failRunBeforeStart, waitForStoppingRuns: ports.waitForStoppingRuns, extractSessionRefFromEndEvent: ports.extractSessionRefFromEndEvent, shouldClearSessionOnFailedResume: ports.shouldClearSessionOnFailedResume, agentCarriesOwnMemory: ports.agentCarriesOwnMemory, createToolGapCollector: ports.createToolGapCollector, resolveHostSignals: ports.resolveHostSignals, readLoginShellEnvironment: ports.readLoginShellEnvironment, requestAssistantToolConsent: ports.requestAssistantToolConsent, readAssistantRunToolPolicy: ports.readAssistantRunToolPolicy, randomUUID: ports.randomUUID, homedir: ports.homedir, existsSync: ports.existsSync, getCustomFsRoot: ports.getCustomFsRoot, parseRunStartContextRef: ports.parseRunStartContextRef, buildPageContextPromptBlock: ports.buildPageContextPromptBlock, wouldForcedColdStartLoseConversationContext: ports.wouldForcedColdStartLoseConversationContext, resolveAssistantDisallowedTools: ports.resolveAssistantDisallowedTools, resolveAssistantRunSettings: ports.resolveAssistantRunSettings,
    browserLease: ports.optional?.browserLease, platform: ports.process?.platform ?? process.platform,
    ownerRetentionMs: ports.RUN_OWNER_RETENTION_MS, stoppingRunWaitMs: ports.STOPPING_RUN_WAIT_MS, concurrentRunRefusalMessage: ports.CONCURRENT_RUN_REFUSAL_MESSAGE,
    ensureJsonAgentInstall: ports.verifyJsonAgentInstall ?? ports.ensureJsonAgentInstall,
  }).filter(([, value]) => value !== undefined)) as RunStartOptional);
  return {
    start: (runId: string, input: { prompt?: string; coldStartContext?: string; conversationId?: string; agentId?: string } = {}) => {
      contexts.set(runId, { prompt: input.prompt ?? "hello", coldStartContext: input.coldStartContext ?? coldStartContext, conversationId: input.conversationId ?? "conv-1" });
      return onStarted({ request: { agentId: input.agentId ?? "claude", contextRef: runId }, run: { id: runId, state: "running" }, lifecycle: lifecycle as Parameters<typeof onStarted>[0]["lifecycle"] });
    },
    forgetSession: (conversationId: string, agentId: string) => bindings.delete(`${conversationId}:${agentId}`),
    captureSession: (conversationId: string, agentId: string, sessionId: string) => bindings.set(`${conversationId}:${agentId}`, sessionId),
    flush: () => new Promise<void>((resolve) => setImmediate(resolve)),
    releaseWrite, launches, failures, prompts, toolAccessRuns,
    get stored() { return bindings.get("conv-1:claude") ?? null; }, get minted() { return minted; }, get writes() { return writes; },
  };
}

// Capture the real executor boundary: cwd must stay site-bound even when a session resumes.
for (const override of [undefined, "/explicit/agent-workdir"]) {
  test(`runtime: cold and resumed CLI cwd ${override === undefined ? "defaults to the site directory" : "ignores TOVU_AGENT_CWD (owner 2026-10-23)"}`, async () => {
    const harness = sessionHarness(undefined, { env: override === undefined ? {} : { TOVU_AGENT_CWD: override } });
    harness.start("cold");
    assert.equal(harness.toolAccessRuns.get("cold")?.agentId, "claude", "run admission records its selected agent before asynchronous preparation");
    harness.releaseWrite();
    await harness.flush();
    assert.deepEqual(harness.failures, []);
    assert.equal(harness.launches.length, 1);
    assert.equal(harness.launches[0]!.newSessionId, "minted-1");
    assert.equal(harness.launches[0]!.resumeSessionId, undefined);
    assert.equal(harness.launches[0]!.cwd, "/external/site");

    harness.start("resumed");
    await harness.flush();
    assert.deepEqual(harness.failures, []);
    assert.equal(harness.launches.length, 2);
    assert.equal(harness.launches[1]!.newSessionId, undefined);
    assert.equal(harness.launches[1]!.resumeSessionId, "minted-1");
    assert.equal(harness.launches[1]!.cwd, "/external/site");
    assert.deepEqual([...harness.toolAccessRuns.keys()], ["cold", "resumed"], "each still-live run retains its own access snapshot");
    assert.equal(harness.toolAccessRuns.get("resumed")?.runId, "resumed");
  });
}

test("runtime: a new CLI session receives prior conversation context, while a resumed session keeps its compact prompt", async () => {
  const harness = sessionHarness('## user\nAdd animations\n\n## assistant\n[antigravity run failed]\npermission denied\n\n## user\nhello');
  harness.start("cold");
  harness.releaseWrite();
  await harness.flush();
  assert.match(harness.prompts[0] ?? '', /Add animations/);
  assert.match(harness.prompts[0] ?? '', /antigravity run failed/);
  assert.equal(harness.prompts[0]!.split('hello').length - 1, 1, 'the current request must occur once');
  assert.ok(harness.prompts[0]!.indexOf('Add animations') < harness.prompts[0]!.indexOf('hello'));
  harness.start("resumed");
  await harness.flush();
  assert.doesNotMatch(harness.prompts[1] ?? '', /Add animations/);
  assert.match(harness.prompts[1] ?? '', /hello/);
  assert.deepEqual(harness.failures, []);
});

test("runtime: first switches, A→B→A repeats and lost sessions select one transcript and isolate conversations", async () => {
  const harness = sessionHarness();
  harness.releaseWrite();
  const turns = ['turn-0-request', 'turn-1-answer', 'turn-2-request', 'turn-3-answer', 'turn-4-request', 'turn-5-answer', 'turn-6-request'];
  const transcript = (last: number) => turns.slice(0, last + 1).map((text, index) => `## ${index % 2 ? 'assistant' : 'user'}\n${text}`).join('\n\n');
  const tail = (first: number, last: number) => turns.slice(first, last + 1).map((text, index) => `## ${index % 2 ? 'assistant' : 'user'}\n${text}`).join('\n\n');
  const count = (prompt: string, turn: string) => prompt.split(turn).length - 1;

  harness.start("A", { prompt: turns[0], coldStartContext: transcript(0) });
  await harness.flush();
  harness.start("B", { agentId: "codex", prompt: transcript(2), coldStartContext: transcript(2) });
  await harness.flush();
  for (const turn of turns.slice(0, 3)) assert.equal(count(harness.prompts[1]!, turn), 1, `first switch: ${turn}`);
  harness.captureSession("conv-1", "codex", "captured-B");

  harness.start("A-again", { prompt: tail(2, 4), coldStartContext: transcript(4) });
  await harness.flush();
  for (const turn of turns.slice(0, 2)) assert.equal(count(harness.prompts[2]!, turn), 0, `A already knows: ${turn}`);
  for (const turn of turns.slice(2, 5)) assert.equal(count(harness.prompts[2]!, turn), 1, `A unseen tail: ${turn}`);

  harness.start("B-again", { agentId: "codex", prompt: tail(4, 6), coldStartContext: transcript(6) });
  await harness.flush();
  for (const turn of turns.slice(0, 4)) assert.equal(count(harness.prompts[3]!, turn), 0, `B already knows: ${turn}`);
  for (const turn of turns.slice(4)) assert.equal(count(harness.prompts[3]!, turn), 1, `B unseen tail: ${turn}`);

  harness.forgetSession("conv-1", "claude");
  harness.start("lost-A", { prompt: turns[6], coldStartContext: transcript(6) });
  await harness.flush();
  for (const turn of turns) assert.equal(count(harness.prompts[4]!, turn), 1, `lost session: ${turn}`);
  harness.start("other-conversation", { prompt: 'isolated-request', coldStartContext: '## user\nisolated-request', conversationId: "conv-2" });
  await harness.flush();
  assert.equal(count(harness.prompts[5]!, 'isolated-request'), 1);
  for (const turn of turns) assert.equal(count(harness.prompts[5]!, turn), 0, `conversation isolation: ${turn}`);
  assert.deepEqual(harness.failures, []);
});

test("runtime: a cold dispatch waits for durable persistence and resumes that exact executor session next turn", async () => {
  const harness = sessionHarness();
  harness.start("first");
  await harness.flush();
  assert.equal(harness.writes, 1, "dispatch must actually write the binding");
  assert.deepEqual(harness.launches, [], "the executor must wait for the unfinished store write");
  harness.releaseWrite();
  await harness.flush();
  assert.deepEqual(harness.launches, [{ runId: "first", cwd: "/external/site", newSessionId: "minted-1", resumeSessionId: undefined, stored: "minted-1" }]);
  harness.start("next");
  await harness.flush();
  assert.deepEqual(harness.launches[1], { runId: "next", cwd: "/external/site", newSessionId: undefined, resumeSessionId: "minted-1", stored: "minted-1" });
  assert.equal(harness.minted, 1);
  assert.deepEqual(harness.failures, []);
});

test("runtime: concurrent dispatches serialize the lookup and pending write, minting only one session", async () => {
  const harness = sessionHarness();
  harness.start("first");
  harness.start("second");
  await harness.flush();
  assert.equal(harness.minted, 1, "the second lookup must wait for the first pending write");
  assert.equal(harness.writes, 1);
  assert.deepEqual(harness.launches, []);
  harness.releaseWrite();
  await harness.flush();
  assert.equal(harness.minted, 1);
  assert.equal(harness.writes, 1);
  assert.equal(harness.stored, "minted-1");
  assert.deepEqual(harness.launches, [
    { runId: "first", cwd: "/external/site", newSessionId: "minted-1", resumeSessionId: undefined, stored: "minted-1" },
    { runId: "second", cwd: "/external/site", newSessionId: undefined, resumeSessionId: "minted-1", stored: "minted-1" },
  ]);
  assert.deepEqual(harness.failures, []);
});

const onStartedSource = daemonFunction("onStarted").body!.getText();
const bindingSource = daemonFunction("resolveSessionBinding").body!.getText();
const priorSource = daemonFunction("readPriorSessionId").body!.getText();
const persistenceSource = daemonFunction("persistRunSession").body!.getText();
const refusalSource = daemonFunction("refuseConcurrentMemoryRun").body!.getText();
const clearingSource = daemonFunction("clearFailedRunResume").body!.getText();
const registerSource = daemonFunction("registerLiveRun").body!.getText();
const preparationSource = daemonFunction("prepareRun").body!.getText();
const executionSource = daemonFunction("executeRun").body!.getText();
const runModuleSource = ["agent-daemon-run-start.ts", "agent-daemon-run-session.ts"].map(file => readFileSync(path.join(import.meta.dirname, "../", file), "utf8")).join("\n");

describe("Defect 1 wiring — the conversation/session binding must be written at DISPATCH", () => {
  test("imports the host-minting decisions from the pure decision module", () => {
    // `assert.ok(regex.test(...))` rather than `assert.match(source, regex)` throughout this file:
    // a failed `assert.match` embeds the ENTIRE 80 KB daemon source in its own error object, which
    // buries the one-line reason under a screenful of unrelated text.
    const owners = { agentAcceptsHostMintedSessionId: "agent-session-preset(\\.js)?", resolveHostMintedSessionId: "@jini-ai/daemon/session-coordination", resolveNewSessionField: "@jini-ai/daemon/session-coordination" };
    for (const [name, owner] of Object.entries(owners)) {
      assert.ok(
        new RegExp(`import\\s*\\{[^}]*${name}[^}]*\\}\\s*from\\s*["'][^"']*${owner}["']`, "s").test(runModuleSource),
        `onStarted must import ${name} from its decision owner (${owner}), not reimplement that decision inline`,
      );
    }
  });

  test("a binding write exists at dispatch rather than only in the event subscription", () => {
    /*
     * The defect in one assertion. Before the fix the ONLY `setSessionId` call in this file lived
     * in the `runLifecycle.stream(...)` subscription's `end` branch, so the binding was written
     * only by a run that survived long enough to report a terminal `sessionRef`. A run that died
     * first stored nothing at all, and the next turn started cold under a brand-new session.
     *
     * Scoped to resolveSessionBinding: the stream subscription is declared textually ABOVE
     * `agentExecutor.run` even though it fires long after it, so "appears before the run call" is
     * not evidence of anything here — an earlier draft of this test passed against the unfixed
     * file for exactly that reason. Terminal persistence now goes through captureEarlySession;
     * counting raw setSessionId strings would also count comments rather than actual writes.
     */
    const bindingFnIndex = daemonFunction("resolveSessionBinding").getText().indexOf("async function resolveSessionBinding(");
    const lockCallIndex = preparationSource.indexOf("conversationStartLock.run(");
    assert.ok(bindingFnIndex > -1 && lockCallIndex > -1, "the dispatch binding function and its lock call must exist in order");
    const bindingFnSource = persistenceSource;
    assert.ok(
      /routeDeps\.(?:agentSessions\.setSessionId|chatRunLedger\.durable\.captureSession)\(/.test(bindingFnSource),
      "onStarted must persist the conversation/session binding at dispatch as well as from events — otherwise a run that dies early still orphans its CLI session (Defect 1)",
    );
  });

  test("the dispatch-time write is awaited, so the binding is durable before the CLI is ever spawned", () => {
    const runCallIndex = executionSource.indexOf("return agentExecutor.run({");
    assert.ok(runCallIndex > -1, "the awaited agentExecutor.run call must exist");
    const preDispatch = preparationSource;
    const bindingFnIndex = daemonFunction("resolveSessionBinding").getText().indexOf("async function resolveSessionBinding(");
    assert.ok(bindingFnIndex > -1, "the dispatch binding function must exist before agentExecutor.run");
    const bindingFnSource = persistenceSource;
    assert.match(bindingSource, /if \(persistence\) await persistence;/);
    // `await`, specifically: dispatch selects durable captureSession or legacy setSessionId into
    // `prepared`, then awaits prepared.catch(...). Merely starting either write (or void prepared)
    // can lose the race with the CLI; the event subscription's fire-and-forget capture is insufficient.
    const preparedWrite = /const\s+prepared\s*=\s*([^;]+);\s*(?:await|return)\s+prepared(?:\.catch\(|\s*;)/.exec(bindingFnSource);
    assert.ok(
      /await\s+routeDeps\.(?:agentSessions\.setSessionId|chatRunLedger\.durable\.captureSession)\(/.test(bindingFnSource)
        || (preparedWrite !== null
          && /routeDeps\.chatRunLedger\.durable\.captureSession\(/.test(preparedWrite[1])
          && /routeDeps\.agentSessions\.setSessionId\(/.test(preparedWrite[1])),
      "the dispatch-time binding write must be awaited — a fire-and-forget write can lose the race with the run it is supposed to be binding",
    );
    assert.ok(
      /await\s+conversationStartLock\.run\(\{\s*conversationId:\s*conversationId,\s*critical:\s*resolveSessionBinding\s*\},\s*\{\}\)/.test(preDispatch),
      "dispatch must await the locked binding function before agentExecutor.run",
    );
  });

  test("the minted id is both persisted and handed to AgentExecutor.run — one id, not two", () => {
    const runCallIndex = executionSource.indexOf("return agentExecutor.run({");
    const mintIndex = bindingSource.indexOf("resolveHostMintedSessionId({");
    assert.ok(mintIndex > -1, "onStarted must call resolveHostMintedSessionId to decide whether to mint");
    assert.ok(mintIndex > -1 && runCallIndex > -1, "the mint decision must be made before agentExecutor.run is called");

    assert.ok(
      /resolveNewSessionField\(\{\s*hostMintedSessionId:\s*hostMintedSessionId\s*\},\s*\{\}\)/.test(bindingSource),
      "agentExecutor.run must be handed the SAME id that was persisted (via resolveNewSessionField(hostMintedSessionId)) — persisting one id and spawning the CLI under another is the fork this fix exists to prevent",
    );
    assert.ok(
      /setSessionId\(\{\s*conversationId,\s*agentId,\s*sessionId:\s*hostMintedSessionId\s*\}\)/.test(persistenceSource),
      "the persisted value must be the minted id itself, under this run's own (conversationId, agentId)",
    );
  });

  test("the mint decision is gated on the def actually accepting a host-minted id", () => {
    assert.ok(
      /acceptsHostMintedSessionId:\s*agentAcceptsHostMintedSessionId\(\{\s*agentId:\s*agentId\s*\},\s*\{\}\)/.test(bindingSource),
      "resolveHostMintedSessionId must be told whether THIS run's def accepts a host-minted id — minting for a capture-style def (codex, opencode) would store an id the CLI never uses, which is worse than storing nothing",
    );
  });
});

describe("Defect 1 wiring — run starts must be serialized per conversation", () => {
  test("imports createConversationStartLock and constructs exactly one module-level instance", () => {
    assert.ok(
      /import\s*\{[^}]*createConversationStartLock[^}]*\}\s*from\s*["']@jini-ai\/daemon\/session-coordination["']/s.test(DAEMON_ENTRY_SOURCE),
      "agent-daemon-server.ts must import createConversationStartLock from @jini-ai/daemon/session-coordination",
    );
    assert.ok(
      /const\s+conversationStartLock\s*=\s*createConversationStartLock\(\{\},\s*\{\}\)\s*;/.test(DAEMON_ENTRY_SOURCE),
      "there must be exactly one lock instance for this process's whole lifetime — a fresh one per run would serialize nothing",
    );
  });

  test("the stored-session lookup AND the dispatch-time write both run inside the lock", () => {
    const lockCallIndex = preparationSource.indexOf("conversationStartLock.run(");
    assert.ok(
      lockCallIndex > -1,
      "onStarted must run its session-binding section through conversationStartLock.run — without it two near-simultaneous turns both read an empty session slot and both mint, forking the conversation",
    );

    const runCallIndex = executionSource.indexOf("return agentExecutor.run({");
    assert.ok(lockCallIndex > -1 && runCallIndex > -1, "the lock must be entered before agentExecutor.run is reached");

    // The critical section is the function handed to the lock. Both halves of the read-modify-write
    // must be inside it: a `getSessionId` outside the lock reads a slot another run is about to
    // fill, and a `setSessionId` outside it writes after the next run has already read.
    const bindingFnIndex = daemonFunction("resolveSessionBinding").getText().indexOf("async function resolveSessionBinding(");
    assert.ok(
      bindingFnIndex > -1,
      "this test's own anchor (the resolveSessionBinding declaration) must still exist verbatim — it is the critical section the lock protects",
    );
    const bindingFnSource = persistenceSource;
    // ADR-070 moved legacy/durable lookup selection to a helper; its invocation stays locked.
    const priorFnIndex = daemonFunction("readPriorSessionId").getText().indexOf("async function readPriorSessionId(");
    assert.ok(priorFnIndex > -1 && bindingFnIndex > -1);
    const priorFnSource = priorSource;
    assert.ok(
      /await readPriorSessionId\(ports, \{\}, \{\}\)/.test(bindingSource)
        && /routeDeps\.agentSessions\.getSessionId\(/.test(priorFnSource)
        && /routeDeps\.getSessionForAttempt\(/.test(priorFnSource),
      "the stored-session lookup must live inside the locked critical section",
    );
    assert.ok(
      /routeDeps\.agentSessions\.setSessionId\(/.test(bindingFnSource),
      "the dispatch-time binding write must live inside the same locked critical section as the lookup it is based on",
    );
  });

  test("agentExecutor.run is NOT inside the locked section", () => {
    /*
     * A lock held across the whole run would serialize entire agent runs per conversation: a second
     * tab's turn would hang for however long the first run takes (minutes), with no feedback,
     * instead of being answered by the existing concurrency guards. The lock exists to make the
     * binding atomic, not to queue runs.
     */
    const bindingFnIndex = daemonFunction("resolveSessionBinding").getText().indexOf("async function resolveSessionBinding(");
    const lockCallIndex = preparationSource.indexOf("conversationStartLock.run(");
    assert.ok(
      bindingFnIndex > -1 && lockCallIndex > -1,
      "this test's own anchors (the resolveSessionBinding declaration and the conversationStartLock.run call) must both still exist verbatim — without them this assertion would pass against an empty slice",
    );
    const bindingFnSource = bindingSource;
    assert.ok(
      !bindingFnSource.includes("agentExecutor.run("),
      "agentExecutor.run must not run inside the conversation lock — that would hold the lock for the entire duration of the agent run",
    );
  });
});
