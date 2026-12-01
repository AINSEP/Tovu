import { adminRouteMountOptions, adminRoutePortDeps } from "#src/server/inbound/admin-http/admin-request-ports";
import type { RouteErrorPorts } from "@jini-ai/core/contracts/server";
import type { Express } from "express";

import { redirectCreateRoute } from "@jini-ai/cms/admin-http/routes/redirects/create";
import { redirectGetRoute } from "@jini-ai/cms/admin-http/routes/redirects/get-by-id";
import { redirectHitsRoute } from "@jini-ai/cms/admin-http/routes/redirects/hits";
import { redirectImportRoute } from "@jini-ai/cms/admin-http/routes/redirects/import";
import { redirectListRoute } from "@jini-ai/cms/admin-http/routes/redirects/list";
import { redirectTombstoneRoute } from "@jini-ai/cms/admin-http/routes/redirects/tombstone";
import { redirectUpdateRoute } from "@jini-ai/cms/admin-http/routes/redirects/update";
import { mountAdminJsonRoute } from "#src/server/inbound/admin-http/admin-json-route-ports";
import type { RouteDeps } from "#src/server/routes/types";
import type { RouteRegistration, ServerModuleHandle } from "./types.js";

/**
 * @file ADR-046 Phase 3 (SPEC-041) — the `redirects` server module (SPEC-009 Redirects admin
 * CRUD/import/hits surface).
 *
 * Owns all 7 registrations (list, get-by-id, create, update, tombstone, import, hits) — moved
 * here verbatim from `app.ts`'s `createApp()`, same registrar function bodies, no behavior
 * change, same relative order. All seven are Jini route specs (`@jini-ai/cms/admin-http/routes/
 * redirects/*`) mounted behind the admin ports.
 */

/**
 * `RedirectRouteDeps` mirrors `MenuRouteDeps`'s pattern for documentation/
 * consistency, even though (unlike Menus) this feature's new fields
 * (`redirectRepo`, `redirectHitSink`, `originRegistry`, `redirectsWriteDeps`)
 * are already declared directly on the shared `RouteDeps` (`routes/types.ts`)
 * — TypeScript's excess-property checks on `createRouteDeps()`'s object-
 * literal return make a "local-extension-only, never touch routes/types.ts"
 * approach mechanically impractical (every existing sibling feature that
 * needs new fields on `RouteDeps` already extends it directly, despite some
 * ADR prose aspiring otherwise — a disclosed deviation, not an oversight).
 */
export interface RedirectRouteDeps extends RouteDeps {}

export type RedirectRouteRegistrar = (required: { errors: RouteErrorPorts; app: Express; deps: RedirectRouteDeps }, optional?: Record<string, never>) => void;

export const registerAdminRedirectListRoute: RedirectRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: redirectListRoute, deps: { ...adminRoutePortDeps({ deps }), redirectRepo: deps.redirectRepo, redirectsWriteDeps: deps.redirectsWriteDeps } }, adminRouteMountOptions({ operation: "routes/redirects/list", authorization: "direct" }));
};

export const registerAdminRedirectGetRoute: RedirectRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: redirectGetRoute, deps: { ...adminRoutePortDeps({ deps }), redirectRepo: deps.redirectRepo } }, adminRouteMountOptions({ operation: "routes/redirects/get-by-id", authorization: "direct" }));
};

/** `create` is the one redirects route that called `authorizeOrRespond`, so it mounts `"guarded"`: a publishing credential answers from its grant. Unmapped failures keep the shared write-error helper's operation. */
export const registerAdminRedirectCreateRoute: RedirectRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: redirectCreateRoute, deps: { ...adminRoutePortDeps({ deps }), redirectsWriteDeps: deps.redirectsWriteDeps } }, { authorization: "guarded", failure: { operation: "routes/redirects/shared", code: "INTERNAL_ERROR" } });
};

/** Unmapped update failures keep the shared write-error helper's operation (`routes/redirects/shared`). */
export const registerAdminRedirectUpdateRoute: RedirectRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: redirectUpdateRoute, deps: { ...adminRoutePortDeps({ deps }), redirectsWriteDeps: deps.redirectsWriteDeps } }, adminRouteMountOptions({ operation: "routes/redirects/shared", authorization: "direct" }));
};

export const registerAdminRedirectTombstoneRoute: RedirectRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: redirectTombstoneRoute, deps: { ...adminRoutePortDeps({ deps }), redirectsWriteDeps: deps.redirectsWriteDeps } }, adminRouteMountOptions({ operation: "routes/redirects/tombstone", authorization: "direct" }));
};

export const registerAdminRedirectImportRoute: RedirectRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: redirectImportRoute, deps: { ...adminRoutePortDeps({ deps }), redirectsWriteDeps: deps.redirectsWriteDeps } }, adminRouteMountOptions({ operation: "routes/redirects/import", authorization: "direct" }));
};

export const registerAdminRedirectHitsRoute: RedirectRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: redirectHitsRoute, deps: { ...adminRoutePortDeps({ deps }), redirectRepo: deps.redirectRepo, redirectHitSink: deps.redirectHitSink } }, adminRouteMountOptions({ operation: "routes/redirects/hits", authorization: "direct" }));
};

export function createRedirectsModule(deps: RedirectRouteDeps): ServerModuleHandle<RouteRegistration> {
  return {
    name: "redirects",
    registerRoutes: ({ errors, app }, _options = {}) => {
      registerAdminRedirectListRoute({ errors, app, deps });
      registerAdminRedirectGetRoute({ errors, app, deps });
      registerAdminRedirectCreateRoute({ errors, app, deps });
      registerAdminRedirectUpdateRoute({ errors, app, deps });
      registerAdminRedirectTombstoneRoute({ errors, app, deps });
      registerAdminRedirectImportRoute({ errors, app, deps });
      registerAdminRedirectHitsRoute({ errors, app, deps });
    },
  };
}
