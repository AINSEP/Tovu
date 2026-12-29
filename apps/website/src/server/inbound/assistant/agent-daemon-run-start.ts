import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { isTerminalRunState } from "@jini-ai/protocol";
import { runDetached } from "#src/server/runtime/composition/modules/assistant-detached-task";
import { createRunActiveContextStore } from "@jini-ai/daemon/http";
import { resolveSessionBinding as bindRunSession, subscribeRunSession, type RunSessionBinding } from "./agent-daemon-run-session.js";
import { prepareRunToolAccess } from "./agent-daemon-run-tool-access.js";
import { launchAgentRun } from "./agent-daemon-run-launch.js";
import type { AgentDaemonCoreDeps } from "../../runtime/composition/agent-daemon-core-deps.js";
import { type createAttachmentRunFieldsResolver, type AttachmentRunFields } from "./agent-daemon-scope-attachments.js";
import { readAssistantRunToolPolicy } from "./assistant-run-tool-policy.js";
import { requestAssistantToolConsent } from "./assistant-tool-consent.js";
import { type ChatSettingsSnapshot } from "@jini-ai/daemon/chat-settings";
import { DEFAULT_TERMINAL_RETENTION_MS, admittedToolSources, type ToolAccessRun, createAgentExecutor } from "@jini-ai/daemon";
import { createDaemonSiteTools } from "./agent-daemon-site-tools.js";
import { createAgentDaemonIdlePark } from "./agent-daemon-idle-park.js";
import { installOwnedJsonAgent } from "@jini-ai/mcp";
import { createTimedRunState } from "./run-startup-timing.js";
import { readLoginShellEnvironment } from "@jini-ai/platform/child-environment";
import { resolveHostSignals } from "#src/features/agent-plugins/host-signals";
import { type AssistantCliPermissions } from "@tovu/contracts/assistant-subagents-policy";
import { createToolGapCollector } from "@jini-ai/daemon/tool-audit";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { maskSecretsAndPaths } from "../shared/refusal-reason.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { type Principal } from "@jini-ai/core";
import { traceRunLifecycle } from "./run-lifecycle-tracing.js";
import type { AgentExecutorRuntimePorts } from "@jini-ai/daemon/ports/runtime";
import type { AgentRuntimePort } from "@jini-ai/daemon/ports/agent-runtime";
import { createAgentSelectionResolver, createNativeAgentRuntime } from "@jini-ai/agent-runtime";
import { createFrontendControl } from "@jini-ai/daemon/http";
import type { AttachmentStore } from "@jini-ai/core/contracts/site/daemon-http";
import type { RunStartHandler } from "@jini-ai/daemon/http";
import { designPluginInstruction } from "#src/features/agent-plugins/design-intent";
import { assemblePromptWithPluginPrefix } from "./plugin-prompt-assembly.js";
import { AGENT_PLUGIN_DISCOVERY_POINTER, buildPluginPromptVariants, type PluginPromptVariant } from "./agent-plugin-prompt-variants.js";
import type { AgentPluginGuidanceOffer } from "@jini-ai/core/contracts/site/daemon";
import { buildCapabilityManifestPrefix, resolveCapabilityManifestArm } from "./capability-manifest-prefix.js";
import { resolveAssistantRunSettings } from "./assistant-system-overlay.js";
import { resolveAssistantDisallowedTools } from "@tovu/contracts/assistant-native-fallbacks";
import { createAssistantChromeProbe, type AssistantRuntimeGuidanceInput } from "./assistant-runtime-guidance.js";
import { getCustomFsRoot } from "@jini-ai/cms/fs-files/custom-root-store";
import { createAssistantAgentInventory } from "#src/assistant/agents";
import { agentCarriesOwnMemory, CONCURRENT_RUN_REFUSAL_MESSAGE, waitForStoppingRuns } from "#src/assistant/agent-session-preset";
import { extractSessionRefFromEndEvent, shouldClearSessionOnFailedResume, wouldForcedColdStartLoseConversationContext, createLiveRunTracker, failRunBeforeStart, STOPPING_RUN_WAIT_MS, createConversationStartLock } from "@jini-ai/daemon/session-coordination";
import { createCustomInstructionsCache } from "@jini-ai/agent-runtime/custom-instructions";
import { createRunOwnerRegistry, createRunScopedCredentials } from "#src/assistant/daemon-access";
import { resolveMcpJsonInjection } from "#src/assistant/mcp-injection";
import { parseRunStartContextRef } from "#src/assistant/run-start-context";
import { buildPageContextPromptBlock } from "#src/assistant/run-page-context";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createEarlySessionCapture } from "./early-run-session.js";
import { durableAttemptOwnsAnswer, selectRunHistoryPrompt } from "@jini-ai/daemon/run-start-decisions";
import type { ExclusiveRunLease } from "@jini-ai/daemon/exclusive-run-lease";
import { releasingBrowserToo } from "./assistant-browser-lease.js";

