import { scanEmbedMarkers, withElementKeptIfAttributed, embedMarkerSnippetFromConfig } from "@jini-ai/cms/widgets/markers";
import type { WidgetsRouteDeps } from "./deps.js";
import type { JsonObject } from "@jini-ai/core/primitives";
import { createWidgetInstance, getWidgetInstance, reorderWidgetEmbeds, requireWidgetPermission,
  WidgetConfigValidationError, WidgetVersionConflictError, type EmbedServiceDeps, type WidgetWriteServiceDeps } from "@jini-ai/cms/widgets";
import { sanitizePageHtml } from "@jini-ai/cms/widgets/html";
import { parseFragment } from "parse5";

export const BLOCK_PREFIX = "reusable-block-";

function invalid(message: string): never {
  throw new WidgetConfigValidationError({ message, fieldErrors: [{ field: "config.html", reason: message }] });
}

// Use the page sanitizer and the existing media resolver. A block is a leaf, so a later edit
// cannot introduce a direct or indirect cycle through a widget or a theme region.
export function blockHtml(html: unknown) {
  if (typeof html !== "string" || !html.trim() || html.length > 65536) invalid("Select up to 65536 characters of page content.");
  const safe = sanitizePageHtml({ html });
  if (!safe.trim()) invalid("Select visible page content.");
  const pending = [...parseFragment(safe).childNodes];
  while (pending.length) {
    const node = pending.pop();
    if (!node || !("attrs" in node)) continue;
    if (node.attrs.some(attr => ["data-embed-config", "data-widget-embed", "data-embed-type"].includes(attr.name))) {
      invalid("Separate nested widgets before saving a block.");
    }
    pending.push(...node.childNodes);
    if ("content" in node) pending.push(...node.content.childNodes);
  }
  return safe;
}

type Actor = { principalId: string; kind: "user" | "agent" };
type Scope = { workspaceId: string; actor: Actor };

export function saveBlock(deps: WidgetWriteServiceDeps, scope: Scope, title: string, html: unknown) {
  if (!title.trim()) invalid("Give this block a name.");
  return createWidgetInstance({ deps, input: {
    ...scope, title, slug: BLOCK_PREFIX + deps.ids.newId(), widgetType: "media",
    config: { mode: "html", html: blockHtml(html) },
  } });
}

function slots(body: JsonObject) {
  const pending = [body];
  const result: JsonObject[] = [];
  while (pending.length) {
    const node = pending.pop();
    if (!node) continue;
    if (node.type === "widgetEmbed") result.push(node.attrs as JsonObject);
    if (Array.isArray(node.content)) pending.push(...[...node.content as JsonObject[]].reverse());
  }
  return result;
}

type Separate = Scope & { hostEntryId: string; placementId: string; baseVersion: number; widgetInstanceId: string };

async function copyTarget(deps: EmbedServiceDeps, input: Separate) {
  const { workspaceId, actor, hostEntryId, placementId, baseVersion } = input;
  await requireWidgetPermission({ authorize: deps.authorize, actor, workspaceId, permission: "widgets.place" });
  const post = await deps.postRepo.findById({ workspaceId, id: hostEntryId });
  if (!post?.bodyJson || deps.host.posts.isTrashed(post)) invalid("Choose a rich-text page or post.");
  if (post.version !== baseVersion) throw new WidgetVersionConflictError({ message: "Reload the page before separating this block.", currentVersion: post.version });
  const body = structuredClone(post.bodyJson);
  const placements = slots(body);
  const matching = placements.filter(item => item.placementId === placementId);
  const target = matching[0];
  if (!target || matching.length !== 1 || target.widgetEntryId !== input.widgetInstanceId) invalid("Choose one existing block placement.");
  return { body, placements, target };
}

export async function separateBlock(deps: EmbedServiceDeps & WidgetWriteServiceDeps, input: Separate) {
  const { workspaceId, actor, widgetInstanceId } = input;
  const { instance } = await getWidgetInstance({ deps, input: { workspaceId, actor, widgetInstanceId } });
  if (instance.id !== widgetInstanceId || !instance.slug.startsWith(BLOCK_PREFIX)) invalid("Choose a reusable block.");
  const { body, placements, target } = await copyTarget(deps, input);
  const config = { ...instance.config, ...target.content as JsonObject };
  const copy = await saveBlock(deps, { workspaceId, actor }, instance.title + " (copy)", config.html);
  target.widgetEntryId = copy.instance.id;
  delete target.content;
  // Reorder owns target checks, host locking, revision, permission, hooks and reference refresh.
  // Its default document regenerates every placement. Preserve the editor's other attributes
  // and placement ids on this version-checked single replacement.
  const posts = deps.host.posts;
  const result = await reorderWidgetEmbeds({
    deps: { ...deps, host: { ...deps.host, posts: { ...posts,
      updatePost: (request, options) => posts.updatePost({ ...request, input: { ...request.input, bodyJson: body } }, options),
    } } },
    input: { ...input, orderedWidgetEntryIds: placements.map(item => String(item.widgetEntryId)) },
  });
  return { ...copy, entryVersion: result.entry.version, placementId: input.placementId };
}

async function currentPageHtml(deps: Pick<WidgetsRouteDeps, "postRepo">, { workspaceId, hostEntryId, baseVersion }: Pick<Separate, "workspaceId" | "hostEntryId" | "baseVersion">) {
  const page = await deps.postRepo.findById({ workspaceId, id: hostEntryId });
  if (page?.bodyFormat !== "html" || !page.bodyHtml || page.deletedAt) invalid("Choose an HTML page.");
  if (page.version !== baseVersion) throw new WidgetVersionConflictError({ message: "Reload the page before separating this block.", currentVersion: page.version });
  return page.bodyHtml;
}

// A standalone media marker keeps local media links live without retaining a widget reference.
// Source offsets let the rest of the authored page survive byte for byte.
export async function separateHtmlBlock(deps: Pick<WidgetsRouteDeps, "entryRepo" | "postRepo" | "authorize">,
  input: Omit<Separate, "placementId"> & { occurrence: number }) {
  const { workspaceId, actor, widgetInstanceId, occurrence } = input;
  const { instance } = await getWidgetInstance({ deps, input: { workspaceId, actor, widgetInstanceId } });
  if (instance.id !== widgetInstanceId || !instance.slug.startsWith(BLOCK_PREFIX)) invalid("Choose a reusable block.");
  const html = await currentPageHtml(deps, input);
  const marker = scanEmbedMarkers({ html }).markers.find(row => row.occurrence === occurrence);
  if (marker?.type !== "widget" || marker.id !== instance.id) invalid("Choose the block marker by id and occurrence.");
  const config = { ...instance.config, ...marker.config.content as JsonObject };
  const inner = embedMarkerSnippetFromConfig({ config: { type: "media", content: { mode: "html", html: blockHtml(config.html) } } });
  return html.slice(0, marker.index) + withElementKeptIfAttributed({ marker, inner }) + html.slice(marker.index + marker.whole.length);
}
