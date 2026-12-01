import { adminRouteMountOptions, adminRoutePortDeps } from "#src/server/inbound/admin-http/admin-request-ports";
import type { RouteErrorPorts } from "@jini-ai/core/contracts/server";
import type { Express } from "express";

import { menuAssignLocationRoute } from "@jini-ai/cms/admin-http/routes/menus/assign-location";
import { menuCreateRoute } from "@jini-ai/cms/admin-http/routes/menus/create";
import { menuDeleteRoute } from "@jini-ai/cms/admin-http/routes/menus/delete";
import { menuGetRoute } from "@jini-ai/cms/admin-http/routes/menus/get-by-id";
import { menuListRoute } from "@jini-ai/cms/admin-http/routes/menus/list";
import { menuUpdateTreeRoute } from "@jini-ai/cms/admin-http/routes/menus/update-tree";
import { normalizeMenuHtml } from "@jini-ai/cms/navigation/node";
import { trashMenu, type TrashMenuInput } from "@jini-ai/cms/navigation/site/trash-menu";
import { MENU_RAW_HTML_PERMISSION } from "@jini-ai/cms/navigation/site/menu-html-permission";
import { mountAdminJsonRoute } from "#src/server/inbound/admin-http/admin-json-route-ports";
import type { RouteDeps } from "#src/server/routes/types";
import type { RouteRegistration, ServerModuleHandle } from "./types.js";

/**
 * @file ADR-046 Phase 3 (SPEC-040) — the `menus` server module (ADR-029 navigation menus admin
 * CRUD + location assignment).
 *
 * K1 (RT-K1-adm-menus): all six routes are Jini route specs (`@jini-ai/cms/admin-http/routes/menus/*`)
 * mounted behind the admin ports. `RouteDeps` is read only here, at registration: each mount builds
 * that route's own small deps object, so a spec never sees the whole bag. The Tovu-owned policy the
 * specs need is injected here too: the raw-HTML permission, the Node HTML normalizer, the outward
 * error copy and the trash move's collaborators (`removeMenu`, `clock`).
 *
 * Owns all 6 registrations (list, get-by-id, create, update-tree, assign-location, delete), same
 * relative order as before.
 */

/** The deps the menus registrars read. `menuRepo`/`navLocationBindingRepo`/`removeMenu` already live
 *  on `RouteDeps`; the name is kept so existing fixtures and the composition root read unchanged. */
export interface MenuRouteDeps extends RouteDeps {}

/** Registrar signature for the menus routes (mirrors `RouteRegistrar`). */
export type MenuRouteRegistrar = (required: { errors: RouteErrorPorts; app: Express; deps: MenuRouteDeps }, optional?: Record<string, never>) => void;

/** The admin surface's outward copy for a classified domain error is that error's own message. The
 *  specs never put stored `error.message` text into a body themselves; this host port is where that
 *  policy lives. */
const outwardErrorMessage = ({ error }: { error: Error }): string => error.message;

/** The write services' shared collaborators plus the host's HTML policy and outward error copy. */
function menuWriteDeps({ deps }: { deps: MenuRouteDeps }, _optional: Record<string, never> = {}) {
  return {
    ...adminRoutePortDeps({ deps }), menuRepo: deps.menuRepo, clock: deps.clock, idGen: deps.idGen, outbox: deps.outbox,
    rawHtmlPermission: MENU_RAW_HTML_PERMISSION, normalizeMenuHtml, outwardErrorMessage,
  };
}

export const registerAdminMenuListRoute: MenuRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: menuListRoute, deps: { ...adminRoutePortDeps({ deps }), menuRepo: deps.menuRepo } }, adminRouteMountOptions({ operation: "routes/menus/list", authorization: "direct" }));
};

export const registerAdminMenuGetRoute: MenuRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: menuGetRoute, deps: { ...adminRoutePortDeps({ deps }), menuRepo: deps.menuRepo } }, adminRouteMountOptions({ operation: "routes/menus/get-by-id", authorization: "direct" }));
};

export const registerAdminMenuCreateRoute: MenuRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  const options = adminRouteMountOptions({ operation: "routes/menus/create", authorization: "guarded" }, { deferMissingPrincipal: true });
  mountAdminJsonRoute({ errors, app, spec: menuCreateRoute, deps: menuWriteDeps({ deps }) }, options);
};

export const registerAdminMenuUpdateTreeRoute: MenuRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  const options = adminRouteMountOptions(
    { operation: "routes/menus/update-tree", authorization: "direct" },
    { authorizationByPermission: { [MENU_RAW_HTML_PERMISSION]: "guarded" }, deferMissingPrincipal: true },
  );
  mountAdminJsonRoute({ errors, app, spec: menuUpdateTreeRoute, deps: menuWriteDeps({ deps }) }, options);
};

export const registerAdminMenuAssignLocationRoute: MenuRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  const assignDeps = {
    ...adminRoutePortDeps({ deps }), menuRepo: deps.menuRepo, navLocationBindingRepo: deps.navLocationBindingRepo,
    clock: deps.clock, idGen: deps.idGen, outbox: deps.outbox, outwardErrorMessage,
  };
  mountAdminJsonRoute({ errors, app, spec: menuAssignLocationRoute, deps: assignDeps }, adminRouteMountOptions(
    { operation: "routes/menus/assign-location", authorization: "direct" }, { deferMissingPrincipal: true },
  ));
};

/** The host binds the trash step over this request's repo, `removeMenu` (the generic trash
 *  pipeline) and clock; the spec calls it. */
export const registerAdminMenuDeleteRoute: MenuRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  const deleteDeps = {
    ...adminRoutePortDeps({ deps }), outwardErrorMessage,
    trashMenu: (input: TrashMenuInput) => trashMenu(input, { menuRepo: deps.menuRepo, remove: deps.removeMenu, clock: deps.clock }),
  };
  mountAdminJsonRoute({ errors, app, spec: menuDeleteRoute, deps: deleteDeps }, adminRouteMountOptions({ operation: "routes/menus/delete", authorization: "guarded" }));
};

export function createMenusModule(deps: MenuRouteDeps): ServerModuleHandle<RouteRegistration> {
  return {
    name: "menus",
    registerRoutes: ({ errors, app }, _options = {}) => {
      registerAdminMenuListRoute({ errors, app, deps });
      registerAdminMenuGetRoute({ errors, app, deps });
      registerAdminMenuCreateRoute({ errors, app, deps });
      registerAdminMenuUpdateTreeRoute({ errors, app, deps });
      registerAdminMenuAssignLocationRoute({ errors, app, deps });
      registerAdminMenuDeleteRoute({ errors, app, deps });
    },
  };
}
