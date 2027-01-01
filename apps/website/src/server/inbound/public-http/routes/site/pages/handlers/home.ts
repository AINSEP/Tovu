import type { Tracker } from "@jini-ai/core/contracts/site/diagnostics-observability";
import { visitorRenderFailure } from "#src/server/inbound/shared/visitor-failure";
import { asyncRoute } from "#src/platform/express/async-route";
import { ROOT_SLUG } from "@jini-ai/cms/posts/post";
import { getPublishedPostBySlug } from "@jini-ai/cms/posts/post-read";
import { NO_THEME_ID } from "#src/contracts/core/theme-ids";
import { resolveActiveTheme } from "#src/features/theme/active-theme";
import { renderSite } from "../../../../http/site/render-site.js";
import type { RouteRegistrar } from "#src/server/routes/types";
import { resolveSiteTitleForRender, resolveSiteTimeZoneForRender } from "../render-context/site-title.js";
import { redirectLookupPath } from "../request-policy.js";
import { withListingBatch } from "../listing/listing-batch.js";
import { bindPageRouteContext, decidePostMemberAccess } from "../render-context/member-access.js";
import { resolveWidgetsForRender } from "../render-context/widgets.js";
import { resolveStaticMenusForRender } from "../render-context/static-menus.js";
import { resolveMediaTransformVersionsForRender, resolveMediaAssetMetadataForRender } from "../render-context/media-metadata.js";
import { tryRedirectPhase } from "@jini-ai/cms/public-http/routes/site/pages/redirect-phase";
import { runPostContentPhase, runPreContentPhase } from "#src/platform/routing/index";
import { buildExtraHead } from "../extra-head.js";
import { resolvePerVisitorResponse, sendPublicPage } from "../response.js";
import { serveStaticThemeIndex } from "../static-tier.js";
import { hasStaticThemeIndex } from "@jini-ai/cms/public-http/routes/site/pages/static-tier";
import { serveHomePage } from "@jini-ai/cms/public-http/routes/site/pages/handlers/home";
import { listingBatchNotFound } from "./listing.js";
import { renderTemplateBranchIfEligible, renderGenericPostPage } from "./post.js";
import { sendNoThemesInstalled } from "./virtual-page.js";
import { publicPostRepo } from "#src/features/post/post-read";

/** The page decides which throws are normal fallbacks and reports the rest under the
 * visitor's reference. Throwing inside tracker.trace would save a different ID first. */
async function tracePhase<T>({ tracker, name, run }: { tracker: Tracker; name: string; run: () => T | Promise<T> }): Promise<T> {
  // Keep the original exception local to the page so the span only sees a failure flag.
  let failure: unknown;
  const result = await tracker.trace({ name, run: async span => {
    try { return { ok: true as const, value: await run() }; }
    catch (error) {
      span.setOutcome({ outcome: "failed", failed: true });
      failure = error;
      return { ok: false as const };
    }
  } });
  if (!result.ok) throw failure;
  return result.value;
}

/** `GET /`. */
export const registerHomeRoute: RouteRegistrar = ({ app, deps: appDeps }, _options = {}) =>
  void app.get("/", asyncRoute({ handler: (req, res, next) => {
    const deps = withListingBatch({ deps: appDeps, req });
    return serveHomePage({
      preRedirect: () => tryRedirectPhase({ phase: "pre_content", path: redirectLookupPath({ req }), workspaceId: deps.workspaceId, res, routing: { runPreContentPhase, runPostContentPhase } }), rootPath: "/",
      context: bindPageRouteContext({ deps, req, res }),
      noThemeId: NO_THEME_ID, resolveActiveTheme: ({ activeThemeId }) => resolveActiveTheme({ deps, activeThemeId }), sendNoThemesInstalled: () => sendNoThemesInstalled(res),
      readHomePage: () => tracePhase({ tracker: deps.tracker, name: "public.home.content", run: () =>
        getPublishedPostBySlug({ deps: { repo: publicPostRepo(deps) }, input: { workspaceId: deps.workspaceId, slug: ROOT_SLUG } }) }), decidePostMemberAccess,
      resolveStaticMenusForRender: required => resolveStaticMenusForRender({ deps, ...required }),
      renderTemplateBranchIfEligible: (required, optional) => tracePhase({ tracker: deps.tracker, name: "public.home.template", run: () =>
        renderTemplateBranchIfEligible({ deps, ...required }, optional) }),
      renderGenericPostPage: required => tracePhase({ tracker: deps.tracker, name: "public.home.generic", run: () =>
        renderGenericPostPage({ deps, ...required }) }),
      title: () => resolveSiteTitleForRender(deps),
      // The static index resolves its own regions after expanding partials.
      widgets: async required => hasStaticThemeIndex(required) ? undefined : resolveWidgetsForRender({ deps, ...required }),
      mediaTransformVersions: () => resolveMediaTransformVersionsForRender(deps), extraHead: required => buildExtraHead({ deps, ...required }),
      staticIndex: required => tracePhase({ tracker: deps.tracker, name: "public.home.static_index", run: () =>
        serveStaticThemeIndex({ req, res, deps, ...required }) }),
      timeZone: () => resolveSiteTimeZoneForRender(deps),
      mediaAssetMetadata: (required, optional) => resolveMediaAssetMetadataForRender({ deps, ...required }, optional),
      listingAfter: () => deps.listingBatch?.key === 1 ? deps.listingBatch.after : 0,
      renderSite: required => tracePhase({ tracker: deps.tracker, name: "public.home.default", run: () =>
        renderSite({ renderAssets: deps.documentAssets, ...required }) }),
      perVisitor: () => resolvePerVisitorResponse({ req, res }),
      send: required => tracePhase({ tracker: deps.tracker, name: "public.home.response", run: () => sendPublicPage({ req, res, deps, ...required }) }),
      listingFailure: () => listingBatchNotFound({ req, res, next, workspaceId: deps.workspaceId }),
      ...visitorRenderFailure({ req, res, operation: "public.home.render" }),
    });
  } }));
