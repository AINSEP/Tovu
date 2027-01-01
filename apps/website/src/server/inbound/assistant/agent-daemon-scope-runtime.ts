import { createDaemonSiteTools } from "./agent-daemon-site-tools.js";
import { unavailableFrontendToolIds, type PageToolControl } from "#src/contracts/headless/index";
import { buildAssistantFilesystemNotices } from "./assistant-filesystem-notices.js";
import { assistantCliPermissions, isHostedAssistantRuntime } from "@tovu/contracts/assistant-native-fallbacks";
import { resolveHostSignals } from "#src/features/agent-plugins/host-signals";
import { type AssistantCliPermissions } from "@tovu/contracts/assistant-subagents-policy";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { ensureToolExecToken } from "#src/assistant/daemon-access";
import { createSiteCliApprovals } from "./agent-daemon-cli-approvals.js";
import type { SurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createToolRegistry } from "@jini-ai/core";
import { type LiveChatsOptions, bridgePreflightEntry, createAgentExecutor, probeMcpBridge, type RunLifecycle, type DelegatedResultCorrelation } from "@jini-ai/daemon";
import { formatBridgePreflightLogLine } from "./run-log-lines.js";
// @jini-ai/agent-runtime owns this seam; @jini-ai/daemon accepts it as an option.
import type { PromptAugmenter } from "@jini-ai/core/contracts/agents";
import { createAgentRuntimeBindings, createAgentSelectionResolver, createNativeAgentRuntime, ensureAgentCapabilities } from "@jini-ai/agent-runtime";
import type { AgentRuntimePort } from "@jini-ai/daemon/ports/agent-runtime";
import type { AgentExecutorRuntimePorts } from "@jini-ai/daemon/ports/runtime";
import { createDaemonRuntimePorts } from "./daemon-runtime-ports.js";
import { buildBaseSystemOverlay, buildAssistantSubagentsOverlay } from "./assistant-system-overlay.js";
import { buildAssistantRuntimeGuidance, createAssistantChromeProbe, type AssistantRuntimeGuidanceInput } from "./assistant-runtime-guidance.js";
import { resolveAgentPermissionMode } from "#src/contracts/core/agent-permission-mode";
import { createAssistantAgentInventory } from "#src/assistant/agents";
import { createCustomInstructionsCache } from "@jini-ai/agent-runtime/custom-instructions";
import { resolveMcpJsonInjection, SITE_MCP_SERVER_NAME } from "#src/assistant/mcp-injection";
import { DEFAULT_AGENT_ID } from "./default-agent-id.js";

export function createScopeRuntime({ env, toolExecTokenHolder }: { env: NodeJS.ProcessEnv; toolExecTokenHolder: NodeJS.ProcessEnv }, _optional = {}) {
// Adopt the supervisor's private RPC credential before CLI probes or plugin hosts can spawn.
const siteToolToken = ensureToolExecToken({ env, holder: toolExecTokenHolder }, {});
const assistantRuntime = createNativeAgentRuntime({ env: env });
const assistantInventory = createAssistantAgentInventory({ runtime: assistantRuntime });
const { getAgentDef, resolveAgentLaunch } = assistantRuntime;
const resolveAssistantAgentId = createAgentSelectionResolver({ defaultAgentId: DEFAULT_AGENT_ID,
  onFallback: ({ agentId, defaultAgentId }) => console.warn(`[agent-daemon] unknown agent "${agentId}"; using default "${defaultAgentId}"`),
}, { getDef: getAgentDef });
// Chrome guidance and tools follow the same `--help` probe that gates `--chrome` in the argv.
const probeAssistantChrome = createAssistantChromeProbe({ getDef: getAgentDef, resolveAgentLaunch, capabilities: assistantRuntime.state.capabilities,
  ensureAgentCapabilities: input => ensureAgentCapabilities(input, { state: assistantRuntime.state }), env: assistantRuntime.hostEnv });

  return { DEFAULT_AGENT_ID, siteToolToken, assistantRuntime, assistantInventory, getAgentDef, resolveAgentLaunch, resolveAssistantAgentId, probeAssistantChrome,
    resolvePermissionMode: resolvePermissionMode.bind(undefined, { env }) };
}

/**
 * The agent CLI's permission mode for this daemon process. The rule and its full "why" (no TTY to
 * answer a prompt; bypass unless `TOVU_RUNTIME_MODE=production`; explicit
 * local `TOVU_AGENT_PERMISSION_MODE` overrides, hosted always restricted) live in `contracts/core/agent-permission-mode.ts`, shared with
 * the boot-readiness warning so both always agree on the mode this daemon actually runs in.
 */
function resolvePermissionMode({ env }: { env: NodeJS.ProcessEnv }, _optional = {}): "bypass" | "restricted" {
  return resolveAgentPermissionMode({ env: env }, { hostSignals: resolveHostSignals({ env: env }) });
}


