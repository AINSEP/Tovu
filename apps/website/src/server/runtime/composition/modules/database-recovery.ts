import type { RouteErrorPorts } from "@jini-ai/core/contracts/server";
import { ToolInputError } from "@jini-ai/core";
import { adminDatabaseTimelineRoute } from "@jini-ai/cms/admin-http/routes/database/timeline";
import { adminDatabaseRestorePointsCreateRoute, adminDatabaseRestorePointsListRoute } from "@jini-ai/cms/admin-http/routes/database/restore-points";
import { adminDatabaseSchemaStateRoute } from "@jini-ai/cms/admin-http/routes/database/schema-state";
import { createRestorePoint, getTimeline, listRestorePoints, RestorePointUnavailableError, ValidationError } from "@jini-ai/db/tools";
import { computeDisclosure } from "@jini-ai/db/recovery/disclosure";
import { resolveDeepLinkContext, type DatabaseContextEnvelope } from "@jini-ai/db/recovery/deep-link";
import type { FailureOptions } from "#src/server/inbound/shared/admin-failure";
import { recoveryRestorePointsListRoute } from "@jini-ai/cms/admin-http/routes/recovery/restore-points";
import { recoveryDisclosureRoute } from "@jini-ai/cms/admin-http/routes/recovery/disclosure";
import { recoveryDeepLinkRoute } from "@jini-ai/cms/admin-http/routes/recovery/deep-link";
import type { Express } from "express";
import { mountAdminJsonRoute } from "#src/server/inbound/admin-http/admin-json-route-ports";
import { type AdminJsonRoutePortDeps } from "#src/server/inbound/admin-http/admin-request-ports";
import { recoveryStatusRoute } from "@jini-ai/cms/admin-http/routes/recovery/status";
import { resolveDegradedBanner } from "@jini-ai/db/recovery/degraded-banners";
import { isOperationInFlight } from "#src/contracts/core/operation-lock";
import type { DatabaseRecoveryDeps, RouteDeps } from "#src/server/routes/types";
import type { RouteRegistration, ServerModuleHandle } from "./types.js";

/**
 * Database/recovery read and capture composition contract (ADR-046/SPEC-042), the host bag these
 * registrars read (moved here from `inbound/admin-http/routes/database-recovery/deps.ts` when its
 * routes became Jini specs — it describes the host's own `RouteDeps`, so it stays host-side).
 *
 * Composes `DatabaseRecoveryDeps` with workspace/authorization/clock and the schema-state
 * introspection port. `clock` is picked alone because these routes do not read `idGen`.
 * See `DatabaseRecoveryDeps` in `server/routes/types.ts` for the group boundary.
 *
 * Recovery status queries the module-level `isOperationInFlight` with `workspaceId`,
 * alongside `dbOps` and `siteStatusRepo`; the operation lock is not a `RouteDeps` field.
 * Migrate-forward and recovery restore have separate gated-mutation ceremonies requiring
 * `gatedMutations.gatewayDeps`, which is outside this read/capture contract.
 */
export type DatabaseRecoveryRouteDeps = Pick<RouteDeps, "workspaceId" | "authorize" | "clock" | "databaseIntrospection"> &
  DatabaseRecoveryDeps;

