import type { SiteAssistantPublicError } from "./public-errors.js";
import type { VisitorExecutionPorts } from "./visitor-execution-ports.js";
/** Tovu's anonymous execution adapter. No admin registry, catalog, invoker or plugin port exists. */
import type { ToolRegistration } from "@jini-ai/core";
import { createToolRegistry, ToolInputError } from "@jini-ai/core";
import { createToolExecutor, type ToolExecutionResult } from "@jini-ai/daemon";
import { withToolAttemptAudit } from "@jini-ai/daemon/tool-audit";
import { EMPTY_VISITOR_TOOL_POLICY, resolveVisitorToolChoice, VISITOR_TOOL_CALLS_PER_TURN } from "../../contracts/site-assistant/visitor-tools.js";
import type { VisitorToolPolicy } from "@jini-ai/core/contracts/site/site-assistant-visitor-tools-management";

import type { ClientDirective } from "@jini-ai/core/contracts/site/client-directives";

import { createVisitorConfirmationGate, VisitorPlanRefused, VISITOR_TOOL_REFUSAL } from "./visitor-confirmation-gate.js";

export interface VisitorCapabilityContract {
  readonly name: string;
  /** A site grant never adds eligibility: the reviewed contract must explicitly opt in. */
  readonly visitorOfferable: true;
  readonly readOnly?: boolean;
  readonly inputSchema?: ToolRegistration["descriptor"]["inputSchema"];
  readonly inputExample?: ToolRegistration["descriptor"]["inputExample"];
  readonly acceptsInput?: (required: { input: unknown }) => boolean;
  readonly requiresConfirmation?: (required: { input: unknown }) => boolean;
  readonly execute: (required: { input: unknown; context?: Parameters<ToolRegistration['handler']>[0] }, optional?: Record<string, never>) => Promise<{ readonly result: unknown; readonly directive?: ClientDirective }>;
}

export type VisitorToolOutcome =
  | { readonly kind: "ok"; readonly result: unknown; readonly directive?: ClientDirective }
  | { readonly kind: "refused"; readonly reason: string }
  | { readonly kind: "error"; readonly error: unknown; readonly errorKind?: "validation"; readonly failure?: SiteAssistantPublicError; readonly executionId?: string };
export interface VisitorExecutor {
  availableToolNames(required: Record<string, never>, optional?: Record<string, never>): Promise<readonly string[]>;
  isAdvertised(required: { toolId: string }, optional?: Record<string, never>): boolean;
  /** Refusal-only mode audits the attempt but never evaluates policy or executes a handler. */
  invoke(required: { name: string; input: unknown; caller: string }, optional?: { refuseOnly?: boolean }): Promise<VisitorToolOutcome>;
}

type VisitorToolRegistry = ReturnType<typeof createToolRegistry>;
type VisitorToolExecutor = ReturnType<typeof createToolExecutor>;

/** Builds the per-call audited executor; the turn-wide attempt budget lives in this closure so every call shares it. */
function createAuditedExecutor(
  required: { capabilities: readonly VisitorCapabilityContract[]; registry: VisitorToolRegistry; executor: VisitorToolExecutor; ports: VisitorExecutionPorts | undefined },
  _optional = {},
) {
  const { capabilities, registry, executor, ports } = required;
  let attempts = 0;

  /** Refuse unpublished calls inside the audit wrapper even if policy changes during its append.
   * Each call captures its mode independently; the turn-wide attempt budget remains shared.
   * @complexity O(1) wrapper construction; the audit sink owns its append cost.
   */
  const audited = ({ refuseOnly = false }: { refuseOnly?: boolean }) => {
    /** Pre-gate unknown names without executor hints. Audit still observes the refused attempt. */
    const gated = { ...executor, execute: async (args: Parameters<typeof executor.execute>[0], options: Parameters<typeof executor.execute>[1] = {}): Promise<ToolExecutionResult> => {
      attempts++;
      if (refuseOnly || !registry.has({ toolId: args.toolId }) || (ports && attempts > VISITOR_TOOL_CALLS_PER_TURN)) {
        return deniedVisitorAttempt({ ports });
      }
      if (!capabilityAcceptsInput({ capabilities, toolId: args.toolId, input: args.input })) return deniedVisitorAttempt({ ports });
      const required = capabilityNeedsApproval({ capabilities, toolId: args.toolId, input: args.input });
      return executor.execute(args, { ...options, ...(required ? { requireConfirmation: true as const } : {}) });
    } };
    return ports ? withToolAttemptAudit({
      inner: gated, workspaceId: ports.workspaceId, now: ports.clock.nowIso.bind(ports.clock), newAttemptId: ports.ids.newId.bind(ports.ids),
      // MOVE: Arbitrary input keys and unknown tool ids can themselves contain secrets. Retain only
      // reviewed ids and fixed provenance; neither query values nor provider errors enter this sink.
      sink: { append: (event) => ports.sink.append(event, { detail: '{"audience":"visitor","source":"builtin"}' }) },
      readErrorId: () => undefined,
    }, { onSinkError: (error) => ports.reportError({ error }) }) : gated;
  };

  return audited;
}

