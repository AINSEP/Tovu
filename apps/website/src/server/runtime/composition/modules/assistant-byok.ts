import { readSeparateProviderKeys } from "#src/server/inbound/admin-http/routes/assistant/provider-key-preference";
import { randomUUID } from "node:crypto";
import type { RouteErrorPorts } from "@jini-ai/core/contracts/server";
import { canManageLocalAccess, type LocalAccessToolHost } from "#src/features/settings/local-access-tools";
import { registerAdminToolCallRoute, type LocalAccessShell } from "#src/server/inbound/admin-http/routes/tools/call";
import { bindAdminOperatorWrites } from "./admin-operator-writes.js";
import { writeStreamEvent } from "../stream-response.js";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import type { SiteStoragePort } from "./storage-routes.js";
import { admittedToolSources, stopRunsForToolAccessChange } from '@jini-ai/daemon';
import type { ToolAccessChange } from '@jini-ai/core/contracts/site/daemon';
import { loweringFailure } from "./assistant-tool-access-lowering.js";
import { createAutomaticPluginRuns } from "#src/features/agent-plugins/automatic-agent-plugins";
import { askAgentPluginChoice } from "#src/assistant/ask-choice-tool";
import { resolveAgentPluginRefs } from "#src/features/agent-plugins/lifecycle";
import { omitPlaybook } from "#src/assistant/playbook";
import { rankInstalledAgentPlugins } from "#src/features/agent-plugins/lifecycle";
import { translateRetiredPluginRefs } from "#src/features/agent-plugins/bundled-catalog";
import { createContributionRegistry } from "@jini-ai/core";
import type { ToolContributor, DerivedToolContributor } from "@jini-ai/core";
import type { AssistantToolRegistryDeps } from "#src/assistant/tool-registrations";
import { createAccessApprover } from "#src/assistant/tool-registrations";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
/**
 * @file The admin assistant dock's "API · BYOK" execution mode (ADR-049's picker, see
 * `@jini-ai/chat`'s `AgentRuntimePicker`) — a SECOND, provider-direct run path alongside the
 * existing Local CLI path (`assistant.ts`'s proxy in front of `agent-daemon-server.ts`).
 *
 * Deliberately NOT mounted under `/api/runs` and NOT reusing `assistant.ts`'s run-lifecycle
 * (`POST /api/runs` → `EventSource(GET /api/runs/:runId/events)`, with separate `fetchRunStatus`/
 * `stopRun` requests against a runId the DAEMON tracks). That shape exists because the daemon is a
 * genuinely separate, long-lived process whose runs must be reattachable across an `EventSource`
 * reconnect. A BYOK turn has no such process to reattach to: this route holds the whole
 * request/response open for exactly one turn (mirrors `site-assistant.ts`'s own shape for the
 * public visitor assistant — same reasoning, same author, same day) and streams events on the SAME
 * connection the browser's `fetch()` opened. `apps/admin/src/lib/assistant-transport.ts`'s `startRun`
 * branches on execution mode: Local CLI keeps the existing POST-then-EventSource dance unchanged;
 * BYOK reads this response body directly as one continuous SSE stream.
 *
 * Disclosed cost of that simpler shape (see the 2026-08-04 milestone thread — asked to name what
 * this trades away rather than paper over it): a BYOK turn cannot be reattached after a page reload
 * or a dropped connection — closing the request loses the in-flight turn, the same way closing a
 * `fetch()` would for any other in-page request. `fetchRunStatus`/`stopRun`/`reattachRun` are not
 * implemented for BYOK-originated run ids in `assistant-transport.ts`; a page reload mid-BYOK-turn
 * shows the conversation as it stood, not a resumed stream. Local CLI mode is unaffected — its own
 * genuinely reattachable daemon-run model is untouched by anything in this file.
 *
 * Tool calling: real, not stubbed. `admin-command-surface.ts` composes the identical
 * `buildAssistantToolRegistrations` catalog the daemon uses (131 tools, 21 domains, the same
 * per-tool `ToolPolicy`), so a BYOK-mode tool call is authorized and executed exactly like a
 * Local-CLI-mode one. MCP-UI confirmation parity: a tool that raises a surface via `ctx.emitSurface`
 * (today: only `content_post_delete`) now genuinely parks rather than failing closed —
 * `handleTurn` below builds a real `SurfaceEmitter` per tool call, writing each emission onto this
 * SAME SSE response as an `agent` event shaped exactly like the daemon path's own wire format (see
 * `toWireSurfacePayload`'s doc), so the already-shipped client-side `translateRunAgentPayload`
 * switch renders it with no new frontend branching. Redemption is `apps/website/src/server/runtime/composition/modules/assistant.ts`'s
 * job: it holds the SAME `toolSurface.surfaceExchanges` reference this module composed and exposes
 * on its own returned handle (see {@link createAssistantByokModule}'s doc for why `app.ts` captures
 * it that way rather than importing `admin-command-surface.ts` directly) and tries local delivery before
 * falling back to the daemon's own store. Scope: verified for the `mcp-ui` channel only — see
 * `admin-command-surface.ts`'s header for what remains out of scope (A2UI).
 *
 * Credential source: see `byok-credential.ts`'s header. As of the server-side keystore (design:
 * `ADS-memory/reports/analysis/2026-08-05-admin-byok-keystore-design.md`, owner-approved), this
 * module constructs `createStoredExecutionCredentialPort` — a request-supplied key still wins when
 * the browser sends one, and it falls back to this admin's own stored, encrypted row
 * (`admin_execution_credentials`, migration `0026`) when the request omits one.
 */