/**
 * @file ADR-046 Phase 3 (SPEC-042, final slice) — the `database-recovery` server module (ADR-041
 * Database Timeline + ADR-045 Recovery).
 *
 * SCOPE NOTE (disclosed — extra-scrutiny domain, per SPEC-042's own Scope Note): this domain was
 * the subject of an extensive multi-round external audit earlier this session
 * (`TM-adr041-043-044-045-audit-001`, 7 rounds, converged PASS 9.2/10), including a real bug
 * (`R6-F1`) in a prior refactor of this exact composition wiring. This module is a narrower,
 * purely additive `Pick`-type extraction — same registrar function bodies, no logic change, no
 * reordering of gates/middleware — but see `DatabaseRecoveryRouteDeps`'s own doc comment above
 * for the explicit disclosure of how `status.ts`'s `core/operation-lock` read (the prior audit's
 * Finding 3 fix) is preserved unchanged by this move.
 *
 * Owns 8 registrations (7 originally, discovered by reading all 6 source files directly —
 * `database/timeline.ts`, `database/restore-points.ts` [2 registrars], `recovery/restore-points.ts`,
 * `recovery/disclosure.ts`, `recovery/deep-link.ts`, `recovery/status.ts` — plus `database/
 * schema-state.ts`, added 2026-08-24):
 *  - `registerAdminDatabaseTimelineRoute` (Database's read-first Timeline)
 *  - `registerAdminDatabaseSchemaStateRoute` (2026-08-24, ADR-041 §3 — Database's drift status;
 *    the 8th registration, added after this header's original count. It is the first consumer of
 *    `databaseIntrospection`, which `DatabaseRecoveryRouteDeps` had excluded from its
 *    narrow `Pick` precisely because nothing here read it — see that file's own 2026-08-24 note.
 *    Read-only: it reports drift, and deliberately offers no repair action. Ordering is
 *    irrelevant for the same reason the note below gives — `/api/admin/v1/database/schema-state`
 *    is a fixed path no other registered layer can match.)
 *  - `registerAdminDatabaseRestorePointsListRoute` / `registerAdminDatabaseRestorePointsCreateRoute`
 *  - `registerAdminRecoveryRestorePointsListRoute` (Recovery's own restore-points list view —
 *    NOT named in the SPEC-042 requirement text's 6-registrar list, but real: confirmed present
 *    in `app.ts`'s prior inline registration block and matching the spec's own "7 registrations"
 *    count; omitting it would have silently dropped a live registration from the composition)
 *  - `registerAdminRecoveryDisclosureRoute` / `registerAdminRecoveryDeepLinkRoute` /
 *    `registerAdminRecoveryStatusRoute`
 *
 * Deliberately NOT moved: `registerAdminDatabaseMigrateForwardRoutes` / `registerAdminRecoveryRestoreRoutes`
 * (the 2 gated-mutation ceremonies sharing `core/gated-mutations` construction with taxonomy's
 * `mergeTerm`, deliberately left inline since SPEC-031 — same non-goal as every prior slice).
 *
 * Ordering note (disclosed): in `app.ts`, the database 3 registrars and the recovery 4 registrars
 * were previously split into two non-contiguous blocks (the content-types/entries block and the
 * `taxonomy` module call sat between them). This module consolidates all 7 into one call site, at
 * the position the database block used to occupy. This is safe: none of these 7 routes' fixed
 * paths (`/api/admin/v1/database/...`, `/api/admin/v1/recovery/...`) ever overlap any path
 * registered by content-types/entries/taxonomy, so no routing precedence is affected — Express
 * only cares about registration order when two layers could match the same request, which never
 * happens here. See SPEC-042 for the full disclosure.
 */
/** The route's own collaborators plus the two port fields, read per request rather than copied at
 * registration: the hand-written routes read `deps.*` inside the handler, so a later swap of a field
 * (as the route tests do with `authorize` and the watermark source) must still reach the mounted route.
 * @complexity O(1).
 */
function withRequestTimePorts<T extends object>(
  required: { deps: DatabaseRecoveryRouteDeps; own: T },
  _optional: Record<string, never> = {},
): T & AdminJsonRoutePortDeps {
  return Object.defineProperties(required.own, {
    workspaceId: { enumerable: true, get: () => required.deps.workspaceId },
    authorize: { enumerable: true, get: () => required.deps.authorize },
  }) as T & AdminJsonRoutePortDeps;
}

/** Each recovery mount's 500 copy key; every one is `"direct"` and none opts into
 *  `deferMissingPrincipal`: each hand-written recovery route read the session before validating input. */
function recoveryMountOptions({ operation }: { operation: string }, _optional: Record<string, never> = {}) {
  return { failure: { operation, code: "INTERNAL_ERROR" }, authorization: "direct" as const };
}

