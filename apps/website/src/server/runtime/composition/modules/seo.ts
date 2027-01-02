import { ok } from "@jini-ai/core/contracts/server";
import { rejectRoute } from "@jini-ai/core/errors/route-refusal";
import { invalidDays, stalePages, validDays } from "#src/features/seo/tool-registrations";
import type { AdminJsonRoutePortDeps } from "@jini-ai/http-kit/admin/request-ports";
import type { RouteErrorPorts } from "@jini-ai/core/contracts/server";
import type { Express } from "express";
import { describeRequestFailure } from "@jini-ai/core";
import { ADMIN_FAILURE_VOCABULARY } from "@tovu/contracts/admin-failure-copy";

import { seoGetEntryAnalyzeRoute } from "@jini-ai/cms/admin-http/routes/seo/get-entry-analyze";
import { seoGetEntryRoute } from "@jini-ai/cms/admin-http/routes/seo/get-entry";
import { seoGetSettingsRoute } from "@jini-ai/cms/admin-http/routes/seo/get-settings";
import { seoPostSitemapRegenerateRoute } from "@jini-ai/cms/admin-http/routes/seo/post-sitemap-regenerate";
import { seoPutEntryRoute } from "@jini-ai/cms/admin-http/routes/seo/put-entry";
import { seoPutSettingsRoute } from "@jini-ai/cms/admin-http/routes/seo/put-settings";
import { getSeoSettings, setSeoSettings, type SeoSettingsPatch } from "@jini-ai/cms/seo/site/settings";
import { seoSettingsHostBindings } from "#src/features/seo/index";
import { mountAdminJsonRoute } from "#src/server/inbound/admin-http/admin-json-route-ports";
import { adminRouteMountOptions, adminRoutePortDeps } from "#src/server/inbound/admin-http/admin-request-ports";
import { registerFeedRoute, registerLlmsTxtRoute, registerSeoRobotsRoute, registerSeoSitemapRoute } from "#src/server/inbound/public-http/routes/site/seo-documents";
import type { RouteDeps } from "#src/server/routes/types";
import type { RouteRegistration, ServerModuleHandle } from "./types.js";

/**
 * @file ADR-046 Phase 3 (SPEC-042, final slice) — the `seo` server module (SPEC-008 SEO).
 *
 * K1 (RT-K1-adm-seo): the 6 admin routes are Jini route specs (`@jini-ai/cms/admin-http/routes/seo/*`)
 * mounted behind the admin ports; each mount builds that route's own small deps object from the
 * `SeoRouteDeps` slice below, so a spec never sees the bag. The Tovu-owned pieces the specs need are
 * injected here: the `seo.*` settings ledger read/write (`features/seo/settings.ts`) and the RBAC
 * authorizer the entry write chokepoint re-checks with.
 *
 * Owns all 10 registrations: the 6 admin routes plus 4 public, unauthenticated site routes
 * (`GET /sitemap.xml`, `/robots.txt`, `/llms.txt`, `/feed.xml`) that live in `public-http/routes/site/seo-documents.ts`
 * — mirrors `media.ts`'s precedent of bundling a public route into an otherwise-admin module. Same
 * relative order as before.
 *
 * CRITICAL ORDERING REQUIREMENT (verified, per SPEC-042 REQ-06): the public routes MUST still register
 * before the site's `GET /:slug` catch-all (`registerSiteRoutes`, `routes/site/pages.ts`). This
 * module's call site in `app.ts` sits well before `registerSiteRoutes`'s call, so the ordering holds;
 * `src/server/__tests__/unit/route-class-precedence.unit.test.ts` asserts it against the real router.
 */

/**
 * Narrow `RouteDeps` slice for the `seo` module (moved here from the deleted
 * `admin-http/routes/seo/deps.ts`; it describes the host's bag, so it stays host-side).
 *
 * Every registrar awaits `deps.seoReady` first and reads `deps.workspaceId`/`deps.settingsRepo`; the
 * admin routes additionally read `deps.authorize`. The entry routes and `sitemap.ts` read `seoDeps`'s
 * bindings to the post/media owners in Jini `packages/cms/src/seo`; `sitemapService` keeps
 * routes/tools/subscriptions on one app's cache. `put-settings` reads `clock`/`idGen`/`principalRepo`.
 */
