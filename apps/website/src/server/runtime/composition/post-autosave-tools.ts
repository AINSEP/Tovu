import {
  adaptLegacyAuthorize, buildDomainRegistrations, indexCatalogById, requireInputRecord, requireString,
  requireToolPermission, ToolInputError, type AgentToolDefinition, type DerivedRiskByToolId,
  type ToolContributor, type ToolExecutionContext, type ToolExecutionOptions,
} from "@jini-ai/core";
import type { Result } from "@jini-ai/core/contracts/server";
import type { ChatDeleteSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { CONTENT_ENTRY_MAX_BODY_BYTES } from "@jini-ai/cms/admin-http/limits";
import { postAutosaveDeleteRoute, postAutosaveGetRoute, postAutosavePutRoute } from "@jini-ai/cms/admin-http/routes/posts/autosave";
import { createToolHumanConfirmer } from "#src/assistant/tool-approval-policy";
import { adminLiveContentMetadata } from "#src/contracts/core/tool-metadata/admin-live-content";
import { autosavePorts } from "./modules/posts.js";

const DOMAIN = "post-autosave";
// Autosaves belong to both post and page editors and keep the route's lookup and permission scope.
const READ = "content_autosave_read";
const WRITE = "content_autosave_write";
const CLEAR = "content_autosave_clear";
const PERMISSION = "content.write";
const postId = { type: "string", description: "The post or page ID from content_post_search." } as const;
const identify = { type: "object", additionalProperties: false, required: ["postId"], properties: { postId } } as const;
const risk: DerivedRiskByToolId = new Map([[READ, "none"], [WRITE, "mutates-durable-state"], [CLEAR, "deletes-durable-state"]]);

type Deps = Parameters<typeof autosavePorts>[0]["deps"];
export const postAutosaveCatalog = indexCatalogById<AgentToolDefinition>({ catalog: [
  { name: READ, description: "Read the editor's parked autosave for a post or page by ID or slug.", authorization: { permission: PERMISSION }, sideEffects: "none", inputSchema: identify, inputExample: { postId: "example-post" } },
  { name: WRITE, description: "Park an editor draft for recovery without saving or publishing the post. Pass its current version as baseVersion and the matching HTML or document body.", authorization: { permission: PERMISSION }, sideEffects: "mutates-durable-state", inputSchema: {
    ...identify, required: ["postId", "title", "slug", "baseVersion", "bodyFormat"], properties: {
      postId, title: { type: "string" }, slug: { type: "string" }, baseVersion: { type: "number" },
      bodyFormat: { type: "string", enum: ["doc", "html"] }, bodyJson: { type: "object" }, bodyHtml: { type: "string" },
      author: { type: ["string", "null"] }, showAuthor: { type: "boolean" },
    },
  }, inputExample: { postId: "example-post", title: "Draft", slug: "draft", baseVersion: 1, bodyFormat: "html", bodyHtml: "<p>Draft</p>" } },
  { name: CLEAR, description: "Ask the operator to discard a post or page's parked autosave. Pass the post ID from content_post_search.", authorization: { permission: PERMISSION }, sideEffects: "deletes-durable-state", inputSchema: identify, inputExample: { postId: "example-post" } },
] });

function authorizeAutosave({ ports, ctx }: { ports: ReturnType<typeof autosavePorts>; ctx: ToolExecutionContext }) {
  // The HTTP mount drops entity type for this check as well, so a scoped grant cannot widen it.
  return ({ permission }: { permission: string }) => requireToolPermission({
    authorize: adaptLegacyAuthorize({ authorize: ports.authorize }), workspaceId: ports.workspaceId, principalId: ctx.principal.id, permission,
  });
}

function autosaveValue<T>({ result }: { result: Result<T> }): T {
  if (!result.ok) throw new ToolInputError({ message: "The editor's parked draft could not be accessed." });
  return result.value;
}

async function writeAutosave({ ports, ctx }: { ports: ReturnType<typeof autosavePorts>; ctx: ToolExecutionContext }) {
  const input = requireInputRecord({ input: ctx.input });
  const { postId: _postId, ...body } = input;
  // Match the editor mount's cap on the serialized body. The path parameter is outside that budget.
  if (Buffer.byteLength(JSON.stringify(body)) > CONTENT_ENTRY_MAX_BODY_BYTES) throw new ToolInputError({ message: "Content too large to save." });
  const result = await postAutosavePutRoute.handle({
    input: { postId: requireString({ input, key: "postId" }), body }, deps: ports, context: { id: ctx.principal.id },
    authorize: authorizeAutosave({ ports, ctx }),
  }, { signal: ctx.signal });
  const value = autosaveValue({ result });
  if (value.applied) ctx.noteDurableChange?.();
  return value;
}

async function clearAutosave({ ports, ctx, surfaces }: {
  ports: ReturnType<typeof autosavePorts>; ctx: ToolExecutionContext; surfaces: ChatDeleteSurfaceDeps;
}, options: ToolExecutionOptions = {}) {
  const authorize = authorizeAutosave({ ports, ctx });
  await authorize({ permission: PERMISSION });
  const id = requireString({ input: requireInputRecord({ input: ctx.input }), key: "postId" });
  // Resolve the editor's target before approval so renaming a slug cannot change what the click clears.
  const target = await ports.findPostId({ workspaceId: ports.workspaceId, idOrSlug: id });
  const decision = await createToolHumanConfirmer({ surfaces })({ ctx, description: {
    // This card has its own copy. The catalog summary is for discovery.
    description: "",
    toolId: CLEAR, errorCode: "AUTOSAVE_CLEAR", title: "Discard this parked autosave?",
    details: [{ label: "Post or page ID", value: target }], confirmLabel: "Discard autosave", humanOnly: true,
  } }, options);
  if (!decision.confirmed) return { ok: false, reason: decision.reason };
  ctx.signal.throwIfAborted();
  // The handler checks today's permission again. The approved id is fixed even if its row was removed.
  const result = await postAutosaveDeleteRoute.handle({ input: { postId: target }, deps: { ...ports, findPostId: async () => target }, authorize });
  const value = autosaveValue({ result });
  ctx.noteDurableChange?.();
  return value;
}

export function contributePostAutosaveTools(_required = {}, _optional = {}): ToolContributor<Deps, ChatDeleteSurfaceDeps> {
  return { domain: DOMAIN, risk, build: (deps, surfaces) => {
    const ports = autosavePorts({ deps });
    return buildDomainRegistrations({
      domain: DOMAIN, catalogModule: "server/runtime/composition/post-autosave-tools.ts", catalog: postAutosaveCatalog, metadata: adminLiveContentMetadata, derivedRisk: risk,
      handlers: {
        [READ]: async (ctx) => autosaveValue({ result: await postAutosaveGetRoute.handle({
          input: { postId: requireString({ input: requireInputRecord({ input: ctx.input }), key: "postId" }) }, deps: ports,
          authorize: authorizeAutosave({ ports, ctx }),
        }) }),
        [WRITE]: (ctx) => writeAutosave({ ports, ctx }),
        [CLEAR]: (ctx, options) => clearAutosave({ ports, ctx, surfaces }, options),
      },
    });
  } };
}
