import { isDeepStrictEqual } from "node:util";
import { adaptLegacyAuthorize, requireInputRecord, requireToolPermission, ToolInputError, type AgentToolDefinition, type ToolExecutionContext } from "@jini-ai/core";
import { orFallback, orFallbackSync } from "@jini-ai/core/errors/idioms";
import type { ConnectionTestKind } from "@jini-ai/core/contracts/agents";
import type { HumanConfirmSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { assistantTestConnectionRoute, type TestConnectionFn } from "@jini-ai/cms/admin-http/routes/assistant/test-connection";
import { resolveProbeCredential } from "@jini-ai/cms/admin-http/routes/assistant/stored-credential-probe";
import { supportedProtocolOrReject } from "@jini-ai/cms/admin-http/routes/assistant/execution-shared";
import { ADMIN_ASSISTANT_PERMISSION } from "#src/assistant/index";
import { resolveExecutionCredential } from "#src/assistant/execution-credential-store";
import { approvalToolHandler } from "#src/contracts/core/human-confirm";
import type { RouteDeps } from "#src/server/routes/types";
import { connectionProbeFor } from "./modules/assistant-execution.js";

const SAVED_PROVIDER_CONNECTION_TOOL_ID = "assistant_test_saved_provider_connection";
const PERMISSION = ADMIN_ASSISTANT_PERMISSION;
export const savedProviderConnectionTool: AgentToolDefinition = {
  name: SAVED_PROVIDER_CONNECTION_TOOL_ID, authorization: { permission: PERMISSION },
  description: "Test the selected assistant execution provider using the signed-in operator’s saved credential and saved endpoint. Asks for approval before every probe.",
  sideEffects: "spends-money", inputExample: {},
  inputSchema: { type: "object", additionalProperties: false, properties: {} },
};

export type SavedProviderConnectionDeps = Pick<RouteDeps, "workspaceId" | "authorize" | "siteAssistantSecretSealer">
  & Partial<Pick<RouteDeps, "adminExecutionCredentialRepo">>
  & { testProviderConnection?: Parameters<typeof connectionProbeFor>[0]["deps"]["testProviderConnection"] };

const failureMessages: Record<ConnectionTestKind, string> = {
  success: "The provider returned an unexpected response.",
  auth_failed: "The provider rejected the saved credential.",
  forbidden: "The request was forbidden by the connection guard or provider.",
  not_found_model: "The provider could not find the saved model.",
  invalid_model_id: "The provider rejected the saved model ID.",
  invalid_base_url: "The saved base URL is invalid.",
  rate_limited: "The provider rate-limited the request.",
  upstream_unavailable: "The provider is unavailable.",
  timeout: "The provider connection timed out.",
  unknown: "The provider did not return a valid test response.",
};

function authorizeProbe({ deps, ctx }: { deps: SavedProviderConnectionDeps; ctx: ToolExecutionContext }) {
  return requireToolPermission({
    authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), principalId: ctx.principal.id,
    workspaceId: deps.workspaceId, permission: PERMISSION,
  }, { entityType: "assistant-execution" });
}

type SavedCredential = NonNullable<Awaited<ReturnType<typeof resolveExecutionCredential>>>;

async function readSelected({ deps, ctx }: { deps: SavedProviderConnectionDeps; ctx: ToolExecutionContext }) {
  const repo = deps.adminExecutionCredentialRepo;
  if (!repo) throw new ToolInputError({ message: "The saved execution provider is unavailable." });
  return resolveExecutionCredential({ deps: { repo, sealer: deps.siteAssistantSecretSealer },
    input: { workspaceId: deps.workspaceId, principalId: ctx.principal.id } });
}