/** The `run`/`lifecycle` shape `RunStartHandler` receives — derived rather than imported directly
 *  from `@jini-ai/daemon`/`@jini-ai/protocol` so this file adds no new package-import edge just to
 *  name a type its one existing `RunStartHandler` import already carries structurally. */
type OnStartedContext = Parameters<RunStartHandler>[0];
export type RunStartState = { agentId: string; prompt: string; attemptedResumeSessionId: string | null; startupStage: string;
  /** Offered optional guidance and its argv-fit prompts; set only for an argv-bound selected adapter. */
  pluginVariants?: { offer: AgentPluginGuidanceOffer; variants: readonly PluginPromptVariant[] } | undefined };
export type RunStartRequired = {
  state: {
    principalByRunId: Map<string, Principal>; messageAttachmentRefsByRunId: Map<string, readonly string[]>;
    durableMessageIdsByRunId: Map<string, string>; stagedAttachmentCleanupByRunId: Map<string, () => Promise<void>>;
    chatSettingsByRunId: Map<string, ChatSettingsSnapshot>; toolAccessRuns: Map<string, ToolAccessRun>;
    revokedToolRuns: Set<string>; noToolsNotices: Set<string>; cleanupFailures: Set<string>;
    liveRunTracker: ReturnType<typeof createLiveRunTracker>; runOwners: ReturnType<typeof createRunOwnerRegistry>;
    runCredentials: ReturnType<typeof createRunScopedCredentials>; conversationStartLock: ReturnType<typeof createConversationStartLock>;
    ownerRetentionTimers: Set<ReturnType<typeof setTimeout>>;
  };
  env: NodeJS.ProcessEnv; routeDeps: AgentDaemonCoreDeps; reporter: Pick<ErrorReporter, "record">;
  siteTools: ReturnType<typeof createDaemonSiteTools>; agentExecutor: Pick<ReturnType<typeof createAgentExecutor>, 'run'>;
  /** The bound agent runtime's startup-failure formatter (daemon R8b: `failRunBeforeStart` with a startup exception needs it). */
  startupMessage: AgentRuntimePort['failures']['startupMessage'];
  customInstructionsCache: Pick<ReturnType<typeof createCustomInstructionsCache>, 'refresh'>;
  idlePark: Pick<ReturnType<typeof createAgentDaemonIdlePark>, 'hold'>;
  getAgentDef: ReturnType<typeof createNativeAgentRuntime>['getAgentDef'];
  resolveAgentLaunch: ReturnType<typeof createNativeAgentRuntime>['resolveAgentLaunch'];
  resolveAssistantAgentId: ReturnType<typeof createAgentSelectionResolver>;
  assistantInventory: Pick<ReturnType<typeof createAssistantAgentInventory>, 'listAssistantAgents'>;
  visibleRegistry: ReturnType<typeof createDaemonSiteTools>['registry']; surfaceExchanges: ReturnType<typeof createSurfaceExchangeStore>;
  frontendControl: Pick<ReturnType<typeof createFrontendControl>, 'bindOnStarted'>;
  captureEarlySession: ReturnType<typeof createEarlySessionCapture>;
  bridgeInjection: ReturnType<typeof resolveMcpJsonInjection>;
  resolvePermissionMode: () => 'bypass' | 'restricted'; probeAssistantChrome: ReturnType<typeof createAssistantChromeProbe>;
  tracing: Pick<ReturnType<typeof traceRunLifecycle>, 'noteRunInput'>;
  runActiveContexts: ReturnType<typeof createRunActiveContextStore>;
  assistantCliCapabilitiesContext: AsyncLocalStorage<AssistantCliPermissions['capabilities']>;
  assistantNativeToolsContext: AsyncLocalStorage<boolean>;
  assistantRuntimeGuidanceContext: AsyncLocalStorage<AssistantRuntimeGuidanceInput>;
  getAttachmentStore: () => AttachmentStore | undefined; isDisposed: () => boolean;
  resolveAttachmentRunFields: ReturnType<typeof createAttachmentRunFieldsResolver>;
  files: Pick<AgentExecutorRuntimePorts, "fileLock" | "writer">;
};
export type RunStartOptional = {
  browserLease?: ExclusiveRunLease; platform?: NodeJS.Platform; console?: Pick<Console, 'error' | 'warn' | 'log'>;
  setTimeout?: typeof setTimeout; ownerRetentionMs?: number; stoppingRunWaitMs?: number; concurrentRunRefusalMessage?: string;
  failRunBeforeStart?: typeof failRunBeforeStart;
  waitForStoppingRuns?: typeof waitForStoppingRuns;
  extractSessionRefFromEndEvent?: typeof extractSessionRefFromEndEvent;
  shouldClearSessionOnFailedResume?: typeof shouldClearSessionOnFailedResume;
  agentCarriesOwnMemory?: typeof agentCarriesOwnMemory;
  createToolGapCollector?: typeof createToolGapCollector;
  resolveHostSignals?: typeof resolveHostSignals;
  readLoginShellEnvironment?: typeof readLoginShellEnvironment;
  requestAssistantToolConsent?: typeof requestAssistantToolConsent;
  ensureJsonAgentInstall?: typeof installOwnedJsonAgent;
  readAssistantRunToolPolicy?: typeof readAssistantRunToolPolicy;
  randomUUID?: typeof randomUUID;
  homedir?: typeof homedir;
  existsSync?: typeof existsSync;
  getCustomFsRoot?: typeof getCustomFsRoot;
  parseRunStartContextRef?: typeof parseRunStartContextRef;
  buildPageContextPromptBlock?: typeof buildPageContextPromptBlock;
  wouldForcedColdStartLoseConversationContext?: typeof wouldForcedColdStartLoseConversationContext;
  resolveAssistantDisallowedTools?: typeof resolveAssistantDisallowedTools;
  resolveAssistantRunSettings?: typeof resolveAssistantRunSettings;
};
export type RunStartPorts = RunStartRequired & Required<Omit<RunStartOptional, 'browserLease'>> & Pick<RunStartOptional, 'browserLease'>;
export type RunPorts = RunStartPorts & NonNullable<ReturnType<typeof decodeRunStart>> & {
  request: OnStartedContext['request']; run: Pick<OnStartedContext['run'], 'id'>; runLifecycle: OnStartedContext['lifecycle'];
  principal: Principal; pluginAbort: AbortController; unsubscribePluginCancel: () => void; runState: RunStartState;
};

