import { renderSite as renderSiteWithPorts, type RenderSiteRequired as JiniRenderSiteRequired } from "@jini-ai/cms/public-http/http/site/render-site";
import type { StaticMenuMap } from "../../routes/site/pages/render-context/static-menus.js";
import { renderScriptAssets } from "@jini-ai/cookie-consent/render";
import type { DiscoveredTheme } from "#src/features/theme/index";
import { resolveTemplateId } from "#src/features/theme/render-contract";
import { renderStaticPage } from "#src/features/theme/static-render";
import { injectStaticSiteTitle } from "#src/features/theme/static-render-content";
import { injectSiteAssistantIntoStaticPage } from "./render/site-assistant-mount.js";
import { pageShell } from "./render/document-shell.js";
import { entryContent } from "./render/post-body.js";
import { entryList, productEntryContent, productEntryList } from "./render/components/entry-lists.js";
import { renderBlock } from "./render/blocks.js";
import { renderStaticRegions, renderWidgetRegion } from "./render/content-html.js";
import { siteHeader, siteFooter } from "@jini-ai/cms/public-http/http/site/render/components/layout";
import { EMPTY_INLINE_RESOLVED, EMPTY_MEDIA_TRANSFORM_VERSIONS, EMPTY_MEDIA_ASSET_METADATA } from "@jini-ai/cms/public-http/http/site/render/doc/doc-nodes";

export type RenderSiteRequired = Omit<JiniRenderSiteRequired<StaticMenuMap[string]>,
  "theme" | "footerCredit" | "renderScriptAssets" | "resolveTemplateId" | "resolveLiquidTemplateId" | "resolveHandlebarsTemplateId" |
  "loadLiquidSandbox" | "loadHandlebarsSandbox" | "renderBlock" | "renderStaticPage" | "injectSiteAssistantIntoStaticPage" |
  "entryContent" | "entryList" | "productEntryContent" | "productEntryList" | "pageShell" |
  "siteHeader" | "siteFooter" | "EMPTY_INLINE_RESOLVED" | "EMPTY_MEDIA_TRANSFORM_VERSIONS" | "EMPTY_MEDIA_ASSET_METADATA"
> & { theme: DiscoveredTheme | null; entryBody?: string };

export const renderSite = (required: RenderSiteRequired): Promise<string> => renderSiteWithPorts({
  ...required,
  footerCredit: "powered by Tovu",
  renderScriptAssets,
  resolveTemplateId,
  resolveLiquidTemplateId: ({ route, liquidTemplates }) => resolveTemplateId({ route, templates: liquidTemplates }),
  resolveHandlebarsTemplateId: ({ route, handlebarsTemplates }) => resolveTemplateId({ route, templates: handlebarsTemplates }),
  loadLiquidSandbox: () => import("./worker-sandbox.js"),
  loadHandlebarsSandbox: () => import("./worker-sandbox.js"),
  renderBlock,
  renderStaticPage: input => renderStaticHome({
    ...input, theme: required.theme!,
    renderRegions: html => required.widgets ? renderStaticRegions({ html, regions: required.widgets.regions }) : html,
  }, { siteTitle: required.siteTitle }),
  injectSiteAssistantIntoStaticPage,
  entryContent: ctx => required.entryBody ?? entryContent(ctx),
  entryList,
  productEntryContent,
  productEntryList,
  siteHeader,
  // The built-in fallback has no template block to place the resolved footer.
  siteFooter: (ctx, options) => renderWidgetRegion({ ctx, regionKey: "footer" }) + siteFooter(ctx, options),
  EMPTY_INLINE_RESOLVED,
  EMPTY_MEDIA_TRANSFORM_VERSIONS,
  EMPTY_MEDIA_ASSET_METADATA,
  pageShell: input => pageShell({ ...input, theme: required.theme }),
});

function renderStaticHome(input: Parameters<typeof renderStaticPage>[0], { siteTitle }: { siteTitle: string }): string | undefined {
  const html = renderStaticPage(input);
  return html === null ? undefined : injectStaticSiteTitle({ html, title: siteTitle });
}
