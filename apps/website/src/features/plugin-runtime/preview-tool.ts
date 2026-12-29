import { pluginPreviewMetadata as metadata } from "#src/contracts/core/tool-metadata/index";
import {
  adaptLegacyAuthorize, buildDomainRegistrations, indexCatalogById, refuseUnexpectedKeys, requireInputRecord, requireString, requireToolPermission, ToolInputError,
  type AgentToolDefinition, type DerivedRiskByToolId, type ToolContributor, type ToolExecutionContext, type ToolRegistration,
} from "@jini-ai/core";
import type { AuthorizeFn } from "@jini-ai/core/contracts/events";
import { pluginPreviewStatusRoute, type PluginPreviewRouteDeps } from "@jini-ai/cms/admin-http/routes/plugins/preview";
import { RouteRefusalError } from "@jini-ai/core/errors/route-refusal";
import { PluginHookFailedError } from "@jini-ai/plugins/host";
import { toModelFacingPluginHookError } from "@jini-ai/plugins/host/hook-refusals";
import type { PluginBeforeSavePreview } from "./host-binding.js";

/**
 * @file The chat form of a plugin's "Preview" on a draft: what one enabled plugin's before-save step
 * would add. Nothing is saved.
 */

export interface PluginPreviewToolDeps extends Pick<PluginPreviewRouteDeps, "discoverPlugins" | "pluginActivationRepo"> {
  readonly workspaceId: string;
  readonly authorize: AuthorizeFn;
  readonly previewPluginBeforeSave: PluginBeforeSavePreview;
}

const STATUS = "plugins_get_preview_status";
const PREVIEW = "plugins_preview_before_save";
const PERMISSION = "content.write";
const text = { type: "string" } as const;

export const pluginPreviewCatalog: readonly AgentToolDefinition[] = [
  { name: STATUS, sideEffects: "none", authorization: { permission: PERMISSION },
    description: "Check whether an installed plugin is enabled for draft previews, without running the plugin.",
    inputExample: { pluginId: "content-analyzer" },
    inputSchema: { type: "object", additionalProperties: false, required: ["pluginId"], properties: { pluginId: text } } },
  { name: PREVIEW, sideEffects: "none", authorization: { permission: PERMISSION },
    description: "Show the fields one enabled plugin would add to a draft when it is saved, without saving anything. bodyJson is the draft's document, as the content tools return it.",
    inputExample: { pluginId: "my-plugin", title: "Draft title", bodyJson: {} },
    inputSchema: { type: "object", additionalProperties: false, required: ["pluginId", "title", "bodyJson"], properties: {
      pluginId: text, title: text, bodyJson: { type: "object" }, postId: text, slug: text, metaDescription: text,
    } } },
];
export const pluginPreviewRisk: DerivedRiskByToolId = new Map([[PREVIEW, "none"], [STATUS, "none"]]);

function optionalText({ input, key }: { input: Record<string, unknown>; key: string }, _optional = {}): string | undefined {
  return input[key] === undefined ? undefined : requireString({ input, key });
}

function readDraft(input: Record<string, unknown>, workspaceId: string) {
  const { bodyJson } = input;
  if (typeof bodyJson !== "object" || bodyJson === null || Array.isArray(bodyJson)) throw new ToolInputError({ message: "bodyJson must be the draft's document object." });
  const metaDescription = optionalText({ input, key: "metaDescription" });
  return {
    id: optionalText({ input, key: "postId" }) ?? "preview", workspaceId, title: requireString({ input, key: "title" }),
    slug: optionalText({ input, key: "slug" }) ?? "", status: "draft" as const, bodyJson: bodyJson as Record<string, unknown>, ext: {},
    ...(metaDescription === undefined ? {} : { metaDescription }),
  };
}

async function preview({ deps, ctx }: { deps: PluginPreviewToolDeps; ctx: ToolExecutionContext }, _optional = {}) {
  const input = requireInputRecord({ input: ctx.input });
  refuseUnexpectedKeys({ input, allowed: ["pluginId", "title", "bodyJson", "postId", "slug", "metaDescription"] });
  await requireToolPermission(
    { authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: PERMISSION },
    { entityType: "plugin" },
  );
  const pluginId = requireString({ input, key: "pluginId" });
  try {
    const fields = await deps.previewPluginBeforeSave(pluginId, readDraft(input, deps.workspaceId));
    if (fields === null) throw new ToolInputError({ message: `Plugin '${pluginId}' is not enabled, so it has nothing to preview.` });
    return { pluginId, fields };
  } catch (error) {
    // The plugin's own error text stays out of the result, as on the screen.
    throw toModelFacingPluginHookError({ err: error });
  }
}

async function previewStatus({ deps, ctx }: { deps: PluginPreviewToolDeps; ctx: ToolExecutionContext }) {
  const input = requireInputRecord({ input: ctx.input });
  refuseUnexpectedKeys({ input, allowed: ["pluginId"] });
  const pluginId = requireString({ input, key: "pluginId" });
  try {
    const result = await pluginPreviewStatusRoute.handle({
      input: { pluginId },
      deps: { ...deps, hookFailedError: PluginHookFailedError, pluginHookFailedBody: () => ({ error: "Could not read plugin preview status." }) },
      // The editor's route checks the workspace's content.write grant before listing plugins.
      authorize: ({ permission }) => requireToolPermission({
        authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission,
      }),
    });
    if (result.ok) return result.value;
  } catch (error) {
    if (!(error instanceof RouteRefusalError)) throw error;
    // Keep the route cause for diagnostics while returning a fixed refusal to chat.
    const message = error.response.status === 404 ? "The plugin was not found." : "Could not read plugin preview status.";
    throw new ToolInputError({ message }, { cause: error });
  }
  throw new ToolInputError({ message: "Could not read plugin preview status." });
}

export function buildPluginPreviewRegistrations(deps: PluginPreviewToolDeps, _optional = {}): ToolRegistration[] {
  return buildDomainRegistrations({
    domain: "plugin-preview", catalogModule: "features/plugin-runtime/preview-tool.ts", metadata,
    catalog: indexCatalogById({ catalog: pluginPreviewCatalog }), derivedRisk: pluginPreviewRisk,
    handlers: { [PREVIEW]: ctx => preview({ deps, ctx }), [STATUS]: ctx => previewStatus({ deps, ctx }) },
  });
}

export function contributePluginPreviewTools(_required: Record<string, never> = {}, _optional = {}): ToolContributor<PluginPreviewToolDeps, unknown> {
  return { domain: "plugin-preview", build: deps => buildPluginPreviewRegistrations(deps), risk: pluginPreviewRisk };
}