export function createRunStartHandler(required: RunStartRequired, optional: RunStartOptional = {}): RunStartHandler {
  const ports: RunStartPorts = { ...required,
    failRunBeforeStart, waitForStoppingRuns, extractSessionRefFromEndEvent, shouldClearSessionOnFailedResume, agentCarriesOwnMemory, createToolGapCollector, resolveHostSignals, readLoginShellEnvironment, requestAssistantToolConsent, ensureJsonAgentInstall: installOwnedJsonAgent, readAssistantRunToolPolicy, randomUUID, homedir, existsSync, getCustomFsRoot, parseRunStartContextRef, buildPageContextPromptBlock, wouldForcedColdStartLoseConversationContext, resolveAssistantDisallowedTools, resolveAssistantRunSettings,
    console: globalThis.console, setTimeout: globalThis.setTimeout, platform: process.platform,
    ownerRetentionMs: DEFAULT_TERMINAL_RETENTION_MS, stoppingRunWaitMs: STOPPING_RUN_WAIT_MS, concurrentRunRefusalMessage: CONCURRENT_RUN_REFUSAL_MESSAGE,
    ...optional,
  };
  return onStarted.bind(undefined, ports);
}

function onStarted(ports: RunStartPorts, { request, run: startedRun, lifecycle: runLifecycle }: OnStartedContext): void {
  const { resolveAssistantAgentId, frontendControl } = ports;
  const run = Object.freeze({ ...startedRun });
  const terminal = holdRun({ ports, run, runLifecycle });
  const decoded = decodeRunStart(ports, { request, run, runLifecycle });
  if (!decoded) return;
  // One agent id for the whole run: the session subscription, attachment preparation and the
  // session binding below must all key by the same agent.
  // Saved selections can outlive an adapter; resolve once before any per-agent state is read.

  // H1 fix: set once `storedSessionId` is resolved below, read by the stream subscription's
  // `shouldClearSessionOnFailedResume` check — `null` (unchanged) means this run never attempted a
  // resume in the first place, so a failed/no-sessionRef end event has nothing stale to clear.
  const runState = createTimedRunState<RunStartState>({ runId: run.id, console: ports.console,
    initial: { agentId: resolveAssistantAgentId({ agentId: request.agentId }), prompt: decoded.prompt, attemptedResumeSessionId: null, startupStage: "custom instructions" } });
  const pluginAbort = new AbortController();
  const unsubscribePluginCancel = runLifecycle.onCancelRequested({ runId: run.id, listener: () => pluginAbort.abort() });
  const runPorts = { ...ports, ...decoded, request, run, runLifecycle, pluginAbort, unsubscribePluginCancel, runState };
  registerLiveRun(runPorts);
  scheduleTerminalCleanup({ ports: runPorts, terminal });
  subscribeRunSession(runPorts);
  // Bind this run to the tab that started it, so `page.*` calls have an addressee. A run has
  // exactly one originating surface, which is what makes the routing unambiguous with several
  // admin tabs open — there is no heuristic that could pick a window nobody is watching.
  //
  // A failed bind never fails the run (see `onBindError` above): the agent simply cannot drive the
  // page and says so on each attempt, where killing an otherwise-working session over one optional
  // channel would turn a degraded run into no run at all. The facade also releases the binding on
  // terminal, so a long-lived tab does not accumulate bindings for runs that ended.
  frontendControl.bindOnStarted({ request, run, lifecycle: runLifecycle });

  scheduleRunPreparation({ ports: runPorts });
}

