import { classifyToolCallApproval, isNonArrayRecord, ToolInputError } from "@jini-ai/core";
import { EXTERNAL_MCP_SCREEN } from "#src/contracts/core/external-mcp-screen";
import { ExternalMcpReauthRequiredError } from "../../features/external-mcp/external-mcp-oauth.js";
import { federatedApprovalClassFor, type FederatedApprovalClass } from "../tool-approval-policy.js";
import { additionalConnectedToolApproval } from "../connected-tool-approval.js";
import { approvalClassAsks } from "../assistant-tool-approval-policy.js";
import { isKnownFreeMeteredCall } from "../metered-server-policy.js";
import { FEDERATED_ENTITY_TYPE, FEDERATED_TOOL_PERMISSION, federatedToolRequiresWriteGrant, writeShapedInputNames } from "@jini-ai/mcp/federation";
import type { ToolRegistration, ToolExecutionContext, ToolExecutionOptions } from "@jini-ai/core";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/cms/core";
import { type AuthorizeFn } from "@jini-ai/core/contracts/events";
import {
  buildFederatedMcpRegistrations as buildJiniRegistrations,
  type FederationDeps as JiniFederationDeps,
} from "@jini-ai/mcp/federation";
import { McpAuthFailedError, McpProtocolError } from "@jini-ai/mcp/federation";
import { tovuFederationMessages } from "./presets.js";
import type { FederatedCallConfirmationOutcome, FederatedCallConfirmationRequest, FederatedCallTarget, FederatedGateVerdict,
  FederatedMcpConnectionConfig, McpSessionPort, RemoteToolDescriptor } from "@jini-ai/mcp/federation";
import type { AdmittedFederatedTool, FederatedRegistrationResult } from "@jini-ai/mcp/federation";
// Implementation and security rationale: Jini/packages/mcp/src/federation/{registrations,trust}.ts.

/**
 * @file Turns one connected external MCP server into `ToolRegistration`s — the federated
 * counterpart of a domain's `tool-registrations.ts`, and deliberately NOT one of them.
 *
 * The structural point of this file is what it does not do. It does not call
 * `buildDomainRegistrations`, it does not appear in `assistant/tool-registrations.ts`'s
 * `DOMAIN_SLICES`, and it contributes nothing to `DERIVED_RISK_BY_TOOL_ID`. Those three mechanisms
 * are the native tier's guarantees — a reviewed static catalog, an independently-derived risk
 * classification, a build that fails on any entry that is neither wired nor explicitly excused —
 * and a runtime-discovered third-party tool can satisfy none of them. Routing federated tools
 * through them would not extend those guarantees to federated tools; it would only stop them
 * meaning anything for the native ones. So federation gets its own construction path, with its own
 * gates (`trust.ts`), and the two surfaces stay separable by id, by permission, and by audit source.
 *
 * They do converge in exactly one place, and it is unavoidable: the single `ToolRegistry` the
 * daemon's `ToolExecutor` executes against (`agent-daemon-server.ts`). A tool the executor cannot
 * see cannot be called. Convergence there is mechanical, and everything that makes the tiers
 * distinct — namespacing, the operator allowlist, the one-way hint rule, the untrusted-data
 * envelope, the coarse `admin.integrations.manage` gate — is applied on this side of it, before
 * anything is handed over. The audit trail stays separable for free: `Jini packages/daemon/src/core/tool-audit.ts` wraps
 * the executor, so federated attempts are recorded like any other, distinguishable by their
 * `mcp__` id prefix.
 *
 * Authorization shape, in this file's own terms (the question every domain file answers): the
 * remote has no `authorize()` call of its own and never will, so the handler here performs the
 * check itself via the kit's `requireToolPermission` — the same shape as
 * `features/database/tool-registrations.ts`'s read handlers, which gate inline because their domain
 * functions carry no gate to inherit. It is one evaluator, not two (ADR-021 §2).
 *
 * Delegated implementation rationale (Jini helper names):
 * What `federate` needs from a composition root. A narrow slice of `RouteDeps`, deliberately —
 * federation touches no repo, no clock, no id generator, and asking for the whole bag would imply
 * otherwise.
 * Liveness AND revocation first — see `FederationDeps.assertConnectionUsable` for why this
 * precedes the permission check rather than following it.
 * ONE evaluator, run before anything crosses the network — not after, so a denied principal's
 * arguments are never even sent to a third party. `entityId` is the connection, so a
 * deployment can grant per-connection rather than all-or-nothing.
 * Frozen arguments, single-evaluator permissions and untrusted-result/media handling are
 * owned by Jini/packages/mcp/src/federation/registrations.ts.
 */

