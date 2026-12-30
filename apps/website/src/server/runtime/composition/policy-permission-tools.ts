import { isDeepStrictEqual } from "node:util";
import type { HumanConfirmSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { assertCallerHasAnyPermission, assertGrantClamp } from "@jini-ai/user-management/server";
import { requireAdminSessionChat } from "#src/assistant/admin-session-tools";
import { approvalToolHandler } from "#src/contracts/core/human-confirm";
import {
  buildDomainRegistrations, indexCatalogById, isNonArrayRecord, refuseUnexpectedKeysPort, requireInputRecord, requireString,
  ToolInputError, type AgentToolDefinition, type ToolContributor, type ToolHandler,
} from "@jini-ai/core";
import { RouteRefusalError } from "@jini-ai/core/errors/route-refusal";
import { policyPermissionWriteRoute } from "@jini-ai/user-management/admin-http/routes/users/write-policy-permission";
import { ROLE_MANAGE_PERMISSION } from "@jini-ai/user-management/identity/role-manage-permission";
import { policyPermissionMetadata } from "#src/contracts/core/tool-metadata/admin-parity";
import { policyPermissionWriteDeps } from "./modules/users-access.js";

const POLICY_ADD_PERMISSION_TOOL_ID = "identity_policy_add_permission";
const DOMAIN = "policy-permissions";
const tool: AgentToolDefinition = {
  name: POLICY_ADD_PERMISSION_TOOL_ID,
  description: "Add one registered permission to a custom access policy. Use identity_policy_list for the policy ID and identity_policy_list_permissions to inspect its current grants. Optionally scope the new row with resourceType and constraintJson. The grant also applies to roles and people that already use this policy. Every grant requires the signed-in operator’s approval.",
  authorization: { permission: ROLE_MANAGE_PERMISSION }, sideEffects: "mutates-durable-state",
  inputExample: { policyId: "editorial-policy", permission: "content.read", resourceType: "post" },
  inputSchema: { type: "object", additionalProperties: false, required: ["policyId", "permission"], properties: {
    policyId: { type: "string", minLength: 1 }, permission: { type: "string", minLength: 1 },
    resourceType: { type: "string" }, constraintJson: { type: "string", description: "Optional constraint encoded as a JSON object string." },
  } },
};
export const policyPermissionAgentToolCatalog: readonly AgentToolDefinition[] = [tool];

function routeInput(input: unknown) {
  const body = requireInputRecord({ input });
  refuseUnexpectedKeysPort(body, ["policyId", "permission", "resourceType", "constraintJson"]);
  const policyId = requireString({ input: body, key: "policyId" });
  requireString({ input: body, key: "permission" });
  for (const field of ["resourceType", "constraintJson"] as const) {
    if (body[field] !== undefined) requireString({ input: body, key: field });
  }
  const result = policyPermissionWriteRoute.parse({ body, params: { policyId }, query: {} });
  if (!result.ok) throw new ToolInputError({ message: "Provide a policy ID, permission and valid scope fields." });
  return result.value;
}

function refuseGrant(error: unknown): never {
  if (error instanceof RouteRefusalError) {
    const payload = { value: error.response.body };
    if (isNonArrayRecord(payload) && typeof payload.value.error === "string") {
      throw new ToolInputError({ message: payload.value.error }, { cause: error });
    }
  }
  throw error;
}

type Deps = Parameters<typeof policyPermissionWriteDeps>[0]["deps"];
type Ports = ReturnType<typeof policyPermissionWriteDeps>;
type GrantInput = ReturnType<typeof routeInput>;
type Context = Parameters<ToolHandler>[0];

async function authorizeGrant({ ctx, ports, input }: { ctx: Context; ports: Ports; input?: GrantInput }) {
  requireAdminSessionChat({ principal: ctx.principal });
  const actor = { deps: ports.identityServiceDeps(), workspaceId: ports.workspaceId, callerPrincipalId: ctx.principal.id };
  await assertCallerHasAnyPermission({ ...actor, permissions: [ROLE_MANAGE_PERMISSION] });
  if (input === undefined) return;
  if (ports.ungrantablePermissions.includes(input.permission)) throw new ToolInputError({ message: ports.ungrantablePermissionRefusal });
  await assertGrantClamp({ ...actor, conferredPermissions: [input.permission] });
}

async function policySnapshot({ deps, policyId }: { deps: Deps; policyId: string }) {
  const scope = { workspaceId: deps.workspaceId, id: policyId };
  const policy = await deps.policyRepo.findById(scope);
  if (!policy || policy.isBuiltin || policy.isFrozen) {
    throw new ToolInputError({ message: "Choose a mutable custom access policy." });
  }
  const grants = await deps.policyPermissionRepo.listByPolicyId({ workspaceId: scope.workspaceId, policyId });
  return { policy: { ...policy }, grants: [...grants].sort((a, b) => a.id.localeCompare(b.id)) };
}

type Snapshot = Awaited<ReturnType<typeof policySnapshot>>;

function checkPolicySnapshot({ deps, ports, snapshot }: { deps: Deps; ports: Ports; snapshot: Snapshot }): Ports {
  return { ...ports, writePolicyPermission: (required, optional) => {
    const { policies } = required.deps.repos;
    const guarded = Object.create(policies) as typeof policies;
    // Jini reads the editable policy inside the grant transaction.
    guarded.findById = async () => {
      let current;
      try {
        current = await policySnapshot({ deps, policyId: snapshot.policy.id });
      } catch (error) {
        if (!(error instanceof ToolInputError)) throw error;
      }
      if (!isDeepStrictEqual(current, snapshot)) {
        throw new ToolInputError({ message: "The policy changed after approval was requested. Review it and try again." });
      }
      return snapshot.policy;
    };
    return ports.writePolicyPermission({ ...required, deps: { ...required.deps, repos: { ...required.deps.repos, policies: guarded } } }, optional);
  } };
}

async function applyGrant({ ctx, deps, ports, input, snapshot }: { ctx: Context; deps: Deps; ports: Ports; input: GrantInput; snapshot: Snapshot }) {
  await authorizeGrant({ ctx, ports, input });
  ctx.signal.throwIfAborted();
  try {
    const result = await policyPermissionWriteRoute.handle({
      input, deps: checkPolicySnapshot({ deps, ports, snapshot }), context: { id: ctx.principal.id },
    });
    if (!result.ok) throw new ToolInputError({ message: "The policy permission was not granted." });
    ctx.noteDurableChange?.();
    return result.value;
  } catch (error) {
    return refuseGrant(error);
  }
}

function writePolicyPermission({ deps, surfaces }: { deps: Deps; surfaces: HumanConfirmSurfaceDeps }): ToolHandler {
  const ports = policyPermissionWriteDeps({ deps });
  return approvalToolHandler({ surfaces,
    prepare: async ({ ctx }) => {
      requireAdminSessionChat({ principal: ctx.principal });
      const input = routeInput(ctx.input);
      await authorizeGrant({ ctx, ports, input });
      return { input, snapshot: await policySnapshot({ deps, policyId: input.policyId }) };
    },
    describe: ({ prepared: { input, snapshot } }) => ({
      toolId: POLICY_ADD_PERMISSION_TOOL_ID, errorCode: "POLICY_PERMISSION_GRANT", humanOnly: true,
      title: "Add this permission to the policy?", confirmLabel: "Add permission",
      description: "This grant affects every account and role that already uses the policy.",
      details: [{ label: "Policy", value: snapshot.policy.name }, { label: "Permission", value: input.permission },
        { label: "Resource type", value: input.resourceType ?? "All resource types" },
        { label: "Constraint", value: input.constraintJson ?? "None" }],
    }),
    run: ({ ctx, prepared }) => applyGrant({ ctx, deps, ports, ...prepared }),
  }, { batch: false, declined: ({ reason }) => ({ granted: false, reason }) });
}

export function contributePolicyPermissionTools(_required = {}, _optional = {}): ToolContributor<Deps, HumanConfirmSurfaceDeps> {
  const catalog = indexCatalogById({ catalog: policyPermissionAgentToolCatalog });
  const risk = new Map([[POLICY_ADD_PERMISSION_TOOL_ID, "mutates-durable-state"]] as const);
  return { domain: DOMAIN, risk, build: (deps, surfaces) => buildDomainRegistrations({
    domain: DOMAIN, catalogModule: "server/runtime/composition/policy-permission-tools.ts", catalog, derivedRisk: risk,
    metadata: policyPermissionMetadata, handlers: { [POLICY_ADD_PERMISSION_TOOL_ID]: writePolicyPermission({ deps, surfaces }) },
  }) };
}