import type { Express, NextFunction, Request, Response } from "express";

import {
  createStoredExecutionCredentialPort,
  createAdminCommandSurface,
  type AdminCommandSurface,
  type AdminCommandSurfaceDeps,
} from "#src/assistant/index";
import { requireAdminSession, holdsSiteOwnerAuthority } from "#src/server/inbound/admin-http/dev-auth";
import type { RouteDeps } from "#src/server/routes/types";
import { createTestOriginHttpClientFactory } from "#src/platform/http/test-origin-allowlist";
import { registerInstalledExtensionTools } from "../installed-extension-tools.js";
import { installFirstPartyToolContributors } from "../tool-catalog-manifest.js";
import { createRoutineToolDiscovery } from "@jini-ai/daemon";
import type { RoutineToolHost } from "#src/features/routines/routine-tool-registrations";
import type { ServerModuleHandle } from "./types.js";
import { buildDaemonAttachmentTools, createDaemonApprovalMemory, createDaemonAwareInstallAttachmentReader, registerAssistantToolExecRoutes, publishDaemonPluginEvent, findLiveSiteToolRun } from "./assistant-tool-exec.js";
import { assistantRunFinalizerFor } from "./run-finalizer/shared.js";
import { createAssistantServerFederation } from "./assistant-server-federation.js";
import { desktopMcpRuntime } from "#src/assistant/desktop-mcp-runtime";
import { registerDesktopMcpHandoff } from "./desktop-mcp-handoff.js";
import { registerLazyDesktopSiteToolRoutes } from "./desktop-site-tools-lazy.js";
import { readDaemonCallContext } from "@jini-ai/daemon/daemon-call-context";
import { getAgentDef } from "@jini-ai/agent-runtime";
import { resolveRunFilesystemAccess } from "#src/server/inbound/assistant/assistant-run-tool-policy";
import type { InternalRouteTarget } from "./tool-execution-caller-express.js";
import type { AttachmentLookup } from "@jini-ai/daemon/http";