/** Jini's mandatory-per-call flag also controls deletion styling; retain the actual host action
 * separately so a publication card never claims the server declared permanent deletion. */
export type FederatedPolicyConfirmationRequest = FederatedCallConfirmationRequest & { readonly approvalClass?: FederatedApprovalClass };

/** What `federate` needs from a composition root. A narrow slice of `RouteDeps`, deliberately —
 * federation touches no repo, no clock, no id generator, and asking for the whole bag would imply
 * otherwise. */
export interface FederationDeps {
  readonly authorize: AuthorizeFn;
  readonly workspaceId: string;
  /**
   * A LIVENESS gate, checked before every federated call. Optional; when absent, behaviour is
   * exactly what it was before this existed.
   *
   * ## Why a gate rather than unregistering the tools
   *
   * Nothing in this subtree unregisters anything, and that is structural rather than an omission:
   * `buildToolCatalogQuery` snapshots `registry.list({})` into a ONE-SHOT FTS index at boot, so a tool
   * removed from the registry afterwards would still be discoverable by `search_tools` and
   * `describe_tool` while no longer being executable — strictly worse than leaving it registered.
   * `trust.ts` R5's "frozen at connect" guarantee rests on the same snapshot.
   *
   * So a connection that dies mid-run cannot be taken out of the catalog. What it CAN do is refuse
   * at the call, with an error the model can act on. Without that, the failure surfaces as
   * `mcp-federation: session is closed (<reason>)` — which reads like a transient fault, so the
   * model searches, selects the same tool, fails, and searches again, burning the rest of the run on
   * a server that cannot work until a human re-authorizes it.
   *
   * The gate is checked BEFORE the permission check for one reason: "this server is disconnected"
   * is true regardless of who is asking, and reporting a permission failure to a principal who does
   * have the permission would send them looking in the wrong place.
   *
   * This is ALSO where operator REVOCATION is enforced, not just liveness: a connection deleted,
   * disabled, narrowed (allowlist or write list), or otherwise changed since admission has no way to
   * be un-registered (see this doc's own paragraph above), so every one of those must be caught here
   * instead, on every call, by re-reading the connection's current row.
   * `apps/website/src/features/external-mcp/external-mcp-oauth.ts`'s `createExternalMcpConnectionGate` is the composition root
   * that does both jobs — the original liveness check plus this revocation re-check
   * (`Jini packages/mcp/src/federation/approvals/revocation.ts`'s `rosterRefusalFor`) — and it is NOT a `ToolPolicy` deny:
   * see that gate's own doc for why a handler-side refusal, not a policy one, is what lets the model
   * see WHY rather than a fixed "denied by policy" string.
   *
   * @param call - The tool's identity as admitted (remote name, declared annotations) plus the
   *   connection's origin, so the gate can tell a preset (no row to compare against) from a roster
   *   connection (re-checked against its current row every call).
   * @throws Whatever the composition root's terminal error is — for OAuth connections,
   * `apps/website/src/features/external-mcp/external-mcp-oauth.ts`'s `ExternalMcpReauthRequiredError`, whose message tells the
   * model in words not to retry. For a revoked roster connection,
   * `apps/website/src/features/external-mcp/external-mcp-revocation.ts`'s `ExternalMcpConnectionRevokedError`.
   */
  readonly assertConnectionUsable?: (connectionId: string, call: FederatedCallTarget) => void | FederatedGateVerdict | Promise<void | FederatedGateVerdict>;
  /**
   * Called when a live call throws {@link McpAuthFailedError} — the remote itself rejected our
   * authorization (HTTP 401), discovered mid-session rather than at boot. Optional; when absent,
   * the `McpAuthFailedError` propagates unchanged, which is a `McpProtocolError` and reads to a
   * model like any other transient transport fault (see `assertConnectionUsable` above for why that
   * shape invites a retry loop).
   *
   * A composition root that KNOWS what "authorization" means for this connection (an OAuth-backed
   * row, today — `apps/website/src/features/external-mcp/external-mcp-oauth.ts`) wires this to record the durable state — so
   * `assertConnectionUsable`'s cheap row read catches the NEXT call instead of this module reaching
   * the network again — and to throw the same terminal, non-retryable error that path already uses.
   * Always throws; this module does not decide what replaces the original error.
   */
  readonly onAuthFailed?: (required: { connectionId: string; error: McpAuthFailedError }, optional?: Record<string, never>) => Promise<never>;
  /**
   * G3 (`trust.ts` R3): asks a human to Confirm or Cancel ONE protected action (permanent
   * deletion, delivery to real people, or assistant privacy/instructions/access changes), before
   * anything reaches the remote. Read-only hints alone do not determine confirmation. Wired by the composition root to the held-open
   * MCP-UI card (`assistant/external-mcp-call-confirmation.ts`).
   *
   * Optional only so a root with no human in the loop still type-checks: when it is absent, every
   * tool whose confirmation is not `"none"` is refused at the call and nothing is sent — fail closed,
   * never "run it anyway".
   */
  readonly confirmCall?: (ctx: ToolExecutionContext & ToolExecutionOptions, request: FederatedPolicyConfirmationRequest) => Promise<FederatedCallConfirmationOutcome>;
}

