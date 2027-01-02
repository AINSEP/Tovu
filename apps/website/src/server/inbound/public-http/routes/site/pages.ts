import { urlNotifier } from "#src/features/agent-plugins/url-notifier";
import { urlNotificationSite } from "#src/features/seo/index";
import { asyncRoute } from "#src/platform/express/async-route";
import { registerTermArchive } from "./term-archive.js";
import type { RouteRegistrar } from "#src/server/routes/types";
import { registerEntryRoute } from "./pages/handlers/entry.js";
import { registerListingRewrites } from "./pages/handlers/listing.js";
import { registerHomeRoute } from "./pages/handlers/home.js";
import { registerNestedPathRoute, registerSlugRoute } from "./pages/handlers/slug-routes.js";

/**
 * Public site: server-rendered home and post pages through the active
 * declarative theme. Registered LAST — GET /:slug handles single-segment
 * pages; unmatched nested public paths consult redirects before the normal 404.
 */
export const registerSiteRoutes: RouteRegistrar = (required, _options = {}) => {
  // The order is the route table: the rewrites first, then `/`, nested paths, `/:slug`.
  registerListingRewrites(required, {});
  registerHomeRoute(required, {});
  registerEntryRoute(required, {});
  registerTermArchive(required, {});
  registerNestedPathRoute(required, {});
  required.app.get(/^\/[a-f0-9]{64}\.txt$/, asyncRoute({ handler: async (req, res, next) => {
    const site = await urlNotificationSite(required.deps, urlNotifier());
    if (!site || req.path !== "/" + site.key + ".txt") return next();
    res.type("text/plain").send(site.key);
  } }));
  registerSlugRoute(required, {});
};