function scheduleRunPreparation({ ports }: { ports: RunPorts }, _optional = {}): void {
  const { run, customInstructionsCache, idlePark, reporter } = ports;
  const release = idlePark.hold({}, {});
  void runDetached({ reporter, operation: "assistant.run.preparation-task", work: async () => {
    try {
      // Refresh precedes launch because the runtime reads these instructions synchronously.
      await customInstructionsCache.refresh();
      await prepareRun(ports);
    } catch (error) {
      await terminalizePreparationFailure({ ports, error });
    } finally { release(); }
  } }, { attributes: { runId: run.id } });
}

async function terminalizePreparationFailure({ ports, error }: { ports: RunPorts; error: unknown }, _optional = {}): Promise<void> {
  const { run, runLifecycle, reporter, failRunBeforeStart, runState, pluginAbort } = ports;
  const status = await runLifecycle.get({ runId: run.id });
  // The runtime owns faults it already terminalized, and an owner's Stop is expected.
  if (pluginAbort.signal.aborted || (status && isTerminalRunState({ state: status.state }))) return;
  const { errorId } = reporter.record({ error, step: "Prepare assistant execution", operation: "assistant.run.prepare" }, {
    attributes: { runId: run.id, stage: runState.startupStage.toLowerCase().replaceAll(" ", "-") },
  });
  // Say the step and the cause, so the person can tell whether sending again can help.
  const reason = maskSecretsAndPaths({ text: ports.startupMessage({ stage: runState.startupStage, error }, {}) });
  await failRunBeforeStart({ lifecycle: runLifecycle, runId: run.id, message: `${reason}\nReference ${errorId}.` }, {});
}

function holdRun({ ports, run, runLifecycle }: {
  ports: RunStartPorts; run: RunPorts["run"]; runLifecycle: RunPorts["runLifecycle"];
}, _optional = {}): Promise<void> {
  const { idlePark, browserLease, reporter } = ports;
  // Every CLI run is busy, including headless runs. One observed waiter gates both consumers.
  const releaseRun = releasingBrowserToo({ release: idlePark.hold({}, {}), lease: browserLease, runId: run.id });
  const attributes = { runId: run.id };
  const terminal = runDetached({ reporter, operation: "assistant.run.wait-for-terminal", work: async () => {
    await runLifecycle.waitForTerminal({ runId: run.id });
  } }, { attributes });
  void runDetached({ reporter, operation: "assistant.run.release-activity", work: async () => {
    try { await terminal; } finally { releaseRun(); }
  } }, { attributes });
  return terminal;
}

function noteFullRunInput({ routeDeps, tracing, runId, input }: Pick<RunStartRequired, "routeDeps" | "tracing"> & { runId: string; input: string }, _optional = {}): void {
  if (routeDeps.aiTraceSink?.capture === "full") tracing.noteRunInput({ runId, input });
}

