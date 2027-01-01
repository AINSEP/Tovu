import { cliCredentialEnv } from "#src/assistant/cli-provider-keys";
import { daemonCliKeysRequest, type DaemonCliKeysRequest } from "#src/assistant/daemon-core-protocol";
import { respondToApiError } from "#src/server/error-mapping/respond";
import { admittedDiagnosticAttributes, admittedOperation } from "../../../inbound/shared/diagnostic-metadata.js";
import { redactedTovuError } from "@tovu/contracts/diagnostics-redaction";
import { durableAttemptOwnsAnswer } from "@jini-ai/daemon/run-start-decisions";
/** Retained daemon state at its site owner. Auth precedes the bounded parser, as with tool RPC. */
import { json, type RequestHandler } from "express";
import { requireToolExecutionCallerExpress, type InternalRouteTarget } from "./tool-execution-caller-express.js";
import { DaemonCoreError, daemonSpanRequest, daemonCoreRequest, daemonPlaybookRequest, daemonPeerRequest, daemonStoreRequest, type DaemonStoreRequest, type DaemonAttemptHead, type DaemonSettingsNamespace } from "#src/assistant/daemon-core-protocol";
import { appendPeerMessage } from "./assistant-run-acceptance.js";
import { readPlaybook } from "#src/assistant/playbook";
import { resolveAgentPluginRefs } from "#src/features/agent-plugins/lifecycle";
import type { DaemonCoreRequest } from "@jini-ai/core/contracts/site/daemon-core-rpc";
import { TOOL_EXEC_TOKEN_ENV_VAR } from "#src/assistant/daemon-access";
import { getAgentDef } from "@jini-ai/agent-runtime";
import { readAssistantToolConsentSnapshot, allowAssistantRunTools } from "#src/server/inbound/assistant/assistant-tool-access";
import type { RouteDeps } from "#src/server/routes/types";
import { DEFAULT_AGENT_ID } from "#src/server/inbound/assistant/default-agent-id";

// `authorize`/`settingsReady`: `cliConsentAllow` writes through `allowAssistantRunTools`, which
// authorizes the settings write itself (AssistantOwnerGrantDeps); a narrower Pick let it read undefined.
type CoreDeps = Pick<RouteDeps, "workspaceId" | "ownerPrincipalId" | "siteBinding" | "siteStoragePaths" | "chatRunLedger" | "chatHistory" |
  "adminExecutionCredentialRepo" | "siteAssistantSecretSealer" | "siteAssistantSecretKeyring" |
  "agentSessions" | "conversationToolApprovals" | "toolAttemptAuditSink" | "settingsRepo" | "getEffective" | "settingsUiTabsReady" | "siteTitleReady" | "tracker" | "observability" | "localRunSpans" | "observabilityEnabled" | "aiTraceSink" | "clock" | "idGen" | "principalRepo" |
  "authorize" | "settingsReady" | "agentPluginLayout" | "pluginRuntimeReady">;

/** Reuse the server's real attempt/settings/provider owners, with no second ledger or boot.
 * Private daemon credentials alone can call it; run/CLI credentials cannot. Calls never retry.
 * @param required The serving router and already composed site ports.
 * @returns No resources; server shutdown retains provider disposal ownership.
 * @complexity O(1) setup; each RPC performs at most one owner operation, bounded to 16 MiB (matching the existing tool RPC).
 * @example registerAgentDaemonCoreRoutes({ router, deps: routeDeps, env: tokenEnv });
 */
export function registerAgentDaemonCoreRoutes({ router, deps, env }: { router: InternalRouteTarget; deps: CoreDeps; env: NodeJS.ProcessEnv }, _options = {}): void {
  const handler: RequestHandler = (req, res, next) => {
    const work = parseCoreCall({ deps, body: req.body });
    if (!work) {
      respondToApiError({ res, code: "BAD_REQUEST", message: "invalid retained-state request" }, { status: 400 });
      return;
    }
    void work.then(value => {
      res.status(200).set("cache-control", "no-store").json({ value: value ?? null, traceCapture: deps.aiTraceSink?.capture ?? "metadata" });
    }).catch(next);
  };
  router.post("/internal/agent-daemon-core", requireToolExecutionCallerExpress({ env }, { tokenEnvVar: TOOL_EXEC_TOKEN_ENV_VAR }), json({ limit: "16mb" }), handler);
}