import { handleTurn, rememberByokSources, type ByokTurnContext, type LiveByokToolRun } from "./assistant-byok-turn.js";
import { createBuiltinByokExecutor, type ByokExecutor } from "./assistant-byok-execution.js";
import { createOpenCodeByokExecutor } from "./assistant-opencode.js";
import { LOCAL_BYOK_HARNESS } from "#src/contracts/headless/index";
import { readByokHarness, readByokProviderSettings } from "#src/assistant/execution-mode-settings";
import { isHostedAssistantRuntime } from "@tovu/contracts/assistant-native-fallbacks";
import { resolveHostSignals } from "#src/features/agent-plugins/host-signals";
import { readAssistantRunToolPolicy } from "#src/server/inbound/assistant/assistant-run-tool-policy";
import { DEFAULT_AGENT_ID } from "#src/server/inbound/assistant/default-agent-id";

export const BYOK_TURN_PATH = "/api/admin/v1/assistant/byok-turn";

/**
 * Return type widened past the generic {@link ServerModuleHandle} to also expose the composed
 * `toolSurface` — specifically so `app.ts` can capture `.toolSurface.surfaceExchanges` and hand it to
 * `createAssistantModule`'s redemption proxy WITHOUT importing `admin-command-surface.ts` directly
 * itself. That's not a style preference: `app.ts` already transitively reaches `admin-command-surface.ts`
 * through this module (which has always imported it), so reading the value off this return object
 * costs the composition root zero new edges in the dependency graph; a direct
 * `import { createAdminCommandSurface } from "../assistant/admin-command-surface"` in `app.ts` would add one,
 * and — traced empirically via `npm run check:architecture` before landing this — that one new edge
 * from the highest-fan-out file in the whole codebase was enough to flip ~17 other files into the
 * "core" classification (both fan-in and fan-out above the graph median), regressing that ratcheted
 * metric. This shape gets the identical runtime behavior (one surface, built once, shared by both
 * modules) for zero graph cost.
 */
interface AssistantByokModuleHandle extends ServerModuleHandle {
  readonly toolSurface: AdminCommandSurface;
  readonly shutdownNativeApiTurns: (required: Record<string, never>, optional?: Record<string, never>) => Promise<void>;
  readonly shutdownDesktopSiteTools: (required: Record<string, never>, optional?: Record<string, never>) => Promise<void>;
  /** Mounts the agent daemon's tool RPC over `toolSurface` (`assistant-tool-exec.ts`). */
  readonly registerToolExecRoutes: (required: { readonly router: InternalRouteTarget }) => void;
  readonly registerAdminToolCallRoute: (required: { app: Express; errors: RouteErrorPorts }, optional?: Record<string, never>) => void;
  /** Serving owner only: export/preview compositions must never replace its listener or reader. */
  readonly activateServerFederation: (required: { readonly router: InternalRouteTarget }, optional?: Record<string, never>) => void;
}

/** How long a stopped provider turn gets to finish its cleanup. */
const BYOK_CLEANUP_MS = 4_000;

/** A provider ignoring Stop must produce a failure rather than leave the OFF request hanging.
 * Existing handlers receive the aborted turn signal; this deadline never claims they completed.
 * @complexity O(1), one cleared timer per affected live provider turn. */
async function awaitByokCleanup({ done }: { done: Promise<void> }, _optional = {}): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([done, new Promise<void>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('the provider answer did not finish stopping')), BYOK_CLEANUP_MS);
    })]);
  } finally { if (timer) clearTimeout(timer); }
}

  // Must run before `createAdminCommandSurface` (below, or the caller's own instance's earlier
  // construction) calls `buildAssistantToolRegistrations`: that function reads whatever
  // this composition's explicit core registries hold, and those registries start empty every
  // process boot. ADR-070 leaves this server as the site-tool registrar; the daemon discovers its
  // descriptors through RPC. Idempotent, so a test supplying its own `toolSurface`
  // (built from an already-installed registry) pays nothing extra for this still running.
function createByokContributions(_required: Record<string, never>, _optional = {}) {
  return {
    contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: ToolContributor<AssistantToolRegistryDeps, AssistantSurfaceDeps> }) => contribution.domain }),
    derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: DerivedToolContributor<AssistantToolRegistryDeps, AssistantSurfaceDeps> }) => contribution.domain }),
  };
}

