import { prepareCliRemoval } from "#src/assistant/cli-provider-keys";
import {
  adaptLegacyAuthorize, buildDomainRegistrations, indexCatalogById, requireInputRecord, requireToolPermission, ToolInputError,
  type AgentToolDefinition, type DerivedRiskByToolId, type ToolContributor, type ToolExecutionContext, type ToolExecutionOptions,
} from "@jini-ai/core";
import { RouteRefusalError } from "@jini-ai/core/errors/route-refusal";
import { assistantDeleteExecutionCredentialRoute } from "@jini-ai/cms/admin-http/routes/assistant/delete-execution-credential";
import { assistantPutExecutionCredentialRoute } from "@jini-ai/cms/admin-http/routes/assistant/put-execution-credential";
import { assistantDeleteSiteCredentialRoute } from "@jini-ai/cms/admin-http/routes/assistant/delete-site-credential";
import { assistantPutSiteCredentialRoute } from "@jini-ai/cms/admin-http/routes/assistant/put-site-credential";
import { destinationName } from "#src/assistant/credential-destination";
import { getExecutionCredential } from "#src/assistant/execution-credential-store";
import { getSiteAssistantCredential } from "#src/assistant/site-credential-store";
import { ADMIN_ASSISTANT_PERMISSION } from "#src/assistant/index";
import { assistantProviderSettingsMetadata } from "#src/contracts/core/tool-metadata/admin-parity";
import type { RouteDeps } from "#src/server/routes/types";
import { createToolHumanConfirmer } from "#src/assistant/tool-approval-policy";
import type { ChatDeleteSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { executionCredentialClearPorts, executionCredentialWritePorts, siteCredentialClearPorts, siteCredentialWritePorts } from "./modules/assistant-settings.js";

import { savedProviderConnectionHandler, savedProviderConnectionTool, type SavedProviderConnectionDeps } from "./saved-provider-connection-tool.js";

const DOMAIN = "assistant-provider-settings";
const EXECUTION = "assistant_set_execution_provider_settings";
const VISITOR = "assistant_set_visitor_provider_settings";
const CLEAR_EXECUTION = "assistant_clear_execution_credential";
const CLEAR_VISITOR = "assistant_clear_visitor_credential";
const USE_ASSISTANT = "admin.assistant.use";
const string = { type: "string" } as const;
const executionFields = { providerId: { type: ["string", "null"] }, protocol: string, model: string } as const;
const visitorFields = { provider: string, model: string } as const;
export const assistantProviderSettingsCatalog: readonly AgentToolDefinition[] = [
  savedProviderConnectionTool,
  { name: EXECUTION, sideEffects: "mutates-durable-state", authorization: { permission: USE_ASSISTANT },
    description: "Update the signed-in operator's assistant execution provider, protocol or model using saved credentials. Pass only the settings you want to change. Use AI Assistant settings to change an endpoint or enter a key.",
    inputSchema: { type: "object", additionalProperties: false, properties: executionFields },
    inputExample: { providerId: "saved-provider", model: "configured-model" } },
  { name: VISITOR, sideEffects: "mutates-durable-state", authorization: { permission: ADMIN_ASSISTANT_PERMISSION },
    description: "Update the site's visitor assistant provider or model using its saved credential. Pass only the settings you want to change. Use AI Assistant settings to change an endpoint or enter a key.",
    inputSchema: { type: "object", additionalProperties: false, properties: visitorFields },
    inputExample: { provider: "saved-provider", model: "configured-model" } },
  { name: CLEAR_EXECUTION, sideEffects: "deletes-durable-state", authorization: { permission: USE_ASSISTANT },
    description: "Ask the signed-in operator to remove their saved assistant key. Pass providerId to select a provider, or omit it to use the current provider. The provider and model stay configured. For a CLI key pass both agentId and providerId from assistant_get_key_status.",
    inputSchema: { type: "object", additionalProperties: false, properties: { agentId: string, providerId: executionFields.providerId } }, inputExample: {} },
  { name: CLEAR_VISITOR, sideEffects: "deletes-durable-state", authorization: { permission: ADMIN_ASSISTANT_PERMISSION },
    description: "Ask the operator to remove the saved visitor assistant key. The selected provider and model stay configured.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} }, inputExample: {} },
];

const risk: DerivedRiskByToolId = new Map([
  [savedProviderConnectionTool.name, "spends-money"],
  [EXECUTION, "mutates-durable-state"], [VISITOR, "mutates-durable-state"],
  [CLEAR_EXECUTION, "deletes-durable-state"], [CLEAR_VISITOR, "deletes-durable-state"],
]);
type Deps = SavedProviderConnectionDeps & Pick<RouteDeps, "workspaceId" | "authorize" | "clock" | "siteAssistantSecretSealer" | "siteAssistantSecretKeyring">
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

/** Tells the model, and so the operator, that a saved key was kept but no longer applies. */
function keptKeyNote({ savedKeyFor }: { savedKeyFor: string | undefined }) {
  if (!savedKeyFor) return {};
  return { note: `The saved key is for ${savedKeyFor}. It is kept but not used with these settings. Enter a key for these settings on the AI Assistant screen, or switch back.` };
}

function keyDetails({ provider }: { provider: string | undefined }) {
  return provider ? [{ label: "Provider", value: provider }] : [];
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
  const { providerId, protocol, model, isSet, savedKeyFor } = result.value.data as Awaited<ReturnType<typeof ports.writeExecutionCredential>>;
  return { providerId, protocol, model, isSet, ...keptKeyNote({ savedKeyFor }) };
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
  const { provider, model, isSet, savedKeyFor } = result.value.data as Awaited<ReturnType<typeof ports.writeSiteCredential>>;
  return { provider, model, isSet, ...keptKeyNote({ savedKeyFor }) };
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

function executionProviderId(input: unknown): string | null | undefined {
  const { providerId, ...extra } = requireInputRecord({ input });
  if (Object.keys(extra).length || (providerId != null && typeof providerId !== "string")) {
    throw new ToolInputError({ message: "The input only accepts an optional providerId." });
  }
  return providerId === "" ? null : providerId;
}

async function clearCliKey({ deps, ctx, surfaces }: { deps: Deps; ctx: ToolExecutionContext; surfaces: ChatDeleteSurfaceDeps }, options: ToolExecutionOptions) {
  const selection = await prepareCliRemoval(deps, ctx.principal.id, ctx.input);
  if (!selection) return { saved: false };
  const decision = await createToolHumanConfirmer({ surfaces })({ ctx, description: {
    description: "", toolId: CLEAR_EXECUTION, errorCode: "EXECUTION_CREDENTIAL_CLEAR", title: "Remove your saved CLI key?",
    details: [{ label: "CLI", value: selection.name }, { label: "Affected providers", value: selection.providers }],
    confirmLabel: "Remove key", humanOnly: true,
  } }, options);
  if (!decision.confirmed) return { ok: false, reason: decision.reason };
  ctx.signal.throwIfAborted();
  await selection.remove();
  ctx.noteDurableChange?.();
  return { saved: false };
}

async function clearExecution({ deps, ctx, surfaces }: { deps: Deps; ctx: ToolExecutionContext; surfaces: ChatDeleteSurfaceDeps }, options: ToolExecutionOptions = {}) {
  await permission({ deps, ctx, name: USE_ASSISTANT });
  if (Object.hasOwn(requireInputRecord({ input: ctx.input }), "agentId")) return clearCliKey({ deps, ctx, surfaces }, options);
  const { adminExecutionCredentialRepo } = deps;
  if (!adminExecutionCredentialRepo) throw new ToolInputError({ message: "Assistant execution settings are unavailable on this server." });
  const scope = { workspaceId: deps.workspaceId, principalId: ctx.principal.id };
  const selected = await getExecutionCredential({ repo: adminExecutionCredentialRepo }, { ...scope, providerId: executionProviderId(ctx.input) });
  // The route treats an already empty selection as success, with no key to remove.
  if (!selected.isSet && !selected.savedKeyFor) return { saved: false };
  const keyProvider = selected.savedKeyFor ?? destinationName({ provider: selected.protocol, baseUrl: selected.baseUrl });
  const decision = await createToolHumanConfirmer({ surfaces })({ ctx, description: {
    // This card has its own copy. The catalog summary is for discovery.
    description: "",
    toolId: CLEAR_EXECUTION, errorCode: "EXECUTION_CREDENTIAL_CLEAR", title: "Remove your saved assistant key?",
    details: [{ label: "Affected assistant", value: "Your assistant" }, ...keyDetails({ provider: keyProvider })], confirmLabel: "Remove key", humanOnly: true,
  } }, options);
  if (!decision.confirmed) return { ok: false, reason: decision.reason };
  ctx.signal.throwIfAborted();
  const ports = executionCredentialClearPorts({ deps: { ...deps, adminExecutionCredentialRepo } });
  const result = await assistantDeleteExecutionCredentialRoute.handle({
    input: {}, context: { id: scope.principalId }, deps: {
      ...ports,
      // An approval stays bound to the selected provider if the operator changes their default.
      clearExecutionCredential: input => ports.clearExecutionCredential({ ...input, providerId: selected.providerId }),
    },
  });
  if (!result.ok) throw new ToolInputError({ message: "Could not remove your saved assistant key." });
  ctx.noteDurableChange?.();
  return { saved: false };
}

async function clearVisitor({ deps, ctx, surfaces }: { deps: Deps; ctx: ToolExecutionContext; surfaces: ChatDeleteSurfaceDeps }, options: ToolExecutionOptions = {}) {
  const authorize = ({ permission: name, entityType }: { permission: string; entityType?: string }) => requireToolPermission({
    authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: name,
  }, { entityType });
  // Scope admission exactly as the admin route does, before presenting the removal card.
  await authorize({ permission: ADMIN_ASSISTANT_PERMISSION, entityType: "assistant-settings" });
  const { siteAssistantCredentialRepo } = deps;
  if (!siteAssistantCredentialRepo) throw new ToolInputError({ message: "Visitor assistant settings are unavailable on this server." });
  const saved = await getSiteAssistantCredential({ repo: siteAssistantCredentialRepo }, { workspaceId: deps.workspaceId });
  const keyProvider = saved.savedKeyFor ?? (saved.isSet ? destinationName(saved) : undefined);
  const decision = await createToolHumanConfirmer({ surfaces })({ ctx, description: {
    // This card has its own copy. The catalog summary is for discovery.
    description: "",
    toolId: CLEAR_VISITOR, errorCode: "VISITOR_CREDENTIAL_CLEAR", title: "Remove the visitor assistant key?",
    details: [{ label: "Affected assistant", value: "Visitor chat" }, ...keyDetails({ provider: keyProvider })], confirmLabel: "Remove key", humanOnly: true,
  } }, options);
  if (!decision.confirmed) return { ok: false, reason: decision.reason };
  ctx.signal.throwIfAborted();
  const result = await assistantDeleteSiteCredentialRoute.handle({
    input: {}, deps: siteCredentialClearPorts({ deps: { ...deps, siteAssistantCredentialRepo } }), authorize,
  });
  if (!result.ok) throw new ToolInputError({ message: "Could not remove the visitor assistant key." });
  ctx.noteDurableChange?.();
  return { saved: false };
}

export function contributeAssistantProviderSettingsTools(_required = {}, _optional = {}): ToolContributor<Deps, ChatDeleteSurfaceDeps> {
  return { domain: DOMAIN, risk, build: (deps, surfaces) => buildDomainRegistrations({
    domain: DOMAIN, catalogModule: "server/runtime/composition/assistant-provider-settings-tools.ts",
    catalog: indexCatalogById({ catalog: assistantProviderSettingsCatalog }), derivedRisk: risk, metadata: assistantProviderSettingsMetadata,
    handlers: {
      [savedProviderConnectionTool.name]: savedProviderConnectionHandler({ deps, surfaces }),
      [EXECUTION]: ctx => saveSettings({ work: () => saveExecution({ deps, ctx }) }),
      [VISITOR]: ctx => saveSettings({ work: () => saveVisitor({ deps, ctx }) }),
      [CLEAR_EXECUTION]: (ctx, options) => clearExecution({ deps, ctx, surfaces }, options),
      [CLEAR_VISITOR]: (ctx, options) => clearVisitor({ deps, ctx, surfaces }, options),
    },
  }) };
}