/** Create a request-lifetime executor over reviewed CMS handlers only. Registration is private.
 * Rollback omits policy ports and retains the literal capability surface. The attempt increment
 * and check are synchronous, so parallel calls cannot exceed four even after the audit append.
 * @complexity O(t) registration, O(1) gate plus the CMS handler and two limiter checks per call.
 * @example createVisitorExecutor({ capabilities }, { ports });
 */
export function createVisitorExecutor({ capabilities }: { capabilities: readonly VisitorCapabilityContract[] }, { ports }: { ports?: VisitorExecutionPorts } = {}): VisitorExecutor {
  const registry = createToolRegistry({});
  const scopedPorts = ports ? { ...ports, requiresConfirmation: ({ toolId, input }: { toolId: string; input: unknown }) => capabilityNeedsApproval({ capabilities, toolId, input }) } : undefined;
  const confirmation = scopedPorts ? createVisitorConfirmationGate({ ports: scopedPorts, resume: args => executor.resumeConfirmation(args) }) : undefined;
  const failures = new Map<string, SiteAssistantPublicError>();
  registerCapabilities({ capabilities, registry, ports, confirmation, failures });
  const executor = createToolExecutor({ registry }, { now: ports?.clock.nowMs.bind(ports.clock), delegate: confirmation?.delegate });
  const runId = ports?.runId ?? "visitor-turn";
  const signal = ports?.signal;
  const audited = createAuditedExecutor({ capabilities, registry, executor, ports });

  return {
    /** The guide uses a fresh grant snapshot, so its prose never advertises a disabled tool. */
    async availableToolNames(_required: Record<string, never>, _options = {}): Promise<readonly string[]> {
      const policy = ports ? await ports.readPolicy() : EMPTY_VISITOR_TOOL_POLICY;
      if (!policy) return [];
      return registry.list({}).filter(tool => visitorModeAdvertised({ policy, toolId: tool.id, ports })).map(tool => tool.id);
    },
    /** Eligibility and the upgrade grant are independent. Used for model advertisement too. */
    isAdvertised({ toolId }: { toolId: string }, _options = {}): boolean {
      const policy = ports ? ports.initialPolicy : EMPTY_VISITOR_TOOL_POLICY;
      return registry.has({ toolId }) && policy !== null && visitorModeAdvertised({ policy, toolId, ports });
    },
    /** Normalize all gate failures to the same safe status; the route owns error presentation. */
    async invoke({ name, input, caller }: { name: string; input: unknown; caller: string }, options: { refuseOnly?: boolean } = {}): Promise<VisitorToolOutcome> {
      try {
        const toolId = caller === "anonymous-visitor" && registry.has({ toolId: name }) ? name : "unavailable";
        const outcome = await audited(options).execute({ principal: { id: "anonymous-visitor" }, run: { id: runId }, toolId,
          input: structuredClone(input) }, { signal });
        confirmation?.forget({ executionId: outcome.executionId });
        const failure = failures.get(outcome.executionId);
        failures.delete(outcome.executionId);
        return visitorOutcome({ outcome, failure, ports });
      } catch (error) {
        ports?.reportError({ error });
        return { kind: "refused" as const, reason: VISITOR_TOOL_REFUSAL };
      }
    },
  };
}

/** One audited execution as the visitor sees it: refusals stay non-disclosing, failures keep their record. */
function visitorOutcome(
  { outcome, failure, ports }: { outcome: ToolExecutionResult; failure: SiteAssistantPublicError | undefined; ports?: VisitorExecutionPorts },
  _options = {},
): VisitorToolOutcome {
  // Caller classes are transport-owned. A forged class never reaches a public handler.
  if (isVisitorRefusal({ outcome })) return { kind: "refused" as const, reason: VISITOR_TOOL_REFUSAL };
  if (outcome.errorKind === "validation") return { kind: "error", error: outcome.error, errorKind: "validation" };
  if (outcome.status !== "completed") return {
    kind: "error" as const, error: outcome.error ?? outcome.status,
    ...(ports?.recordExecutionFailure ? { executionId: outcome.executionId } : {}), ...(failure ? { failure } : {}),
  };
  return visitorOutput({ output: outcome.output });
}

/** Whether this capability asks the visitor first under the policy the turn started with. */
function capabilityAsks({ capability, ports }: { capability: VisitorCapabilityContract; ports?: VisitorExecutionPorts }): boolean {
  const policy = ports?.initialPolicy;
  return policy != null && resolveVisitorToolChoice({ policy, toolId: capability.name }).mode === "ask";
}

/** Install only reviewed contracts; the policy/handler closures retain their existing owners.
 * @complexity O(t) registrations for the fixed visitor catalog.
 */
