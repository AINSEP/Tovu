import { hasAdminSessionChat } from "./admin-session-tools.js";
import { SESSION_CHAT_TOOL_IDS } from "#src/contracts/core/admin-session-tool-ids";
import { AsyncLocalStorage } from "node:async_hooks";
import { CommandRefusal, createCommandSurface, META_TOOLS, type CommandSurfaceHost } from "@jini-ai/mcp";
import { createFederatedMcpPresetRegistry, readFrozenFederationToolNames, type FederationRuntime, type McpSessionPort, type ResolvedFederatedConnection } from "@jini-ai/mcp/federation";
import type { AssistantToolContributions } from "./tool-registrations.js";
import { desktopMcpRuntime, type DesktopMcpRuntime } from "./desktop-mcp-runtime.js";
import { registerDesktopMcpPreset } from "./mcp-federation/presets.js";
import { createDefaultConnect } from "./mcp-federation/bootstrap.js";
import {
  createToolRegistry,
  isReadOnlyTool,
  toolRegistryRevision,
  type Principal,
  type RunRef,
  type SurfaceEmitter,
  type ToolDescriptor,
  type ToolRegistration,
  type ToolRegistry,
} from "@jini-ai/core";
import type { ToolExecutor } from "@jini-ai/daemon";
import { checkReadOnlyTool, defaultDaemonMessages, constrainPrincipalToReadOnlyTools, principalIsReadOnlyConstrained } from "@jini-ai/daemon/read-only-tools";