/** `GET /api/admin/v1/recovery/restore-points` (Jini spec), gated by `backup.read`. */
export function registerAdminRecoveryRestorePointsListRoute({ errors, app, deps }: { errors: RouteErrorPorts; app: Express; deps: DatabaseRecoveryRouteDeps }, _optional: Record<string, never> = {}): void {
  mountAdminJsonRoute({ errors, app, spec: recoveryRestorePointsListRoute, deps: withRequestTimePorts({ deps, own: {
    listRestorePoints: () => listRestorePoints({ repo: deps.restorePointsRepo }),
  } }) }, recoveryMountOptions({ operation: "routes/recovery/restore-points" }));
}

/** `POST /api/admin/v1/recovery/disclosure` (Jini spec), gated by `backup.read`. */
export function registerAdminRecoveryDisclosureRoute({ errors, app, deps }: { errors: RouteErrorPorts; app: Express; deps: DatabaseRecoveryRouteDeps }, _optional: Record<string, never> = {}): void {
  mountAdminJsonRoute({ errors, app, spec: recoveryDisclosureRoute, deps: withRequestTimePorts({ deps, own: {
    computeDisclosure: ({ restorePointId, coveredCategories }: { restorePointId: string; coveredCategories: readonly string[] }) =>
      computeDisclosure({ deps: { watermarkSource: deps.disclosureWatermarkSource, coveredCategories }, input: { restorePointId } }),
  } }) }, recoveryMountOptions({ operation: "routes/recovery/disclosure" }));
}

/** `POST /api/admin/v1/recovery/deep-link` (Jini spec), gated by `backup.read`. The spec has
 * already refused a non-object envelope, which is the only check the hand-written route made. */
export function registerAdminRecoveryDeepLinkRoute({ errors, app, deps }: { errors: RouteErrorPorts; app: Express; deps: DatabaseRecoveryRouteDeps }, _optional: Record<string, never> = {}): void {
  mountAdminJsonRoute({ errors, app, spec: recoveryDeepLinkRoute, deps: withRequestTimePorts({ deps, own: {
    resolveDeepLinkContext: (input: { principalId: string; principalKind: "user"; envelope: object }) =>
      resolveDeepLinkContext({ deps: { lookup: deps.deepLinkRestorePointLookup }, input: { ...input, envelope: input.envelope as DatabaseContextEnvelope } }),
  } }) }, recoveryMountOptions({ operation: "routes/recovery/deep-link" }));
}

/** The Timeline's 400 classification: the ledger's undecodable-cursor `ToolInputError`, or
 * `getTimeline`'s limit check — matched by `name` because `@jini-ai/db` does not export that
 * `TimelineValidationError` class. Anything else stays a 500 through the mount's failure port. */
function isTimelineValidationError({ err }: { err: unknown }, _optional: Record<string, never> = {}): boolean {
  return err instanceof ToolInputError || (err instanceof Error && err.name === "TimelineValidationError");
}

/** `GET /api/admin/v1/recovery/status` (Jini spec), gated by `backup.read`. The host binds the
 * operation-lock peek (`core/operation-lock`, ADR-041/043/044/045 re-audit Finding 3) and the
 * database package's pure banner precedence; `dbOps`/`siteStatusRepo` are read per request. */
export function registerAdminRecoveryStatusRoute({ errors, app, deps }: { errors: RouteErrorPorts; app: Express; deps: DatabaseRecoveryRouteDeps }, _optional: Record<string, never> = {}): void {
  mountAdminJsonRoute({ errors, app, spec: recoveryStatusRoute, deps: withRequestTimePorts({ deps, own: {
    get dbOps() { return deps.dbOps; }, get siteStatusRepo() { return deps.siteStatusRepo; },
    isOperationInFlight, resolveDegradedBanner,
  } }) }, recoveryMountOptions({ operation: "routes/recovery/status" }));
}

const RESTORE_POINTS_FAILURE: FailureOptions = { operation: "routes/database/restore-points", code: "INTERNAL_ERROR" };

