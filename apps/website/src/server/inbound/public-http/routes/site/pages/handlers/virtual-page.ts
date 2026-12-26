import type { Request, Response } from "express";
import type { PublicPostRecord as PostRecord } from "@jini-ai/cms/posts/post";
import { resolveRenderThemeId } from "@jini-ai/cms/public-http/middleware/render-theme-override";
import { resolveActiveThemeId } from "@jini-ai/cms/presentation/site/active-theme-id";
// Keep request rendering separate from theme installation, imports, and agent tools.
import { resolveTemplateBranchChoice } from "#src/features/theme/static-template-choice";
import { NO_THEME_ID } from "#src/contracts/core/theme-ids";
import { resolveActiveTheme } from "#src/features/theme/active-theme";
import type { DiscoveredTheme } from "#src/features/theme/theme";
import { renderVirtualPage } from "@jini-ai/cms/public-http/routes/site/pages/handlers/virtual-page";
import type { RouteDeps } from "#src/server/routes/types";
import { withListingBatch } from "../listing/listing-batch.js";
import { resolveSiteAssistantWidgetForRequest } from "../render-context/widgets.js";
import { resolveStaticMenusForRender, type StaticMenuMap } from "../render-context/static-menus.js";
import { resolvePerVisitorResponse, sendPublicPage } from "../response.js";
import { renderViaTemplate } from "../template-render.js";
import { renderGenericPostPage } from "./post.js";

/** Sends the shared "no themes installed" 500 both site routes fall back to when
 * `resolveActiveTheme` finds nothing — a workspace with zero discovered themes at all (a fresh
 * boot before the default theme seed, or every theme dir failing to parse). Not a per-request
 * condition either route can recover from, so both `GET /` and `GET /:slug` short-circuit here
 * identically. */
export function sendNoThemesInstalled(res: Response): void {
  res.status(500).type("html").send("<h1>No themes installed</h1>");
}

export async function serveVirtualPage({ req, res, deps, post }: {
  req: Request; res: Response; deps: RouteDeps; post: PostRecord;
}): Promise<void> {
  return renderVirtualPage<StaticMenuMap[string]>({ post, currentPath: () => req.path, deps: {
    withListingBatch: () => (deps = withListingBatch({ deps, req })),
    resolveRenderThemeId: ({ resolveStoredThemeId }) => resolveRenderThemeId({ response: res, resolveStoredThemeId }),
    resolveActiveThemeId: () => resolveActiveThemeId(deps),
    resolveSiteAssistantWidgetForRequest: () => resolveSiteAssistantWidgetForRequest({ request: req, deps }),
    resolveActiveTheme: ({ activeThemeId }) => resolveActiveTheme({ deps, activeThemeId }),
    NO_THEME_ID,
    resolveTemplateBranchChoice: ({ theme, post }) => resolveTemplateBranchChoice({ theme: theme as DiscoveredTheme, post }),
    resolvePerVisitorResponse: () => resolvePerVisitorResponse({ req, res }),
    renderViaTemplate: ({ theme, post, staticMenus }, optional) => renderViaTemplate({ deps, theme: theme as DiscoveredTheme, post, staticMenus }, optional),
    resolveStaticMenusForRender: ({ theme, currentPath }) => resolveStaticMenusForRender({ deps, theme: theme as DiscoveredTheme, currentPath }),
    renderGenericPostPage: ({ theme, post, posts, siteAssistantEnabled }) => renderGenericPostPage({ deps, theme: theme as DiscoveredTheme | null, post, posts, siteAssistantEnabled }),
    sendPublicPage: ({ html, perVisitor }) => sendPublicPage({ req, res, deps, html, perVisitor }),
    sendNoThemesInstalled: () => sendNoThemesInstalled(res),
  } });
}
