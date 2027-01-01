import { PLAYBOOK_POINTER } from "#src/assistant/playbook";
import type { RunPorts } from './agent-daemon-run-start.js';
import { desktopLoginShellOptions } from './desktop-login-shell.js';
import type { RunSessionBinding } from './agent-daemon-run-session.js';
import { resolveRunNativePolicy, runToolAccessIsLive } from './agent-daemon-run-tool-access.js';
import { type AttachmentRunFields } from "./agent-daemon-scope-attachments.js";
import { assistantRunToolFacts } from './assistant-run-tool-facts.js';
import { readAssistantRunToolPolicy, assistantRunPlan, runFilesystemAccess } from './assistant-run-tool-policy.js';
import { admittedToolSources } from '@jini-ai/daemon';
import { type AssistantCliPermissions } from "@tovu/contracts/assistant-subagents-policy";
import { redactSecretShapes } from "@tovu/contracts/secret-redaction";
import { ASSISTANT_SETTING_SOURCES } from "./assistant-system-overlay.js";
import { resolveAssistantRuntimeLaunch, type AssistantRuntimeGuidanceInput } from "./assistant-runtime-guidance.js";
import { getCustomFsRoot } from "@jini-ai/cms/fs-files/custom-root-store";
import { pluginPromptSelection } from "./agent-plugin-prompt-variants.js";
import { claimBrowserForRun, releaseBrowserForRun } from "./assistant-browser-lease.js";
import { liveChatIdentity, readChatAlwaysOn } from "./assistant-live-chats.js";
import { SITE_MCP_SERVER_NAME } from "#src/assistant/mcp-injection";
type LaunchPorts = RunPorts & {
  sessionBinding: RunSessionBinding; attachmentRunFields: AttachmentRunFields; pluginIds: readonly string[];
  policy: Awaited<ReturnType<typeof readAssistantRunToolPolicy>>['policy'];
  isOwner: boolean; nativeToolAccess: boolean; nativeCapabilities: AssistantCliPermissions['capabilities']; subagentsEnabled: boolean;
  parityEnv: NodeJS.ProcessEnv | undefined; pickedFolder: ReturnType<typeof getCustomFsRoot>; filesystemAccess: ReturnType<typeof runFilesystemAccess>;
  runtimeLaunch: Awaited<ReturnType<typeof resolveAssistantRuntimeLaunch>>; runGuidance: AssistantRuntimeGuidanceInput;
  liveChat: ReturnType<typeof liveChatIdentity>;
};
/** Resolves this run's native-tool grant from one launch snapshot and dispatches the agent CLI.
 * Declared after the continuation that calls it so the session binding above stays textually
 * ahead of `agentExecutor.run` (the wiring tests read this file's source in order). */
