import { substituteMarkers, withInnerContentFinal, scanEmbedMarkers } from "@jini-ai/cms/widgets/markers";
import type { ResolvePageWidgetsResult } from "@jini-ai/cms/widgets";
import { renderWidgetIr } from "./content-html.js";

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