function withByokApprovalMemory({ routeDeps }: { routeDeps: RouteDeps & AdminCommandSurfaceDeps }, _optional = {}) {
  const store = routeDeps.conversationToolApprovals;
  if (!store || routeDeps.nativeApprovalMemory) return routeDeps;
  return {
    ...routeDeps,
    nativeApprovalMemory: createDaemonApprovalMemory({ store, workspaceId: routeDeps.workspaceId, clock: routeDeps.clock }),
  };
}

/**
 * @param toolSurface - Defaults to a fresh `createAdminCommandSurface(routeDeps)`, built once right here
 * when the caller doesn't supply one — the production path (`app.ts`) always takes this default, so
 * it never needs its own `admin-command-surface.ts` import (see {@link AssistantByokModuleHandle}'s doc
 * for why that specifically matters). The explicit parameter exists for tests that need to observe or
 * override the composed surface — e.g. injecting a short-TTL `surfaceExchangeStore` via
 * `createAdminCommandSurface`'s own override to prove the no-hang bound in milliseconds rather than the
 * production 5.5-minute ceiling — without which this module would have no seam to reach it through.
 * Optional (rather than a plain default parameter) specifically so
 * `installFirstPartyToolContributors()` below is guaranteed to run BEFORE the default
 * `createAdminCommandSurface(routeDeps)` construction, not as part of evaluating this function's own
 * argument list — a default-parameter expression evaluates before the function body starts, which
 * would be too early for the install call to have any effect on the surface it composes.
 */
/** @param optional.attachmentLookup Test seam for the daemon's attachment store (`assistant-tool-exec.ts`).
 * @param optional.federationConnect Existing transport port, forwarded for hermetic federation tests. */
