import {
  adaptLegacyAuthorize, buildDomainRegistrations, indexCatalogById, requireInputRecord, requireToolPermission, ToolInputError,
  type AgentToolDefinition, type DerivedRiskByToolId, type ToolContributor, type ToolExecutionContext,
} from "@jini-ai/core";
import { RouteRefusalError } from "@jini-ai/core/errors/route-refusal";
import { assistantPutExecutionCredentialRoute } from "@jini-ai/cms/admin-http/routes/assistant/put-execution-credential";
import { assistantPutSiteCredentialRoute } from "@jini-ai/cms/admin-http/routes/assistant/put-site-credential";
import { ADMIN_ASSISTANT_PERMISSION } from "#src/assistant/index";
import { assistantProviderSettingsMetadata } from "#src/contracts/core/tool-metadata/admin-parity";
import type { RouteDeps } from "#src/server/routes/types";
import { executionCredentialWritePorts, siteCredentialWritePorts } from "./modules/assistant-settings.js";

const DOMAIN = "assistant-provider-settings";
const EXECUTION = "assistant_set_execution_provider_settings";
const VISITOR = "assistant_set_visitor_provider_settings";
const USE_ASSISTANT = "admin.assistant.use";
const string = { type: "string" } as const;
const executionFields = { providerId: { type: ["string", "null"] }, protocol: string, model: string } as const;
const visitorFields = { provider: string, model: string } as const;
export const assistantProviderSettingsCatalog: readonly AgentToolDefinition[] = [
  { name: EXECUTION, sideEffects: "mutates-durable-state", authorization: { permission: USE_ASSISTANT },
    description: "Update the signed-in operator's assistant execution provider, protocol or model using saved credentials. Pass only the settings you want to change. Use AI Assistant settings to change an endpoint or enter a key.",
    inputSchema: { type: "object", additionalProperties: false, properties: executionFields },
    inputExample: { providerId: "saved-provider", model: "configured-model" } },
  { name: VISITOR, sideEffects: "mutates-durable-state", authorization: { permission: ADMIN_ASSISTANT_PERMISSION },
    description: "Update the site's visitor assistant provider or model using its saved credential. Pass only the settings you want to change. Use AI Assistant settings to change an endpoint or enter a key.",
    inputSchema: { type: "object", additionalProperties: false, properties: visitorFields },
    inputExample: { provider: "saved-provider", model: "configured-model" } },
];

const risk: DerivedRiskByToolId = new Map([[EXECUTION, "mutates-durable-state"], [VISITOR, "mutates-durable-state"]]);
type Deps = Pick<RouteDeps, "workspaceId" | "authorize" | "clock" | "siteAssistantSecretSealer" | "siteAssistantSecretKeyring">
  & Partial<Pick<RouteDeps, "adminExecutionCredentialRepo" | "siteAssistantCredentialRepo">>;

function readPatch({ input, fields }: { input: unknown; fields: object }): Record<string, unknown> {
  const patch = requireInputRecord({ input });
  const keys = Object.keys(patch);
  // Reject unexpected fields without echoing their names or values into the conversation.
  if (keys.length === 0 || keys.some(key => !Object.hasOwn(fields, key))) {
    throw new ToolInputError({ message: "Supply a provider or model setting. Use the AI Assistant screen to manage keys and endpoints." });
  }
  return patch;
}

function permission({ deps, ctx, name }: { deps: Deps; ctx: ToolExecutionContext; name: string }) {
  return requireToolPermission({
    authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: name,
  });
}

async function saveExecution({ deps, ctx }: { deps: Deps; ctx: ToolExecutionContext }) {
  await permission({ deps, ctx, name: USE_ASSISTANT });
  const { adminExecutionCredentialRepo } = deps;
  if (!adminExecutionCredentialRepo) throw new ToolInputError({ message: "Assistant execution settings are unavailable on this server." });
  const body = readPatch({ input: ctx.input, fields: executionFields });
  ctx.signal.throwIfAborted();
  const ports = executionCredentialWritePorts({ deps: { ...deps, adminExecutionCredentialRepo } });
  const result = await assistantPutExecutionCredentialRoute.handle({
    input: { body }, context: { id: ctx.principal.id },
    deps: ports,
  });
  if (!result.ok) throw new ToolInputError({ message: "Could not save your execution settings." });
  const { providerId, protocol, model, isSet } = result.value.data as Awaited<ReturnType<typeof ports.writeExecutionCredential>>;
  return { providerId, protocol, model, isSet };
}

async function saveVisitor({ deps, ctx }: { deps: Deps; ctx: ToolExecutionContext }) {
  const { siteAssistantCredentialRepo } = deps;
  if (!siteAssistantCredentialRepo) throw new ToolInputError({ message: "Visitor assistant settings are unavailable on this server." });
  const body = readPatch({ input: ctx.input, fields: visitorFields });
  ctx.signal.throwIfAborted();
  const ports = siteCredentialWritePorts({ deps: { ...deps, siteAssistantCredentialRepo } });
  const result = await assistantPutSiteCredentialRoute.handle({
    input: { body },
    deps: ports,
    authorize: ({ permission: name }) => permission({ deps, ctx, name }),
  });
  if (!result.ok) throw new ToolInputError({ message: "Could not save the visitor assistant settings." });
  const { provider, model, isSet } = result.value.data as Awaited<ReturnType<typeof ports.writeSiteCredential>>;
  return { provider, model, isSet };
}

async function saveSettings({ work }: { work: () => Promise<unknown> }) {
  try {
    return await work();
  } catch (error) {
    // The HTTP body includes route diagnostics. Only a fixed message reaches chat.
    if (error instanceof RouteRefusalError) {
      throw new ToolInputError({ message: "Check the provider and model settings, then try again." }, { cause: error });
    }
    throw error;
  }
}

export function contributeAssistantProviderSettingsTools(_required = {}, _optional = {}): ToolContributor<Deps, unknown> {
  return { domain: DOMAIN, risk, build: deps => buildDomainRegistrations({
    domain: DOMAIN, catalogModule: "server/runtime/composition/assistant-provider-settings-tools.ts",
    catalog: indexCatalogById({ catalog: assistantProviderSettingsCatalog }), derivedRisk: risk, metadata: assistantProviderSettingsMetadata,
    handlers: {
      [EXECUTION]: ctx => saveSettings({ work: () => saveExecution({ deps, ctx }) }),
      [VISITOR]: ctx => saveSettings({ work: () => saveVisitor({ deps, ctx }) }),
    },
  }) };
}