export function createScopePromptAugmenter({ getAgentDef, bashProhibitionEnabled, assistantNativeToolsContext, assistantCliCapabilitiesContext,
  assistantRuntimeGuidanceContext, customInstructionsCache }: {
  getAgentDef: ReturnType<typeof createNativeAgentRuntime>['getAgentDef']; bashProhibitionEnabled: boolean;
  assistantNativeToolsContext: AsyncLocalStorage<boolean>; assistantCliCapabilitiesContext: AsyncLocalStorage<AssistantCliPermissions['capabilities']>;
  assistantRuntimeGuidanceContext: AsyncLocalStorage<AssistantRuntimeGuidanceInput>;
  customInstructionsCache: Pick<ReturnType<typeof createCustomInstructionsCache>, 'readOverlay'>;
}, _optional = {}) {
/**
 * Live-tested 2026-07-30: given a bare natural-language admin request with a matching registered
 * tool (a DB health check, user creation, role listing, form creation), the spawned CLI reliably
 * used its own native Bash/curl instead of `search_tools`/`execute_delegated_tool` — in the worst
 * case, self-authenticating as the seeded site owner via the raw admin login route rather than
 * going through the tool catalog's authorization/risk-classification/audit-log system. The BM25
 * tool-catalog backend itself is not the problem (confirmed healthy via direct query); nothing
 * upstream of it ever told the CLI these tools exist and should be preferred. This overlay is that
 * missing instruction — see `ADS-memory/reports/architecture/ai-workflow-testing-findings.md`.
 */
const assistantPromptAugmenter: PromptAugmenter = {
  contextKinds: () => [],
  augmentUserRequest: ({ basePrompt }) => basePrompt,
  systemOverlay: ({ agentId }) => {
    const def = getAgentDef({ id: agentId });
    const capabilities = assistantCliCapabilitiesContext.getStore() ?? assistantCliPermissions({ enabled: false }).capabilities;
    // Base overlay text lives in `assistant-system-overlay.ts` now — see that file's own doc for
    // why this had to move (direct unit-testability without booting this whole daemon process) and
    // `bashProhibitionEnabled`'s doc above for the one thing about it that is conditional.
    const baseOverlay = buildBaseSystemOverlay({ bashProhibitionEnabled }, {
      nativeToolAccess: assistantNativeToolsContext.getStore() === true,
      // Mirrors Jini's `supportsMessageRelay` (agent-executor/message-relay.ts), which the package
      // does not export: MCP-bridged defs relay, native stream-json input (Claude) always wins and
      // never relays. Keep the two aligned or the sentence names a tool the run does not have.
      messageRelayEnabled: def?.externalMcpInjection !== undefined && !(def.promptViaStdin === true && def.promptInputFormat === "stream-json"),
    }) +
      buildAssistantSubagentsOverlay({ capabilities }, {}) +
      buildAssistantRuntimeGuidance({ input: assistantRuntimeGuidanceContext.getStore() }, {}) +
      buildAssistantFilesystemNotices({ agentId, capabilities }, { platform: process.platform });
    // Appended, not replaced: the tool-catalog protocol above is load-bearing for every run
    // regardless of what an operator writes in the Instructions tab, and an operator's custom text
    // should not be able to silently drop it. `readOverlay()` is `null` for an unset/cleared tab
    // (see `custom-instructions.ts`), so a workspace with no custom instructions gets exactly the
    // base overlay this returned before that tab had any consumer at all.
    const customOverlay = customInstructionsCache.readOverlay();
    return customOverlay === null ? baseOverlay : `${baseOverlay}\n\n${customOverlay}`;
  },
};

  return assistantPromptAugmenter;
}

// Original contract before tool ordering
/** Put theme file tools first within the bounded startup publication (64 tools / 256 KiB of
 * schemas). Late contributor registration must not hide them while native file tools are visible.
 * Only reorder admitted IDs. The catalog and executor still own visibility and authorization.
 * @complexity O(n) time/space for n visible tools and four fixed priority IDs. No I/O. */
