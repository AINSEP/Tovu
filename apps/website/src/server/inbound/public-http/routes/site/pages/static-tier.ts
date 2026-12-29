import type { SiteChatSelection } from "../../../http/site/site-chat-markup.js";
import type { Request, Response } from "express";
import type { RouteDeps } from "#src/server/routes/types";
import type { PublicPostRecord as PostRecord } from "@jini-ai/cms/posts/post";
// Keep request rendering separate from theme installation, imports, and agent tools.
import { renderStaticPage } from "#src/features/theme/static-render";
import { injectStaticSiteTitle, SITE_TITLE_ATTRIBUTE } from "#src/features/theme/static-render-content";
import { type StaticFeaturedImage } from "#src/features/theme/index";
import type { DiscoveredTheme } from "#src/features/theme/theme";
import { expandPartials, scanEmbedMarkers } from "@jini-ai/cms/widgets/markers";
import { resolvePageWidgets } from "@jini-ai/cms/widgets";
import { DEFAULT_THEME_SLOTS } from "@jini-ai/cms/themes/theme-slots";
import { markersOfType, COLLECTION_MARKER_TYPE } from "@jini-ai/cms/widgets/markers";
import { collectionMarkerKey, splitCollectionMarkerInner, renderEntryList, listingBatchPath, listingKeyOfAttributes, readListingBatch, renderListingMore } from "@jini-ai/cms/listing";
import { parseCollectionListConfig, humanizeFieldName } from "@jini-ai/cms/entries/site/public-list";
import { formatDateLabel, resolveSiteTimeZoneSafely } from "@jini-ai/cms/widgets/date-label";
import { resolveHtmlPageEmbeds } from "@jini-ai/cms/widgets/html";
import { entryPublicPath } from "#src/features/entries/public-pages";
import { renderHtmlPageBody } from "../../../http/site/render/page-body.js";
import { renderStaticRegions } from "../../../http/site/render/content-html.js";
import { injectSiteAssistantIntoStaticPage } from "../../../http/site/render/site-assistant-mount.js";
import type { TemplateRenderDeps, SiteRequestDeps, PostPreviewsAccess } from "./render-context/deps.js";
import { resolveSiteTitleForRender, htmlEmbedHostDeps } from "./render-context/site-title.js";
import { resolveStaticMenusForRender, type StaticMenuMap } from "./render-context/static-menus.js";
import { resolvePostPreviewsForRender } from "./render-context/post-previews.js";
import { resolveCollectionListsForRender, type CollectionListsCollaborators } from "@jini-ai/cms/public-http/routes/site/pages/render-context/collection-lists";
import { warnCollectionLists } from "#src/server/runtime/composition/collection-list-warnings";
import { ENTRY_LIST_ATTRIBUTE } from "#src/features/theme/entry-list-markup";
import { readPageResourceConsent, resolvePerVisitorResponse, sendPublicPage } from "./response.js";
import { finishStaticTierDocument as finishStaticDocument, serveStaticThemeIndex as serveIndex, staticThemeScripts } from "@jini-ai/cms/public-http/routes/site/pages/static-tier";

/** The CMS domain functions collection-marker resolution is injected with, bound once from their public subpaths. */
const COLLECTION_LIST_COLLABORATORS: CollectionListsCollaborators = {
  listing: { collectionMarkerKey, splitCollectionMarkerInner, renderEntryList, listingBatchPath, listingKeyOfAttributes, readListingBatch, renderListingMore },
  markers: { markersOfType, COLLECTION_MARKER_TYPE },
  entries: {
    parseCollectionListConfig, humanizeFieldName,
    entryPublicHref: ({ _typeKey, _slug }: { _typeKey: string; _slug: string }) => entryPublicPath({ type: _typeKey, slug: _slug }),
  },
  dates: { formatDateLabel, resolveSiteTimeZoneSafely },
};

/** Resolve theme regions after partial expansion, before the page-body embed pass. */
export async function prepareStaticThemeMarkup({ deps, theme, html }: {
  deps: TemplateRenderDeps; theme: DiscoveredTheme; html: string;
}): Promise<string> {
  const expanded = await bindStaticSiteTitle({ deps, html: expandPartials({ defaultSlots: DEFAULT_THEME_SLOTS, html, theme }) });
  const declared = theme.manifest.regions;
  if (!declared?.length) return expanded;

  const scan = scanEmbedMarkers({ html: expanded });
  const keys = new Set(scan.markers.filter(marker => marker.type === "region").map(marker => marker.config.key));
  if (!keys.size) return expanded;
  const resolvedRegions = declared.filter(key => keys.has(key));
  const widgets = deps.widgetBindingRepo && resolvedRegions.length ? await resolvePageWidgets({
    deps: { bindingRepo: deps.widgetBindingRepo, entryRepo: deps.entryRepo },
    input: { workspaceId: deps.workspaceId, resolvedRegions },
  }) : undefined;

  return renderStaticRegions({ html: expanded, regions: widgets?.regions ?? {}, scan });
}