export function createAssistantByokModule(
  { routeDeps, reporter }: { routeDeps: RouteDeps & AdminCommandSurfaceDeps; reporter: ErrorReporter },
  { toolSurface, attachmentLookup, federationConnect, localAccess: control, routines, routineApprovalReceiptsFor, siteStorage, runProvider, followPluginChanges, createAutomaticRuns = createAutomaticPluginRuns }: { toolSurface?: AdminCommandSurface; attachmentLookup?: AttachmentLookup; siteStorage?: SiteStoragePort; runProvider?: Parameters<typeof createBuiltinByokExecutor>[0]["runProvider"]; createAutomaticRuns?: typeof createAutomaticPluginRuns;
    federationConnect?: NonNullable<Parameters<typeof createAdminCommandSurface>[1]>["federationConnect"];
    /** `false` for an app built for one check or export: its tool registry must not stay subscribed to the site's plugin changes. */
    followPluginChanges?: boolean;
    /** The serving site's bound routine commands; supplied only when the routines release flag is on. Absent, no routine tool exists. */
    routines?: RoutineToolHost;
    localAccess?: Pick<LocalAccessToolHost, "mode" | "set"> & LocalAccessShell;
    /** Human-confirm's receipt port for tracked routine runs (P3-T3.T): observes receipts, never answers a card. */
    routineApprovalReceiptsFor?: NonNullable<Parameters<typeof createAdminCommandSurface>[1]>["approvalReceiptsFor"] } = {},
): AssistantByokModuleHandle {
  const contributions = createByokContributions({});
  const localAccess = control && { ...control, isOwner: ({ principalId }: { principalId: string }) =>
    holdsSiteOwnerAuthority({ deps: routeDeps, workspaceId: routeDeps.workspaceId, principalId }) };
  let serverFederation: ReturnType<typeof createAssistantServerFederation>;
  const liveToolRuns = new Map<string, LiveByokToolRun>();

  // `outboundTestOrigins` is set only by the site-import journey harness; absent, this factory is
  // `createDefaultHttpClient` itself (`platform/http/test-origin-allowlist.ts`).
  // The agent daemon's tool RPC runs on this same surface (`assistant-tool-exec.ts`); the daemon-call
  // adapters below change nothing for a BYOK turn.
  installFirstPartyToolContributors({ contributions }, { env: process.env, readAdmissions: () => serverFederation.admissions(),
    readExternalMcpToolNames: required => resolvedToolSurface.readExternalMcpToolNames(required, {}), observability: routeDeps.observability, chatAttachmentsDir: routeDeps.siteStoragePaths.chatAttachmentsDir, siteStorage,
    createHttpClient: createTestOriginHttpClientFactory({ allowedOrigins: routeDeps.outboundTestOrigins ?? [] }),
    readInstallAttachment: createDaemonAwareInstallAttachmentReader({ uploadDirectory: routeDeps.siteStoragePaths.chatAttachmentsDir }),
    ...(localAccess ? { localAccess } : {}), ...(routines ? { routines } : {}) });
  const surfaceDeps = withByokApprovalMemory({ routeDeps });
  // The public contract and both roots require complete BYOK dependencies;
  // no cast may conceal a missing runtime port.
  let automaticPluginRuns: ReturnType<typeof createAutomaticPluginRuns>;
  const resolvedToolSurface =
    toolSurface ??
    createAdminCommandSurface({ ...surfaceDeps, reporter }, byokSurfaceOptions(routeDeps, contributions, { localAccess, reporter, federationConnect, attachmentLookup, automaticPluginRuns: () => automaticPluginRuns, routines, routineApprovalReceiptsFor, followPluginChanges }));
  automaticPluginRuns = createAutomaticRuns({ deps: routeDeps, askAgentPluginChoice,
    surfaces: { surfaceExchanges: resolvedToolSurface.surfaceExchanges, assertAccessApprover: createAccessApprover(routeDeps) } }, {
    // The system prompt already carries the playbook.
    rank: (input, optional) => omitPlaybook({ items: rankInstalledAgentPlugins(input, optional) }),
  });
  // Reuse the server's admission-aware adapters. No daemon federation or second registrar:
  // both catalog demand and execution await this same server surface's lazy startup.
  const lowerByokToolAccess = (change: ToolAccessChange) => lowerLocal(change, { liveToolRuns, resolvedToolSurface, automaticPluginRuns });
  serverFederation = createAssistantServerFederation({ toolSurface: resolvedToolSurface }, { reporter, lowerLocal: lowerByokToolAccess });
  const runStore = routeDeps.chatRunLedger.durable;
  if (runStore) assistantRunFinalizerFor({ ledger: routeDeps.chatRunLedger, tracker: routeDeps.tracker, observability: routeDeps.observability,
    onAttemptEnded: async ({ runId }) => {
      await findLiveSiteToolRun({ runId, runStore, workspaceId: routeDeps.workspaceId, plugins: { controller: automaticPluginRuns } });
    },
  }, {});
  const credentials = {
    repo: routeDeps.adminExecutionCredentialRepo,
    sealer: routeDeps.siteAssistantSecretSealer,
    separateProviderKeys: ({ principalId }: { principalId: string }) => readSeparateProviderKeys({ deps: routeDeps, principalId }),
  };
  const selectExecution = bindByokExecution({ routeDeps, resolvedToolSurface, credentials, runProvider });

  return byokModuleHandle({ localAccess, context: { routeDeps, reporter, resolvedToolSurface, automaticPluginRuns, liveToolRuns, selectExecution }, serverFederation, lowerByokToolAccess });
}

const nativeExecutionBlocked: ByokExecutor = async ({ onFailure }) => {
  onFailure({ error: new Error("The selected engine needs existing native tool access."),
    displayMessage: "This execution engine needs the site's Full CLI permissions. Use the built-in engine or review Full CLI access." });
  return { stopReason: "error" };
};

