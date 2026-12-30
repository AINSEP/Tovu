import {
  buildDomainRegistrations, indexCatalogById, isNonArrayRecord, refuseUnexpectedKeysPort, requireInputRecord, requireString,
  ToolInputError, type AgentToolDefinition, type ToolContributor, type ToolHandler,
} from "@jini-ai/core";
import { RouteRefusalError } from "@jini-ai/core/errors/route-refusal";
import { policyPermissionWriteRoute } from "@jini-ai/user-management/admin-http/routes/users/write-policy-permission";
import { ROLE_MANAGE_PERMISSION } from "@jini-ai/user-management/identity/role-manage-permission";
import { policyPermissionMetadata } from "#src/contracts/core/tool-metadata/admin-parity";
import { policyPermissionWriteDeps } from "./modules/users-access.js";

const ID = "identity_policy_add_permission";
const DOMAIN = "policy-permissions";
const tool: AgentToolDefinition = {
  name: ID,
  description: "Add one registered permission to a custom access policy. Use identity_policy_list for the policy ID and identity_policy_list_permissions to inspect its current grants. Optionally scope the new row with resourceType and constraintJson. The grant also applies to roles and people that already use this policy.",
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
function writePolicyPermission(deps: Deps): ToolHandler {
  const ports = policyPermissionWriteDeps({ deps });
  return async ctx => {
    const input = routeInput(ctx.input);
    ctx.signal.throwIfAborted();
    try {
      const result = await policyPermissionWriteRoute.handle({ input, deps: ports, context: { id: ctx.principal.id } });
      if (!result.ok) throw new ToolInputError({ message: "The policy permission was not granted." });
      ctx.noteDurableChange?.();
      return result.value;
    } catch (error) {
      return refuseGrant(error);
    }
  };
}

export function contributePolicyPermissionTools(_required = {}, _optional = {}): ToolContributor<Deps, unknown> {
  const catalog = indexCatalogById({ catalog: policyPermissionAgentToolCatalog });
  const risk = new Map([[ID, "mutates-durable-state"]] as const);
  return { domain: DOMAIN, risk, build: deps => buildDomainRegistrations({
    domain: DOMAIN, catalogModule: "server/runtime/composition/policy-permission-tools.ts", catalog, derivedRisk: risk,
    metadata: policyPermissionMetadata, handlers: { [ID]: writePolicyPermission(deps) },
  }) };
}
