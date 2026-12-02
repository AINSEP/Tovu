import { Router } from "express";
import { requireAdminSession } from "#src/server/inbound/admin-http/dev-auth";
import type { registerDesktopSiteToolRoutes } from "./desktop-site-tools.js";

// This desktop-only adapter consumes the paired Jini host-tool-session feature. Ordinary
// site/CLI boot must not link that feature's newer exports before anyone requests it.
const DESKTOP_SITE_TOOLS_PATH = "/api/admin/v1/assistant/desktop-site-tools";
type DesktopTools = ReturnType<typeof registerDesktopSiteToolRoutes>;

/** Mount once on first authenticated use; shutdown also fences a pending module load. */
export function registerLazyDesktopSiteToolRoutes(
  required: Parameters<typeof registerDesktopSiteToolRoutes>[0],
  _optional: Record<string, never> = {},
): Pick<DesktopTools, "close"> {
  const { app, deps } = required;
  const router = Router();
  let opening: Promise<DesktopTools | undefined> | undefined;
  let active: DesktopTools | undefined;
  let closed = false;
  app.use(DESKTOP_SITE_TOOLS_PATH, requireAdminSession(deps), (_req, res, next) => {
    const refuseClosed = () => res.status(403).json({ error: { code: "FORBIDDEN", message: "Desktop site tools are shutting down." } });
    if (closed) { refuseClosed(); return; }
    opening ??= import("./desktop-site-tools.js").then(({ registerDesktopSiteToolRoutes: register }) => {
      if (closed) return undefined;
      active = register({ ...required, app: router });
      return active;
    });
    void opening.then(() => {
      if (closed) { refuseClosed(); return; }
      next();
    }, next);
  });
  // Use an unprefixed router: its Jini routes already contain the complete admin path.
  app.use(router);
  return {
    close: async () => {
      closed = true;
      // Revoke already-issued grants synchronously, before the host closes site storage.
      if (active) { await active.close({}); return; }
      // A failed import created no sessions. Its requesting route owns error reporting.
      await opening?.catch(() => undefined);
    },
  };
}
