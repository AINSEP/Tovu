/**
 * @file Composition root for the optionally enabled desktop chat's main-process half.
 *
 * Kept out of `main.ts` so that file's hunk stays one line, and so the wiring itself (which tracked
 * site a renderer-reported `activeSiteDir` resolves to, where the agent's cwd and transcript live) is
 * testable without Electron: every Electron-owned effect arrives as a port.
 */
import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import express from "express";
import { AGENT_DEFS, runtimeSupportsExternalTools, type NativeAgentRuntime } from "@jini-ai/agent-runtime";
import { createAgentInventory } from "@jini-ai/agent-runtime/inventory";
import type { ChatMessage } from "@jini-ai/chat/core";
import type { Principal } from "@jini-ai/core";
import { observed, orFallback } from "@jini-ai/core/errors/idioms";
import { createErrorCatalog } from "@jini-ai/core/errors/catalog";
import { createErrorReporter } from "@jini-ai/core/errors/reporter";
import { createJsonConsoleLogger, type Clock } from "@jini-ai/core/primitives";
import { createAssistantHost, type AssistantHost, type AssistantHostRequired } from "@jini-ai/daemon/host";
import { createInMemoryAgentSessionStore } from "@jini-ai/daemon/store/agent-sessions";
import { agentCarriesOwnMemory } from "@jini-ai/daemon/session-coordination";
import { createNodeCredentialCrypto } from "@jini-ai/daemon/run-credentials";
import { installOwnedJsonAgent } from "@jini-ai/mcp";
import { readLoginShellEnvironment } from "@jini-ai/platform/child-environment";
import { createSystemClock } from "@jini-ai/platform/system";
import { buildToolCatalogQuery, createMemoryCatalogStoreFactory } from "@jini-ai/registry/tool-catalog-builder";
import type { HostSignals } from "@tovu/contracts/host-signals";
import { redactSecretShapes } from "@tovu/contracts/secret-redaction";
import { daemonRouteHost, mountJiniRoutes } from "../../website/src/platform/express/jini-routes.ts";
import { createTovuErrorReporter, type TovuErrorReporterPorts } from "../../website/src/server/runtime/composition/error-reporter.ts";
import { createDesktopExpressBridge } from "./desktop-agent-express.ts";
import { bindDesktopExecution, bindDesktopShutdown } from "./desktop-agent-runtime.ts";
import { desktopPreferencesPath } from "./main/updates/settings-menu.ts";
import type { ToolContext } from "./sites-mcp-tools.ts";
import { buildDesktopAgentTools, type TurnAddressee } from "./desktop-agent-tools.ts";
import { createDesktopCliApprovals } from "./desktop-cli-approvals.ts";
import { createDesktopSiteToolGateway, type DesktopSiteToolGateway } from "./desktop-site-tool-gateway.ts";
import { bindDesktopTurnPolicy, type DesktopTurnScope } from "./desktop-agent-turn-policy.ts";
import { resolveDesktopHostSignals } from "./desktop-host-signals.ts";
import { openDesktopChatStore } from "./desktop-chat-store.ts";
import { registerWorkspaceChatIpc, WORKSPACE_CHAT_IPC, type ChatIpcMain, type WorkspaceChatIpcDeps } from "./workspace-chat-ipc.ts";
import { desktopVerbForAgentToolName } from "./contracts/sections.ts";
import type { SiteIdentityOptions } from "./site-directory-identity.ts";
import { readTrackedSites } from "./tracked-sites.ts";

type DesktopHost = AssistantHost<DesktopTurnScope>;
type DesktopHostRequired = AssistantHostRequired<DesktopTurnScope, HostSignals, ChatMessage>;
type DesktopHostOptions = NonNullable<Parameters<typeof createAssistantHost>[1]>;

const DESKTOP_OPERATOR: Principal = Object.freeze({ id: "desktop-operator", roles: Object.freeze(["owner"]) });
const DESKTOP_CHAT_CONTEXT = "desktop-chat";
const AUDIT_LIST_DESCRIPTION = "List recent owner tool gaps and native tool use (type tool_gap or native_tool_used): Bash, file edits, agents, workflows and external MCP, with time, site, chat id, provider, tool, redacted command/path summary and Tool gap line if present. Read-only.";

interface DesktopChatMainDeps {
  /** Optional site-settings binding; standalone desktop uses the same environment/default policy. */
  readFullCliAccess?: Parameters<typeof bindDesktopTurnPolicy>[0]["readFullCliAccess"];
  /** Created once at app boot, shared by detection and execution, disposed by app shutdown. */
  agentRuntime: NativeAgentRuntime;
  ipcMain: ChatIpcMain;
  allowedSender: WorkspaceChatIpcDeps["allowedSender"];
  userDataDir: string;
  projectsPath: string;
  /** The tracked-list writer's required effect (`tracked-sites.ts` `BeforeAddedRows`), for the agent's add-site tool. */
  beforeAddedRows: (required: { rows: readonly { siteDir: string }[] }) => void;
  revealPath: (required: { target: string }, options?: {}) => Promise<void>;
  pickDirectory: (required: Record<string, never>, optional?: { currentDirectory?: string }) => Promise<string | null>;
  /** Sends one push message to every shell window. */
  broadcast: (required: { channel: string; payload: unknown }, options?: {}) => void;
  /** Display name of a tracked site — `main.ts`'s own `readSiteName`. */
  readSiteName: (required: { siteDir: string }, options?: {}) => string;
}