export async function launchAgentRun(ports: RunPorts & {
  sessionBinding: RunSessionBinding; attachmentRunFields: AttachmentRunFields; pluginIds: readonly string[];
}, _optional = {}): Promise<void> {
  const { sessionBinding, attachmentRunFields, pluginIds } = ports;
  const { getAgentDef, probeAssistantChrome, routeDeps, principal, run, env, readLoginShellEnvironment, getCustomFsRoot } = ports;

  ports.runState.startupStage = 'native tool policy';
  const access = await verifyLaunchToolPolicy(ports, { agentId: sessionBinding.agentId });
  if (!access) return;
  const { snapshot, plan } = access;
  const { isOwner, def, policy, nativeCapabilities } = snapshot;
  warnRunFilesystemLimit(ports, { agentId: sessionBinding.agentId, shell: nativeCapabilities.shell });
  const alwaysOn = await readChatAlwaysOn({ env, settingsRepo: routeDeps.settingsRepo, getEffective: routeDeps.getEffective,
    settingsReady: routeDeps.settingsUiTabsReady, workspaceId: routeDeps.workspaceId });
  const chatSettings = recordRunToolSnapshot(ports, { snapshot, plan, agentId: sessionBinding.agentId, alwaysOn });
  const liveChat = liveChatIdentity({ isOwner, runId: run.id, durableMessageId: ports.durableMessageId, conversationId: ports.conversationId, routine: ports.routine,
    workspaceId: routeDeps.workspaceId, principalId: principal.id, siteName: routeDeps.siteBinding.name, alwaysOn: alwaysOn.value });
  await emitNoToolsNotice(ports, { agentId: sessionBinding.agentId, snapshot, bridged: plan.bridged });
  const nativeToolAccess = Object.values(nativeCapabilities).some(Boolean);
  ports.runState.startupStage = 'tool-gap audit subscription';
  await observeRunToolGaps(ports, { isOwner, agentId: sessionBinding.agentId }, {});
  // One launch snapshot supplies every dimension; edits affect only subsequent runs.
  const subagentsEnabled = nativeCapabilities.subagents;
  // Fresh per-person runtime preferences; a failed read falls back to the registered defaults.
  ports.runState.startupStage = 'runtime preferences';
  const runtimeLaunch = await resolveAssistantRuntimeLaunch({ deps: { settingsRepo: routeDeps.settingsRepo, getEffective: routeDeps.getEffective,
    settingsReady: routeDeps.siteTitleReady, workspaceId: routeDeps.workspaceId }, principalId: principal.id, agentId: sessionBinding.agentId, subagentsEnabled, isOwner }, { getDef: getAgentDef, probeChrome: probeAssistantChrome, claimBrowser: () => claimBrowserForRun({ lease: ports.browserLease, runId: run.id }), readPlaybook: routeDeps.readPlaybook });
  ports.runState.startupStage = 'shell environment';
  const parityEnv = nativeCapabilities.loginEnvironment ? await readLoginShellEnvironment({ baseEnv: env,
    excludedPrefixes: ["TOVU_", "JINI_"], excludedKeys: ["DATABASE_URL"], excludedSuffixes: ["_ROOT_KEY"] },
    desktopLoginShellOptions({ platform: process.platform, desktop: Boolean(process.versions.electron) || env.ELECTRON_RUN_AS_NODE === "1" })) : undefined;
  // Owner 2026-10-27: the folder picked with the composer's folder control is readable, never writable.
  const pickedFolder = getCustomFsRoot({ workspaceId: routeDeps.workspaceId, optional: { siteDir: routeDeps.siteBinding.dir } });
  const runGuidance = { ...runtimeLaunch.guidance, chatSettings, ...(pickedFolder ? { pickedFolder } : {}) };
  ports.runState.startupStage = 'CLI bridge preparation';
  if (!(await prepareCliLaunch(ports, { def, allowed: nativeCapabilities.userMcp }, {}))) return;
  if (!(await runToolAccessIsLive(ports))) return;
  await dispatchRun({ ...ports, liveChat, isOwner, sessionBinding, attachmentRunFields, pluginIds, policy, nativeToolAccess, nativeCapabilities, subagentsEnabled, parityEnv, pickedFolder, runtimeLaunch, runGuidance, filesystemAccess: runFilesystemAccess({ snapshot }) });
}
/** The settings layers and model choices a run starts with; each optional key is present only when it applies. */
function runSettingFields(ports: LaunchPorts, _optional = {}) {
  const { nativeCapabilities, env, homedir, existsSync, resolveAssistantRunSettings, model, reasoning } = ports;
  return {
    // Site chat excludes personal hooks and permissions even when personal configuration is on.
    // Keep the locked settings policy when the owner switches personal configuration off.
    // See ASSISTANT_SETTING_SOURCES for why these layers are excluded in locked runs.
    ...(nativeCapabilities.userSettings ? {} : { settingSources: ASSISTANT_SETTING_SOURCES }),
    // Site runs retain the host's auto-memory/no-system-search policy rather than user hooks; Full CLI cannot omit it.
    settings: resolveAssistantRunSettings({ homeDir: (env.HOME ?? env.USERPROFILE ?? homedir()), fileExists: existsSync }),
    ...(model !== undefined ? { model } : {}),
    ...(reasoning !== undefined ? { reasoning } : {}),
  };
}

