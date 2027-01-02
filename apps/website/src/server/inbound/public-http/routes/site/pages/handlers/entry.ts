import { renderBreadcrumbs } from "../../../../http/site/breadcrumbs.js";
/**
 * @file `GET /<content type>/<slug>`: one published collection entry's own page, rendered the way a
 * post is (theme template or generic page, SEO head, redirects, themed 404).
 */
import type { NextFunction, Request, Response } from "express";
import { handlePostNotFoundOnSlugRoute, handleSlugRouteError } from "@jini-ai/cms/public-http/routes/site/pages/handlers/post-not-found";
import { tryRedirectPhase } from "@jini-ai/cms/public-http/routes/site/pages/redirect-phase";
import { captureVisitorEvent } from "@jini-ai/analytics/site/visitor-analytics";
import { findEntryPage, toEntryPageRecord, type EntryPage } from "#src/features/entries/public-pages";
import { resolveActiveTheme } from "#src/features/theme/active-theme";
import { resolveTemplateBranchChoice } from "#src/features/theme/static-template-choice";
import type { DiscoveredTheme } from "#src/features/theme/theme";
import { NO_THEME_ID } from "#src/contracts/core/theme-ids";
import { runPostContentPhase, runPreContentPhase } from "#src/platform/routing/index";
import { visitorRenderFailure } from "#src/server/inbound/shared/visitor-failure";
import type { RouteDeps, RouteRegistrar } from "#src/server/routes/types";
import { asyncRoute } from "../../../../../../../platform/express/async-route.js";
import { buildExtraHead } from "../extra-head.js";
import { redirectLookupPath } from "../request-policy.js";
import { withListingBatch } from "../listing/listing-batch.js";
import { bindPageRouteContext } from "../render-context/member-access.js";
import { resolveSiteTitleForRender } from "../render-context/site-title.js";
import { resolveStaticMenusForRender, type StaticMenuMap } from "../render-context/static-menus.js";
import { resolvePerVisitorResponse, sendPublicPage } from "../response.js";
import { finishThemedNotFound } from "../static-tier.js";
import { renderViaTemplate } from "../template-render.js";
import { listingBatchNotFound } from "./listing.js";
import { renderGenericPostPage } from "./post.js";
import { sendNoThemesInstalled } from "./virtual-page.js";

type EntryRequest = { req: Request; res: Response; deps: RouteDeps };
type ThemedRequest = EntryRequest & { theme: DiscoveredTheme | null; staticMenus: StaticMenuMap | undefined };

function redirect({ req, res, deps }: EntryRequest, { phase }: { phase: "pre_content" | "post_content" }): Promise<boolean> {
  return tryRedirectPhase({ phase, path: redirectLookupPath({ req }), workspaceId: deps.workspaceId, res, routing: { runPreContentPhase, runPostContentPhase } });
}

/** A draft, trashed or unknown entry of a real content type: the same answer a missing post gets. */
function sendEntryNotFound({ req, res, deps, theme, staticMenus }: ThemedRequest): Promise<void> {
  return handlePostNotFoundOnSlugRoute({
    redirect: () => redirect({ req, res, deps }, { phase: "post_content" }),
    theme, currentPath: req.path, staticMenus, finishStaticTierDocument: input => finishThemedNotFound({ req, res, deps, input }),
    recordNotFound: () => void captureVisitorEvent({ deps, request: req, name: "site_not_found", properties: { routeTemplate: "/:typeKey/:slug" } }),
    fallbackHtml: "<h1>404 — page not found</h1><p><a href='/'>Home</a></p>", send: reply => void res.status(reply.status).type("html").send(reply.html),
  });
}

async function renderEntryPage({ req, res, deps, theme, staticMenus, page }: ThemedRequest & { page: EntryPage }): Promise<string> {
  const post = toEntryPageRecord({ entry: page.entry, contentType: page.contentType });
  const ports = bindPageRouteContext({ deps, req, res });
  const siteAssistantEnabled = await ports.resolveSiteAssistantWidgetForRequest();
  const resolver = ports.createMemberAccessResolver();
  const context = await ports.resolveMemberContextForRequest({ resolver });
  if (theme && resolveTemplateBranchChoice({ theme, post }).kind === "as-chosen") {
    const siteTitle = await resolveSiteTitleForRender(deps);
    const extraHead = await buildExtraHead({ deps, route: "post", siteTitle, post }, { publicPath: page.path });
    const html = await renderViaTemplate({ deps, theme, post, staticMenus }, {
      pendingBodyJson: post.bodyJson, extraHead, siteAssistantEnabled, postPreviewsAccess: { resolver, context }, publicPath: page.path,
    });
    return renderBreadcrumbs({ deps, post, html, publicPath: page.path });
  }
  const { posts } = await ports.listPublishedPosts();
  const visiblePosts = ports.filterVisiblePosts({ resolver, posts, context });
  return renderGenericPostPage({ deps, theme, post, posts: visiblePosts, siteAssistantEnabled }, { publicPath: page.path });
}

/** Resolves the theme and menus both answers need, then sends the entry or its 404. */
async function sendEntry({ req, res, deps, page }: EntryRequest & { page: EntryPage | "missing" }): Promise<void> {
  const activeThemeId = await bindPageRouteContext({ deps, req, res }).resolveRenderThemeId();
  const resolved = resolveActiveTheme({ deps, activeThemeId });
  if (resolved === null) return sendNoThemesInstalled(res);
  const theme = resolved === NO_THEME_ID ? null : resolved as DiscoveredTheme;
  const staticMenus = await resolveStaticMenusForRender({ deps, theme, currentPath: req.path });
  if (page === "missing") return sendEntryNotFound({ req, res, deps, theme, staticMenus });
  const perVisitor = resolvePerVisitorResponse({ req, res });
  const html = await renderEntryPage({ req, res, deps, theme, staticMenus, page });
  return sendPublicPage({ req, res, deps, html, perVisitor });
}

async function serveEntryPage({ req, res, deps, next }: EntryRequest & { next: NextFunction }): Promise<void> {
  const fault = visitorRenderFailure({ req, res, operation: "public.entry.render" });
  try {
    const page = await findEntryPage({
      entryRepo: deps.entryRepo, contentTypeRepo: deps.contentTypeRepo, workspaceId: deps.workspaceId,
      type: String(req.params.typeKey), slug: String(req.params.slug),
    });
    if (page === null) return next();
    if (await redirect({ req, res, deps }, { phase: "pre_content" })) return undefined;
    await sendEntry({ req, res, deps, page });
  } catch (err) {
    await handleSlugRouteError({
      err, listing: () => listingBatchNotFound({ req, res, next, workspaceId: deps.workspaceId }),
      missing: async () => void res.status(404).type("html").send("<h1>404 — page not found</h1>"),
      report: fault.reportFault, sendFault: fault.sendFault,
    });
  }
  return undefined;
}

export const registerEntryRoute: RouteRegistrar = ({ app, deps: appDeps }, _options = {}) =>
  void app.get("/:typeKey/:slug", asyncRoute({ handler: (req, res, next) => serveEntryPage({ req, res, next, deps: withListingBatch({ deps: appDeps, req }) }) }));