export type SeoRouteDeps = Pick<
  RouteDeps,
  | "workspaceId"
  | "authorize"
  | "clock"
  | "idGen"
  | "seoReady"
  | "seoDeps"
  | "sitemapService"
  | "postRepo"
  | "settingsRepo"
  | "principalRepo"
  | "mediaRepo"
  // 2026-10-05: `put-entry.ts`/`put-settings.ts` refuse a non-image share image
  // (`seoImageRefRefusal`), which reads each asset's recorded content type.
  | "mediaContentTypeStore"
  | "assetRenditionRepo"
  | "transformDefinitionRepo"
  // 2026-09-03 absolute-URL fix: the host binds this same verified-origin registry into
  // GetEntryMetaDeps via seoDeps, so the admin SEO preview shows the
  // same absolute canonical/og:url/og:image the live public render now emits.
  | "originRegistry"
  // RSS feed (`routes/site/feed.ts`): the channel title is the site title, read through
  // `resolveSiteTitle`, which needs these three.
  | "siteTitlePreservationStore"
  | "workspaceRepo"
  | "siteDisplayName"
>;

export type SeoRouteRegistrar = (required: { errors: RouteErrorPorts; app: Express; deps: SeoRouteDeps }, optional?: Record<string, never>) => void;

/** The two port fields every seo mount passes. `authorize` is read per request, as the hand-written
 *  routes read `deps.authorize`, so a later reassignment of it is still honoured. */
function seoPortDeps({ deps }: { deps: SeoRouteDeps }, _optional: Record<string, never> = {}): AdminJsonRoutePortDeps & { seoReady: Promise<void>; outwardErrorMessage: ({ error }: { error: Error }) => string } {
  return { ...adminRoutePortDeps({ deps }), seoReady: deps.seoReady, outwardErrorMessage: ({ error }) => error.message };
}

export const registerAdminSeoGetEntryRoute: SeoRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: seoGetEntryRoute, deps: { ...seoPortDeps({ deps }), seoDeps: deps.seoDeps } }, adminRouteMountOptions({ operation: "routes/seo/get-entry", authorization: "direct" }));
};

// The hand-written put-entry answered its 500 with `adminFailureResponse` and the operation alone,
// never the request's method/route, so its copy is the operation-derived one ("search setting
// operation"), not the route-derived "Save entry" that `sendAdminFailure` would pick. Pinned here
// as explicit copy so the moved route answers byte-for-byte as before.
const PUT_ENTRY_OPERATION = "routes/seo/put-entry";
const PUT_ENTRY_COPY = describeRequestFailure({ operation: PUT_ENTRY_OPERATION, vocabulary: ADMIN_FAILURE_VOCABULARY });
const PUT_ENTRY_FAILURE = {
  operation: PUT_ENTRY_OPERATION, message: PUT_ENTRY_COPY.message,
  failure: { action: PUT_ENTRY_COPY.action, step: PUT_ENTRY_COPY.step },
};

/** The entry write: the chokepoint's own authorizer is the RBAC `deps.authorize` (read per call), never
 *  the publish-credential override the mount port applies — exactly what the hand-written route passed. */
export const registerAdminSeoPutEntryRoute: SeoRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  const putDeps = {
    ...seoPortDeps({ deps }), seoDeps: deps.seoDeps, clock: deps.clock,
    entryAuthorize: (params: Parameters<SeoRouteDeps["authorize"]>[0]) => deps.authorize(params),
    invalidateSitemapCache: (input: { workspaceId: string }) => deps.sitemapService.invalidateSitemapCache(input),
  };
  mountAdminJsonRoute({ errors, app, spec: seoPutEntryRoute, deps: putDeps }, { authorization: "guarded", failure: PUT_ENTRY_FAILURE });
};

export const registerAdminSeoGetEntryAnalyzeRoute: SeoRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: seoGetEntryAnalyzeRoute, deps: { ...seoPortDeps({ deps }), seoDeps: deps.seoDeps } }, adminRouteMountOptions({ operation: "routes/seo/get-entry-analyze", authorization: "direct" }));
};