/** Binds Tovu's one CMS permission evaluator and translates workspace metadata to Jini scope.
 * Existing liveness, confirmation and 401 hooks remain host-owned; none becomes a permissive default.
 * @complexity O(1), no I/O at construction.
 */
export function toJiniFederationDeps({ deps }: { deps: FederationDeps }): JiniFederationDeps {
  return {
    messages: tovuFederationMessages, errorCode: "EXTERNAL_MCP", scope: deps.workspaceId,
    permissionGate: ({ context, permission, entityType, entityId }) => requireFederatedPermission({
      deps, principalId: context.principal.id, permission, entityType, entityId,
    }),
    ...(deps.assertConnectionUsable ? { assertConnectionUsable: ({ connectionId, call }: { connectionId: string; call: FederatedCallTarget }) => deps.assertConnectionUsable!(connectionId, call) } : {}),
    // Preserve the host receiver; Jini propagates the original auth error when this hook is absent.
    ...(deps.onAuthFailed ? { onAuthFailed: deps.onAuthFailed.bind(deps) } : {}),
    ...(deps.confirmCall ? { confirmCall: ({ context, request }: Parameters<NonNullable<JiniFederationDeps["confirmCall"]>>[0]) => deps.confirmCall!(context, request) } : {}),
  };
}

/** The single CMS permission question every federated call asks — Jini's gate and the host policy
 * pre-check both go through here, so they can never drift apart.
 * @throws ForbiddenError (via `requireToolPermission`) naming the principal, permission and reason.
 * @complexity O(1) plus the evaluator's own I/O.
 */
function requireFederatedPermission(required: {
  deps: Pick<FederationDeps, "authorize" | "workspaceId">; principalId: string; permission: string; entityType: string; entityId: string;
}): Promise<void> {
  const { deps, principalId, permission, entityType, entityId } = required;
  return requireToolPermission({
    authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId, permission,
  }, { entityType, entityId });
}

interface FederatedRegistrationParams {
  tools: readonly RemoteToolDescriptor[]; session: McpSessionPort; config: FederatedMcpConnectionConfig;
  deps: FederationDeps; nativeToolIds: ReadonlySet<string>;
}

/** Tovu's CMS publication/trash approval policy, evaluated against the descriptors as enumerated. */
interface HostApprovalPolicy {
  readonly classify: (required: { name: string; input: unknown }) => FederatedApprovalClass;
  readonly needsApproval: (required: { name: string; input: unknown }) => boolean;
}

/** The host deps with the policy-aware confirmation port always present. */
type PolicyFederationDeps = FederationDeps & { readonly confirmCall: NonNullable<FederationDeps["confirmCall"]> };