function safeTarget({ saved }: { saved: SavedCredential }) {
  if (!saved.apiKey.trim() || !saved.baseUrl?.trim() || !saved.model?.trim()) {
    throw new ToolInputError({ message: "Save a provider credential, address and model in AI Assistant settings first." });
  }
  const { baseUrl, model, protocol, providerId, apiKey } = saved;
  const provider = providerId || protocol;
  if ([baseUrl, provider, model].some(value => value.includes(apiKey) || value.includes(encodeURIComponent(apiKey)))) {
    throw new ToolInputError({ message: "The saved provider settings contain credential material in a display field. Review them in AI Assistant settings." });
  }
  const supported = orFallbackSync({ work: () => supportedProtocolOrReject({ protocol }), fallback: undefined, step: "Read supported probe protocol" });
  if (!supported) throw new ToolInputError({ message: "Connection testing is unavailable for the saved provider protocol." });
  return { provider, baseUrl, model, protocol: supported };
}

type ProbeTarget = ReturnType<typeof safeTarget>;

function safeProbe({ deps, signal }: { deps: SavedProviderConnectionDeps; signal: AbortSignal }): TestConnectionFn {
  const test = connectionProbeFor({ deps });
  return async (request, options) => {
    signal.throwIfAborted();
    // The transport failure and any provider body may contain credential material.
    const result = await orFallback({ work: () => test(request, { ...options, signal }), fallback: undefined, step: "Test saved provider connection" });
    if (!result) return { ok: false, kind: "unknown", detail: "The provider probe could not complete." };
    return { ok: result.ok, kind: result.ok ? "success" : result.kind,
      detail: result.ok ? "Connection succeeded." : failureMessages[result.kind] ?? failureMessages.unknown };
  };
}

async function runProbe({ deps, ctx, prepared }: {
  deps: SavedProviderConnectionDeps; ctx: ToolExecutionContext;
  prepared: { target: ProbeTarget; saved: SavedCredential };
}) {
  await authorizeProbe({ deps, ctx });
  const current = await readSelected({ deps, ctx });
  if (!current || !isDeepStrictEqual(current, prepared.saved)) {
    throw new ToolInputError({ message: "The selected provider settings changed. Review them and request a new test." });
  }
  const { baseUrl, model, protocol } = prepared.target;
  const result = await assistantTestConnectionRoute.handle({
    input: { baseUrl, model, protocol, typedKey: "", apiVersion: undefined, useAdminStoredCredential: true, useStoredCredential: false },
    context: { id: ctx.principal.id },
    deps: { manageAssistantPermission: PERMISSION, testConnection: safeProbe({ deps, signal: ctx.signal }),
      resolveProbeCredential: input => resolveProbeCredential({
        input, openAdmin: async () => current, openSite: async () => null,
        subjects: { admin: "saved execution credential", site: "site assistant credential" },
      }),
    },
    authorize: () => authorizeProbe({ deps, ctx }),
  });
  return result.ok ? result.value : { ok: false, message: "The provider probe could not complete." };
}

/** Each outbound probe uses the saved snapshot reviewed in the card. */
export function savedProviderConnectionHandler({ deps, surfaces }: {
  deps: SavedProviderConnectionDeps; surfaces: HumanConfirmSurfaceDeps;
}, _optional = {}) {
  return approvalToolHandler({ surfaces,
    prepare: async ({ ctx }) => {
      await authorizeProbe({ deps, ctx });
      if (Object.keys(requireInputRecord({ input: ctx.input })).length) {
        throw new ToolInputError({ message: "This tool uses the saved provider settings and accepts no input fields." });
      }
      const saved = await readSelected({ deps, ctx });
      if (!saved) throw new ToolInputError({ message: "No usable execution credential is saved." });
      return { saved, target: safeTarget({ saved }) };
    },
    describe: ({ prepared: { target } }) => ({
      toolId: SAVED_PROVIDER_CONNECTION_TOOL_ID, errorCode: "SAVED_PROVIDER_CONNECTION", humanOnly: true,
      title: "Test the saved AI provider connection?", confirmLabel: "Test connection",
      description: "This sends a test request to the saved provider using your saved credential.",
      details: [{ label: "Provider", value: target.provider }, { label: "Address", value: target.baseUrl }, { label: "Model", value: target.model }],
    }),
    run: ({ ctx, prepared }) => runProbe({ deps, ctx, prepared }),
  }, { batch: false, declined: ({ reason }) => ({ ok: false, reason }) });
}
