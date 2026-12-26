import { ENTRY_TRASH_TYPE, readCollectionTrashSnapshot } from "#src/features/entries/entry-trash";
import { readLiveSnapshot } from "@jini-ai/cms/trash/sql";
import type { RouteErrorPorts } from "@jini-ai/core/contracts/server";
import type { Express } from "express";

import { trashMoveRoute, type TrashMoveFn } from "@jini-ai/cms/admin-http/routes/trash/items";
import { trashListRoute } from "@jini-ai/cms/admin-http/routes/trash/list";
import { trashPurgeRoute } from "@jini-ai/cms/admin-http/routes/trash/purge";
import { trashRestoreRoute } from "@jini-ai/cms/admin-http/routes/trash/restore";
import type { TrashEntryGateFn, TrashKindGateFn } from "@jini-ai/cms/admin-http/routes/trash/shared";
import type { TrashItem, TrashPort, TrashRegistry } from "@jini-ai/cms/trash";
import type { UserRepoPort } from "@jini-ai/user-management";
import { type TrashAuthorizeFn } from "@jini-ai/core/contracts/site/cms-trash";
import { filterVisibleTrashItems, mayActOnEntityType, TRASH_READ_PERMISSION, type TrashDb } from "#src/features/trash/index";
import { loadTrashPostDisplayKinds } from "#src/features/trash/post-display-kinds";
import { moveToTrash } from "@jini-ai/cms/trash/site/move-to-trash";
import { type TrashKindMover } from "@jini-ai/core/contracts/site/cms-trash";
import { mountAdminJsonRoute } from "#src/server/inbound/admin-http/admin-json-route-ports";
import { adminRouteMountOptions, adminRoutePortDeps } from "#src/server/inbound/admin-http/admin-request-ports";
import type { RouteRegistration, ServerModuleHandle } from "./types.js";
import { TRASH_RETENTION_DAYS } from "#src/server/runtime/composition/trash-retention";

/**
 * @file The `trash` server module — the local admin Trash screen's routes (list, restore,
 * permanently delete) plus the generic `POST .../trash/items` move-to-trash entry point
 * (`ADS-memory/.local-artifacts/handoffs/2026-09-21-t8f-trash-more-plan.md` §3). Design of record for
 * the first three: `ADS-memory/reports/2026-09-20-trash-delete-architecture.md`.
 *
 * K1 (RT-K1-adm-trash-1): all four routes are Jini route specs (`@jini-ai/cms/admin-http/routes/trash/*`)
 * mounted behind the admin ports. `TrashRouteDeps` is read only here, at registration: each mount
 * builds that route's own small deps object. The Tovu-owned policy the specs need is injected here:
 * the Trash entry permission (`TRASH_READ_PERMISSION`), the per-kind permission lookup
 * (`mayActOnEntityType`/`filterVisibleTrashItems`), the generic move (`moveToTrash`) and the
 * column-only post-subtype read (the one step that touches `db`).
 *
 * All four paths sit under `/api/admin/v1/workspaces/:workspaceId/trash`, so registration order
 * against the rest of `app.ts` does not matter — no other module claims that prefix and none of
 * these is a catch-all. Order WITHIN the module is read-before-write purely for readability.
 *
 * This module is the only composition that hands `TrashPort` to an HTTP surface, which is what
 * makes `purgeSelected` reachable at all: permanent deletion is human-only, so its one caller is an
 * authenticated admin route behind the screen's confirm modal. No tool registration can reach it —
 * `features/trash/__tests__/tool-registrations.purge-ban.test.ts` proves that three ways.
 */

/**
 * The narrow dependency slice the four Trash admin routes read, and the registrar shape this module
 * composes them with — the same convention `routes/media/deps.ts` established.
 *
 * `trash` is the whole {@link TrashPort}, including `purgeSelected`. That is deliberate and it is
 * the ONLY place in the product that holds it (see the file header).
 *
 * `registry` and `db` are read by the move (`moveToTrash`) and by `permissions.ts`'s
 * `trashPermissionFor`/`mayActOnEntityType`/`filterVisibleTrashItems`, which the list/restore/purge
 * bindings below call with this same `deps` object — one field serving both concerns (plan §8/§9).
 *
 * `userRepo` is read only by the list, to resolve each row's `actorPrincipalId` to a username for
 * the "Deleted by" column (2026-09-21) — the admin screen must never show a raw principal UUID.
 */
export interface TrashRouteDeps {
  workspaceId: string;
  authorize: TrashAuthorizeFn;
  clock: { nowIso(): string };
  trash: TrashPort;
  registry: TrashRegistry;
  db: TrashDb;
  entryRepo?: Parameters<typeof readCollectionTrashSnapshot>[0]["entryRepo"];
  userRepo: UserRepoPort;
  /** Kinds outside `registry` that move themselves (a theme folder) — the move reaches them through
   *  `moveToTrash`. Absent: only registry kinds can be trashed here. */
  movers?: ReadonlyMap<string, TrashKindMover>;
}