async function executeRun(ports: LaunchPorts, _optional = {}) {
  const { agentExecutor, run, sessionBinding, routeDeps, policy, resolvePermissionMode, nativeToolAccess, nativeCapabilities, pluginIds, subagentsEnabled, resolveAssistantDisallowedTools, attachmentRunFields, pickedFolder, runtimeLaunch, filesystemAccess } = ports;
  const { prompt, pluginVariants } = ports.runState;
  // Prepared guidance is not delivered guidance: the executor commits only what the spawned variant carries.
  const argvPromptVariants = pluginVariants && pluginPromptSelection({ ...pluginVariants, commit: (required, optional) => ports.siteTools.commitPluginGuidance(required, optional) });
  return agentExecutor.run({
    runId: run.id,
    agentId: sessionBinding.agentId,
    prompt,
    // In dev the server starts from the repo root, where CLIs auto-load Codex AGENTS.md
    // and Claude CLAUDE.md; use the site so the in-app assistant avoids developer bootstrap.
    // 2026-10-23: the former dev override could widen this boundary to the whole repo.
    cwd: routeDeps.siteBinding.dir,
  }, {
    liveChat: ports.liveChat,
    // Nobody is there to click a scheduled run's card; a chat run keeps the executor's approval ports.
    ...(ports.routine ? { approvals: 'unattended' as const } : {}),
    filesystemRoot: routeDeps.siteBinding.dir,
    filesystemAccess,
    permissionMode: policy.permissionMode ?? resolvePermissionMode(),
    nativeToolAccess,
    nativeCapabilities,
    ...(argvPromptVariants ? { argvPromptVariants } : {}),
    // A child may start before its parent has received any automatic plugin guidance.
    subagentStartContext: { ids: pluginIds, instructions: [
      PLAYBOOK_POINTER,
      'Before you start, call load_agent_plugin for every parent plugin and follow it. Discover Tovu tools with search_tools, describe before executing, and honor approvals.',
      'Before any site build task, call search_agent_plugin_local and follow nextOffset to find installed guidance.',
      'For page or theme creation, redesign or import, call load_agent_plugin({"pluginId":"ui-ux-design"}) and load_agent_plugin({"pluginId":"tovu-theme"}) before making design decisions or editing, even when automatic guidance is deferred.',
      'Read and apply the returned guidance. Respect plugin mode, exclusions and loader refusals.',
    ].join(" ") },
    cliParity: nativeToolAccess,
    ...await launchEnvironment(ports),
    // Explicit capability denies are applied by the runtime after this legacy native grant.
    // Read path denies remain defense in depth for owner-authorized local filesystem access.
    disallowedTools: resolveAssistantDisallowedTools({ agentId: sessionBinding.agentId, subagentsEnabled, nativeToolAccess }, {}),
    ...runSettingFields(ports),
    ...attachmentRunFields,
    ...(pickedFolder ? { readOnlyExtraDirs: [pickedFolder] } : {}),
    // Both session fields at once — `resolveResumeSessionField(effectiveResumeSessionId)` for a
    // resumed turn and `resolveNewSessionField(hostMintedSessionId)` for a cold one. They are
    // mutually exclusive by construction (`resolveHostMintedSessionId` mints only when there is
    // nothing to resume), and both are empty objects when they do not apply, so exactly one key
    // ever reaches `AgentExecutor.run()`. Assembled inside `resolveSessionBinding` above so the
    // id that was persisted and the id handed to the CLI can never drift apart.
    ...sessionBinding.sessionFields,
    // Claude in Chrome: `chromeIntegration` (+ its MCP server on the allow-list) for a supporting
    // runtime, nothing otherwise. Every deny above still applies; see `assistant-runtime-guidance.ts`.
    ...runtimeLaunch.runOptions,
  });
}

async function dispatchRun(ports: LaunchPorts, _optional = {}) {
  const { assistantCliCapabilitiesContext, nativeCapabilities, siteTools, run, isDisposed, runLifecycle, assistantRuntimeGuidanceContext, runGuidance, assistantNativeToolsContext, nativeToolAccess } = ports;
  
  const runWithCapabilities = () => assistantCliCapabilitiesContext.run(nativeCapabilities,
    () => siteTools.withRun({ runId: run.id, fn: () => executeRun(ports).finally(() => releaseBrowserForRun({ lease: ports.browserLease, runId: run.id })) }));
  if (isDisposed()) {
    // Cancellation records intent; no executor exists yet to emit the terminal event and
    // release this run's activity hold after withdrawal during preparation.
    await runLifecycle.finish({ runId: run.id, status: "cancelled", code: null, signal: null, resumable: false });
    return;
  }
  ports.runState.startupStage = 'CLI execution';
  await assistantRuntimeGuidanceContext.run(runGuidance,
    () => assistantNativeToolsContext.run(nativeToolAccess, runWithCapabilities));
}

function warnRunFilesystemLimit(ports: RunPorts, { agentId, shell }: { agentId: string; shell: boolean }): void {
  const { platform, console } = ports;
  if (agentId === 'claude' && platform === 'win32' && shell) console.warn('[agent-daemon] shell is not folder-limited on this platform');
}

async function verifyLaunchToolPolicy(ports: RunPorts, { agentId }: { agentId: string }) {
  const { resolveAgentLaunch, failRunBeforeStart, runLifecycle, run } = ports;
  const snapshot = await resolveRunNativePolicy({ ports, agentId });
  if (!(await runToolAccessIsLive(ports))) return null;
  const plan = assistantRunPlan({ snapshot, installed: !!snapshot.def && !!resolveAgentLaunch({ def: snapshot.def }).launchPath });
  if (plan.verdict !== 'RUN') {
    await failRunBeforeStart({ lifecycle: runLifecycle, runId: run.id, message: 'Tool access changed before this answer started. Send your message again to review it.' }, {}); return null;
  }
  return { snapshot, plan };
}