function decodeRunStart(ports: RunStartPorts, { request, run, runLifecycle }: { request: OnStartedContext["request"]; run: Pick<OnStartedContext["run"], "id">; runLifecycle: OnStartedContext["lifecycle"] }) {
  const { routeDeps, tracing, parseRunStartContextRef, failRunBeforeStart, console } = ports;
  try {
    // `frontendBindToken` also rides in this envelope but is deliberately not read here —
    // `createFrontendControl`'s own `resolveBindToken` above owns that field, so there is exactly
    // one place that decides which tab a run may drive.
    const { prompt: rawPrompt, coldStartContext: rawColdStartContext, principalId, attachmentIds, pluginRefIds, agentPluginState = { decision: null, excluded: [] }, model, reasoning,
      conversationId, pageContext, assistantMessageId: durableMessageId, recoveryMode, recoverySessionId, routine } =
      parseRunStartContextRef({ contextRef: request.contextRef });
    // The dispatch marker is an envelope line for development tooling.
    const dispatchMarker = /^<<SUBAGENT_DISPATCH>>[ \t]*(?:\r?\n(?:[ \t]*\r?\n)*|$)/;
    const prompt = rawPrompt.replace(dispatchMarker, "");
    if (prompt !== rawPrompt && !prompt.trim()) throw new Error("Missing request after dispatch marker");
    const coldStartContext = rawColdStartContext?.replace(dispatchMarker, "");
    noteFullRunInput({ routeDeps, tracing, runId: run.id, input: prompt });
    const principal = Object.freeze({ id: principalId });
    return { prompt, coldStartContext, principal, attachmentIds, pluginRefIds, agentPluginState, model, reasoning, conversationId, pageContext, durableMessageId, recoveryMode, recoverySessionId, routine };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    void runDetached({ reporter: ports.reporter, operation: "assistant.run.refuse-malformed", work: () =>
      failRunBeforeStart({ lifecycle: runLifecycle, runId: run.id, message: "The assistant could not start: the request was malformed." }, {}),
    }, { attributes: { runId: run.id } });
    console.error(`[agent-daemon] run ${run.id}: malformed contextRef`, message);
    return null;
  }
}

function registerLiveRun(ports: RunPorts, _optional = {}) {
  const { run, principal, pluginRefIds, attachmentIds, durableMessageId, conversationId, pageContext, runActiveContexts } = ports;
  const { principalByRunId, toolAccessRuns, messageAttachmentRefsByRunId, durableMessageIdsByRunId, runOwners, liveRunTracker } = ports.state;
  const { agentId } = ports.runState;
  principalByRunId.set(run.id, principal);
  toolAccessRuns.set(run.id, { runId: run.id, agentId, pluginIds: pluginRefIds });
  messageAttachmentRefsByRunId.set(run.id, attachmentIds);
  if (durableMessageId !== undefined) durableMessageIdsByRunId.set(run.id, durableMessageId);
  runOwners.record({ runId: run.id, principalId: principal.id }, {});
  // Durable admin turns settle in the API, which can observe daemon death and recovery. Only
  // standalone daemon runs report here, so a recovery attempt never becomes another logical run.
  if (durableMessageId === undefined) observeStandaloneRun({ ports });

  // H2 fix (`Jini packages/daemon/src/session-coordination.ts`): registered synchronously, in this same
  // never-`await`-ed-yet prefix, so a second `onStarted` call for the same conversation — however
  // close together the two requests arrive — is guaranteed to observe this run as already live.
  // A no-op when `conversationId` is absent, matching the stream subscription below: there is
  // nothing to key concurrency by for a daemon client other than the admin chat pane.
  if (conversationId !== undefined) liveRunTracker.register({ conversationId: conversationId, runId: run.id }, {});
  if (pageContext !== undefined) runActiveContexts.record({ runId: run.id, pageContext });
}

function observeStandaloneRun({ ports }: { ports: RunPorts }, _optional = {}): void {
  const { run, principal, routeDeps, runLifecycle, reporter } = ports;
  void routeDeps.tracker.capture({ name: "assistant_run_started", userId: principal.id }, {
    properties: { chatSurface: "daemon", logicalRunId: run.id, eventId: `assistant-start:${run.id}` },
  });
  void runDetached({ reporter, operation: "assistant.run.analytics-stream", work: async () => {
    await runLifecycle.stream({ runId: run.id, onEvent: event => {
      if (event.kind !== "end") return;
      void routeDeps.tracker.capture({ name: "assistant_run_finished", userId: principal.id }, {
        properties: { chatSurface: "daemon", logicalRunId: run.id, ...(event.payload.status ? { outcome: event.payload.status } : {}), eventId: `assistant-finish:${run.id}` },
      });
    } });
  } }, { attributes: { runId: run.id } });
}