/** @complexity O(t) to index the t enumerated tools; each classification is O(1) in the tool count. */
function createHostApprovalPolicy({ tools, config }: Pick<FederatedRegistrationParams, "tools" | "config">): HostApprovalPolicy {
  const toolByName = new Map(tools.map(tool => [tool.name, structuredClone(tool)]));
  const classify: HostApprovalPolicy["classify"] = ({ name, input }) => federatedApprovalClassFor({ ...toolByName.get(name), input }, { connection: config });
  return { classify, needsApproval: ({ name, input }) => approvalClassAsks({ class: classify({ name, input }) }) };
}

/** For calls that need a person's decision, this function
 * wraps the host's confirmation port with the policy's card decoration; it never answers for the
 * person. Reads `hostDeps.confirmCall` per call.
 * @throws ToolInputError `EXTERNAL_MCP_NO_CONFIRMATION_CHANNEL` when a protected action has no confirmer.
 */
function policyConfirmCall({ policy, hostDeps }: {
  policy: HostApprovalPolicy; hostDeps: FederationDeps;
}): PolicyFederationDeps["confirmCall"] {
  return async (ctx, request) => {
    const call = { name: request.remoteName, input: request.arguments };
    const needsHostApproval = policy.needsApproval(call);
    // Jini still owns admission, liveness and authorization before this callback, and only calls it
    // when Jini itself requires a card. Host policy may ADD confirmation, never remove one Jini
    // requires: a host-classified ordinary edit (e.g. "restore") still gets this card.
    if (!hostDeps.confirmCall) throw new ToolInputError({ message: `EXTERNAL_MCP_NO_CONFIRMATION_CHANNEL: ${request.toolId}: this protected action requires confirmation, and nothing here can ask a person. Nothing was sent.` });
    // A mandatory destructive/publish approval must never be skipped by a remembered grant.
    return hostDeps.confirmCall(ctx, needsHostApproval
      ? { ...request, destructive: true, approvalClass: policy.classify(call) } : request);
  };
}

/** Validates federated arguments and returns a private deep copy; absent input means `{}`. */
function federatedArguments({ input }: { input: unknown }): Record<string, unknown> {
  const candidate = { value: input ?? {} };
  if (!isNonArrayRecord(candidate)) throw new ToolInputError({ message: 'Federated tool arguments must be an object.' });
  return structuredClone(candidate.value);
}

interface HostPolicyCall {
  ctx: ToolExecutionContext; options: ToolExecutionOptions; args: Record<string, unknown>; admitted: AdmittedFederatedTool;
  config: FederatedMcpConnectionConfig; deps: PolicyFederationDeps; hostDeps: FederationDeps; policy: HostApprovalPolicy;
}

/** Asks the host about a call Tovu's policy gates but Jini's shared classification lets through.
 * @returns `{ result }` to return instead of running (declined or abandoned), or `undefined` to run.
 * @throws ToolInputError `EXTERNAL_MCP_NO_CONFIRMATION_CHANNEL`, plus liveness/permission refusals.
 */
async function askHostPolicy(call: HostPolicyCall, _options = {}): Promise<{ readonly result: unknown } | undefined> {
  const { ctx, options, args, admitted, config, deps, hostDeps, policy } = call;
  const toolName = admitted.remoteName;
  if (!policy.needsApproval({ name: toolName, input: args })) return undefined;
  const knownFree = isKnownFreeMeteredCall({ name: toolName, args, connection: config });
  const { confirmation } = classifyToolCallApproval({ toolName, annotations: admitted.declaredAnnotations, args, connectedTool: true, knownFree });
  if (confirmation !== "none") return undefined;
  // Recheck before asking as well as inside the original handler after the answer. A
  // confirmation never substitutes for admission, liveness or the permission evaluator.
  await deps.assertConnectionUsable?.(config.connectionId, { remoteName: admitted.remoteName, declaredAnnotations: admitted.declaredAnnotations, origin: config.origin,
    requiresWriteGrant: federatedToolRequiresWriteGrant({ remoteName: admitted.remoteName, annotations: admitted.declaredAnnotations }, { readList: config.readOnlyRemoteNames }) });
  await requireFederatedPermission({ deps, principalId: ctx.principal.id, permission: FEDERATED_TOOL_PERMISSION, entityType: FEDERATED_ENTITY_TYPE, entityId: config.connectionId });
  if (!hostDeps.confirmCall) throw new ToolInputError({ message: `EXTERNAL_MCP_NO_CONFIRMATION_CHANNEL: ${admitted.toolId}: this action requires human approval. Nothing was sent.` });
  const outcome = await deps.confirmCall({ ...ctx, ...options }, {
    connectionId: config.connectionId, connectionLabel: config.label, toolId: admitted.toolId,
    remoteName: admitted.remoteName, arguments: structuredClone(args), destructive: true, approvalClass: policy.classify({ name: admitted.remoteName, input: args }),
    declaredAnnotations: admitted.declaredAnnotations, origin: config.origin,
    description: admitted.description, inputSchema: admitted.inputSchema,
    writeShapedInputs: [...new Set([...admitted.writeShapedInputs, ...writeShapedInputNames({ args })])].sort(),
  });
  if (!outcome.confirmed) return { result: outcome.result };
  if (ctx.signal.aborted) return { result: { executed: false, cancelled: false, reason: 'abandoned' } };
  return undefined;
}