function parseCoreCall({ deps, body }: { deps: CoreDeps; body: unknown }, _optional = {}): Promise<unknown> | undefined {
  const keys = daemonCliKeysRequest.safeParse(body);
  if (keys.success) return readCliKeys(deps, keys.data.input);
  const core = daemonCoreRequest.safeParse(body);
  if (core.success) return dispatch({ deps, request: core.data });
  const stores = daemonStoreRequest.safeParse(body);
  if (stores.success) return dispatchStore({ deps, request: stores.data });
  const span = daemonSpanRequest.safeParse(body);
  if (span.success) return Promise.resolve().then(() => {
    if (deps.observabilityEnabled?.() ?? true) (deps.localRunSpans ?? deps.observability).recordFinished?.(span.data.input);
  });
  const peer = daemonPeerRequest.safeParse(body);
  if (peer.success) return appendPeerMessage({ deps, input: peer.data.input });
  if (daemonPlaybookRequest.safeParse(body).success) return sitePlaybook({ deps });
  return undefined;
}

async function dispatchStore({ deps, request }: { deps: CoreDeps; request: DaemonStoreRequest }, _optional = {}): Promise<unknown> {
  switch (request.operation) {
    case "sessionGet": return deps.agentSessions.getSessionId(request.input);
    case "sessionSet": return deps.agentSessions.setSessionId(request.input);
    case "sessionClear": return deps.agentSessions.clearSessionId(request.input);
    case "auditAppend": return appendAudit({ deps, input: request.input });
    default: return dispatchApproval({ deps, request });
  }
}

async function dispatchApproval({ deps, request }: {
  deps: CoreDeps;
  request: Extract<DaemonStoreRequest, { operation: "approvalHas" | "approvalHasIdentity" | "approvalGrant" }>;
}, _optional = {}): Promise<unknown> {
  const approvals = deps.conversationToolApprovals;
  if (!approvals) throw new DaemonCoreError({ reason: "site approval store is unavailable" });
  switch (request.operation) {
    case "approvalHas": return approvals.has(request.input);
    case "approvalHasIdentity": return approvals.hasIdentity?.(request.input) ?? false;
    case "approvalGrant": return approvals.grant(request.input);
  }
}

async function appendAudit({ deps, input }: { deps: CoreDeps; input: Extract<DaemonStoreRequest, { operation: "auditAppend" }>["input"] }, _optional = {}): Promise<void> {
  const { detail, workspaceId, ...event } = input;
  if (workspaceId !== deps.workspaceId) throw new DaemonCoreError({ reason: "foreign audit workspace" });
  await deps.toolAttemptAuditSink.append({ ...event, workspaceId }, detail === undefined ? {} : { detail });
}

/** Indexed owner operations. Never accept a workspace override or create an accepted attempt.
 * Session and mutation writes reuse the store's atomic generation fences, including after cancel.
 * @complexity O(1) indexed owner calls; bootstrap awaits the existing readiness promises.
 */
async function dispatch({ deps, request }: { deps: CoreDeps; request: DaemonCoreRequest<DaemonSettingsNamespace> }, _options = {}): Promise<unknown> {
  if (request.operation === "bootstrap") return bootstrapSnapshot({ deps });
  if (request.operation === "getEffective") return readSetting({ deps, input: request.input });
  if (request.operation.startsWith("telemetry")) return telemetry({ deps, request });
  const store = deps.chatRunLedger.durable;
  if (!store) throw new DaemonCoreError({ reason: "site attempt authority is unavailable" });
  // All non-bootstrap reads remain site scoped, even when a private caller supplies a run id.
  const input = request.input as { runId: string };
  const run = await store.find({ runId: input.runId }, {});
  if (run && run.workspaceId !== deps.workspaceId) throw new DaemonCoreError({ reason: "foreign attempt workspace" });
  return retainedRunOperation({ deps, request, run, store });
}