export type TrashRouteRegistrar = (required: { errors: RouteErrorPorts; app: Express; deps: TrashRouteDeps }, optional?: Record<string, never>) => void;

/** One mount's deps: the port fields, the trash port and clock, plus the route's `own` fields. The
 *  trash port and clock are getters defined on the returned object itself (never spread, which would
 *  read them once): the hand-written routes read `deps.*` per request, tests reassign fields after
 *  registration, and a harness may expose an unused field as a throwing getter. */
function trashMountDeps<Own extends object>({ deps, own }: { deps: TrashRouteDeps; own: Own }, _optional: Record<string, never> = {}) {
  return { ...adminRoutePortDeps({ deps }), get trash() { return deps.trash; }, get clock() { return deps.clock; }, ...own };
}

/** The entry gate onto the Trash surface: the host's RBAC with exactly the hand-written params
 *  (`{ principalId, permission, workspaceId }`, no entity type). */
function trashEntryGate({ deps }: { deps: TrashRouteDeps }, _optional: Record<string, never> = {}): TrashEntryGateFn {
  return async ({ principalId }) => {
    const permission = TRASH_READ_PERMISSION;
    const { allowed, reason } = await deps.authorize({ principalId, permission, workspaceId: deps.workspaceId });
    return { permission, allowed, reason };
  };
}

/** Only the three fields Jini's visibility gate reads, picked fresh per call. Jini's bound gate
 *  spreads the `deps` it is handed on every call, so handing it the whole route bag would read
 *  every field of it (and every getter) for each row of a 200-row restore. */
function visibilityDeps({ deps }: { deps: TrashRouteDeps }, _optional: Record<string, never> = {}) {
  return { authorize: deps.authorize, workspaceId: deps.workspaceId, registry: deps.registry };
}

/** The per-kind gate the restore/purge specs ask per row. */
function trashKindGate({ deps }: { deps: TrashRouteDeps }, _optional: Record<string, never> = {}): TrashKindGateFn {
  return (input) => mayActOnEntityType({ deps: visibilityDeps({ deps }), ...input });
}

export const registerAdminTrashListRoute: TrashRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: trashListRoute, deps: trashMountDeps({ deps, own: {
    authorizeEntry: trashEntryGate({ deps }),
    loadPostDisplayKinds: ({ items }: { items: readonly TrashItem[] }) => loadTrashPostDisplayKinds({ db: deps.db, workspaceId: deps.workspaceId, items }),
    // The same host value `createTrashService` stamps with, echoed so the admin header states it.
    retentionDays: TRASH_RETENTION_DAYS,
    filterVisible: ({ principalId, items }: { principalId: string; items: readonly TrashItem[] }) => filterVisibleTrashItems({ deps: visibilityDeps({ deps }), principalId, items }),
    userRepo: { list: (required: { workspaceId: string }) => deps.userRepo.list(required) },
  } }) }, adminRouteMountOptions({ operation: "routes/trash/list", authorization: "direct" }));
};

export const registerAdminTrashRestoreRoute: TrashRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: trashRestoreRoute, deps: trashMountDeps({ deps, own: {
    authorizeEntry: trashEntryGate({ deps }), mayActOn: trashKindGate({ deps }),
  } }) }, adminRouteMountOptions({ operation: "routes/trash/restore", authorization: "direct" }));
};

export const registerAdminTrashPurgeRoute: TrashRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: trashPurgeRoute, deps: trashMountDeps({ deps, own: {
    authorizeEntry: trashEntryGate({ deps }), mayActOn: trashKindGate({ deps }),
  } }) }, adminRouteMountOptions({ operation: "routes/trash/purge", authorization: "direct" }));
};

export const registerAdminTrashMoveToTrashRoute: TrashRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: trashMoveRoute, deps: trashMountDeps({ deps, own: {
    moveToTrash: (input: Parameters<TrashMoveFn>[0]) => moveToTrash(input, { registry: deps.registry, trash: deps.trash, authorize: deps.authorize, clock: deps.clock, ...(deps.movers ? { movers: deps.movers } : {}), readLiveSnapshot: input => input.entry.entityType === ENTRY_TRASH_TYPE && deps.entryRepo
      ? readCollectionTrashSnapshot({ ...input, entryRepo: deps.entryRepo })
      : readLiveSnapshot(input, { kernel: deps.db, registry: deps.registry }) }),
  } }) }, adminRouteMountOptions({ operation: "routes/trash/items", authorization: "direct" }));
};

export function createTrashModule(deps: TrashRouteDeps): ServerModuleHandle<RouteRegistration> {
  return {
    name: "trash",
    registerRoutes: ({ errors, app }, _options = {}) => {
      registerAdminTrashListRoute({ errors, app, deps });
      registerAdminTrashRestoreRoute({ errors, app, deps });
      registerAdminTrashPurgeRoute({ errors, app, deps });
      registerAdminTrashMoveToTrashRoute({ errors, app, deps });
    },
  };
}