/**
 * A renderer-reported site dir resolved against the TRACKED list only. The renderer never gets to
 * name an arbitrary folder as the turn's site. Pure over its ports.
 * @complexity O(n) in the tracked-site count.
 */
function resolveTrackedAddressee(
  { siteDir, ports }: { siteDir: string; ports: { readTracked: () => readonly { siteDir: string }[]; readSiteName: (required: { siteDir: string }, options?: {}) => string } },
  _options = {},
): TurnAddressee | null {
  const resolved = path.resolve(path.sep, siteDir);
  const tracked = ports.readTracked().some((row) => row.siteDir === resolved);
  return tracked ? { siteDir: resolved, name: ports.readSiteName({ siteDir: resolved }) } : null;
}

interface DesktopChatMainOptions {
  reporter?: ReturnType<typeof createTovuErrorReporter>;
  versions?: TovuErrorReporterPorts["versions"];
  identityOperations?: SiteIdentityOptions["operations"];
  preferenceChanged?: ToolContext["preferenceChanged"];
  siteTools?: Pick<DesktopSiteToolGateway, "prepareRun"> & Partial<Pick<DesktopSiteToolGateway, "answerSurface">>;
  createHost?: (required: DesktopHostRequired, optional?: DesktopHostOptions) => Promise<DesktopHost>;
  mcpServeScript?: string;
  installConnector?: typeof installOwnedJsonAgent;
}

function bindDesktopTools(
  { deps, siteTools, clock, reporter }: { deps: DesktopChatMainDeps; siteTools: Pick<DesktopSiteToolGateway, "prepareRun">; clock: Clock; reporter: ReturnType<typeof createTovuErrorReporter> },
  { identityOperations, preferenceChanged }: Pick<DesktopChatMainOptions, "identityOperations" | "preferenceChanged"> = {},
): DesktopHostRequired["tools"] {
  return {
    prepareRun: ({ scope, ...required }, optional = {}) => siteTools.prepareRun({ ...required, scope: scope?.addressee ?? null }, optional),
    build: (_required, _optional = {}) => buildDesktopAgentTools({
      sitesToolContext: { projectsPath: deps.projectsPath, preferencePath: desktopPreferencesPath({ userData: deps.userDataDir }), preferenceChanged, beforeAddedRows: deps.beforeAddedRows, revealPath: deps.revealPath, reporter, identityOperations },
      navigate: ({ section }) => deps.broadcast({ channel: WORKSPACE_CHAT_IPC.navigate, payload: section }),
    }),
    catalog: ({ registry }, _optional = {}) => buildToolCatalogQuery({
      source: { list: () => registry.list({}) },
      classifier: { classify: () => "desktop" },
      enricher: { authoredDescription: ({ description }) => description, indexedDescription: ({ description }) => description },
      storeFactory: createMemoryCatalogStoreFactory({}),
      clock,
    }, { includeSearchKeywords: false, includeDoc2query: false }),
    executorOptions: { now: clock.nowMs },
    auditListDescription: AUDIT_LIST_DESCRIPTION,
  };
}

function desktopHostBindings(
  { deps, clock, conversations, versions, reporter, turn, workDir }: {
    deps: DesktopChatMainDeps; clock: Clock; conversations: DesktopHostRequired["conversations"];
    turn: DesktopHostRequired["turn"]; workDir: string;
    versions: DesktopHostRequired["diagnostics"]["versions"];
    reporter: ReturnType<typeof createTovuErrorReporter>;
  },
  { mcpServeScript, identityOperations, preferenceChanged, installConnector = installOwnedJsonAgent, siteTools = createDesktopSiteToolGateway({ resolveSite: () => undefined, request: async () => { throw new Error("Site unavailable"); } }) }: DesktopChatMainOptions = {},
): DesktopHostRequired {
  const { agentRuntime } = deps;
  const { hostEnv } = agentRuntime;
  return {
    app: createDesktopExpressBridge({ hostEnv, express, daemonRouteHost, mountJiniRoutes }),
    identity: { principal: DESKTOP_OPERATOR, contextRef: DESKTOP_CHAT_CONTEXT, auditWorkspaceId: DESKTOP_CHAT_CONTEXT },
    ...bindDesktopExecution({
      agentRuntime, workDir,
      ensureDirectory: async ({ path: dir }, _optional = {}) => { await mkdir(dir, { recursive: true }); },
      execPath: process.execPath, platform: process.platform, homeDirectory: homedir, installConnector,
      resolveMcpEntry: () => import.meta.resolve("@jini-ai/mcp"),
    }, { mcpServeScript }),
    tools: bindDesktopTools({ deps, siteTools, clock, reporter }, { identityOperations, preferenceChanged }),
    conversations,
    credentials: createNodeCredentialCrypto({}),
    turn,
    diagnostics: {
      versions,
      createReporter: (_required, _optional = {}) => reporter,
      redact: ({ text }, _optional = {}) => redactSecretShapes({ text }).text,
      startFailureMessage: "The desktop assistant could not start this turn.",
    },
    shutdown: bindDesktopShutdown({ setTimer: setTimeout, clearTimer: clearTimeout }),
  };
}