/** Site scoping precedes every accepted-attempt operation, including consent. */
async function retainedRunOperation({ deps, request, run, store }: {
  deps: CoreDeps; request: DaemonCoreRequest<DaemonSettingsNamespace>;
  run: Awaited<ReturnType<NonNullable<CoreDeps["chatRunLedger"]["durable"]>["find"]>>;
  store: NonNullable<CoreDeps["chatRunLedger"]["durable"]>;
}): Promise<unknown> {
  if (request.operation === "cliConsentSnapshot" || request.operation === "cliConsentAllow") return cliConsent({ deps, request, run, store });
  if (request.operation === "sessionForAttempt") {
    return sessionForAttempt({ deps, run });
  }
  if (request.operation === "find") return attemptHead({ run, principalId: request.input.principalId });
  return durable({ store, request });
}

/** Resolve the actor from the accepted attempt. Wire callers cannot select a principal or site. */
async function cliConsent({ deps, request, run, store }: {
  deps: CoreDeps;
  request: Extract<DaemonCoreRequest<DaemonSettingsNamespace>, { operation: "cliConsentSnapshot" | "cliConsentAllow" }>;
  run: Awaited<ReturnType<NonNullable<CoreDeps["chatRunLedger"]["durable"]>["find"]>>;
  store: NonNullable<CoreDeps["chatRunLedger"]["durable"]>;
}): Promise<unknown> {
  if (!run || !run.principalId || !isLiveConsentRun({ deps, run })) throw new DaemonCoreError({ reason: "tool consent requires this site's live accepted answer" });
  const principalId = run.principalId;
  const person = await deps.principalRepo.findById({ workspaceId: deps.workspaceId, id: principalId });
  if (person?.kind !== 'user' || person.status !== 'active') throw new DaemonCoreError({ reason: "tool consent requires an active person" });
  if (!getAgentDef({ id: request.input.agentId })) throw new DaemonCoreError({ reason: "tool consent names an unknown agent" });
  const input = { deps, principalId, agentId: request.input.agentId, env: process.env, getDef: getAgentDef };
  if (request.operation === "cliConsentSnapshot") return readAssistantToolConsentSnapshot(input);
  return allowAssistantRunTools({ ...input, keys: request.input.keys, expectedRevisionSeq: request.input.expectedRevisionSeq,
    isLive: async () => {
      const fresh = await store.find({ runId: request.input.runId }, {});
      return !!fresh && isLiveConsentRun({ deps, run: fresh }) && fresh.principalId === principalId;
    },
  });
}

function isLiveConsentRun({ deps, run }: {
  deps: CoreDeps; run: Awaited<ReturnType<NonNullable<CoreDeps["chatRunLedger"]["durable"]>["find"]>>;
}): boolean {
  if (!run || run.workspaceId !== deps.workspaceId || !run.principalId) return false;
  return durableAttemptOwnsAnswer({ attempt: run });
}

/** Dispatch only daemon-retained methods. Acceptance, advance and recovery stay server-only.
 * @complexity One indexed store call; atomic liveness/uncertainty checks belong to that owner.
 */
async function durable({ store, request }: { store: NonNullable<CoreDeps["chatRunLedger"]["durable"]>; request: DaemonCoreRequest<DaemonSettingsNamespace> }): Promise<unknown> {
  switch (request.operation) {
    case "captureSession": return store.captureSession(request.input, {});
    case "clearSession": return store.clearSession(request.input, {});
    case "guardTool": return store.guardTool({ ...request.input, input: request.input.input }, {});
    case "completeTool": return store.completeTool(request.input, {});
    default: throw new DaemonCoreError({ reason: "unsupported daemon operation" });
  }
}

/** Provider admission, consent, redaction and buffering remain in the site's existing facades.
 * Flushing a daemon must never dispose the server's provider leases.
 * @complexity One bounded event per request; no retained process-global queue here.
 */
async function telemetry({ deps, request }: { deps: CoreDeps; request: DaemonCoreRequest<DaemonSettingsNamespace> }): Promise<void> {
  switch (request.operation) {
    case "telemetryCapture": await deps.tracker.capture(request.input, { properties: request.input.properties }); return;
    case "telemetryError": {
      const { name, message, stack, operation, attributes, level } = request.input;
      const error = new Error(message); error.name = name; error.stack = stack;
      const admitted = admittedDiagnosticAttributes({ attributes }, { wire: true });
      deps.tracker.error({ error: redactedTovuError({ error }) }, { context: {
        operation: admittedOperation({ operation }), attributes: { ...admitted, process: "daemon", workspaceId: deps.workspaceId }, level,
      } });
      return;
    }
    case "telemetryTrace": deps.aiTraceSink?.record(request.input); return;
    case "telemetryFlush": await deps.aiTraceSink?.flush?.(); return;
    default: throw new DaemonCoreError({ reason: "unsupported daemon telemetry operation" });
  }
}