/** The transport currently includes the JSON-RPC code in its redacted message. */
function remoteInputRefusal({ error }: { error: unknown }): ToolInputError | undefined {
  if (!(error instanceof McpProtocolError)) return undefined;
  const prefix = "mcp-federation: remote returned JSON-RPC error -32602: ";
  if (!error.message.startsWith(prefix)) return undefined;
  const reason = error.message.slice(prefix.length).trim();
  return new ToolInputError({ message: reason ? `The tool server rejected the arguments. ${reason}` : "The tool server rejected the arguments." }, { cause: error });
}

/** Puts the host policy in front of one Jini registration. */
function withHostPolicy(required: Omit<HostPolicyCall, "ctx" | "options" | "args"> & { registration: ToolRegistration }): ToolRegistration {
  const { registration, admitted, policy } = required;
  // Remote declarations only veto read-only admission; they never grant it.
  const vetoReadOnly = policy.needsApproval({ name: admitted.remoteName, input: {} });
  return { ...registration, ...(vetoReadOnly ? { descriptor: { ...registration.descriptor, readOnly: false } } : {}), handler: async (ctx, options = {}) => {
    // The package still owns admission, frozen transport arguments, liveness and authorization.
    // This host adapter adds the owner's CMS publication/trash policy until Jini has a policy port.
    const args = federatedArguments({ input: ctx.input });
    try {
      const stop = await askHostPolicy({ ...required, ctx, options, args });
      if (stop) return stop.result;
      return await registration.handler({ ...ctx, input: args }, options);
    } catch (error) {
      if (!(error instanceof ExternalMcpReauthRequiredError)) throw remoteInputRefusal({ error }) ?? error;
      // A caller can act on this refusal across the tool boundary. Use fixed copy so the
      // connection label and the provider error cannot become part of the model-facing message.
      throw new ToolInputError({
        message: `The connection needs authorization. Ask the operator to reconnect it in ${EXTERNAL_MCP_SCREEN}. Do not retry this tool.`,
      }, { cause: error });
    }
  } };
}

/** Adapts the admitted surface without listing again; Jini preserves its frozen-arguments and trust gates. */
export function buildFederatedMcpRegistrations(params: FederatedRegistrationParams): FederatedRegistrationResult {
  const policy = createHostApprovalPolicy({ tools: params.tools, config: params.config });
  const deps: PolicyFederationDeps = { ...params.deps, confirmCall: policyConfirmCall({ policy, hostDeps: params.deps }) };
  const built = buildJiniRegistrations({ ...params, deps: {
    ...toJiniFederationDeps({ deps }),
    isKnownFreeCall: ({ toolName, input }) => isKnownFreeMeteredCall({ name: toolName, args: input, connection: params.config }),
    hostConfirmation: ({ remoteName, arguments: args, declaredAnnotations }) => {
      if (policy.needsApproval({ name: remoteName, input: args })) return "none";
      const skipRenewal = isKnownFreeMeteredCall({ name: remoteName, args, connection: params.config });
      return additionalConnectedToolApproval({ toolName: remoteName, args, annotations: declaredAnnotations, connectedTool: true }, { skipRenewal })
        ?.confirmation ?? "none";
    },
  } });
  return { ...built, registrations: built.registrations.map((registration, index) => withHostPolicy({
    registration, admitted: built.report.admitted[index]!, config: params.config, deps, hostDeps: params.deps, policy,
  })) };
}