function scheduleTerminalCleanup({ ports, terminal }: { ports: RunPorts; terminal: Promise<void> }, _optional = {}): void {
  const { run, idlePark, reporter } = ports;
  void runDetached({ reporter, operation: "assistant.run.cleanup", work: async () => {
    await terminal;
    const release = idlePark.hold({}, {});
    try {
      // Revoke runtime access before removing files. Attachment cleanup still runs if teardown fails.
      await runDetached({ reporter, operation: "assistant.run.cleanup", work: () => teardownTerminalRun({ ports }) }, {
        attributes: { runId: run.id },
      });
      await cleanupRunAttachments({ ports });
    } finally { release(); }
  } }, { attributes: { runId: run.id } });
}

async function teardownTerminalRun({ ports }: { ports: RunPorts }, _optional = {}): Promise<void> {
  const { run, reporter, pluginAbort, unsubscribePluginCancel, siteTools, runActiveContexts, conversationId } = ports;
  const state = ports.state;
  const attributes = { runId: run.id };
  // Each teardown is independent. A failed extension must still allow access revocation.
  for (const work of [
    () => { pluginAbort.abort(); },
    unsubscribePluginCancel,
    () => siteTools.finish({ runId: run.id }),
  ]) await runDetached({ work, reporter, operation: "assistant.run.cleanup" }, { attributes });

  state.principalByRunId.delete(run.id);
  state.chatSettingsByRunId.delete(run.id);
  state.toolAccessRuns.delete(run.id);
  state.revokedToolRuns.delete(run.id);
  state.messageAttachmentRefsByRunId.delete(run.id);
  state.durableMessageIdsByRunId.delete(run.id);
  await runDetached({ work: () => state.runCredentials.revoke({ runId: run.id }, {}), reporter, operation: "assistant.run.cleanup" }, { attributes });
  runActiveContexts.forget({ runId: run.id });
  if (conversationId !== undefined) state.liveRunTracker.unregister({ conversationId, runId: run.id }, {});
  retainTerminalOwner({ ports });
}

function retainTerminalOwner({ ports }: { ports: RunPorts }, _optional = {}): void {
  const { run, state, setTimeout, ownerRetentionMs, reporter } = ports;
  // Replay still needs ownership. Once forgotten, any retained route fails closed.
  const retention = setTimeout(() => {
    void runDetached({ reporter, operation: "assistant.run.retire-owner", work: () => {
      state.ownerRetentionTimers.delete(retention);
      state.runOwners.forget({ runId: run.id }, {});
      state.cleanupFailures.delete(run.id);
    } }, { attributes: { runId: run.id } });
  }, ownerRetentionMs).unref();
  state.ownerRetentionTimers.add(retention);
}

async function cleanupRunAttachments({ ports }: { ports: RunPorts }, _optional = {}): Promise<void> {
  const { run, state, getAttachmentStore, reporter } = ports;
  const attributes = { runId: run.id };
  const cleanupStaged = state.stagedAttachmentCleanupByRunId.get(run.id);
  state.stagedAttachmentCleanupByRunId.delete(run.id);
  // Start both callbacks under observation. The store TTL remains the backstop on failure.
  await Promise.all([
    runDetached({ work: () => cleanupStaged?.(), reporter, operation: "assistant.run.cleanup-staged-attachments" }, { attributes }),
    runDetached({ work: () => getAttachmentStore()?.cleanupRun({ runId: run.id }), reporter, operation: "assistant.run.cleanup-claimed-attachments" }, { attributes }),
  ]);
}