/** Only opted-in theme markup needs a title read. Older preview bindings can keep the authored text. */
async function bindStaticSiteTitle({ deps, html }: { deps: TemplateRenderDeps; html: string }, _optional = {}): Promise<string> {
  if (!html.includes(SITE_TITLE_ATTRIBUTE)) return html;
  const { workspaceId, settingsRepo, siteTitlePreservationStore, workspaceRepo, siteDisplayName } = deps;
  if (!settingsRepo || !siteTitlePreservationStore || !workspaceRepo || !siteDisplayName) return html;
  const title = await resolveSiteTitleForRender({ workspaceId, settingsRepo, siteTitlePreservationStore, workspaceRepo, siteDisplayName });
  return injectStaticSiteTitle({ html, title });
}

export const finishStaticTierDocument = async (
  { deps, input: { theme, pageId, html, currentPath, staticMenus, postPreviewsAccess, featuredImage, postAuthor } }: { deps: TemplateRenderDeps; input: StaticTierDocumentInput },
  _optional: Record<string, never> = {}
): Promise<string> => finishStaticDocument({ deps: {
    DEFAULT_THEME_SLOTS,
    expandPartials: ({ html }) => html, // Already expanded with its widget regions below.
    resolveHtmlPageEmbeds: ({ html }) => resolveHtmlPageEmbeds({
      deps: htmlEmbedHostDeps({ deps }),
      input: { workspaceId: deps.workspaceId, html },
    }),
    renderHtmlPageBody,
    resolveStaticMenusForRender: ({ currentPath }, optional) => resolveStaticMenusForRender({ deps, theme, currentPath }, optional),
    resolvePostPreviewsForRender: ({ pageHtml, pagePath, postPreviewsAccess }) => resolvePostPreviewsForRender({ deps, memberAccessResolver: postPreviewsAccess.resolver, memberContext: postPreviewsAccess.context, pageHtml, pagePath }),
    resolveCollectionListsForRender: ({ html, pagePath }) => resolveCollectionListsForRender({ deps: { ...deps, entryListAttribute: ENTRY_LIST_ATTRIBUTE, collaborators: COLLECTION_LIST_COLLABORATORS, warn: warnCollectionLists }, html, pagePath }),
    renderStaticPage: (required) => renderStaticPage({ theme, ...required }),
    staticThemeScripts: () => staticThemeScripts({ theme }),
    get documentAssets() { return deps.documentAssets; },
  }, input: { pageId, html: await prepareStaticThemeMarkup({ deps, theme, html }), currentPath, staticMenus, postPreviewsAccess, featuredImage, postAuthor } });

/** Render the theme's error document with the same raw-resource policy as ordinary pages. */
export async function finishThemedNotFound({ req, res, deps, input }: {
  req: Request; res: Response; deps: RouteDeps; input: StaticTierDocumentInput;
}, _options = {}): Promise<string> {
  const html = await finishStaticTierDocument({ deps, input });
  const page = await readPageResourceConsent({ req, deps, html });
  // A shared cache could replay the visitor's consent-dependent 404 to another visitor.
  if (page.varies) res.set("Cache-Control", "private, no-store");
  return page.html;
}

/** What {@link finishStaticTierDocument} finishes: one static-tier page of `theme`, and who is asking. */
interface StaticTierDocumentInput {
  readonly theme: DiscoveredTheme;
  readonly pageId: string;
  readonly html: string;
  readonly currentPath: string;
  readonly staticMenus: StaticMenuMap | undefined;
  readonly postPreviewsAccess?: PostPreviewsAccess;
  /** The rendered post's featured image for a `{"type":"featured-image"}` marker (2026-10-05);
   *  omitted on every surface that is not a post, which removes the marker. */
  readonly featuredImage?: StaticFeaturedImage | null;
  readonly postAuthor?: Pick<PostRecord, "id" | "slug" | "author" | "showAuthor">;
}

/** `GET /` through a static theme's own `index.html` (see the E4 note at the call site). */
export const serveStaticThemeIndex = ({ req, res, deps, theme, staticMenus, extraHead, siteAssistantEnabled, access }: {
  req: Request; res: Response; deps: SiteRequestDeps; theme: DiscoveredTheme & { pages: { index: string } };
  staticMenus: StaticMenuMap; extraHead: string; siteAssistantEnabled: SiteChatSelection; access: PostPreviewsAccess;
}): Promise<void> => serveIndex({
  theme, staticMenus, extraHead, siteAssistantEnabled, access, pageId: "index", currentPath: "/",
  title: () => resolveSiteTitleForRender(deps, { preserveAuthoredFallback: true }),
  finish: (required, optional) => finishStaticTierDocument({ deps, ...required }, optional),
  chat: injectSiteAssistantIntoStaticPage,
  perVisitor: () => resolvePerVisitorResponse({ req, res }), send: required => sendPublicPage({ req, res, deps, ...required }),
});
