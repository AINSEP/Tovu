import type { RouteErrorPorts } from "@jini-ai/core/contracts/server";
import type { Express } from "express";

import type { IdentityRepos } from "@jini-ai/core/contracts/site/user-management";
import type { AuthServiceDeps } from "@jini-ai/core/contracts/site/user-management-server";
import type { RouteDeps } from "#src/server/routes/types";
import type { IdentityRouteDepsSlice } from "#src/features/identity/wiring";
import { createUsernameChangePort } from "@jini-ai/user-management/identity/username-change-ports";

/**
 * @file `RouteDeps` -> `identity` service-deps mapping for the users/roles/policies admin routes,
 * plus (ADR-046 Phase 3, SPEC-040) the narrow `UsersRouteDeps` type the `users` server module's 8
 * registrars actually need.
 *
 * Purpose:
 * `RouteDeps` (unlike `members`) already declares the identity repo ports as
 * flat fields (`principalRepo`, `userRepo`, ...). The `grant-service.ts`
 * transitions (`createUser`/`createRole`/`createPolicy`/`assignRole`/
 * `attachPolicy`) want the nested `AuthServiceDeps` bag
 * (`{ repos: IdentityRepos, hasher, clock, idGen }`) that `auth-service.ts`
 * already defines — this file is the one place that assembles it from
 * `RouteDeps` for the users/roles/policies route files, so each route doesn't
 * repeat the field mapping.
 *
 * Architectural role:
 * Composition-boundary glue only — no business logic. The repo projection also serves
 * admin authentication and API-key routes; each keeps its own service/token binding.
 *
 * `UsersRouteDeps` (SPEC-040 addition, additive to the two helpers below, not a replacement):
 * confirmed by reading all 8 registrars directly — every one reads `workspaceId`/`authorize`;
 * `list.ts` also reads `principalRepo`/`userRepo`/`principalRoleRepo`/`principalPolicyRepo`
 * directly; `list-roles.ts`/`list-policies.ts` also read `roleRepo`/`policyRepo` directly; the 5
 * mutation routes (`create.ts`/`assign-role.ts`/`attach-policy.ts`/`create-role.ts`/
 * `create-policy.ts`) each call `identityServiceDepsFrom(deps)` below, which needs every identity
 * repo port plus `passwordHasher`/`clock`/`idGen`. `identityReposFrom`/`identityServiceDepsFrom`'s
 * parameter type is narrowed from `RouteDeps` to this same `UsersRouteDeps` (a pure narrowing —
 * both functions already only ever read fields `UsersRouteDeps` includes) so the 8 registrar
 * files below can be retyped from the generic `RouteRegistrar` to `UsersRouteRegistrar` and still
 * call these two helpers.
 */
export type UsersRouteDeps = Pick<
  RouteDeps,
  | "workspaceId"
  | "authorize"
  | "clock"
  | "idGen"
  | "principalRepo"
  | "userRepo"
  | "sessionRepo"
  | "roleRepo"
  | "policyRepo"
  | "policyPermissionRepo"
  | "rolePolicyRepo"
  | "principalRoleRepo"
  | "principalPolicyRepo"
  | "mfaStore"
  | "passwordHasher"
  /** SPEC-006 0.6.0 — `disable.ts`'s seeded-owner guard (REQ-11). */
  | "ownerPrincipalId"
  /** Delete-user plan v2 Slice 2 — `delete.ts`'s `DELETE_USER` route needs both to hand to
   *  `trashUser`'s `DeleteUserDeps.removeUser`/`.isInTrash`. */
  | "removeUser"
  | "isInTrash"
  | "outbox"
> & Pick<IdentityRouteDepsSlice, "transactions" | "tokens">;

/** Registrar signature for the users/roles/policies route modules (mirrors `RouteRegistrar`). */
export type UsersRouteRegistrar = (required: { errors: RouteErrorPorts; app: Express; deps: UsersRouteDeps }, optional?: Record<string, never>) => void;

type IdentityServiceRouteDeps = Pick<UsersRouteDeps,
  "transactions" | "userRepo" | "sessionRepo" | "roleRepo" | "policyRepo" | "policyPermissionRepo" |
  "rolePolicyRepo" | "principalRoleRepo" | "principalPolicyRepo" | "mfaStore" | "passwordHasher" | "idGen" | "tokens"
> & { principalRepo: IdentityRepos["principals"]; clock: Pick<UsersRouteDeps["clock"], "nowIso"> };

/** Assemble the `IdentityRepos` bag identity functions expect from `RouteDeps`'s flat fields. */
export function identityReposFrom(
  { deps }: { deps: Pick<IdentityServiceRouteDeps, "transactions" | "principalRepo" | "userRepo" | "sessionRepo" | "roleRepo" | "policyRepo" | "policyPermissionRepo" | "rolePolicyRepo" | "principalRoleRepo" | "principalPolicyRepo"> },
  _optional: Record<string, never> = {},
): IdentityRepos {
  return {
    transactions: deps.transactions,
    principals: deps.principalRepo,
    users: deps.userRepo,
    sessions: deps.sessionRepo,
    roles: deps.roleRepo,
    policies: deps.policyRepo,
    policyPermissions: deps.policyPermissionRepo,
    rolePolicies: deps.rolePolicyRepo,
    principalRoles: deps.principalRoleRepo,
    principalPolicies: deps.principalPolicyRepo,
  };
}

/** Assemble the `AuthServiceDeps` bag `grant-service.ts`'s transitions expect from `RouteDeps`. */
export function identityServiceDepsFrom(deps: IdentityServiceRouteDeps & Partial<Pick<UsersRouteDeps, "outbox" | "isInTrash" | "ownerPrincipalId">>): AuthServiceDeps {
  return {
    repos: identityReposFrom({ deps }),
    ...(deps.mfaStore ? { mfaStore: deps.mfaStore } : {}),
    hasher: deps.passwordHasher,
    clock: { nowMs: () => Date.parse(deps.clock.nowIso()) },
    idGen: deps.idGen,
    tokens: deps.tokens,
    // Non-Users consumers assemble read/grant services here too. UsersRouteDeps requires all
    // rename ports; a bare Jini service reports a missing rename port as an internal wiring fault.
    usernameChanges: deps.outbox && deps.isInTrash && deps.ownerPrincipalId
      ? createUsernameChangePort({ outbox: deps.outbox, isInTrash: deps.isInTrash, idGen: deps.idGen,
        seededOwnerPrincipalId: deps.ownerPrincipalId }) : undefined,
  };
}
