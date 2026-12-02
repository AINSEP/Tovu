import { mountSiteServingGate } from "@jini-ai/core/contracts/site/site-serving-gate";
import type { Express, Request, Response } from "express";
import type { SiteStatusPort } from "@jini-ai/core/contracts/site/recovery-reconcile-interrupted-migration";

/** Recovery must remain reachable while normal site serving is blocked; see Jini's gate rationale. */
export const applySiteServingGate = ({ app, deps }: { app: Express; deps: { siteStatusRepo: SiteStatusPort; workspaceId: string } }, _optional: Record<string, never> = {}): void =>
  mountSiteServingGate<Request, Response>({
    mount: handler => app.use(handler), requestPath: ({ request }) => request.path,
    exactPaths: new Set(["/healthz", "/readyz", "/admin"]),
    // Trailing slashes are load-bearing: public slugs /admin-news and /administrator must be blocked.
    // Round-3 fix R3-F1-ADMIN-PREFIX-PUBLIC-BYPASS: a bare /admin prefix matched public
    // slugs through GET /:slug. Auth permits login/logout/me; recovery permits the entire API;
    // /admin/ permits built SPA assets and sub-routes without bypassing the public block.
    prefixes: ["/api/admin/v1/auth/", "/api/admin/v1/recovery/", "/admin/"],
    readStatus: () => deps.siteStatusRepo.get(deps.workspaceId),
    blocked: ({ response }) => void response.status(503).json({
      error: "this site is blocked pending recovery from an interrupted migration — see /api/admin/v1/recovery/status",
      code: "SITE_BLOCKED_PENDING_RECOVERY",
    }),
  });
