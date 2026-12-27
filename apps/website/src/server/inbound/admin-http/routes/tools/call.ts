import type { ToolDescriptor } from "@jini-ai/core";
import { defineJsonRoute, err, ok, routeReply, validationError, type JsonRouteSpec, type Result, type RouteInputContext, type RouteErrorPorts, type ServerApiError } from "@jini-ai/core/contracts/server";
import { VERSION_CONFLICT_CODE } from "@jini-ai/core/optimistic-concurrency";
import type { ToolExecutionResult, ToolExecutor } from "@jini-ai/daemon";
import type { AdminJsonRoutePortDeps } from "@jini-ai/http-kit/admin/request-ports";
import type { Express, Request, Response } from "express";
import { LOCAL_ACCESS_SET, LOCAL_ACCESS_TOOL_IDS } from "#src/contracts/core/tool-metadata/local-access";
import { canManageLocalAccess, type LocalAccessToolHost } from "#src/features/settings/local-access-tools";
import { mountAdminJsonRoute } from "../../admin-json-route-ports.js";
import type { OperatorPrincipalRecord } from "../../dev-auth.js";

const TOOL_FIELDS = {
  redirects_create: ["matchType", "fromPattern", "toTarget", "statusCode", "priority", "override"],
  redirects_update: ["id", "status", "matchType", "fromPattern", "toTarget", "statusCode", "priority", "override", "expectedVersion"],
} as const;
type PilotToolId = keyof typeof TOOL_FIELDS;
type CallInput = { toolId: string; input: Record<string, unknown>; raw: RouteInputContext };
type CallOutput = unknown;
type OperatorRun = { id: string; initiator: "operator-session" };
type CallContext = Parameters<JsonRouteSpec<CallInput, CallOutput, AdminToolCallDeps, OperatorPrincipalRecord>["handle"]>[0];
export type OperatorWrite = (required: Pick<CallContext, "input" | "context" | "authorize">, optional?: { signal?: AbortSignal | undefined }) => Promise<Result<CallOutput>>;

export interface LocalAccessShell {
  acceptsCapability(required: { req: Request }): boolean;
  appendCookie(required: { req: Request; res: Response }): void;
}

export interface AdminToolCallDeps extends AdminJsonRoutePortDeps {
  localAccess?: LocalAccessToolHost & LocalAccessShell;
  trustedShell?: { appendCookie(): void };
  operatorWrites?: ReadonlyMap<string, OperatorWrite>;
  execute: ToolExecutor["execute"];
  describe(required: { toolId: string }): ToolDescriptor | undefined;
  mintOperationId(): string;
}

function asRecord({ value }: { value: unknown }, _optional = {}): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

function parseCall(raw: RouteInputContext, _optional = {}): Result<CallInput> {
  if (Object.keys(raw.query).length !== 0) {
    return err({ error: validationError({ message: "Send the tool call in the request body, without query parameters." }) });
  }
  const candidate = asRecord({ value: raw.body });
  if (!candidate || Object.keys(candidate).some(key => key !== "toolId" && key !== "input")) {
    return err({ error: validationError({ message: "Send only toolId and input when calling a tool." }) });
  }
  const input = asRecord({ value: candidate.input });
  if (typeof candidate.toolId !== "string" || !input) {
    return err({ error: validationError({ message: "Enter a tool ID and send its input as an object." }) });
  }
  return ok({ value: { toolId: candidate.toolId, input, raw } });
}

function isPilotTool(required: { toolId: string }, _optional = {}): required is { toolId: PilotToolId } {
  return Object.hasOwn(TOOL_FIELDS, required.toolId);
}

function admitted({ descriptor }: { descriptor: ToolDescriptor | undefined }, _optional = {}): boolean {
  // Registration independently checks handler risk. A session cookie can also accompany agent
  // clicks, so no protected or spend tool can use this transport without a trusted-click gate.
  const approval = descriptor?.metadata?.approval;
  return isDirectEdit({ descriptor }) && approval?.class === "edit"
    && approval.confirmation === "direct" && !approval.rule && !approval.input;
}