function registerCapabilities({ capabilities, registry, ports, confirmation, failures }: {
  capabilities: readonly VisitorCapabilityContract[]; registry: ReturnType<typeof createToolRegistry>;
  ports?: VisitorExecutionPorts; confirmation?: ReturnType<typeof createVisitorConfirmationGate>; failures: Map<string, SiteAssistantPublicError>;
}, _options = {}): void {
  for (const capability of capabilities) {
    if (capability.visitorOfferable !== true) continue;
    const ask = capabilityAsks({ capability, ports });
    registry.register({
      descriptor: { id: capability.name, inputSchema: capability.inputSchema, inputExample: capability.inputExample, readOnly: isReadOnlyCapability(capability), timeoutMs: 10_000, maxOutputBytes: 24_000, requiresConfirmation: ask },
      policy: { authorize: async () => {
        if (!ports) return capability.name.startsWith("page.") ? "deny" : "allow";
        try {
          const policy = await ports.readPolicy();
          if (!policy) return "deny";
          const choice = resolveVisitorToolChoice({ policy, toolId: capability.name });
          const hasChannel = Boolean(ports.confirmation && ports.readSnapshot);
          if (!visitorModeAllowed({ mode: choice.mode, ask, hasChannel })) return 'deny';
          if (!confirmationChannelAvailable({ capability, hasChannel })) return 'deny';
          return await ports.budgets.charge({ workspaceId: ports.workspaceId, toolId: capability.name, ip: ports.ip, limits: choice.limits }) ? "allow" : "deny";
        } catch (error) {
          ports.reportError({ error });
          return "deny";
        }
      } },
      handler: async (context) => {
        const { input, signal, executionId } = context;
        try {
          if (ask || capability.requiresConfirmation?.({ input })) await confirmation!.assertApproved({ executionId, input });
          return await capability.execute({ input, context });
        } catch (error) {
          recordHandlerFailure({ error, aborted: signal.aborted, executionId, ports, failures });
          throw error;
        }
      },
    });
  }
}

/** Report a handler failure once, server-side, before Jini reduces it to a message string. */
function recordHandlerFailure({ error, aborted, executionId, ports, failures }: {
  error: unknown; aborted: boolean; executionId: string; ports?: VisitorExecutionPorts; failures: Map<string, SiteAssistantPublicError>;
}, _options = {}): void {
  // Jini returns a message string. Preserve the original stack server-side, while a
  // disconnected caller's aborted work needs no operational error report.
  if (aborted || error instanceof VisitorPlanRefused || error instanceof ToolInputError) return;
  if (ports?.recordExecutionFailure) failures.set(executionId, ports.recordExecutionFailure({ error, executionId }));
  else ports?.reportError({ error });
}

/** A capability is read-only unless its contract says otherwise. */
function isReadOnlyCapability(capability: VisitorCapabilityContract): boolean {
  return capability.readOnly ?? true;
}

/** An Auto snapshot cannot silently acquire Ask permission mid-turn; a fresh turn advertises it. */
function visitorModeAllowed({ mode, ask, hasChannel }: { mode: string; ask: boolean; hasChannel: boolean }, _options = {}): boolean {
  if (mode === "off") return false;
  if (ask) return mode === "ask" && hasChannel;
  return mode === "auto";
}

/** Without a human return path Ask keeps the fail-closed rollback behaviour. */
function visitorModeAdvertised({ policy, toolId, ports }: { policy: VisitorToolPolicy; toolId: string; ports?: VisitorExecutionPorts }, _options = {}): boolean {
  const mode = resolveVisitorToolChoice({ policy, toolId }).mode;
  return mode === "auto" || (mode === "ask" && Boolean(ports?.confirmation && ports.readSnapshot));
}

/** Decline, expiry and revoked plans share the same non-disclosing visitor result. */
function isVisitorRefusal({ outcome }: { outcome: ToolExecutionResult }, _options = {}): boolean {
  return ["denied", "cancelled", "confirmation-denied"].includes(outcome.status) || outcome.error === VISITOR_TOOL_REFUSAL;
}

function capabilityNeedsApproval({ capabilities, toolId, input }: { capabilities: readonly VisitorCapabilityContract[]; toolId: string; input: unknown }): boolean {
  return Boolean(capabilities.find(capability => capability.name === toolId)?.requiresConfirmation?.({ input }));
}
function confirmationChannelAvailable({ capability, hasChannel }: { capability: VisitorCapabilityContract; hasChannel: boolean }): boolean {
  return !capability.requiresConfirmation?.({ input: undefined }) || hasChannel;
}
function visitorOutput({ output }: { output: unknown }): VisitorToolOutcome {
  if (typeof output === 'string') return { kind: 'ok', result: output };
  const value = output as { result: unknown; directive?: ClientDirective };
  return { kind: 'ok', result: value.result, directive: value.directive };
}

function capabilityAcceptsInput({ capabilities, toolId, input }: { capabilities: readonly VisitorCapabilityContract[]; toolId: string; input: unknown }): boolean {
  const validate = capabilities.find(capability => capability.name === toolId)?.acceptsInput;
  return !validate || validate({ input });
}

function deniedVisitorAttempt({ ports }: { ports?: VisitorExecutionPorts }): ToolExecutionResult {
  return { executionId: ports?.ids.newId() ?? 'refused', status: 'denied' };
}
