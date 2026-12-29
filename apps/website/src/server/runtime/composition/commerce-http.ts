/** Tovu mounts Jini's raw webhook adapter before JSON, then its member/catalog HTTP adapters. */
import express, { type Express, type Request, type Response } from "express";
import { registerPaymentsWebhookRoute } from "@jini-ai/commerce/http";
import { COMMERCE_CHECKOUT_SCRIPT } from "@jini-ai/commerce/checkout-browser";
import type { RouteDeps } from "#src/server/routes/types";
import { registerCommerceRoutes } from "#src/server/inbound/public-http/routes/commerce/purchase";
import { registerProductRoutes } from "#src/server/inbound/public-http/routes/site/products";
import { pageShell } from "#src/server/inbound/public-http/http/site/render/document-shell";
import { resolveRenderThemeId } from "@jini-ai/cms/public-http/middleware/render-theme-override";
import { resolveActiveThemeId } from "@jini-ai/cms/presentation/site/active-theme-id";
import { resolveSiteTitleForRender } from "#src/server/inbound/public-http/routes/site/pages/render-context/site-title";
import { NO_THEME_ID } from "#src/contracts/core/theme-ids";
import { resolveActiveTheme } from "#src/features/theme/active-theme";
import { failureReporterOf, reportServerFailure } from "#src/server/inbound/shared/admin-failure";

/** Raw bytes must reach the signature verifier before the public JSON parser. O(1) mounting. */
export function registerCommerceWebhooks({ app, deps }: { app: Express; deps: RouteDeps }, _optional = {}): void {
  if (!deps.commerce) return;
  if (deps.commerce.registerWebhooks) {
    deps.commerce.registerWebhooks(app, { prefix: "/api" });
    return;
  }
  // Independently supplied route runtimes expose only the receiver port.
  registerPaymentsWebhookRoute({ app, deps: { resolveReceiver: () => deps.commerce?.resolveReceiver() ?? null } }, { prefix: "/api" });
}

/** A provider sends the buyer back with their order ID. They may already have paid, so these answer even with the shop off. */
function isCheckoutReturn({ path, req }: { path: string; req: Request }, _optional = {}): boolean {
  return (path === "/commerce/return" || path === "/commerce/cancel") && typeof req.query.orderId === "string";
}

async function renderCheckoutPage(
  { deps, res, title, body }: { deps: RouteDeps; res: Response; title: string; body: string },
  _optional = {},
): Promise<string> {
  try {
    const [themeId, siteTitle] = await Promise.all([
      resolveRenderThemeId({ response: res, resolveStoredThemeId: () => resolveActiveThemeId(deps) }),
      resolveSiteTitleForRender(deps),
    ]);
    // Payment status remains readable even when no theme is installed.
    const theme = resolveActiveTheme({ deps, activeThemeId: themeId });
    return pageShell({ title: `${title} | ${siteTitle}`, theme: theme === NO_THEME_ID ? null : theme, body });
  } catch (error) {
    // The order lookup and buyer admission already ran. A presentation failure should only remove the branding.
    reportServerFailure({ error, operation: "commerce:checkout-presentation" }, { reporter: failureReporterOf({ res }) });
    return pageShell({ title, theme: null, body });
  }
}

/** Off commerce has no public storefront; payment webhooks keep their separate drain route.
 * @complexity O(1) wiring and one activation/readiness check per storefront request.
 */
export function registerCommerceHttp({ app, deps }: { app: Express; deps: RouteDeps }, _optional = {}): void {
  const commerce = deps.commerce;
  if (!commerce) return;
  // A router, not a second Express app: an app called directly gets its own defaults, so behind a
  // proxy every buyer would share the proxy's address and one rate budget. Requests stay on the host app.
  const storefront = express.Router();
  registerCommerceRoutes({ app: storefront, deps: {
    ...deps, renderCommercePage: ({ res, title, body }) => renderCheckoutPage({ deps, res, title, body }),
  } });
  storefront.get("/commerce/checkout.js", (_req, res) => {
    res.set("Cache-Control", "public, max-age=300").type("text/javascript").send(COMMERCE_CHECKOUT_SCRIPT);
  });
  registerProductRoutes({ app: storefront, deps });
  app.use(async (req, res, next) => {
    // Match the router's case-insensitive paths without changing requested IDs or slugs.
    const requestPath = req.path.toLowerCase();
    // Order APIs keep their own member and write admission, including reads during drain.
    if (requestPath.startsWith("/api/commerce/v1/")) { storefront(req, res, next); return; }
    // The router below ignores one trailing slash, so this gate must too or the route is never reached.
    const productPath = requestPath === "/products" || requestPath.startsWith("/products/");
    const path = requestPath.replace(/\/$/, "");
    if (!productPath && !["/commerce/return", "/commerce/cancel", "/commerce/checkout.js"].includes(path)) { next(); return; }
    try {
      const status = await commerce.storefrontStatus();
      if (!status.active && !isCheckoutReturn({ path, req })) { next(); return; }
      if (productPath && !status.ready) {
        res.status(404).type("html").send("<h1>This shop is not accepting purchases.</h1>"); return;
      }
      res.locals.commerceStatus = status;
      storefront(req, res, next);
    } catch (error) {
      const { errorId } = reportServerFailure({ error, operation: "commerce:storefront" }, { reporter: failureReporterOf({ res }) });
      res.status(503).type("html").send(`<h1>The shop catalog is temporarily unavailable.</h1><p>Please try again shortly.</p><p>Reference: ${errorId}</p>`);
    }
  });
}
