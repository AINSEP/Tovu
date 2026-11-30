import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { buildWidgetInstanceFieldsJson, resolvePageWidgets } from "@jini-ai/cms/widgets";
import { CORE_PUBLIC_TRANSFORM_NAME } from "@jini-ai/cms/media/site/bootstrap";
import { renderDocNode } from "#src/server/inbound/public-http/http/site/render/content-html";
import { createRouteDeps } from "../app.js";

test("the memory app's gallery resolver reads its composed media and deferred public transform", async () => {
  const deps = createRouteDeps();
  await Promise.all([deps.pluginRuntimeReady, deps.settingsReady, deps.seoReady]);
  const workspaceId = deps.workspaceId, now = "2026-11-29T12:00:00.000Z";
  await deps.mediaRepo.save({ id: "gallery-photo", workspaceId, slug: "memory-gallery-photo", title: "Photo",
    alt: "Stored alt", caption: "", credit: "", source: { sha256: "b".repeat(64) }, status: "active",
    createdAt: now, updatedAt: now, version: 1, width: 1200, height: 800, cssClass: null, htmlAttributes: null });
  await deps.transformDefinitionRepo.insert({ id: "gallery-public", workspaceId, name: CORE_PUBLIC_TRANSFORM_NAME,
    version: 7, params: { format: "webp" }, owner: "core", createdAt: now });
  const config = { images: [{ mediaId: "gallery-photo", alt: "Authored photo alt", caption: "Memory photo caption" }],
    layout: "carousel", columns: 3, aspectRatio: "16/9" };
  await deps.entryRepo.save({ id: "memory-gallery", workspaceId, type: "widget", slug: "memory-gallery", title: "Gallery",
    status: "draft", bodyJson: null, fieldsJson: buildWidgetInstanceFieldsJson({ payload: { widgetType: "gallery", status: "active", config } }),
    publishedAt: null, createdAt: now, updatedAt: now, version: 1 });
  const node = { type: "widgetEmbed", attrs: { placementId: "gallery-placement", widgetEntryId: "memory-gallery" } };

  // Use the resolver installed by createRouteDeps; hand-wiring it here would hide a broken deferred binding.
  const widgets = await resolvePageWidgets({ deps: { entryRepo: deps.entryRepo, bindingRepo: deps.widgetBindingRepo },
    input: { workspaceId, pageBodyJson: { type: "doc", content: [node] }, resolvedRegions: [] } });

  assert.equal(widgets.inlineResolved.get("gallery-placement")?.componentId, "gallery");
  const html = renderDocNode({ node }, { inlineResolved: widgets.inlineResolved });
  assert.equal((html.match(/<img\b/g) ?? []).length, 1);
  assert.match(html, /src="\/m\/memory-gallery-photo\/public\.v7\/image\.jpg\?v=bbbbbbbbbbbb"/);
  assert.match(html, /alt="Authored photo alt"/);
  assert.match(html, /<figcaption>Memory photo caption<\/figcaption>/);
});