async function prepareRun(ports: RunPorts, _optional = {}) {
  const { run, runLifecycle, attachmentIds, pluginAbort, siteTools, principal, pluginRefIds, visibleRegistry, conversationId, resolveAttachmentRunFields, failRunBeforeStart } = ports;
  const { toolAccessRuns, conversationStartLock } = ports.state;
  let { agentId } = ports.runState;
  const resolveSessionBinding = bindRunSession.bind(undefined, ports);
  // One generic preparation turns every claimed file into image pixels or a file notice.
  // Runtime wire adapters decide how to carry those pixels; the CMS adapter owns authorization.
  ports.runState.startupStage = 'attachment preparation';
  // Fails the run outright rather than silently continuing without the image: the same severity
  // this handler already gives a malformed `contextRef` above. A user who attached a screenshot
  // and gets a run that never saw it (already-claimed, expired past `retentionMs`, or an
  // integrity check failure) would otherwise get a confusing answer about content the agent never
  // looked at, with nothing explaining why.
  const attachmentRunFields = await resolveAttachmentRunFields({ run, attachmentIds, runLifecycle, agentId }, {});
  if (!attachmentRunFields) return;
  pluginAbort.signal.throwIfAborted();
  // Its own name: the slow-start log and failure reports must tell this roster fetch apart from
  // the plugin preflight below, or a long wait cannot be attributed to either.
  ports.runState.startupStage = 'site tool catalog';
  await siteTools.start({ runId: run.id, principalId: principal.id });

// Serialized per conversation (`Jini packages/daemon/src/session-coordination.ts`): `resolveSessionBinding` is a
// read-modify-write over `assistant_agent_sessions` with an `await` in the middle, so two
// near-simultaneous turns on one conversation could otherwise both observe an empty session
// slot and both mint — forking the conversation exactly the way the terminal-event-only write
// did. Deliberately does NOT cover `agentExecutor.run` below: holding the lock across a whole
// agent run would queue a second tab's turn behind it for minutes with no feedback.
ports.runState.startupStage = 'tool access consent';
const admitted = siteTools.withRun({ runId: run.id, fn: () => admittedToolSources({ tools: visibleRegistry.list({}) }) });
toolAccessRuns.set(run.id, { runId: run.id, agentId, ...admitted, pluginIds: [...new Set([...pluginRefIds, ...admitted.pluginIds])] });
const selectedAgent = await prepareRunToolAccess({ ports, selectedAgentId: agentId });
if (selectedAgent === null) return;
agentId = selectedAgent; ports.runState.agentId = agentId;
const toolAccessRun = toolAccessRuns.get(run.id);
if (!toolAccessRun) throw new Error("agent run has no tool access record after preparation");
toolAccessRuns.set(run.id, { ...toolAccessRun, agentId });
// Preparation mode follows the adapter selected above, never the originally stored request.
ports.runState.startupStage = 'Agent Plugin preparation';
const pluginPreparation = await prepareSitePlugins(ports, { agentId }, {});
if (pluginPreparation.prefix === null) {
  const { pinRefusal } = pluginPreparation;
  const why = pinRefusal ? `\n${maskSecretsAndPaths({ text: pinRefusal })}` : "";
  await failRunBeforeStart({ lifecycle: runLifecycle, runId: run.id, message: `The assistant could not start: a selected Agent Plugin could not be loaded.${why}` }, {}); return;
}
const pluginPromptPrefix = pluginPreparation.prefix;
ports.runState.startupStage = 'session binding';
const sessionBinding = await conversationStartLock.run({ conversationId: conversationId, critical: resolveSessionBinding }, {});
if (sessionBinding === null) return;
assembleRunPrompt({ ...ports, sessionBinding, attachmentRunFields, pluginPreparation, pluginPromptPrefix });
if (!(await durableAttemptStillOwnsAnswer(ports, {}))) {
  await failRunBeforeStart({ lifecycle: runLifecycle, runId: run.id, message: "This execution attempt no longer owns the answer." }, {}); return;
}
ports.runState.startupStage = 'CLI launch';
await launchAgentRun({ ...ports, sessionBinding, attachmentRunFields, pluginIds: pluginPreparation.pluginIds }, {});
}