async function hasNativeByokAccess({ routeDeps, principalId, agentId }: { routeDeps: RouteDeps; principalId: string; agentId: string }) {
  const { nativeCapabilities } = await readAssistantRunToolPolicy({ deps: routeDeps, principalId, env: process.env, agentId,
    getDef: ({ id }) => getAgentDef({ id }) ?? null });
  const { shell, fileWrite, subagents, web, workflows } = nativeCapabilities;
  return [shell, fileWrite, subagents, web, workflows].every(Boolean);
}

function bindByokExecution({ routeDeps, resolvedToolSurface, credentials, runProvider }: {
  routeDeps: RouteDeps;
  resolvedToolSurface: AdminCommandSurface;
  credentials: Parameters<typeof createStoredExecutionCredentialPort>[0];
  runProvider: Parameters<typeof createBuiltinByokExecutor>[0]["runProvider"];
}): ByokTurnContext["selectExecution"] {
  const builtin = { execute: createBuiltinByokExecutor({ runProvider }), credentialPort: createStoredExecutionCredentialPort(credentials) };
  const local = createOpenCodeByokExecutor(resolvedToolSurface);
  return async ({ principalId }) => {
    const env = process.env;
    const required = { deps: routeDeps, principalId };
    if (await readByokHarness(required) !== LOCAL_BYOK_HARNESS) return builtin;
    if (isHostedAssistantRuntime({ env }, { hostSignals: resolveHostSignals({ env }) })) return builtin;
    const providerSettings = await readByokProviderSettings(required);
    const execute: ByokExecutor = async turn => {
      // Read the same native grants as a CLI run after the turn has registered for withdrawal.
      const allowed = await hasNativeByokAccess({ routeDeps, principalId, agentId: LOCAL_BYOK_HARNESS });
      if (turn.abort.signal.aborted) return { stopReason: "cancelled" };
      return (allowed ? local : nativeExecutionBlocked)(turn);
    };
    return { execute, credentialPort: createStoredExecutionCredentialPort(credentials, { providerSettings }), nativeAgentId: LOCAL_BYOK_HARNESS };
  };
}

function byokModuleHandle({ localAccess, context, serverFederation, lowerByokToolAccess }: {
  localAccess: (LocalAccessToolHost & LocalAccessShell) | undefined;
  context: ByokTurnContext; serverFederation: ReturnType<typeof createAssistantServerFederation>;
  lowerByokToolAccess: NonNullable<RouteDeps["lowerByokToolAccess"]>;
}, _optional = {}): AssistantByokModuleHandle {
  const { routeDeps, reporter, resolvedToolSurface, automaticPluginRuns } = context;
  let desktopTools: ReturnType<typeof registerLazyDesktopSiteToolRoutes> | undefined;
  return {
    name: "assistant-byok",
    toolSurface: resolvedToolSurface,
    shutdownNativeApiTurns: async (_required, _optional = {}) => {
      const native = [...context.liveToolRuns.values()].filter(run => run.agentId === LOCAL_BYOK_HARNESS);
      for (const run of native) run.abort.abort();
      await Promise.all(native.map(run => run.done));
    },
    shutdownDesktopSiteTools: async (_required, _optional = {}) => { await desktopTools?.close({}); },
    activateServerFederation: ({ router }) => {
      routeDeps.externalMcpAdmissions = serverFederation.admissions;
      routeDeps.lowerByokToolAccess = lowerByokToolAccess;
      serverFederation.registerRosterListener({}, {});
      registerDesktopMcpHandoff({ router, runtime: desktopMcpRuntime, reload: async () => {
        await serverFederation.reload({}, {});
        const report = await resolvedToolSurface.readFederationAdmissions({}, {});
        return report.connections.some(connection => connection.connectionId === "tovu-desktop");
      } }, {});
    },
    registerAdminToolCallRoute: ({ app, errors }) => registerAdminToolCallRoute({ app, errors, deps: {
      ...(localAccess ? { localAccess } : {}),
      operatorWrites: bindAdminOperatorWrites({ deps: routeDeps, reporter: errors.reporter }),
      workspaceId: routeDeps.workspaceId, authorize: args => routeDeps.authorize(args), mintOperationId: randomUUID,
      execute: (call, options) => resolvedToolSurface.executor.execute(call, options),
      describe: ({ toolId }) => resolvedToolSurface.registry.list({}).find(descriptor => descriptor.id === toolId),
    } }),
    registerToolExecRoutes: ({ router }) => registerAssistantToolExecRoutes({ router, reporter, toolSurface: { daemonCalls: serverFederation.daemonCalls },
      runStore: routeDeps.chatRunLedger.durable, workspaceId: routeDeps.workspaceId, components: routeDeps, core: routeDeps,
      plugins: { controller: automaticPluginRuns, emit: publishDaemonPluginEvent,
        pinnedPrefix: async ({ pluginRefIds }) => {
          await Promise.all([routeDeps.pluginRuntimeReady, routeDeps.siteTitleReady]);
          const result = await resolveAgentPluginRefs({ pluginRefIds: omitPlaybook({ items: translateRetiredPluginRefs({ pluginRefIds }) }), workspaceLayout: routeDeps.agentPluginLayout.forWorkspace({ workspaceId: routeDeps.workspaceId }) }, { deliveryMode: 'inject' });
          return result.ok ? result.promptPrefix : { refusal: result.reason };
        },
        refusalPrefix: () => resolvedToolSurface.federation?.refusalPrefix() ?? "",
      },
    }, {}),
    registerRoutes: ({ app }, _options = {}) => {
      desktopTools = registerLazyDesktopSiteToolRoutes({ app, deps: routeDeps, reporter, calls: serverFederation.daemonCalls }, {});
      registerByokTurnRoute({ app, context }, {});
    },
  };
}

