import type { Express, Response } from "express";

import { setRequestRenderTheme } from "@jini-ai/cms/public-http/middleware/render-theme-override";

/**
 * @file Host adapter: installs the per-request render-theme override (see Jini cms
 * `public-http/middleware/render-theme-override` for the request-local seam and why it exists) for
 * every request an app built with `createApp(deps, { themeIdOverride })` serves.
 */

// Why: the preview switcher stamps the same render-theme override on every visitor request, so that
// override cannot mean "loopback render app". Consent reads this flag instead (owner order #17).
const LOOPBACK_RENDER_LOCAL = "tovuLoopbackRenderApp";

/** Installs the override for every request `app` serves. Call before the site routes are registered. */
export function applyRenderThemeOverride({ app, themeId }: { app: Express; themeId: string }, _optional: Record<string, never> = {}): void {
  app.use((_req, res, next) => {
    setRequestRenderTheme({ response: res, themeId });
    res.locals[LOOPBACK_RENDER_LOCAL] = true;
    next();
  });
}

/** True only for a request served by a `createSiteApp({ themeId })` loopback app, never a visitor's. */
export function isLoopbackRenderRequest({ response }: { response: Response | undefined }, _optional: Record<string, never> = {}): boolean {
  return response?.locals[LOOPBACK_RENDER_LOCAL] === true;
}