// Match the direct calls in shipped guides. Dotted ids use the delegated gateway because
// the transport assigns them different wire names. Check changes with check:tool-guides --require-direct.
const guideTools = new Set([
  "agent_plugin_connect", "assistant_admin_screen_link", "assistant_ask_choice",
  "assistant_render_ui", "content_post_create", "content_post_preview",
  "content_post_search", "content_post_update", "credential_save",
  "custom_credential_make_request", "custom_credential_verify", "database_get_health",
  "database_get_schema_state", "deployment_execute_static_publish", "deployment_get_static_publish_capabilities",
  "deployment_ops_set_secret", "deployment_preview_static_publish", "external_mcp_reauth_prompt",
  "external_mcp_save", "fetch_published_page", "files_copy",
  "forms_create_definition", "fs_list_files", "fs_read_file",
  "fs_write_files", "image_transform", "library_list",
  "library_read", "media_import_from_url", "media_import_local_file",
  "media_list_providers", "media_view_image", "menus_assign_location",
  "menus_create_menu", "pages_read_html", "pages_write_html",
  "plugins_install", "plugins_set_enabled", "plugins_uninstall",
  "project_key_use", "publish_content_publish", "publish_content_status",
  "search_agent_plugin_local", "site_export_static", "site_get_profile",
  "site_guide", "source_control_get_capabilities", "theme_duplicate",
  "theme_import_file_from_url", "theme_import_local_file", "theme_plan_bundle",
  "theme_rescan", "theme_reset_file", "theme_restore_trashed_file",
  "theme_set_active", "theme_set_page_published", "tool_gaps_list",
  "web_fetch_page", "web_screenshot_page", "widgets_create_instance",
]);

/** Keep theme file tools first within the existing 64-tool / 256 KiB budget.
 * Only reorder admitted IDs. The catalog and executor still own visibility and authorization.
 * @complexity O(n) time and space for n visible tools. */
export function orderStartupToolIds({ toolIds }: { toolIds: readonly string[] }, _optional = {}): string[] {
  const themeFileTools = ["theme_list_files", "theme_read_file", "theme_edit_file", "theme_write_file"];
  return [
    ...themeFileTools.filter(id => toolIds.includes(id)),
    ...toolIds.filter(id => guideTools.has(id)),
    ...toolIds.filter(id => !guideTools.has(id) && !themeFileTools.includes(id)),
  ];
}

export function createScopeBridge({ daemonUrl, env, registry, visibleRegistry, frontendControl, mintRunCredential }: {
  daemonUrl: string; env: NodeJS.ProcessEnv; registry: ReturnType<typeof createToolRegistry>; visibleRegistry: ReturnType<typeof createDaemonSiteTools>['registry'];
  frontendControl: PageToolControl;
  mintRunCredential: (runId: string) => string;
}, _optional = {}) {
// Each run's bridge gets its own credential, resolved back to that run's principal; see
// `Jini packages/daemon/src/run-credentials.ts`. A closure because `runCredentials` is declared further down.
const bridgeInjection = {
  toolApprovalOwner: "host" as const,
  ...resolveMcpJsonInjection({ daemonUrl: daemonUrl, mintRunCredential }, { runtime: {
    execPath: process.execPath, electronVersion: process.versions.electron, env,
  } }),
  diagnosticToolIds: () => registry.list({}).map(tool => tool.id),
  // Resolve at launch inside the live site scope: concurrent runs must not share a delete grant,
  // and diagnostic IDs must never publish schemas for tools this run cannot discover.
  startupToolIds: ({ runId }: { readonly runId: string }, _optional = {}) => {
    const hidden = unavailableFrontendToolIds({ control: frontendControl, runId });
    return orderStartupToolIds({ toolIds: visibleRegistry.list({}).map(tool => tool.id).filter(id => !hidden.has(id)) });
  },
};
  return bridgeInjection;
}

export function warmClaudeEnabled({ env }: { env: NodeJS.ProcessEnv }): boolean {
  return env.TOVU_WARM_CLAUDE !== "0" && !isHostedAssistantRuntime({ env }, { hostSignals: resolveHostSignals({ env }) });
}

/**
 * Where this site's Codex chat state lives: `ops/codex-state` beside its databases (`content.db`, `chat.db`).
 * Codex writes each conversation's rollout (the transcript) into this store so a later turn can resume it, so the
 * store holds chat history and follows the same rule as `chat.db`: it sits in the site's private `ops/` folder,
 * which is not served, not a publish or duplicate input, and not part of a content backup. Jini creates the folder
 * owner-only on the first staged run, and the folder name is fixed so the state survives restarts.
 * @param contentDbPath - The site's content database, as the daemon's bootstrap snapshot reports it.
 * @returns An absolute path when `contentDbPath` is absolute; nothing is created here.
 * @complexity O(1). No I/O.
 */
export function codexSessionStoreDirectory({ contentDbPath }: { contentDbPath: string }, _optional = {}): string {
  return join(dirname(contentDbPath), "ops", "codex-state");
}