function registerByokTurnRoute({ app, context }: { app: Express; context: ByokTurnContext }, _optional = {}): void {
  app.use(BYOK_TURN_PATH, requireAdminSession(context.routeDeps));
  app.post(BYOK_TURN_PATH, (req: Request, res: Response, next: NextFunction) => {
    // Returned, not voided: Express ignores it, but an embedding host can await the turn it started.
    return handleTurn({ req, res, context }).catch(next);
  });
}

function byokSurfaceOptions(routeDeps: RouteDeps & AdminCommandSurfaceDeps, contributions: NonNullable<Parameters<typeof createAdminCommandSurface>[1]>["contributions"], { localAccess, reporter, federationConnect, attachmentLookup, automaticPluginRuns, routines, routineApprovalReceiptsFor, followPluginChanges }: {
  localAccess: LocalAccessToolHost | undefined;
  reporter: ErrorReporter;
  routines?: RoutineToolHost;
  routineApprovalReceiptsFor?: NonNullable<Parameters<typeof createAdminCommandSurface>[1]>["approvalReceiptsFor"];
  federationConnect: NonNullable<Parameters<typeof createAdminCommandSurface>[1]>["federationConnect"];
  attachmentLookup: AttachmentLookup | undefined;
  automaticPluginRuns: () => ReturnType<typeof createAutomaticPluginRuns>;
  followPluginChanges: boolean | undefined;
}): NonNullable<Parameters<typeof createAdminCommandSurface>[1]> {
  return {
      contributions,
      localAccessDiscovery: { isVisible: ({ principalId }) => canManageLocalAccess({ host: localAccess, principalId }) },
      ...(routines ? { routineDiscovery: createRoutineToolDiscovery(routines) } : {}),
      ...(routineApprovalReceiptsFor ? { approvalReceiptsFor: routineApprovalReceiptsFor } : {}),
      ...(federationConnect ? { federationConnect } : {}),
      // Preserve the daemon's remembered approval contract on the existing server confirmer.
      // Async call context supplies the current chat; no process-global last-chat binding.
      federationApprovals: {
        ...(routeDeps.externalMcpToolApprovalRepo ? { always: routeDeps.externalMcpToolApprovalRepo } : {}),
        ...(routeDeps.conversationToolApprovals ? { chat: routeDeps.conversationToolApprovals } : {}),
        conversationIdForRun: () => readDaemonCallContext()?.conversationId,
      },
      hostRegistrations: ({ registrations }) => buildDaemonAttachmentTools({ deps: routeDeps, registrations }, attachmentLookup ? { getLookup: () => attachmentLookup } : {}),
      prepareGuidance: required => automaticPluginRuns().prepareGuidance(required),
      // The root injects the audit sink; see RouteDeps.toolAttemptAuditSink for why
      // consumers must not open their own database. A supplied toolSurface bypasses this branch.
      toolAttemptAudit: { sink: routeDeps.toolAttemptAuditSink, workspaceId: routeDeps.workspaceId },
      // Feature registrars `assistant/` must not import by value (module cycles) — injected here.
      registerInstalledExtensions: async ({ registry, deps, log }, _optional = {}) => {
        await registerInstalledExtensionTools({ registry, deps, log, reporter }, { followPluginChanges });
        // The awaited extension pass also lets the run controller bind to this surface below.
        registry.register(automaticPluginRuns().loadRegistration);
      },
      // The site process re-derives the launch's OWN decision from the same settings and host
      // inputs, so Tovu's file tools widen exactly when the native CLI does (owner 2026-12-10)
      // and never from a flag a caller could set.
      filesystemAccessForRun: async ({ principalId, runId }) => {
        const attempt = await routeDeps.chatRunLedger.durable?.find({ runId }, {});
        return resolveRunFilesystemAccess({ deps: routeDeps, principalId,
          agentId: attempt?.request.agentId ?? DEFAULT_AGENT_ID, env: process.env, getDef: ({ id }) => getAgentDef({ id }) ?? null }, {});
      },
    };
}