function isDirectEdit({ descriptor }: { descriptor: ToolDescriptor | undefined }, _optional = {}): boolean {
  return descriptor?.sideEffects === "mutates-durable-state" && descriptor.readOnly === false
    && descriptor.requiresConfirmation !== true && !descriptor.metadata?.mcpSource;
}

const REDIRECT_FAILURES: Readonly<Record<string, ServerApiError>> = {
  REDIRECTS_FORBIDDEN: { code: "FORBIDDEN", message: "Your operator session does not have permission to manage redirects." },
  REDIRECTS_NOT_FOUND: { code: "NOT_FOUND", message: "This redirect no longer exists. Refresh the redirect list." },
  REDIRECTS_CONFLICT: { code: "CONFLICT", message: "A redirect already uses this source. Edit the existing rule or choose another source." },
  REDIRECTS_VALIDATION: { code: "VALIDATION_FAILED", message: "Check the redirect match type, source pattern, destination, status code and priority." },
  REDIRECTS_LOOP: { code: "VALIDATION_FAILED", message: "That destination would create a redirect loop. Choose another destination." },
  REDIRECTS_TARGET_NOT_ALLOWED: { code: "VALIDATION_FAILED", message: "Choose an allowed redirect destination, such as a public path on this site." },
};

const EDIT_RESULT_UNKNOWN = "The redirect edit did not return a result.";
const CHECK_REDIRECT_LIST = "Check the redirect list before submitting again.";

function redirectValidationError({ error }: Pick<ToolExecutionResult, "error">) {
  const code = /^REDIRECTS_[A-Z_]+(?=:)/.exec(error ?? "")?.[0] ?? "";
  return REDIRECT_FAILURES[code] ?? REDIRECT_FAILURES.REDIRECTS_VALIDATION!;
}

function failedValidation({ error }: Pick<ToolExecutionResult, "error">): Result<CallOutput> {
  if (error?.startsWith(`${VERSION_CONFLICT_CODE}:`)) {
    return ok({ value: routeReply({ status: 409, body: { error: {
      code: VERSION_CONFLICT_CODE, message: "This redirect changed since it was read. Read it again before updating.",
    } } }) });
  }
  return err({ error: redirectValidationError({ error }) });
}

function failedCall({ result }: { result: ToolExecutionResult }, _optional = {}): Result<CallOutput> {
  if (result.status === "denied" || result.status === "confirmation-denied") {
    return err({ error: REDIRECT_FAILURES.REDIRECTS_FORBIDDEN! });
  }
  // The model result may include input and recovery guidance. Only use its allowlisted code.
  if (result.errorKind === "validation") return failedValidation(result);
  return err({ error: { code: "SERVICE_UNAVAILABLE",
    message: `${EDIT_RESULT_UNKNOWN} ${CHECK_REDIRECT_LIST}` } });
}

/** The mode a completed local-access call reports, or `undefined` when it did not confirm one. */
function confirmedLocalAccess({ result }: { result: { status: string; output?: unknown } }): "locked" | "open" | undefined {
  if (result.status !== "completed") return undefined;
  const localAccess = asRecord({ value: result.output })?.localAccess;
  return localAccess === "locked" || localAccess === "open" ? localAccess : undefined;
}

async function handleLocalAccess({ call, context, deps, signal }: {
  call: CallInput; context: OperatorPrincipalRecord; deps: AdminToolCallDeps; signal: AbortSignal | undefined;
}): Promise<Result<CallOutput>> {
  if (!deps.trustedShell || !await canManageLocalAccess({ host: deps.localAccess, principalId: context.id })) {
    return err({ error: { code: "FORBIDDEN", message: "Open this site as the owner in Tovu Desktop." } });
  }
  const result = await deps.execute({ toolId: call.toolId, input: call.input, principal: { id: context.id },
    run: { id: `operator-session:${deps.mintOperationId()}` } }, signal ? { signal } : {});
  if (result.errorKind === "validation") return err({ error: validationError({ message: "Check the local access mode and input fields." }) });
  const localAccess = confirmedLocalAccess({ result });
  if (!localAccess) {
    return err({ error: { code: "SERVICE_UNAVAILABLE", message: "Local access could not be confirmed. Check Tovu Desktop and retry." } });
  }
  if (call.toolId === LOCAL_ACCESS_SET && localAccess === "locked") deps.trustedShell.appendCookie();
  return ok({ value: { data: { localAccess }, executionId: result.executionId } });
}