import { MAGIC_LINK_PER_EMAIL, createRateLimiter } from "#src/contracts/core/rate-limit/rate-limit";
import { LOCAL_ACCESS_TOOL_IDS } from "#src/contracts/core/tool-metadata/local-access";
import { ROUTINE_TOOL_IDS } from "@jini-ai/core/tool-metadata/routines";
import { createSurfaceExchangeStore, type SurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import type { FederatedApprovalDeps } from "./external-mcp-call-confirmation.js";
import type { ToolAttemptAuditSink } from "@jini-ai/core/contracts/site/daemon-tool-audit";
import { TOOL_ATTEMPT_PHASES } from "@jini-ai/daemon/tool-audit";
import { appendToolCatalogAttempt, DESCRIBE_TOOL_TOOL_ID, describeToolAuditDetail, SEARCH_TOOLS_TOOL_ID, searchToolsAuditDetail } from "./tool-audit-preset.js";
import { withFederatedRefusalDiagnosis } from "./server-federation-diagnosis.js";
import { buildExternalMcpFederationDeps, createStoredExternalMcpConnectionSource, type StoredExternalMcpConnectionSource } from "./external-mcp-connection-source.js";
import { attachAssistantToolExtensions, type AssistantToolExtensions, type InstalledExtensionRegistrar } from "./installed-extension-tools.js";
import { buildToolCatalogQuery, listToolCatalogEntries } from "./tool-catalog-query.js";
import { createChatDeleteScope, ALL_CHAT_DELETE_TOOLS } from "./permanent-delete-tool-gate.js";
import { readChatPermanentDeletesPolicy } from "./permanent-delete-settings.js";
import { isChatToolAllowed } from "./assistant-permanent-deletes-policy.js";
import { createDiscoveryRegistry } from "./chat-discovery-registry.js";
import { chatDeleteRefusal } from "../contracts/core/chat-delete-grant.js";
import { PERMANENT_DELETE_TOOL_IDS } from "../contracts/headless/index.js";
import type { AssistantPermanentDeletesPolicy } from "@jini-ai/core/contracts/site/headless-assistant-permanent-deletes-policy";
import { type AssistantToolRegistryDeps, buildAssistantToolRegistrations, reportDuplicateCommand, withHostInputExample } from "./tool-registrations.js";
import { createAssistantToolExecutor, type AssistantToolExecutorDeps } from "./tool-recovery-preset.js";
import { isNonArrayRecord } from "@jini-ai/core/records";
import { mapToolExecutionResult, resolveDelegatedInput } from "@jini-ai/daemon/byok-meta-tool-result";
import { withSurfaceToolRefusals } from "./surface-tool-refusals.js";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { readDaemonCallContext } from "@jini-ai/daemon/daemon-call-context";
import { stripSearchKeywords } from "./tool-search-keywords.js";

type CallContext = {
  readonly principal: Principal;
  readonly run: RunRef;
  readonly hidden: ReadonlySet<string>;
  readonly emitSurface?: SurfaceEmitter;
  dispatched?: boolean;
};

/**
 * The owner/host filesystem level of the daemon tool call in flight, scoped by
 * {@link createSurfaceDaemonCalls}. The file tools read it through `FsFilesToolDeps.filesystemAccess`;
 * outside a scope (BYOK, hosted, non-owner, direct tests) they stay root-bound.
 */
const sessionAccessByCall = new AsyncLocalStorage<boolean>();
const filesystemAccessByCall = new AsyncLocalStorage<"local-full" | "restricted">();

type JiniSurface = ReturnType<typeof createCommandSurface<CallContext>>;

export interface AdminCommandSurface {
  readonly providerTools: readonly ToolDescriptor[];
  readonly executeTool: (
    required: { readonly principal: Principal; readonly run: RunRef; readonly call: { readonly name: string; readonly input: unknown } },
    optional?: { readonly signal?: AbortSignal; readonly emitSurface?: SurfaceEmitter },
  ) => ReturnType<JiniSurface["executeTool"]>;
  readonly registry: ToolRegistry;
  readonly executor: ToolExecutor;
  readonly surfaceExchanges: SurfaceExchangeStore;
  readonly ready: Promise<void>;
  readonly federation?: FederationRuntime;
  readonly readExternalMcpToolNames: (required: { serverId: string; admissionRevision: string }, optional?: Record<string, never>) => readonly string[] | null;
  readonly readFederationAdmissions: ReturnType<typeof createSurfaceFederationLifecycle>["readFederationAdmissions"];
  readonly awaitFederation: ReturnType<typeof createSurfaceFederationLifecycle>["awaitFederation"];
  readonly daemonCalls: {
    readonly executor: ToolExecutor;
    readonly listToolsFor: (required: { readonly principalId: string; readonly adminSessionChat?: boolean }, optional?: Record<string, never>) => Promise<readonly ToolDescriptor[]>;
  };
}

export type AdminCommandSurfaceDeps = Omit<AssistantToolRegistryDeps, "magicLinkPerEmailLimiter" | "listCatalogTools"> & {
  readonly federatedMcpPresetRegistry?: import("@jini-ai/mcp/federation").FederatedMcpPresetRegistry;
  readonly observabilityEnabled?: AssistantToolExecutorDeps["observabilityEnabled"];
};

export type AdminCommandSurfaceRequired = AdminCommandSurfaceDeps & { readonly reporter: AssistantToolExecutorDeps["reporter"] };

/** The optional half of {@link createAdminCommandSurface}'s arguments. */
export interface AdminCommandSurfaceOptions {
  readonly surfaceExchangeStore?: SurfaceExchangeStore;
  readonly prepareGuidance?: import("@jini-ai/core/contracts/site/daemon").PrepareToolGuidance;
  readonly toolAttemptAudit?: { readonly sink: ToolAttemptAuditSink; readonly workspaceId: string };
  /**
   * Whether this surface also registers installed Agent Plugin, Agent Skill, and enabled
   * plugin-capability tools (`installed-extension-tools.ts`) onto its own registry. Defaults to
   * `true` — every real caller wants these. Set `false` only for a `routeDeps` stub that does not
   * carry `discoverPlugins`/`postRepo`/`pluginActivationRepo` (a bare `AssistantToolRegistryDeps`
   * unit-test double): the registrar is fail-open either way, so a missing field there would only
   * cost a swallowed `console.warn` per call, not a test failure, but there is no reason to pay it.
   */
  readonly installExtensions?: boolean;
  readonly contributions?: AssistantToolContributions;
  /**
   * Who may DISCOVER the four routine tools: the live owner of a ready site. Absent means nobody, so
   * an unbound/global or visitor view omits them. Invocation rechecks authority again in the handler.
   */
  readonly routineDiscovery?: OwnerDiscovery;
  readonly localAccessDiscovery?: OwnerDiscovery;
  /**
   * Human-confirm's optional receipt port (P3-T3.T): trusted routine context for a tracked routine run,
   * else undefined. Rides on the surfaces every first-party tool gets; it observes and never answers.
   */
  readonly approvalReceiptsFor?: import("@jini-ai/core/contracts/site/daemon-surface-exchanges").HumanConfirmSurfaceDeps["approvalReceiptsFor"];
  /**
   * The installed-extension pass `attachAssistantToolExtensions` runs ahead of federation —
   * injected by the composition root (`modules/assistant-byok.ts` passes
   * `server/runtime/composition/installed-extension-tools.ts`'s `registerInstalledExtensionTools`)
   * because its three registrars are feature code `assistant/` must not import by value (the
   * `assistant <-> features/*` module cycles). Omitted, that pass registers nothing and `ready`
   * resolves at once; federation is still attached unless `installExtensions: false`.
   */
  readonly registerInstalledExtensions?: InstalledExtensionRegistrar;
  /**
   * Test seam, threaded straight into `CreateFederationRuntimeParams.connect` (see that field's
   * own doc): overrides the session factory federation's boot pass uses for EVERY connection in
   * the roster, so a test can hand it a fake `McpSessionPort` (e.g.
   * `@jini-ai/mcp/federation/testing`'s `InMemoryMcpSession`) instead of actually spawning a
   * child process or dialing a hosted URL. Omitted, the real transport connects, exactly as
   * `assistant-byok.ts` (the only production caller) wants.
   */
  readonly federationConnect?: (connection: ResolvedFederatedConnection) => Promise<McpSessionPort>;
  readonly desktopMcpRuntime?: DesktopMcpRuntime;
  /** Server-owned remembered grants. A daemon call supplies its run's conversation through the
   * injected resolver; missing stores preserve per-call confirmation without remembered choices. */
  readonly federationApprovals?: Omit<FederatedApprovalDeps, "workspaceId" | "authorize">;
  /**
   * Host-built registrations added after the catalog's own, given those so one can delegate to
   * another's handler (the chat-attachment tools reuse `media_upload_asset`). Injected by the
   * composition root for the same module-cycle reason as `registerInstalledExtensions`.
   */
  readonly hostRegistrations?: (required: { readonly registrations: readonly ToolRegistration[] }) => readonly ToolRegistration[];
  /**
   * Resolves the launch's own owner/host filesystem level for one daemon tool call. The
   * composition root binds it to `runFilesystemAccess` over the run's policy snapshot; omitted
   * (tests, BYOK-only hosts), every call stays root-bound.
   */
  readonly filesystemAccessForRun?: (required: { principalId: string; runId: string }) => Promise<"local-full" | "restricted">;
}

/** The per-principal gate for routine discovery (see {@link AdminCommandSurfaceOptions.routineDiscovery}). */
type OwnerDiscovery = { readonly isVisible: (required: { readonly principalId: string }, optional?: Record<string, never>) => Promise<boolean> };

type DiscoveryOptions = Pick<AdminCommandSurfaceOptions, "routineDiscovery" | "localAccessDiscovery" | "filesystemAccessForRun">;

/** These two owner-only surfaces have independent availability checks. */
async function hiddenOwnerTools({ options, principalId }: { options: DiscoveryOptions; principalId: string }) {
  const hidden = new Set<string>();
  if (!await options.routineDiscovery?.isVisible({ principalId })) {
    for (const id of ROUTINE_TOOL_IDS) hidden.add(id);
  }
  if (!await options.localAccessDiscovery?.isVisible({ principalId })) {
    for (const id of LOCAL_ACCESS_TOOL_IDS) hidden.add(id);
  }
  return hidden;
}

function createSurfaceConnectionSource(required: { readonly routeDeps: AdminCommandSurfaceDeps; readonly desktop: DesktopMcpRuntime }): StoredExternalMcpConnectionSource {
  const { routeDeps, desktop } = required;
  return createStoredExternalMcpConnectionSource({
    agentPluginLayout: routeDeps.agentPluginLayout,
    repo: routeDeps.externalMcpServerRepo,
    sealer: routeDeps.siteAssistantSecretSealer,
    ...(routeDeps.externalMcpOAuth ? { oauth: routeDeps.externalMcpOAuth.tokenResolver } : {}),
    workspaceId: routeDeps.workspaceId,
    log: "[assistant-byok]",
    desktopOwned: desktop.owned,
  });
}

function attachSurfaceExtensions(
  required: {
    readonly registry: ToolRegistry;
    readonly deps: AssistantToolRegistryDeps;
    readonly routeDeps: AdminCommandSurfaceDeps;
    readonly surfaceExchanges: SurfaceExchangeStore;
    readonly connectionSource: StoredExternalMcpConnectionSource;
  },
  options: Pick<AdminCommandSurfaceOptions, "installExtensions" | "registerInstalledExtensions" | "federationConnect" | "federationApprovals">,
): AssistantToolExtensions | undefined {
  if (options.installExtensions === false) return undefined;
  const { registry, deps, routeDeps, surfaceExchanges, connectionSource } = required;
  return attachAssistantToolExtensions(
    { registry: registry,
    deps: {
      ...deps,
      // Executable Agent Plugin tools that ask before acting use this surface's cards.
      surfaces: { surfaceExchanges },
      registerInstalled: options.registerInstalledExtensions ?? (async () => {}),
      federation: {
        presetRegistry: routeDeps.federatedMcpPresetRegistry,
        deps: buildExternalMcpFederationDeps({
          agentPluginLayout: routeDeps.agentPluginLayout,
          authorize: routeDeps.authorize,
          workspaceId: routeDeps.workspaceId,
          repo: routeDeps.externalMcpServerRepo,
          ...(routeDeps.externalMcpOAuth ? { oauth: routeDeps.externalMcpOAuth } : {}),
          // G3: federated calls that are not read-only ask on a card through THIS surface's
          // store — the one the API proxy delivers a Local-CLI run's clicks to.
          surfaceExchanges,
          ...(options.federationApprovals ? { approvals: options.federationApprovals } : {}),
        }),
        resolveConnections: () => connectionSource.resolve(),
        ...(options.federationConnect ? { connect: options.federationConnect } : {}),
      },
    },
    log: "[assistant-byok]" },
  );
}

// The shared executor factory applies read-only, audit and recovery rules for both processes.
// Forward the optional audit sink unchanged: omission leaves both halves unlogged.
//
function composeSurfaceExecutor(
  required: { readonly registry: ToolRegistry; readonly surfaceExchanges: SurfaceExchangeStore; readonly federation: FederationRuntime | undefined;
    readonly reporter: AssistantToolExecutorDeps["reporter"];
    readonly observability?: AssistantToolExecutorDeps["observability"]; readonly observabilityEnabled?: AssistantToolExecutorDeps["observabilityEnabled"] },
  options: Pick<AdminCommandSurfaceOptions, "prepareGuidance" | "toolAttemptAudit">,
): ToolExecutor {
  const { registry, surfaceExchanges, federation, reporter, observability, observabilityEnabled } = required;
  return withFederatedRefusalDiagnosis({ inner: createAssistantToolExecutor({
      registry,
      surfaceExchanges,
      reporter,
      observability,
      observabilityEnabled,
      ...(options.prepareGuidance ? { prepareGuidance: options.prepareGuidance } : {}),
      ...(options.toolAttemptAudit ? { toolAttemptAudit: options.toolAttemptAudit } : {}),
    }, {}), getSnapshot: () => federation?.reports() ?? [], getBootStatus: () =>
      federation
        ? { settled: federation.started, connectFailures: federation.connectFailures(), configuredConnectionIds: federation.configuredConnectionIds() }
        : { settled: true, connectFailures: [] } }, {});
}

/** Why a helper: the receipt port joins the one surfaces object every first-party tool (and human-confirm) reads; absent, cards behave as before. */
export function surfacesWithReceipts({ surfaceExchanges }: { surfaceExchanges: SurfaceExchangeStore }, { approvalReceiptsFor }: Pick<AdminCommandSurfaceOptions, "approvalReceiptsFor"> = {}) {
  return approvalReceiptsFor ? { surfaceExchanges, approvalReceiptsFor } : { surfaceExchanges };
}

/** Register the assistant's own tools, then any the host adds after seeing them. O(t) in tools. */
function registerSurfaceTools(
  { registry, deps, surfaceExchanges, reporter }: {
    registry: ReturnType<typeof createToolRegistry>; deps: AssistantToolRegistryDeps;
    surfaceExchanges: SurfaceExchangeStore; reporter: AdminCommandSurfaceRequired["reporter"];
  },
  options: Pick<AdminCommandSurfaceOptions, "contributions" | "hostRegistrations" | "approvalReceiptsFor"> = {},
): void {
  const registrations = buildAssistantToolRegistrations(deps, { surfaces: surfacesWithReceipts({ surfaceExchanges }, options), options: { reporter, contributions: options.contributions, permanentDeletePolicy: ALL_CHAT_DELETE_TOOLS } });
  for (const registration of registrations) registry.register(withSurfaceToolRefusals(registration));
  for (const registration of options.hostRegistrations?.({ registrations }) ?? []) {
    const toolId = registration.descriptor.id;
    if (registry.has({ toolId })) {
      reportDuplicateCommand({ reporter, toolId, owner: "registered command", source: "supplemental registration" });
      continue;
    }
    registry.register(withHostInputExample({ registration: withSurfaceToolRefusals(registration) }));
  }
}
function createSurfaceFederationLifecycle({ federation, connectionSource }: { federation: FederationRuntime | undefined; connectionSource: StoredExternalMcpConnectionSource }) {

  let federationReady: Promise<void> | undefined;

  /** One admission completion shared by bounded BYOK waits and server demand adapters.
   * A timed-out caller leaves startup running; its eventual tools still become discoverable.
   * @complexity One startup, then O(1) promise reuse; catalog reads own revision refresh. */
  function startFederation(): Promise<void> {
    if (!federation) return Promise.resolve();
    federationReady ??= federation.start();
    return federationReady;
  }

  /** Read the live source and connection failures after admission, never a copied boot snapshot.
   * Connection-source failures have no admission report; omitting them would hide saved rows that
   * never reached a handshake. Both failure owners replace their own accounting on reload.
   * @returns This surface's current reports and combined configuration/connection failures.
   * @complexity O(f) time/space for f failure entries, beyond the single-flight startup. */
  async function readFederationAdmissions(_required: Record<string, never>, _optional: Record<string, never> = {}) {
    await startFederation();
    return { connections: federation?.reports() ?? [], configFailures: [...connectionSource.failures(), ...(federation?.connectFailures() ?? [])] };
  }

  /**
   * Starts (or awaits) `federation.start()`, racing it against `timeoutMs` — see
   * `AdminCommandSurface.awaitFederation`'s own doc for the full contract. Admission advances the
   * core registry revision; the catalog reseeds on its next search or description.
   */
  async function awaitFederation({ timeoutMs }: { timeoutMs: number }, _optional = {}): Promise<{ readonly settled: boolean }> {
    if (!federation) return { settled: true };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([
      startFederation().then((): "started" => "started"),
      new Promise<"timed-out">((resolve) => {
        timer = setTimeout(() => resolve("timed-out"), timeoutMs);
      }),
    ]);
    if (timer) clearTimeout(timer);
    return { settled: outcome === "started" };
  }
  return { readFederationAdmissions, awaitFederation };
}

function isDelegatedGateway(name: string): boolean {
  return name === META_TOOLS.execute || name === META_TOOLS.executeReadonly;
}

function admitsAdminCommand({ toolId, command, context, visibleRegistry }: {
  toolId: string; command: ToolDescriptor; context: CallContext; visibleRegistry: ToolRegistry;
}): boolean {
  return visibleRegistry.has({ toolId }) && !context.hidden.has(toolId)
    && (!principalIsReadOnlyConstrained({ principal: context.principal }) || isReadOnlyTool({ descriptor: command }));
}

function gatewayRefusalPhase({ code, toolId, name, context, registry, visibleRegistry }: {
  code: unknown; toolId: string; name: string; context: CallContext; registry: ToolRegistry; visibleRegistry: ToolRegistry;
}) {
  const phase = TOOL_ATTEMPT_PHASES.find(candidate => candidate === code);
  if (phase) return phase;
  // Jini 0.7.11 gives unknown and denied commands the same uncoded model-facing refusal.
  const command = registry.list({}).find(descriptor => descriptor.id === toolId);
  if (!command) return "unknown-tool";
  if (!admitsAdminCommand({ toolId, command, context, visibleRegistry })
    || (name === META_TOOLS.executeReadonly && !isReadOnlyTool({ descriptor: command }))) return "denied";
  return "failed";
}

type ObserveCall = Parameters<NonNullable<CommandSurfaceHost<CallContext>["observe"]>>[0];
type ToolAttemptAudit = NonNullable<AdminCommandSurfaceOptions["toolAttemptAudit"]>;

/** The trimmed `toolId` a delegated gateway call named, or "" when it named none. */
function delegatedToolId({ input }: { input: unknown }): string {
  const args = { value: input };
  return isNonArrayRecord(args) && typeof args.value.toolId === "string" ? args.value.toolId.trim() : "";
}

function firstText({ result }: Pick<ObserveCall, "result">): string | undefined {
  const first = result.content[0];
  return first?.type === "text" ? first.text : undefined;
}

function discoveryObserver({ audit, registry, visibleRegistry }: {
  audit: AdminCommandSurfaceOptions["toolAttemptAudit"]; registry: ToolRegistry; visibleRegistry: ToolRegistry;
}): CommandSurfaceHost<CallContext>["observe"] {
  if (!audit) return undefined;
  const clock = createSystemClock();
  const ids = createRandomUuidGenerator();
  /** A gateway refusal is audited here; the executor has already audited any call that made it past the gateway. */
  const auditGatewayRefusal = async ({ call: { name, input, context }, result, ok }: ObserveCall, identity: ReturnType<typeof attemptIdentity>) => {
    if (ok || context.dispatched) return;
    const toolId = delegatedToolId({ input });
    if (!toolId) return;
    const phase = gatewayRefusalPhase({ code: result.structuredContent?.code, toolId, name, context, registry, visibleRegistry });
    await audit.sink.append({ ...identity, toolId, phase, attemptId: ids.newId(), executionId: null, at: new Date(clock.nowMs()).toISOString() });
  };
  return async (observed) => {
    const { call: { name, input, context }, result, ok } = observed;
    const identity = attemptIdentity({ audit, context });
    if (isDelegatedGateway(name)) return auditGatewayRefusal(observed, identity);
    if (name !== META_TOOLS.search && name !== META_TOOLS.describe) return;
    const detail = catalogAuditDetail({ name, input, text: firstText({ result }), ok });
    if (detail === undefined) return;
    appendToolCatalogAttempt({ sink: audit.sink, event: {
      ...identity,
      toolId: name === META_TOOLS.search ? SEARCH_TOOLS_TOOL_ID : DESCRIBE_TOOL_TOOL_ID, detail,
    } });
  };
}

function attemptIdentity({ audit, context }: { audit: ToolAttemptAudit; context: CallContext }) {
  return { workspaceId: audit.workspaceId, principalId: context.principal.id, runId: context.run.id };
}

function catalogAuditDetail({ name, input, text, ok }: { name: string; input: unknown; text?: string; ok: boolean }) {
  const candidate = { value: input };
  if (!isNonArrayRecord(candidate)) return undefined;
  const params = candidate.value;
  if (name === META_TOOLS.describe && "id" in params && typeof params.id === "string") {
    const { id } = params;
    return describeToolAuditDetail({ id, entry: ok ? { id } : null }, {});
  }
  if (name !== META_TOOLS.search || !("query" in params) || typeof params.query !== "string") return undefined;
  return searchToolsAuditDetail({
    query: params.query,
    limit: searchLimit({ input: params }),
    hits: ok ? readSearchAuditHits({ text }) : [],
  }, {});
}

function searchLimit({ input }: { input: object }): number {
  return "limit" in input && typeof input.limit === "number" ? input.limit : 10;
}

function readSearchAuditHits({ text }: { text?: string }): { id: string }[] {
  if (!text) return [];
  try {
    const hits: unknown = JSON.parse(text);
    if (!Array.isArray(hits)) return [];
    return hits.flatMap((hit: unknown) => {
      const row = { value: hit };
      return isNonArrayRecord(row) && typeof row.value.id === "string" ? [{ id: row.value.id }] : [];
    });
  } catch {
    return [];
  }
}

function normalizeProviderCall({ name, input }: { name: string; input: unknown }) {
  const args = { value: input };
  if (!isDelegatedGateway(name) || !isNonArrayRecord(args)) return { ok: true as const, call: { name, input } };
  // Older providers sometimes encode the nested input as text. Jini still validates the envelope and command.
  // This normalization moves into Jini 0.7.12, then this helper is deleted.
  const normalized = resolveDelegatedInput({ raw: args.value.input });
  if (!normalized.ok) return normalized;
  const envelope = { ...args.value };
  if (typeof envelope.toolId === "string") envelope.toolId = envelope.toolId.trim();
  envelope.input = normalized.input ?? {};
  return { ok: true as const, call: { name, input: envelope } };
}

/** A permanent delete the site switch has turned off is left out of the command list, so Jini alone
 * would answer a generic "Command not found". Give the same refusal as the handler gate instead: it
 * names the switch and the admin screen where a human can delete, and nothing runs or asks. */
function disabledDeleteRefusal({ call, registry, policy }: {
  call: { name: string; input: unknown }; registry: ToolRegistry; policy: AssistantPermanentDeletesPolicy;
}): { content: string; isError: true } | undefined {
  const args = { value: call.input };
  if (!isDelegatedGateway(call.name) || !isNonArrayRecord(args)) return undefined;
  const { toolId } = args.value;
  if (typeof toolId !== "string" || !PERMANENT_DELETE_TOOL_IDS.some(id => id === toolId)) return undefined;
  if (!registry.has({ toolId }) || isChatToolAllowed({ toolId, policy })) return undefined;
  return { content: chatDeleteRefusal({ toolId }).message, isError: true };
}

function dispatchAdminCommand(executor: ToolExecutor): CommandSurfaceHost<CallContext>["dispatch"] {
  return async ({ toolId, input, signal, requireReadOnly }, context) => {
    const { principal, run, emitSurface } = context;
    // Attenuate nested calls too, including any recovery dispatch made by a read.
    const caller = requireReadOnly ? constrainPrincipalToReadOnlyTools({ principal }) : principal;
    context.dispatched = true;
    const result = await executor.execute({ principal: caller, run, toolId, input }, { signal, emitSurface });
    if (result.status === "completed") return result.output ?? null;
    const mapped = mapToolExecutionResult({ result, toolId });
    const friendlyReason = typeof mapped === "object" && typeof mapped.content === "string" ? mapped.content : undefined;
    const reason = result.inputRecovery ? friendlyReason : result.error ?? friendlyReason;
    throw new CommandRefusal({ code: result.status, message: reason ? `${result.status}: ${reason}` : result.status });
  };
}

function createSurfaceDiscovery({ registry, skillRevision }: { registry: ToolRegistry; skillRevision: () => number }) {
  let indexedSkills = skillRevision();
  let index = buildToolCatalogQuery(registry);
  const current = () => {
    const revision = skillRevision();
    if (indexedSkills !== revision) {
      const next = buildToolCatalogQuery(registry);
      index.dispose();
      index = next;
      indexedSkills = revision;
    }
    return index;
  };
  const catalog: ReturnType<typeof buildToolCatalogQuery> = {
    search: (query, options) => current().search(query, options),
    describe: (query, options) => current().describe(query, options),
    dispose: () => index.dispose(),
  };
  return { catalog, revision: () => `${toolRegistryRevision({ registry })}:${skillRevision()}` };
}

/** The gateways validate before dispatch. Direct callers need the same registered command contract. */
function checkedExecutor(inner: ToolExecutor): ToolExecutor {
  return { ...inner, async execute(call, options) {
    const result = await inner.execute(call, { ...options, validateCommandInput: true });
    if (result.status !== "failed" || !result.error || result.error.includes(call.toolId)) return result;
    if (result.errorKind !== "internal" && !result.inputRecovery) return result;
    // Keep the incident prefix intact so existing clients can still extract the report ID.
    const prefix = "Error " + result.errorId + ": ";
    const error = result.error.startsWith(prefix)
      ? prefix + call.toolId + ": " + result.error.slice(prefix.length)
      : call.toolId + ": " + result.error;
    return { ...result, error };
  } };
}

function requestedName(call: { name: string; input: unknown }) {
  const args = { value: call.input };
  if (!isNonArrayRecord(args)) return undefined;
  if (isDelegatedGateway(call.name)) return args.value.toolId;
  if (call.name === META_TOOLS.describe) return args.value.id;
  return call.name;
}

/** Rank only the caller's discoverable names. A hidden command must keep the generic refusal.
 * The daemon supplies spelling suggestions without ever dispatching an alternative. */
async function suggestCommand({ call, result, context, registry, visibleRegistry }: {
  call: { name: string; input: unknown }; result: Awaited<ReturnType<JiniSurface["executeTool"]>>;
  context: CallContext; registry: ToolRegistry; visibleRegistry: ToolRegistry;
}) {
  if (!result.isError || typeof result.content !== "string") return result;
  if (!/^(Command not found\.|There is no tool named )/.test(result.content)) return result;
  const toolId = requestedName(call);
  if (typeof toolId !== "string" || registry.has({ toolId })) return result;
  const tools = await visibleRegistry.listForModel?.({ principal: context.principal }) ?? [];
  const visible = tools.filter(command => admitsAdminCommand({ toolId: command.id, command, context, visibleRegistry }));
  const hint = checkReadOnlyTool({ toolId, registry: { list: () => visible }, messages: {
    ...defaultDaemonMessages.readOnly,
    unknownToolMessage: ({ candidates }) => candidates.length ? "Unknown tool. Did you mean " + candidates.join(", ") + "?" : "",
  } });
  return hint ? { ...result, content: hint } : result;
}

function bindCommandSurface({ registry, visibleRegistry, deleteScope, executor, syncInstalled, skillRevision }: {
  registry: ToolRegistry; visibleRegistry: ToolRegistry; deleteScope: ReturnType<typeof createChatDeleteScope>;
  executor: ToolExecutor; syncInstalled: () => Promise<void>; skillRevision: () => number;
}, options: DiscoveryOptions & Pick<AdminCommandSurfaceOptions, "toolAttemptAudit">): Pick<AdminCommandSurface, "providerTools" | "executeTool"> {
  const discovery = createSurfaceDiscovery({ registry, skillRevision });
  const dispatch = dispatchAdminCommand(executor);
  const observe = discoveryObserver({ audit: options.toolAttemptAudit, registry, visibleRegistry });
  const surfaces = new Map<string, JiniSurface>();
  function surfaceFor({ hidden, readOnly }: { hidden: ReadonlySet<string>; readOnly: boolean }): JiniSurface {
    const policy = deleteScope.policy();
    const key = JSON.stringify([readOnly, [...hidden].sort(), policy.enabled, [...policy.allowedToolIds].sort()]);
    const cached = surfaces.get(key);
    if (cached) return cached;
    // Jini retains the last valid index if a new revision cannot be prepared.
    // Only callers with the same visibility rules may share that fallback.
    const surface = createCommandSurface<CallContext>({
      commands: {
        revision: discovery.revision,
        list: () => registry.list({}).filter(descriptor =>
          !hidden.has(descriptor.id) && isChatToolAllowed({ toolId: descriptor.id, policy })
          && (!readOnly || isReadOnlyTool({ descriptor })),
        ).map(descriptor => ({
          ...descriptor,
          description: stripSearchKeywords({ indexed: descriptor.description ?? descriptor.id }),
        })),
      },
      catalog: discovery.catalog,
      dispatch,
      observe,
    });
    if (surfaces.size >= 8) {
      const oldest = surfaces.keys().next();
      if (!oldest.done) surfaces.delete(oldest.value);
    }
    surfaces.set(key, surface);
    return surface;
  }
  return {
    providerTools: surfaceFor({ hidden: SESSION_CHAT_TOOL_IDS, readOnly: false }).providerTools,
    async executeTool({ principal, run, call }, { signal, emitSurface } = {}) {
      const normalized = normalizeProviderCall(call);
      if (!normalized.ok) return { content: normalized.message, isError: true };
      await syncInstalled();
      const hidden = await hiddenOwnerTools({ options, principalId: principal.id });
      if (!hasAdminSessionChat({ principal })) for (const id of SESSION_CHAT_TOOL_IDS) hidden.add(id);
      const context = { principal, run, hidden, emitSurface };
      return sessionAccessByCall.run(hasAdminSessionChat({ principal }), () => deleteScope.fresh({ principalId: principal.id, run: async () => {
        const refused = disabledDeleteRefusal({ call: normalized.call, registry, policy: deleteScope.policy() });
        if (refused) return refused;
        const surface = surfaceFor({ hidden, readOnly: principalIsReadOnlyConstrained({ principal }) });
        const result = await surface.executeTool({ ...normalized.call, signal }, { context });
        return suggestCommand({ call: normalized.call, result, context, registry, visibleRegistry });
      } }));
    },
  };
}

function createSurfaceDaemonCalls({ executor, visibleRegistry, deleteScope, syncInstalled, options }: { executor: ToolExecutor; visibleRegistry: ReturnType<typeof createDiscoveryRegistry>; deleteScope: ReturnType<typeof createChatDeleteScope>; syncInstalled: () => Promise<void>; options: DiscoveryOptions }): AdminCommandSurface['daemonCalls'] {
  return {
      executor: {
        ...executor,
        execute: async (call, optional) => {
          await syncInstalled();
          return deleteScope.fresh({ principalId: call.principal.id, run: async () => {
            const access = options.filesystemAccessForRun
              ? await options.filesystemAccessForRun({ principalId: call.principal.id, runId: call.run?.id ?? "" })
              : "restricted";
            return filesystemAccessByCall.run(access, () =>
              sessionAccessByCall.run(hasAdminSessionChat({ principal: call.principal }), () => executor.execute(call, optional)));
          } });
        },
      },
      listToolsFor: async ({ principalId, adminSessionChat }) => {
        await syncInstalled();
        const hidden = await hiddenOwnerTools({ options, principalId });
        return deleteScope.fresh({ principalId, run: async () => {
          const visible = await visibleRegistry.listForModel({ principal: { id: principalId } });
          return visible.filter(tool => !hidden.has(tool.id) && (adminSessionChat || !SESSION_CHAT_TOOL_IDS.has(tool.id)));
        } });
      },
    };
}

function createSurfaceRegistryDeps({ routeDeps, magicLinkPerEmailLimiter, visibleRegistry }: { routeDeps: AdminCommandSurfaceDeps; magicLinkPerEmailLimiter: ReturnType<typeof createRateLimiter>; visibleRegistry: ToolRegistry }): AssistantToolRegistryDeps {
  return {
    ...routeDeps,
    filesystemAccess: () => filesystemAccessByCall.getStore() ?? "restricted",
    magicLinkPerEmailLimiter,
    listCatalogTools: () => withDaemonLocalTools({ entries: listToolCatalogEntries(visibleRegistry).filter(entry => !LOCAL_ACCESS_TOOL_IDS.has(entry.id)) })
      .filter(entry => sessionAccessByCall.getStore() === true || !SESSION_CHAT_TOOL_IDS.has(entry.id)),
  };
}

/** Compose the website's site-bound commands and executor once per server. */
export function createAdminCommandSurface(routeDeps: AdminCommandSurfaceRequired, options: AdminCommandSurfaceOptions = {}): AdminCommandSurface {
  const magicLinkPerEmailLimiter = createRateLimiter({ profile: MAGIC_LINK_PER_EMAIL, clock: routeDeps.clock });
  // The input omits exactly the limiter and catalog reader built here. Domain slices already
  // declare the clock; the assembled object is checked against AssistantToolRegistryDeps.
  const registry = createToolRegistry({});
  const deleteScope = createChatDeleteScope({ readPolicy: ({ principalId }) => readChatPermanentDeletesPolicy({ ...routeDeps, principalId, settingsReady: routeDeps.settingsUiTabsReady }) });
  const visibleRegistry = createDiscoveryRegistry({ registry, deleteScope });
  const deps: AssistantToolRegistryDeps = createSurfaceRegistryDeps({ routeDeps, magicLinkPerEmailLimiter, visibleRegistry });
  const surfaceExchanges = options.surfaceExchangeStore ?? createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });

  registerSurfaceTools({ registry, deps, surfaceExchanges, reporter: routeDeps.reporter }, options);

  const desktop = options.desktopMcpRuntime ?? desktopMcpRuntime;
  const presetRegistry = routeDeps.federatedMcpPresetRegistry ?? createFederatedMcpPresetRegistry({});
  registerDesktopMcpPreset({ registry: presetRegistry, runtime: desktop }, {});
  const connectionSource = createSurfaceConnectionSource({ routeDeps, desktop });
  const extensions = attachSurfaceExtensions(
    { registry, deps, routeDeps: { ...routeDeps, federatedMcpPresetRegistry: presetRegistry }, surfaceExchanges, connectionSource },
    { ...options, federationConnect: options.federationConnect ?? createDefaultConnect({}, { bearerToken: desktop.bearerToken }) },
  );
  const federation: FederationRuntime | undefined = extensions?.federation;
  const executor = checkedExecutor(composeSurfaceExecutor({ registry, surfaceExchanges, federation, reporter: routeDeps.reporter,
    observability: routeDeps.observability, observabilityEnabled: routeDeps.observabilityEnabled }, options));

  const ready = extensions?.installed ?? Promise.resolve();
  let skillRevision = 0;
  const syncInstalled = async () => {
    await ready;
    const skillsRegistry = registry as ToolRegistry & { refreshInstalledSkills?: () => Promise<boolean> };
    // An installed skill can replace a live slot without registering a new ID.
    if (await skillsRegistry.refreshInstalledSkills?.()) skillRevision++;
  };
  return {
    ...bindCommandSurface({ registry, visibleRegistry, deleteScope, executor, syncInstalled, skillRevision: () => skillRevision }, options),
    registry: visibleRegistry,
    executor,
    surfaceExchanges,
    ready,
    federation,
    ...createSurfaceFederationLifecycle({ federation, connectionSource }),
    readExternalMcpToolNames: ({ serverId, admissionRevision }) => readFrozenFederationToolNames({
      registry, connectionId: serverId, origin: { kind: "roster", admissionRevision },
    }),
    daemonCalls: createSurfaceDaemonCalls({ executor, visibleRegistry, deleteScope, syncInstalled, options }),
  };
}

/** Rows for the ids the calling daemon runs itself (frontend control), which this registry lacks. */
function withDaemonLocalTools({ entries }: { entries: ReturnType<typeof listToolCatalogEntries> }): ReturnType<typeof listToolCatalogEntries> {
  const known = new Set(entries.map((entry) => entry.id));
  const local = (readDaemonCallContext()?.localToolIds ?? []).filter((id) => !known.has(id));
  if (local.length === 0) return entries;
  return [...entries, ...listToolCatalogEntries({ list: () => local.map((id) => ({ id, description: "", inputSchema: {} }) as ToolDescriptor) })];
}