function recordRunToolSnapshot(ports: RunPorts, { snapshot, plan, agentId, alwaysOn }: {
  snapshot: Awaited<ReturnType<typeof readAssistantRunToolPolicy>>; plan: Extract<ReturnType<typeof assistantRunPlan>, { verdict: 'RUN' }>; agentId: string; alwaysOn: Awaited<ReturnType<typeof readChatAlwaysOn>>;
}) {
  const { siteTools, run, visibleRegistry, pluginRefIds, model, reasoning } = ports;
  const { toolAccessRuns, chatSettingsByRunId } = ports.state;
  const tools = siteTools.withRun({ runId: run.id, fn: () => visibleRegistry.list({}) });
  const sources = admittedToolSources({ tools });
  toolAccessRuns.set(run.id, { runId: run.id, agentId, ...sources, pluginIds: [...new Set([...pluginRefIds, ...sources.pluginIds])] });
  const facts = assistantRunToolFacts({ agentId, snapshot, plan, tools, alwaysOn, ...(model ? { model } : {}), ...(reasoning ? { effort: reasoning } : {}) });
  chatSettingsByRunId.set(run.id, facts);
  return facts;
}

async function emitNoToolsNotice(ports: RunPorts, { agentId, snapshot, bridged }: { agentId: string; snapshot: Awaited<ReturnType<typeof readAssistantRunToolPolicy>>; bridged: boolean }): Promise<void> {
  const { conversationId, run, runLifecycle } = ports;
  const { noToolsNotices } = ports.state;
  const key = `${conversationId ?? run.id}:${agentId}`;
  if (bridged || noToolsNotices.has(key)) return;
  noToolsNotices.add(key);
  const name = snapshot.def?.name ?? agentId;
  await runLifecycle.emit({ runId: run.id, input: { event: 'agent', data: { type: 'status', label: 'no_tools', detail: `${name} can't use tools provided here. It works with its own.` } } });
}

/** Attach the owner's tool-gap audit to this run; subscription errors abort startup. O(1). */
async function observeRunToolGaps(ports: RunPorts, { isOwner, agentId }: { isOwner: boolean; agentId: string }, _optional = {}): Promise<void> {
  const { createToolGapCollector, routeDeps, principal, conversationId, run, console, runLifecycle } = ports;
  // Subscribe before spawn, independently of any browser watch. Owner fallbacks survive reloads.
  if (isOwner) {
    const gaps = createToolGapCollector({ sink: routeDeps.toolAttemptAuditSink,
      workspaceId: routeDeps.workspaceId, principalId: principal.id, site: routeDeps.siteBinding.dir,
      chatId: conversationId ?? run.id, runId: run.id, provider: agentId,
      redact: text => redactSecretShapes({ text }).text,
    }, { onError: () => console.error("[tool-gaps] audit write failed") });
    await runLifecycle.stream({ runId: run.id, onEvent: event => gaps.observe({ event }, {}) });
  }
}

/** Verify/repair CLI bridge registration before emitting its access note. A failed recovery
 * terminalizes the run and returns false; lifecycle emission errors propagate. O(config bytes). */
async function prepareCliLaunch(ports: RunPorts, { def, allowed }: { def: ReturnType<RunPorts['getAgentDef']>; allowed: boolean }, _optional = {}): Promise<boolean> {
  const { ensureJsonAgentInstall, bridgeInjection, env, homedir, platform, failRunBeforeStart, runLifecycle, run, files } = ports;
  if (def?.externalMcpInjection === 'env-passthrough') {
    try {
      await ensureJsonAgentInstall({ agentId: def.id, allowed, files, spec: { command: bridgeInjection.command,
        args: [...(bridgeInjection.args ?? [])], env: { ...bridgeInjection.env } },
        ctx: { home: (env.HOME ?? env.USERPROFILE ?? homedir()), platform, serverName: SITE_MCP_SERVER_NAME } }, {});
    } catch (error) {
      await failRunBeforeStart({ lifecycle: runLifecycle, runId: run.id, message: `${def.name}'s connector could not be installed safely in its personal settings. Choose another available agent for this message.`,
        startup: { stage: ports.runState.startupStage, error }, startupMessage: ports.startupMessage }, {}); return false;
    }
  }
  if (def?.fullCliAccessNote) await runLifecycle.emit({ runId: run.id, input: {
    event: 'agent', data: { type: 'status', label: 'full_cli_access', detail: def.fullCliAccessNote },
  } });
  return true;
}

async function launchEnvironment({ parityEnv, sessionBinding: { agentId }, getAgentDef, assistantInventory, routeDeps, run }: LaunchPorts) {
  const base = parityEnv ? { env: parityEnv } : {};
  if (!getAgentDef({ id: agentId })?.providerKeys?.length) return base;
  const inventory = await assistantInventory.listAssistantAgents({ selectedAgentId: agentId });
  if (inventory.find(agent => agent.id === agentId)?.authStatus === "ok") return base;
  const credentialEnv = await routeDeps.readCliKeys({ runId: run.id, agentId });
  if (!Object.keys(credentialEnv).length) return base;
  // An explicit parity environment replaces the executor baseline, including its credential overlay.
  return parityEnv ? { env: { ...parityEnv, ...credentialEnv } } : { credentialEnv };
}
