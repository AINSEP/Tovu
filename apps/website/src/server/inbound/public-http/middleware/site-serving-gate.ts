import { mountSiteServingGate } from "@jini-ai/core/contracts/site/site-serving-gate";
import type { Express, Request, Response } from "express";
import type { SiteStatusPort } from "@jini-ai/core/contracts/site/recovery-reconcile-interrupted-migration";

/**
 * @file ADR-041/043/044/045 re-audit (2026-07-16, TM-adr041-043-044-045-audit-001, round-2
 * external audit, codex finding `R2-F2-BLOCK-NOT-ENFORCED`) — closes the residual half of
 * Finding 2. `bootstrap.ts`'s `database-migration-reconciliation` module (Finding 2's round-2 fix)
 * correctly DETECTS a crash-interrupted migration and flips `siteStatusRepo` to
 * `BLOCKED_PENDING_RECOVERY`, but detection alone does not satisfy ADR-041 §3's "blocking normal
 * site open until resolved" — nothing previously consumed that status to actually refuse a
 * request. `index.ts` only gates `app.listen()` on `bootResult.ok`, and the reconciliation module
 * treats a detected interruption as a successful `prepare()` (correctly — see below), so the
 * socket opened to full normal traffic regardless of `siteStatus`. This middleware is the missing
 * enforcement point.
 *
 * Scope of the block, per ADR-041 §3's own language ("routes to Recovery, blocking normal site
 * open") and its `PENDING_MIGRATION` precedent ("admin reachable, public serving refused"): while
 * `siteStatus === "BLOCKED_PENDING_RECOVERY"`, every request is refused EXCEPT the allowlisted
 * paths below, which stay reachable so an operator can authenticate and use Recovery to actually
 * resolve the interruption. This deliberately does NOT abort boot / refuse to `listen()` (the
 * external auditor's alternative suggestion) — the ADR's own text requires Recovery to remain
 * reachable, and process-level abort would lock operators out of the only path to fix it.
 *
 * Disclosed, accepted-risk gap (external audit, codex finding `R3-F2-CORS-PRECEDES-GATE`,
 * explicitly classified non-blocking): `applyDevCors` is mounted before this gate in `app.ts` and
 * terminates every `OPTIONS` preflight with a bare 204 before this middleware runs, so preflight
 * requests are never gated. This has no invariant impact — `OPTIONS` never reaches a real handler
 * or mutates state; the actual method that follows a preflight (`GET`/`POST`/etc.) DOES pass
 * through this gate normally. Not fixed here: reordering risks stripping CORS headers off this
 * gate's own 503 responses, which would make them an opaque failure to a cross-origin admin SPA.
 */
export const applySiteServingGate = ({ app, deps }: { app: Express; deps: { siteStatusRepo: SiteStatusPort; workspaceId: string; restorePhase?: () => "restoring" | "restart" | undefined } }, _optional: Record<string, never> = {}): void => {
  // Migration recovery needs these routes. A file swap also freezes session writes
  // and leaves recovery reading the old database until the server reopens it.
  app.use(["/api/admin/v1/auth", "/api/admin/v1/recovery"], (_request, response, next) => {
    const phase = deps.restorePhase?.();
    if (!phase) return next();
    response.status(503).json(restoreMessage(phase));
  });
  mountSiteServingGate<Request, Response>({
    mount: handler => app.use(handler), requestPath: ({ request }) => request.path,
    exactPaths: new Set(["/healthz", "/readyz", "/admin"]),
    // Trailing slashes are load-bearing: public slugs /admin-news and /administrator must be blocked.
    // Round-3 fix R3-F1-ADMIN-PREFIX-PUBLIC-BYPASS: a bare /admin prefix matched public
    // slugs through GET /:slug. Auth permits login/logout/me; recovery permits the entire API;
    // /admin/ permits built SPA assets and sub-routes without bypassing the public block.
    prefixes: ["/api/admin/v1/auth/", "/api/admin/v1/recovery/", "/admin/"],
    // A manual restore can start from a serving site with no interrupted migration.
    readStatus: async () => deps.restorePhase?.() ? "BLOCKED_PENDING_RECOVERY" : deps.siteStatusRepo.get(deps.workspaceId),
    blocked: ({ response }) => void response.status(503).json(restoreMessage(deps.restorePhase?.())),
  });
};

function restoreMessage(phase: "restoring" | "restart" | undefined) {
  if (phase === "restart") return { error: "Database restored. Restart the server before continuing.", code: "RESTORE_RESTART_REQUIRED" };
  if (phase === "restoring") return { error: "Database restore in progress. Wait for it to finish before retrying.", code: "RESTORE_IN_PROGRESS" };
  return {
    error: "this site is blocked pending recovery from an interrupted migration — see /api/admin/v1/recovery/status",
    code: "SITE_BLOCKED_PENDING_RECOVERY",
  };
}
