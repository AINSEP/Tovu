import "../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import express from "express";
import type { NextFunction, Request, Response } from "express";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { createRouteDeps } from "#src/server/runtime/composition/app";
import type { UsersRouteDeps, UsersRouteRegistrar } from "../deps.js";

/** Only the registrar is shared. Each call builds a new app, identity store and error recorder. */
export function userRouteFactory(register: UsersRouteRegistrar) {
  return (overrides: Partial<UsersRouteDeps> = {}, principalId?: string) =>
    createEnvironment(register, overrides, principalId);
}

async function createEnvironment(
  register: UsersRouteRegistrar,
  depsOverrides: Partial<UsersRouteDeps> = {},
  principalId?: string
): Promise<{ app: express.Express; deps: UsersRouteDeps; ownerId: string }> {
  const routeErrors = createRouteIncidentReporter().errors;
  const base = createRouteDeps();
  await base.identityReady;
  const ownerId = await base.ownerPrincipalId;
  const callerId = principalId ?? ownerId;

  const deps: UsersRouteDeps = {
    workspaceId: base.workspaceId,
    authorize: base.authorize,
    clock: base.clock,
    idGen: base.idGen,
    principalRepo: base.principalRepo,
    userRepo: base.userRepo,
    sessionRepo: base.sessionRepo,
    roleRepo: base.roleRepo,
    policyRepo: base.policyRepo,
    policyPermissionRepo: base.policyPermissionRepo,
    rolePolicyRepo: base.rolePolicyRepo,
    principalRoleRepo: base.principalRoleRepo,
    principalPolicyRepo: base.principalPolicyRepo,
    passwordHasher: base.passwordHasher,
    transactions: base.transactions,
    tokens: base.tokens,
    ownerPrincipalId: base.ownerPrincipalId,
    removeUser: base.removeUser,
    isInTrash: base.isInTrash,
    outbox: base.outbox,
    ...depsOverrides,
  };
  const app = express();
  app.use(express.json());
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.locals.principal = { id: callerId };
    next();
  });
  register({ errors: routeErrors, app, deps });
  return { app, deps, ownerId };
}

/** Mint a bare principal directly via the repo (bypassing CREATE_USER's gate) — mirrors
 *  `grant-service.test.ts`'s `seedBarePrincipal`. */
export async function seedBarePrincipal(
  deps: UsersRouteDeps,
  id: string,
  kind: "user" | "api_key" | "system" = "user"
): Promise<void> {
  await deps.principalRepo.save({
    id,
    workspaceId: deps.workspaceId,
    kind,
    displayName: id,
    status: "active",
    createdAt: deps.clock.nowIso(),
  });
}

export async function attachRoleManageOnlyPolicy(deps: UsersRouteDeps, principalId: string): Promise<void> {
  const policyId = `role-manage-only-${principalId}`;
  await deps.policyRepo.save({
    version: 1,
    id: policyId,
    workspaceId: deps.workspaceId,
    name: policyId,
    isBuiltin: false,
    isFrozen: false,
  });
  await deps.policyPermissionRepo.save({
    id: `pp-${policyId}`,
    workspaceId: deps.workspaceId,
    policyId,
    permission: "role.manage",
    resourceType: null,
    constraintJson: null,
  });
  await deps.principalPolicyRepo.save({
    id: `pa-${principalId}`,
    workspaceId: deps.workspaceId,
    principalId,
    policyId,
  });
}