/** Abort is the provider turn's existing Stop path and closes its signal-bound cards/tools.
   * No credentials are minted for provider-direct execution. Await the existing turn finally.
   * @complexity O(live runs), no I/O besides the existing Stop/cleanup paths. */
async function lowerLocal(change: ToolAccessChange, { liveToolRuns, resolvedToolSurface, automaticPluginRuns }: Pick<ByokTurnContext, "liveToolRuns" | "resolvedToolSurface" | "automaticPluginRuns">): Promise<void> {
    const selected = new Map(liveToolRuns);
    const selectedRun = ({ runId, action }: { runId: string; action: string }, _optional = {}) => {
      const entry = selected.get(runId);
      if (!entry) throw new Error(`tool access change has no selected run to ${action}`);
      return entry;
    };
    const current = admittedToolSources({ tools: resolvedToolSurface.registry.list({}) });
    for (const run of selected.values()) rememberByokSources(run, current);
    const result = await stopRunsForToolAccessChange({ runs: [...selected.values()], change,
      revoke: ({ runId }) => { const entry = selectedRun({ runId, action: "revoke" }); entry.lowered = true; entry.abort.abort(); },
      cancel: async ({ runId }) => { automaticPluginRuns.forget({ runId }); },
      waitForCleanup: ({ runId }) => { const entry = selectedRun({ runId, action: "await" }); return awaitByokCleanup({ done: entry.done }); },
      notice: async ({ runId, message }) => { const entry = selectedRun({ runId, action: "notify" }); const response = entry.res; writeStreamEvent({ res: response, event: 'agent', data: { type: 'status', label: message } }); writeStreamEvent({ res: response, event: 'agent', data: { type: 'text_delta', delta: `\n\n${message}` } }); },
    }, {});
    const failed = result.failedRunIds.length;
    if (failed) throw loweringFailure({ cause: new Error(`${failed} provider answer(s) did not finish stopping within ${BYOK_CLEANUP_MS / 1000} s`) });
  }