async function handleCall({ input: call, context, deps, authorize }: CallContext,
  { signal }: { signal?: AbortSignal | undefined } = {},
): Promise<Result<CallOutput>> {
  if (!context) return err({ error: { code: "UNAUTHORIZED", message: "Sign in to the admin to use admin tools." } });
  if (LOCAL_ACCESS_TOOL_IDS.has(call.toolId)) return handleLocalAccess({ call, context, deps, signal });
  const operatorWrite = deps.operatorWrites?.get(call.toolId);
  if (operatorWrite) return operatorWrite({ input: call, context, ...(authorize ? { authorize } : {}) }, { signal });
  return handleRedirect({ call, context, deps, signal });
}

async function handleRedirect({ call, context, deps, signal }: {
  call: CallInput; context: OperatorPrincipalRecord; deps: AdminToolCallDeps; signal: AbortSignal | undefined;
}, _optional = {}): Promise<Result<CallOutput>> {
  if (!isPilotTool(call) || !admitted({ descriptor: deps.describe({ toolId: call.toolId }) })) {
    return err({ error: { code: "FORBIDDEN", message: "Only redirect creation and updates and local access controls are available through this admin tool route." } });
  }
  const { toolId, input } = call;
  const fields: readonly string[] = TOOL_FIELDS[toolId];
  if (Object.keys(input).some(key => !fields.includes(key))) {
    return err({ error: validationError({ message: "Send only redirect fields in input. The admin session supplies the site and caller." }) });
  }
  const initiator = "operator-session";
  // Jini's published attempt audit records runId, not an initiator column. Namespace this
  // server-minted ID there; the initiator is never inferred from the principal or used as a grant.
  const run: OperatorRun = { initiator, id: `${initiator}:${deps.mintOperationId()}` };
  const result = await deps.execute({ toolId, input, principal: { id: context.id }, run }, signal ? { signal } : {});
  if (result.status !== "completed") return failedCall({ result });
  return ok({ value: { data: result.output, executionId: result.executionId } });
}

export const toolCallRoute = defineJsonRoute<CallInput, CallOutput, AdminToolCallDeps, OperatorPrincipalRecord>({
  method: "post",
  path: "/api/admin/v1/workspaces/:workspaceId/tools/call",
  parse: parseCall,
  handle: handleCall,
}, { requireSameOrigin: true });

/** Local access additionally requires the scoped proof injected into the owned Electron session. */
export function registerAdminToolCallRoute({ app, errors, deps }: {
  app: Express; errors: RouteErrorPorts; deps: AdminToolCallDeps;
}, _optional = {}): void {
  mountAdminJsonRoute({ app, errors, spec: toolCallRoute, deps }, {
    authorization: "direct",
    requestDeps: ({ req, res, deps }) => {
      const host = deps.localAccess;
      return host?.acceptsCapability({ req }) ? { ...deps, trustedShell: { appendCookie: () => host.appendCookie({ req, res }) } } : deps;
    },
    sessionCredentialOnly: { permission: "admin.redirects.manage", message: "Sign in with an operator session to use admin tools. API keys are not accepted here." },
    workspaceRefusal: () => ({ status: 404, body: { error: { code: "NOT_FOUND", message: "This admin session cannot use admin tools in that workspace." } } }),
    failure: { operation: "admin.tools.call", code: "INTERNAL_ERROR",
      message: EDIT_RESULT_UNKNOWN, failure: { step: "Edit redirect", action: CHECK_REDIRECT_LIST } },
  });
}