function assembleRunPrompt(ports: RunPorts & { sessionBinding: RunSessionBinding; attachmentRunFields: AttachmentRunFields; pluginPreparation: { refusalPrefix: string; offer?: AgentPluginGuidanceOffer | null }; pluginPromptPrefix: string }, _optional = {}) {
  const { sessionBinding, attachmentRunFields, pluginPreparation, pluginPromptPrefix, coldStartContext, pageContext, env, agentCarriesOwnMemory, buildPageContextPromptBlock } = ports;
  let { prompt } = ports.runState;
  const designInstruction = designPluginInstruction({ query: prompt }, { excluded: ports.agentPluginState.excluded });
  // The browser cannot know whether the daemon still has a native session to resume.
  prompt = selectRunHistoryPrompt({ prompt, coldStartContext, resumeSessionId: sessionBinding.sessionFields.resumeSessionId,
  carriesOwnMemory: agentCarriesOwnMemory({ agentId: sessionBinding.agentId }, {}) }, {});
  // Select history before decorating it, so cold starts retain the same page, attachment and
  // plugin instructions as resumes.
  // In-app runs carry the admin screen context, not instructions for the development dispatcher.
  prompt = assemblePromptWithPluginPrefix({ basePrompt: prompt, pluginPromptPrefix: buildPageContextPromptBlock({ context: pageContext }) });
  prompt += attachmentRunFields.attachmentNotice ?? "";
  // Experimental delivery-mechanism measurement (see capability-manifest-prefix.ts's own header) —
  // prepended BEFORE the plugin prefix. Off by default; a no-op unless a probe sets
  // `TOVU_CAPABILITY_MANIFEST_ARM` for this process.
  prompt = assemblePromptWithPluginPrefix({ basePrompt: prompt, pluginPromptPrefix: buildCapabilityManifestPrefix({ arm: resolveCapabilityManifestArm(env) }) });
  // What this boot REFUSED to admit from external MCP servers, in the one channel a model does
  // not have to go looking for. Not a tool, deliberately: a model that does not know it is
  // missing anything never calls the tool that would tell it — see `refusal-notice.ts`. `""`
  // on a clean boot, in which case `assemblePromptWithPluginPrefix` is a no-op.
  prompt = assemblePromptWithPluginPrefix({ basePrompt: prompt, pluginPromptPrefix: pluginPreparation.refusalPrefix });
  prompt = assemblePromptWithPluginPrefix({ basePrompt: prompt, pluginPromptPrefix: designInstruction });
  // One base, built once from the final selected history; variants differ only in optional guidance.
  const { offer } = pluginPreparation;
  ports.runState.pluginVariants = offer ? { offer, variants: buildPluginPromptVariants({ basePrompt: prompt, offer, discoveryPointer: AGENT_PLUGIN_DISCOVERY_POINTER }, { pinnedPrefix: pluginPromptPrefix }) } : undefined;
  prompt = assemblePromptWithPluginPrefix({ basePrompt: prompt, pluginPromptPrefix });
  ports.runState.prompt = prompt;
}

/** The server owns pinned guidance and automatic consent, including later tool-triggered
 * preparation. No controller or plugin lifecycle is constructed in this process. Transport
 * failure remains optional for automatic guidance, but an explicit pinned pick fails closed. */
async function prepareSitePlugins(ports: RunPorts, { agentId }: { agentId: string }, _optional = {}): Promise<{ prefix: string | null; refusalPrefix: string; pluginIds: string[]; offer?: AgentPluginGuidanceOffer | null; pinRefusal?: string }> {
  const { siteTools, run, pluginAbort, console, pluginRefIds, getAgentDef } = ports;
  // Only an argv-bound def that takes the prompt last can try variants; a missing def stops that
  // optional path and keeps one-shot preparation rather than guessing.
  const def: { argvPromptPosition?: string } | undefined = getAgentDef({ id: agentId }) ?? undefined;
  try {
    if (def?.argvPromptPosition !== 'last') return await siteTools.preflight({ runId: run.id, signal: pluginAbort.signal });
    const prepared = await siteTools.offerPluginGuidance({ runId: run.id }, { signal: pluginAbort.signal });
    // Pins are always inlined in the base, so they are the only ids subagents may carry; offered ids are not delivered yet.
    return { ...prepared, pluginIds: prepared.prefix === null ? [] : [...new Set([...prepared.pluginIds, ...pluginRefIds])] };
  }
  catch (err) {
    // A picked plugin cannot be left out silently: its failure takes the shared path, cause and all.
    if (pluginRefIds.length) throw err;
    const errorDiagnostic = describeErrorForLog({ err });
    console.warn('[agent-plugins] automatic preflight unavailable', errorDiagnostic);
    return { prefix: "", refusalPrefix: "", pluginIds: [] };
  }
}
/** A durable attempt must still own its answer when the agent is about to launch: a stop or a
 * newer attempt may have taken over while this run was preparing. A non-durable run always does. */
async function durableAttemptStillOwnsAnswer(ports: RunPorts, _optional = {}): Promise<boolean> {
  const { durableMessageId, routeDeps, run } = ports;
  if (!durableMessageId) return true;
  const attempt = await routeDeps.chatRunLedger.durable.find({ runId: run.id }, {});
  return durableAttemptOwnsAnswer({ attempt }, {});
}
