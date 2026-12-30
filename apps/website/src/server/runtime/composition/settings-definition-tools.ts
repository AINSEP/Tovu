import {
  adaptLegacyAuthorize, buildDomainRegistrations, indexCatalogById, isNonArrayRecord, refuseUnexpectedKeysPort,
  requireInputRecord, requireString, requireToolPermission, ToolInputError, type AgentToolDefinition, type ToolContributor, type ToolHandler,
} from "@jini-ai/core";
import { RouteRefusalError } from "@jini-ai/core/errors/route-refusal";
import { DefinitionNotFoundError, SCOPE_BIT, validateValueAgainstSchema, type SettingValueSchema } from "@jini-ai/core/settings";
import type { JsonValue } from "@jini-ai/core/primitives";
import { settingsRegisterDefinitionsRoute } from "@jini-ai/cms/admin-http/routes/settings/register-definitions";
import { settingsDefinitionMetadata } from "#src/contracts/core/tool-metadata/admin-parity";
import type { SettingsRouteDeps } from "#src/server/inbound/admin-http/routes/settings/deps";
import { settingsDefinitionRouteDeps } from "./modules/settings.js";

const ID = "settings_write_definition";
const PERMISSION = "settings.definitions.manage";
const DOMAIN = "settings-definitions";
const SCOPES = { workspace: SCOPE_BIT.workspace, user: SCOPE_BIT.user } as const;
const OPS = ["register", "rename", "retype", "deprecate"] as const;

const tool: AgentToolDefinition = {
  name: ID,
  description: "Register a new site-owned setting definition, rename it, change its value type, or mark it deprecated. Use a site.* namespace. Register with schemaJson, a non-null defaultJson and scopes. Retype with schemaJson and a matching defaultJson. Rename with newNamespace and newKey. Use settings_set_value to change a setting's current value.",
  sideEffects: "mutates-durable-state",
  authorization: { permission: PERMISSION },
  inputExample: { op: "register", namespace: "site.display", key: "banner", schemaJson: { type: "boolean" }, defaultJson: false, scopes: ["workspace"] },
  inputSchema: { type: "object", additionalProperties: false, required: ["op", "namespace", "key"], properties: {
    op: { type: "string", enum: OPS },
    namespace: { type: "string", minLength: 1 },
    key: { type: "string", minLength: 1 },
    newNamespace: { type: "string", minLength: 1 },
    newKey: { type: "string", minLength: 1 },
    schemaJson: { type: "object", additionalProperties: false, required: ["type"], properties: {
      type: { type: "string", enum: ["boolean", "number", "string", "enum", "json"] },
      nullable: { type: "boolean" }, values: { type: "array", items: { type: "string" } },
    } },
    defaultJson: { description: "A public, non-null default matching schemaJson." },
    scopes: { type: "array", minItems: 1, uniqueItems: true, items: { type: "string", enum: Object.keys(SCOPES) } },
  } },
};
export const settingsDefinitionAgentToolCatalog: readonly AgentToolDefinition[] = [tool];

function readDefinitionValue(input: Record<string, unknown>) {
  const parsed = { value: input.schemaJson };
  if (!isNonArrayRecord(parsed)) throw new ToolInputError({ message: "schemaJson must be an object with a type." });
  const schema = parsed.value;
  refuseUnexpectedKeysPort(schema, ["type", "nullable", "values"]);
  if (schema.type === "enum" && (!Array.isArray(schema.values) || !schema.values.every(item => typeof item === "string"))) {
    throw new ToolInputError({ message: "schemaJson.values must contain strings for an enum." });
  }
  const defaultJson = input.defaultJson as JsonValue | undefined;
  if (defaultJson == null || !validateValueAgainstSchema({ schema: schema as SettingValueSchema, value: defaultJson })) {
    throw new ToolInputError({ message: "defaultJson must be non-null and match schemaJson." });
  }
  return { schemaJson: schema, defaultJson };
}

function scopeBits(input: unknown): number {
  if (!Array.isArray(input) || !input.length) throw new ToolInputError({ message: "Choose at least one scope from workspace and user." });
  let bits = 0;
  for (const scope of input as unknown[]) {
    if (scope !== "workspace" && scope !== "user") throw new ToolInputError({ message: "Site setting scopes are workspace and user." });
    bits |= SCOPES[scope];
  }
  return bits;
}

function definitionItem(input: Record<string, unknown>) {
  const op = requireString({ input, key: "op" });
  const namespace = requireString({ input, key: "namespace" });
  const key = requireString({ input, key: "key" });
  const item = { op, namespace, key, ownerKind: "site" };
  switch (op) {
    case "register":
      return { ...item, ...readDefinitionValue(input), scopes: scopeBits(input.scopes) };
    case "retype":
      return { ...item, ...readDefinitionValue(input) };
    case "rename":
      return { ...item, newNamespace: requireString({ input, key: "newNamespace" }), newKey: requireString({ input, key: "newKey" }) };
    case "deprecate":
      return item;
    default:
      throw new ToolInputError({ message: "Choose register, rename, retype or deprecate. A tombstone requires an operator in the admin API." });
  }
}

function definitionRefusal(error: unknown): never {
  if (error instanceof DefinitionNotFoundError) throw new ToolInputError({ message: error.message }, { cause: error });
  if (error instanceof RouteRefusalError) {
    const payload = { value: error.response.body };
    if (isNonArrayRecord(payload) && typeof payload.value.error === "string") {
      throw new ToolInputError({ message: payload.value.error }, { cause: error });
    }
  }
  throw error;
}

function writeDefinition(deps: SettingsRouteDeps): ToolHandler {
  const ports = settingsDefinitionRouteDeps({ deps });
  return async ctx => {
    const input = requireInputRecord({ input: ctx.input });
    refuseUnexpectedKeysPort(input, ["op", "namespace", "key", "newNamespace", "newKey", "schemaJson", "defaultJson", "scopes"]);
    const body = { definitions: [definitionItem(input)] };
    ctx.signal.throwIfAborted();
    try {
      const result = await settingsRegisterDefinitionsRoute.handle({ input: { body, query: {} }, context: { id: ctx.principal.id }, deps: ports,
        authorize: ({ permission, entityType }) => requireToolPermission({
          authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), principalId: ctx.principal.id, workspaceId: deps.workspaceId, permission,
        }, { entityType }),
      });
      if (!result.ok) throw new ToolInputError({ message: "The settings ledger refused the definition." });
      ctx.noteDurableChange?.();
      return result.value;
    } catch (error) {
      return definitionRefusal(error);
    }
  };
}

export function contributeSettingsDefinitionTools(_required = {}, _optional = {}): ToolContributor<SettingsRouteDeps, unknown> {
  const catalog = indexCatalogById({ catalog: settingsDefinitionAgentToolCatalog });
  const risk = new Map([[ID, "mutates-durable-state"]] as const);
  return { domain: DOMAIN, risk, build: deps => buildDomainRegistrations({
    domain: DOMAIN, catalogModule: "server/runtime/composition/settings-definition-tools.ts", catalog, derivedRisk: risk,
    metadata: settingsDefinitionMetadata, handlers: { [ID]: writeDefinition(deps) },
  }) };
}
