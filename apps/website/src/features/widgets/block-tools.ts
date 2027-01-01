import { requireInputRecord, requireNumber, requireObject, requireString, ToolInputError,
  type ToolDescriptor, type ToolExecutionContext, type ToolHandler } from "@jini-ai/core";
import type { PagesHtmlDocumentStoreFactory } from "@jini-ai/core/contracts/site/page-html-store";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/cms/core";
import { PAGES_EDIT_HTML_PERMISSION } from "../../contracts/core/page-html-permission.js";
import { buildWidgetsDeps, type WidgetsRouteDeps } from "./deps.js";
import { saveBlock, separateBlock, separateHtmlBlock } from "./reusable-blocks.js";

export type BlockToolDeps = WidgetsRouteDeps & {
  pagesHtmlStore?: PagesHtmlDocumentStoreFactory;
};

const saveHelp = "Set reusableBlock to true with widgetType media and config {mode:html, html} to save selected HTML as a named reusable block.";
const insertHelp = `Append a widget to rich text or make one existing reusable block placement independent.
Use when: Insert a saved widget, or separate one copy without changing its siblings.
Arguments: Supply the current host version and widget id. Omit separate to append to rich text. To separate in place, give separate.placementId for rich text or separate.occurrence for HTML.
Returns: entryVersion and, for rich text, placementId. A separate rich-text copy also returns its instance.
Side effects: Updates the host. Separation creates a new widget for rich text or inlines a media marker for HTML.
Fails when: The version is stale, the target is invalid or you lack permission.`;

export function blockDescriptor(descriptor: ToolDescriptor): ToolDescriptor {
  if (!["widgets_create_instance", "widgets_insert_embed"].includes(descriptor.id)) return descriptor;
  const schema = structuredClone(descriptor.inputSchema) as { properties: Record<string, object> };
  if (descriptor.id === "widgets_create_instance") {
    schema.properties.reusableBlock = { type: "boolean", description: saveHelp };
    return { ...descriptor, inputSchema: schema, description: descriptor.description + "\n" + saveHelp };
  }
  schema.properties.hostEntryId = { type: "string", description: "The post, page or entry id. HTML pages only support separation by marker occurrence." };
  schema.properties.separate = {
    type: "object", description: "Make exactly one existing placement independent instead of appending.",
    additionalProperties: false, properties: {
      placementId: { type: "string", description: "Rich-text placement id." },
      occurrence: { type: "integer", minimum: 1, description: "HTML marker position, counting all markers from 1." },
    }, oneOf: [{ required: ["placementId"] }, { required: ["occurrence"] }],
  };
  return { ...descriptor, inputSchema: schema, description: insertHelp, purpose: insertHelp.split("\n")[0] };
}

function scope(deps: BlockToolDeps, ctx: ToolExecutionContext) {
  return { workspaceId: deps.workspaceId, actor: { principalId: ctx.principal.id, kind: "agent" as const } };
}

function instanceView({ id, slug, title, status, widgetType, config, version }: Awaited<ReturnType<typeof saveBlock>>["instance"]) {
  return { id, slug, title, status, widgetType, config, version };
}

async function save(deps: BlockToolDeps, ctx: ToolExecutionContext, input: Record<string, unknown>) {
  const config = requireObject({ input, key: "config" });
  if (input.reusableBlock !== true || input.widgetType !== "media" || config.mode !== "html") {
    throw new ToolInputError({ message: saveHelp });
  }
  const title = requireString({ input, key: "title" });
  const { instance } = await saveBlock(buildWidgetsDeps(deps), scope(deps, ctx), title, config.html);
  return { instance: instanceView(instance) };
}

type HtmlTarget = Parameters<typeof separateHtmlBlock>[1];

async function separateHtml(deps: BlockToolDeps, target: HtmlTarget) {
  const { workspaceId, actor: { principalId }, hostEntryId: postId } = target;
  await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }),
    workspaceId, principalId, permission: PAGES_EDIT_HTML_PERMISSION }, { entityType: "post" });
  if (!deps.pagesHtmlStore) throw new ToolInputError({ message: "HTML page editing is unavailable." });
  const html = await separateHtmlBlock(deps, target);
  // Both page stores validate plugin embeds and condition the write on the captured version.
  const store = deps.pagesHtmlStore({ workspaceId, postId, actorId: principalId, actor: { id: principalId, kind: "agent" } });
  await store.ensureHtmlFormat({ seedHtml: html, expectedVersion: target.baseVersion });
  await store.write({ html });
  const page = await deps.postRepo.findById({ workspaceId, id: postId });
  if (!page) throw new ToolInputError({ message: "Page no longer exists." });
  return { entryId: postId, entryVersion: page.version, warnings: store.embedWarnings?.() ?? [] };
}

async function separate(deps: BlockToolDeps, ctx: ToolExecutionContext, input: Record<string, unknown>) {
  const selection = requireObject({ input, key: "separate" });
  const target = { ...scope(deps, ctx), hostEntryId: requireString({ input, key: "hostEntryId" }),
    baseVersion: requireNumber({ input, key: "baseVersion" }), widgetInstanceId: requireString({ input, key: "widgetEntryId" }) };
  if (Object.keys(selection).length !== 1) throw new ToolInputError({ message: "Choose one placement id or occurrence." });
  if ("occurrence" in selection) {
    return separateHtml(deps, { ...target, occurrence: requireNumber({ input: selection, key: "occurrence" }) });
  }
  const placementId = requireString({ input: selection, key: "placementId" });
  const { instance, entryVersion } = await separateBlock(buildWidgetsDeps(deps), { ...target, placementId });
  return { instance: instanceView(instance), entryId: target.hostEntryId, placementId, entryVersion };
}

// Extend the handlers inside the package's plugin refusal and domain error wrappers.
export function blockHandlers(deps: BlockToolDeps, handlers: Record<string, ToolHandler>): Record<string, ToolHandler> {
  const create = handlers.widgets_create_instance;
  const insert = handlers.widgets_insert_embed;
  if (!create || !insert) throw new Error("Missing widget create or insert handler.");
  return {
    ...handlers,
    widgets_create_instance: ctx => {
      const input = requireInputRecord({ input: ctx.input });
      return input.reusableBlock === undefined || input.reusableBlock === false
        ? create(ctx) : save(deps, ctx, input);
    },
    widgets_insert_embed: ctx => {
      const input = requireInputRecord({ input: ctx.input });
      return input.separate === undefined ? insert(ctx) : separate(deps, ctx, input);
    },
  };
}