/** Register handlers immediately, then bind one host over the same transcript store used by IPC. */
function startDesktopChat(deps: DesktopChatMainDeps, optional: DesktopChatMainOptions = {}): Promise<DesktopHost> {
  const clock = createSystemClock();
  // Standalone callers without shell metadata can still boot without a server artifact lookup.
  const versions = optional.versions ?? { app: "unknown", jini: "unknown" };
  // This app's own core factories: its daemon throws this copy's ClientFacingError (see createTovuErrorReporter).
  const reporter = optional.reporter ?? createTovuErrorReporter({
    logger: createJsonConsoleLogger({ event: "desktop.chat" }), tracker: { error: () => undefined }, clock, versions,
  }, { createReporter: createErrorReporter, createCatalog: createErrorCatalog });
  const storage = openDesktopChatStore({ userDataDir: deps.userDataDir, now: clock.nowMs });
  const workDir = path.resolve(deps.userDataDir, "desktop-agent");
  const turn = bindDesktopTurnPolicy({ hostEnv: deps.agentRuntime.hostEnv, readFullCliAccess: deps.readFullCliAccess,
    readLoginShellEnvironment, resolveSignals: resolveDesktopHostSignals, getDef: deps.agentRuntime.getAgentDef });
  const createHost = optional.createHost ?? createAssistantHost;
  const approvals = createDesktopCliApprovals({ principal: DESKTOP_OPERATOR, clock },
    optional.siteTools?.answerSurface ? { answerElsewhere: optional.siteTools.answerSurface } : {});
  const runtime = storage.then(async ({ store: conversations, close }) => {
    try {
      const host = await createHost(desktopHostBindings({ deps, clock, conversations, versions, reporter, turn, workDir }, optional),
        { makeAgentExecutor: approvals.makeAgentExecutor });
      // Drain the host before closing the connection its run and IPC stores borrow.
      let closing: Promise<void> | undefined;
      return { ...host, close: (required: Record<string, never>, options = {}) => closing ??= host.close(required, options).finally(close) };
    } catch (error) {
      close();
      throw error;
    }
  });
  void runtime.catch((error: unknown) => {
    reporter.record({ error, step: "Start desktop chat", operation: "desktop-chat.boot" });
  });
  const conversations = storage.then(({ store }) => store);
  // Boot failures are reported by runtime and returned to IPC callers that need the store.
  observed({ promise: conversations });
  bindChatIpc({ deps, runtime, reporter, conversations, turn, workDir, answerSurface: approvals.answerSurface });
  return runtime;
}

function bindChatIpc(
  { deps, runtime, reporter, conversations, turn, workDir, answerSurface }: {
    answerSurface: NonNullable<WorkspaceChatIpcDeps["answerSiteSurface"]>;
    deps: DesktopChatMainDeps; runtime: Promise<DesktopHost>; reporter: ReturnType<typeof createTovuErrorReporter>;
    conversations: WorkspaceChatIpcDeps["conversations"]; turn: ReturnType<typeof bindDesktopTurnPolicy>; workDir: string;
  },
  _optional = {},
): void {
  registerWorkspaceChatIpc({
    ipcMain: deps.ipcMain,
    reporter,
    allowedSender: deps.allowedSender,
    answerSiteSurface: answerSurface,
    statDirectory: ({ directory }) => statSync(directory).isDirectory(),
    runtime,
    conversations,
    nativeSessions: {
      sessions: createInMemoryAgentSessionStore({}),
      prepareScope: (required, _optional = {}) => turn.prepareScope({ ...required, workDir }),
      carriesOwnMemory: ({ agentId }, _optional = {}) => agentCarriesOwnMemory({
        agentId, agents: { lookup: ({ agentId: id }) => deps.agentRuntime.getAgentDef({ id }) ?? undefined },
      }),
      isDesktopTool: required => desktopVerbForAgentToolName(required) !== undefined,
      fingerprint: ({ transcript }, _optional = {}) => createHash("sha256").update(transcript).digest("hex"),
    },
    resolveAddressee: ({ siteDir }, _optional = {}) => resolveTrackedAddressee({
      siteDir,
      ports: {
        readTracked: () => readTrackedSites({ projectsPath: deps.projectsPath }),
        readSiteName: deps.readSiteName,
      },
    }),
    listAgents: createAgentInventory({
      defs: AGENT_DEFS,
      resolveLaunch: deps.agentRuntime.resolveAgentLaunch,
      probeModels: deps.agentRuntime.probeAgentModels,
      supportsTools: runtimeSupportsExternalTools,
      orFallback,
    }),
    pickDirectory: deps.pickDirectory,
  });
}

export { startDesktopChat, resolveTrackedAddressee };
export type { DesktopChatMainDeps, DesktopChatMainOptions };
