import { urlNotifier } from "#src/features/agent-plugins/url-notifier";
import { urlNotificationSite } from "#src/features/seo/index";
import { asyncRoute } from "#src/platform/express/async-route";
import type { RouteRegistrar } from "#src/server/routes/types";

/**
 * The public file that proves to the notified search service that this site sent a change. It must come
 * before the site's `/:slug` catch-all. Composition mounts it because public page routes load neither
 * the SEO feature nor the bundled plugins.
 * @complexity One setting and origin read per request for a key-shaped path; other paths never match.
 */
export const registerUrlNotificationKey: RouteRegistrar = ({ app, deps }, _options = {}) => {
  app.get(/^\/[a-f0-9]{64}\.txt$/, asyncRoute({ handler: async (req, res, next) => {
    const site = await urlNotificationSite(deps, urlNotifier());
    if (!site || req.path !== "/" + site.key + ".txt") return next();
    res.type("text/plain").send(site.key);
  } }));
};
