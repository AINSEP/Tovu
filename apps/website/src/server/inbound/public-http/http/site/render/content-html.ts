import { createContentHtmlRenderer } from "@jini-ai/cms/public-http/http/site/render/content-html";
import { substituteMarkers, withInnerContentFinal, scanEmbedMarkers } from "@jini-ai/cms/widgets/markers";
import type { WidgetRenderIR, ResolvePageWidgetsResult } from "@jini-ai/cms/widgets";
import { TOVU_DOC_NODE_HOST } from "#src/server/runtime/composition/doc-render-host";
import { TOVU_WIDGET_RENDER_HOST } from "#src/server/runtime/composition/widget-render-host";
import { randomUUID } from "node:crypto";

const renderer = createContentHtmlRenderer({
  docHost: TOVU_DOC_NODE_HOST,
  widgetHost: TOVU_WIDGET_RENDER_HOST,
  taxonomyAttributes: { section: "data-tovu-taxonomy", list: "data-tovu-taxonomy-list", term: "data-tovu-term", label: "data-tovu-term-label" },
  newMarkerToken: () => `DOCMARKER${randomUUID().replace(/-/g, "")}N`,
});

export const renderDocNode = renderer.renderDocNode;
export const renderDocBodyAsPageHtml = renderer.renderDocBodyAsPageHtml;
export const renderWidgetRegion = renderer.renderWidgetRegion;

export function renderWidgetIr(ir: WidgetRenderIR): string {
  return renderer.renderWidgetIr({ ir });
}

/** Consume each region marker once, keeping the authored wrapper around placed widgets. */
export function renderStaticRegions({ html, regions, scan = scanEmbedMarkers({ html }) }: {
  html: string;
  regions: ResolvePageWidgetsResult["regions"];
  scan?: ReturnType<typeof scanEmbedMarkers>;
}): string {
  return substituteMarkers({ html, resolve: marker => {
    if (marker.type !== "region") return undefined;
    const key = marker.config.key;
    const items = typeof key === "string" && Object.hasOwn(regions, key) ? regions[key] : undefined;
    return items?.length ? withInnerContentFinal({ marker, inner: items.map(renderWidgetIr).join("") }) : marker.inner;
  } }, { scan });
}