export function createScopeAgentExecutor({ liveChats, lifecycle, assistantRuntime, codexSessionStoreDir, cleanupFailures, bridgeInjection, assistantPromptAugmenter, delegatedResultCorrelation, surfaceExchanges, principalOfRun, console = globalThis.console }: {
  lifecycle: RunLifecycle; assistantRuntime: ReturnType<typeof createNativeAgentRuntime>; codexSessionStoreDir: string;
  liveChats: LiveChatsOptions; cleanupFailures: Set<string>; bridgeInjection: ReturnType<typeof createScopeBridge>; assistantPromptAugmenter: PromptAugmenter; delegatedResultCorrelation: DelegatedResultCorrelation;
  surfaceExchanges: SurfaceExchangeStore; principalOfRun: Parameters<typeof createSiteCliApprovals>[0]['principalOfRun'];
  console?: Pick<Console, 'error'>;
}, _optional = {}) {
// Without a delete card the executor refuses every full-access run (`DELETE_APPROVAL_UNAVAILABLE`).
const approvals = createSiteCliApprovals({ surfaceExchanges, lifecycle, principalOfRun, randomUUID });
const daemonRuntime = createDaemonRuntimePorts({ hostEnv: assistantRuntime.hostEnv });
// The executor takes its agent runtime as one port bound to the same runtime `assistant/agents.ts` lists the Local CLI picker from:
// `@jini-ai/daemon` pins its own exact `@jini-ai/agent-runtime`, which an install can nest as an older copy, and a runtime of its own
// would look agents up there, so a CLI the picker shows (e.g. one added in a newer agent-runtime) would fail to start with an unknown
// agent id. The binding also owns the runtime state and the Codex / Pi definition policies, so none is passed to the executor.
// The Codex session store is passed here, not to `createNativeAgentRuntime`, because the site's database folder is only known
// once the bootstrap snapshot arrives, after that runtime exists. Without a store Jini stages every Codex run in a throwaway
// home and refuses any follow-up turn that carries a resume id, so a second chat message would fail instead of resuming.
const agentRuntime = createAgentRuntimeBindings({ runtime: assistantRuntime }, { codexSessionStoreDir }) satisfies AgentRuntimePort;
const agentExecutor = createAgentExecutor({ lifecycle, runtime: daemonRuntime, hostEnv: assistantRuntime.hostEnv, agentRuntime }, {
  onCleanupFailure: ({ runId }) => { cleanupFailures.add(runId); console.error('[agent-daemon] CLI cleanup failed'); },
  liveChats,
  mcpJsonInjection: bridgeInjection,
  mcpServerName: SITE_MCP_SERVER_NAME,
  promptAugmenter: assistantPromptAugmenter,
  delegatedResultCorrelation,
  ...approvals,
  // `claudeConfigDirIsolationEnabled` deliberately left at its `@jini-ai/daemon` default (`false`) —
  // see `CreateAgentExecutorOptions.claudeConfigDirIsolationEnabled`'s own doc (Jini) for the full
  // reasoning. Short version: `@jini-ai/daemon`'s Finding-1 fix (2026-09-07) staged an isolated,
  // mkdtemp'd `CLAUDE_CONFIG_DIR` for every spawned `claude` run to stop it reading the operator's
  // real `~/.claude` (skills, plugins, memory index, a 40-tool personal grant). On macOS that
  // isolated dir reports `loggedIn: false` — Claude Code keys its Keychain entry to
  // `CLAUDE_CONFIG_DIR` — and this assistant's default Local CLI runtime supplies no
  // `credentialEnv` (no `ANTHROPIC_API_KEY`/`CLAUDE_CODE_OAUTH_TOKEN`; the operator has declined
  // `claude setup-token`), so an isolated child always ran unauthenticated and every Local CLI run
  // failed with "Not logged in · Please run /login". Leaving this flag off knowingly REOPENS that
  // personal-config leak so the default runtime can log in at all — the tool-restriction gate below
  // (`ASSISTANT_DISALLOWED_TOOLS`) is a separate mechanism and stays fully enforced either way,
  // except the owner's Task opt-in (see
  // its own test, `__tests__/agent-executor.test.ts`'s "still applies disallowedTools ... when
  // CLAUDE_CONFIG_DIR isolation is left at its default" in the daemon package). Flip this back to
  // `true` once a host-provisioned `credentialEnv` exists for this runtime (outranks Keychain login
  // in Claude Code's own auth precedence, so an isolated child would still authenticate).
  claudeConfigDirIsolationEnabled: false,
});

  return { agentExecutor, agentRuntime, daemonRuntime };
}

export function startBridgeProbe({ bridgeInjection, spawn, hostEnv }: {
  bridgeInjection: ReturnType<typeof createScopeBridge>; spawn: AgentExecutorRuntimePorts['spawn']; hostEnv: NodeJS.ProcessEnv;
}, { console = globalThis.console }: { console?: Pick<Console, 'log' | 'error'> } = {}) {
void probeMcpBridge({ entry: bridgePreflightEntry({ injection: bridgeInjection }), spawn, hostEnv }, {}).then((result) => {
  const line = formatBridgePreflightLogLine({ result });
  if (result.ok) console.log(line);
  else console.error(line);
});
}