/** Resolve a native session only through the site's live accepted attempt, never wire conversation ids.
 * @complexity One indexed lookup; terminal/missing attempts return no locator. */
async function sessionForAttempt({ deps, run }: { deps: CoreDeps; run: Awaited<ReturnType<NonNullable<CoreDeps["chatRunLedger"]["durable"]>["find"]>> }): Promise<string | null> {
  if (!run || !durableAttemptOwnsAnswer({ attempt: run })) return null;
  return deps.agentSessions.getSessionId({ conversationId: run.conversationId, agentId: run.request.agentId ?? DEFAULT_AGENT_ID });
}

/** Project this fresh owner read onto the retained start/gate contract, excluding saved events.
 * @complexity O(1); no transcript copy or retained mirror. A principal mismatch is indistinguishable from absence. */
function attemptHead({ run, principalId }: { run: Awaited<ReturnType<NonNullable<CoreDeps["chatRunLedger"]["durable"]>["find"]>>; principalId?: string }): DaemonAttemptHead | null {
  if (!run || (principalId !== undefined && principalId !== run.principalId)) return null;
  const { runId, workspaceId, messageId, conversationId, cancelReason, request } = run;
  return { runId, workspaceId, messageId, conversationId, cancelReason, request, principalId: run.principalId, message: { runStatus: run.message.runStatus } };
}

/** Await the site's existing readiness; bootstrap never initializes providers, settings or stores.
 * @complexity O(1), fixed readiness promises and one already-seeded owner identity. */
async function bootstrapSnapshot({ deps }: { deps: CoreDeps }): Promise<unknown> {
  await Promise.all([deps.settingsUiTabsReady, deps.siteTitleReady]);
  return { workspaceId: deps.workspaceId, ownerPrincipalId: await deps.ownerPrincipalId,
    siteBinding: deps.siteBinding, siteStoragePaths: deps.siteStoragePaths,
    spanEnabled: !!(deps.localRunSpans ?? deps.observability).recordFinished,
    traceEnabled: deps.aiTraceSink !== undefined, traceCapture: deps.aiTraceSink?.capture ?? "metadata" };
}

/** The how-tovu-works playbook for this site, or its pointer when off, unreadable or over the cap.
 * @complexity One resolver call after plugin and settings readiness. */
async function sitePlaybook({ deps }: { deps: CoreDeps }): Promise<string> {
  await Promise.all([deps.pluginRuntimeReady, deps.siteTitleReady]);
  return readPlaybook({ workspaceLayout: deps.agentPluginLayout.forWorkspace({ workspaceId: deps.workspaceId }), resolve: resolveAgentPluginRefs });
}

/** Read a retained setting in the server's own workspace, preserving fresh ledger semantics.
 * @complexity O(1), fixed readiness and the existing effective-setting resolution. */
async function readSetting({ deps, input }: { deps: CoreDeps; input: Extract<DaemonCoreRequest<DaemonSettingsNamespace>, { operation: "getEffective" }>["input"] }): Promise<unknown> {
  if (input.scopeContext.workspaceId !== deps.workspaceId) throw new DaemonCoreError({ reason: "foreign settings workspace" });
  await Promise.all([deps.settingsUiTabsReady, deps.siteTitleReady]);
  return deps.getEffective({ deps: { repo: deps.settingsRepo }, ...input });
}

/** The private launch request cannot choose a principal, workspace or environment variable. */
async function readCliKeys(deps: CoreDeps, { runId, agentId }: DaemonCliKeysRequest["input"]) {
  const run = await deps.chatRunLedger.durable?.find({ runId }, {});
  if (!run?.principalId || !isLiveConsentRun({ deps, run }) || run.request.agentId !== agentId) return {};
  return cliCredentialEnv(deps, { principalId: run.principalId, agentId });
}