/** The `seo.*` settings ledger mapping is host-local (`features/seo/settings.ts`), bound here. */
export const registerAdminSeoGetSettingsRoute: SeoRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  const readSeoSettings = (input: { workspaceId: string }) => getSeoSettings({ ...seoSettingsHostBindings, settingsRepo: deps.settingsRepo }, input);
  mountAdminJsonRoute({ errors, app, spec: seoGetSettingsRoute, deps: { ...seoPortDeps({ deps }), readSeoSettings } }, adminRouteMountOptions({ operation: "routes/seo/get-settings", authorization: "direct" }));
};

export const registerAdminSeoPutSettingsRoute: SeoRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  const writeSeoSettings = (input: { workspaceId: string; patch: unknown; callerPrincipalId: string }) => setSeoSettings(
    {
      ...seoSettingsHostBindings, settingsRepo: deps.settingsRepo, clock: deps.clock, ids: deps.idGen, authorize: deps.authorize, principals: deps.principalRepo,
      invalidateSitemap: deps.sitemapService.invalidateSitemapCache, media: deps.seoDeps.media,
    },
    { workspaceId: input.workspaceId, patch: input.patch as SeoSettingsPatch, callerPrincipalId: input.callerPrincipalId },
  );
  mountAdminJsonRoute({ errors, app, spec: seoPutSettingsRoute, deps: { ...seoPortDeps({ deps }), writeSeoSettings } }, adminRouteMountOptions({ operation: "routes/seo/put-settings", authorization: "direct" }));
};

export const registerAdminSeoPostSitemapRegenerateRoute: SeoRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute(
    { errors, app, spec: seoPostSitemapRegenerateRoute, deps: { ...seoPortDeps({ deps }), sitemapService: deps.sitemapService } },
    adminRouteMountOptions({ operation: "routes/seo/post-sitemap-regenerate", authorization: "direct" }),
  );
};

function registerStalePages({ errors, app, deps }: { errors: RouteErrorPorts; app: Express; deps: SeoRouteDeps & Pick<RouteDeps, "analyticsSink"> }) {
  mountAdminJsonRoute({ errors, app, deps: { ...seoPortDeps({ deps }), report: (days: number) => stalePages(deps, days) },
    spec: {
      method: "get", path: "/api/admin/v1/workspaces/:workspaceId/analytics/stale-pages",
      parse: ({ query }) => {
        const raw = query.days ?? "90";
        const days = typeof raw === "string" && /^[0-9]+$/.test(raw) ? Number(raw) : NaN;
        if (!validDays(days)) rejectRoute({ status: 400, code: "INVALID_INPUT", error: invalidDays });
        return ok({ value: days });
      },
      handle: async ({ input, authorize, deps: bound }) => {
        if (!authorize) throw new Error("Missing analytics authorizer");
        await authorize({ permission: "analytics.read", entityType: "analytics-hit" });
        return ok({ value: await bound.report(input) });
      },
    },
  }, adminRouteMountOptions({ operation: "routes/analytics/stale-pages", authorization: "direct" }));
};

export function createSeoModule(deps: SeoRouteDeps & Pick<RouteDeps, "analyticsSink">): ServerModuleHandle<RouteRegistration> {
  return {
    name: "seo",
    registerRoutes: ({ errors, app }, _options = {}) => {
      registerStalePages({ errors, app, deps });
      registerAdminSeoGetEntryRoute({ errors, app, deps });
      registerAdminSeoPutEntryRoute({ errors, app, deps });
      registerAdminSeoGetEntryAnalyzeRoute({ errors, app, deps });
      registerAdminSeoGetSettingsRoute({ errors, app, deps });
      registerAdminSeoPutSettingsRoute({ errors, app, deps });
      registerAdminSeoPostSitemapRegenerateRoute({ errors, app, deps });
      registerSeoSitemapRoute({ errors, app, deps });
      registerSeoRobotsRoute({ errors, app, deps });
      registerLlmsTxtRoute({ errors, app, deps });
      registerFeedRoute({ errors, app, deps });
    },
  };
}