/** `GET /api/admin/v1/database/timeline` (Jini spec), gated by `database.read`. Every field is a
 * getter so a later swap on `deps` (as the route tests do) still reaches the mounted route. */
export function registerAdminDatabaseTimelineRoute({ errors, app, deps }: { errors: RouteErrorPorts; app: Express; deps: DatabaseRecoveryRouteDeps }, _optional: Record<string, never> = {}): void {
  mountAdminJsonRoute({ errors, app, spec: adminDatabaseTimelineRoute, deps: {
    get databaseLedgerRepo() { return deps.databaseLedgerRepo; }, getTimeline, isTimelineValidationError,
    get workspaceId() { return deps.workspaceId; }, get authorize() { return deps.authorize; },
  } }, { authorization: "direct" });
}

/** `GET /api/admin/v1/database/schema-state` (Jini spec), gated by `database.read`. */
export function registerAdminDatabaseSchemaStateRoute({ errors, app, deps }: { errors: RouteErrorPorts; app: Express; deps: DatabaseRecoveryRouteDeps }, _optional: Record<string, never> = {}): void {
  mountAdminJsonRoute({ errors, app, spec: adminDatabaseSchemaStateRoute, deps: {
    get databaseIntrospection() { return deps.databaseIntrospection; },
    get workspaceId() { return deps.workspaceId; }, get authorize() { return deps.authorize; },
  } }, { failure: { operation: "routes/database/schema-state", code: "INTERNAL_ERROR" }, authorization: "direct" });
}

/** `GET /api/admin/v1/database/restore-points` (Jini spec), gated by `database.read`. */
export function registerAdminDatabaseRestorePointsListRoute({ errors, app, deps }: { errors: RouteErrorPorts; app: Express; deps: DatabaseRecoveryRouteDeps }, _optional: Record<string, never> = {}): void {
  mountAdminJsonRoute({ errors, app, spec: adminDatabaseRestorePointsListRoute, deps: {
    get restorePointsRepo() { return deps.restorePointsRepo; }, listRestorePoints,
    get workspaceId() { return deps.workspaceId; }, get authorize() { return deps.authorize; },
  } }, { failure: RESTORE_POINTS_FAILURE, authorization: "direct" });
}

/** `POST /api/admin/v1/database/restore-points` (Jini spec, 201), gated by `backup.create`. */
export function registerAdminDatabaseRestorePointsCreateRoute({ errors, app, deps }: { errors: RouteErrorPorts; app: Express; deps: DatabaseRecoveryRouteDeps }, _optional: Record<string, never> = {}): void {
  mountAdminJsonRoute({ errors, app, spec: adminDatabaseRestorePointsCreateRoute, deps: {
    get clock() { return deps.clock; }, get dbOps() { return deps.dbOps; }, get restorePointsRepo() { return deps.restorePointsRepo; },
    createRestorePoint, restorePointErrors: { unavailable: RestorePointUnavailableError, validation: ValidationError },
    get workspaceId() { return deps.workspaceId; }, get authorize() { return deps.authorize; },
  } }, { failure: RESTORE_POINTS_FAILURE, authorization: "direct" });
}

export function createDatabaseRecoveryModule(deps: DatabaseRecoveryRouteDeps): ServerModuleHandle<RouteRegistration> {
  return {
    name: "database-recovery",
    registerRoutes: ({ errors, app }, _options = {}) => {
      registerAdminDatabaseTimelineRoute({ errors, app, deps });
      registerAdminDatabaseSchemaStateRoute({ errors, app, deps });
      registerAdminDatabaseRestorePointsListRoute({ errors, app, deps });
      registerAdminDatabaseRestorePointsCreateRoute({ errors, app, deps });
      registerAdminRecoveryRestorePointsListRoute({ errors, app, deps });
      registerAdminRecoveryDisclosureRoute({ errors, app, deps });
      registerAdminRecoveryDeepLinkRoute({ errors, app, deps });
      registerAdminRecoveryStatusRoute({ errors, app, deps });
    },
  };
}
