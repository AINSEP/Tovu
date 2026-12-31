import {
  createPolicy, createRole, deletePolicy, deleteRole, removePolicyPermission, updatePolicy, updateRole, writePolicyPermission,
} from "@jini-ai/user-management/server";
import { policyListRoute } from "@jini-ai/user-management/admin-http/routes/users/list-policies";
import { policyPermissionListRoute } from "@jini-ai/user-management/admin-http/routes/users/list-policy-permissions";
import { roleListRoute } from "@jini-ai/user-management/admin-http/routes/users/list-roles";
import { policyPermissionRemoveRoute } from "@jini-ai/user-management/admin-http/routes/users/remove-policy-permission";
import { policyCreateRoute } from "@jini-ai/user-management/admin-http/routes/users/create-policy";
import { roleCreateRoute } from "@jini-ai/user-management/admin-http/routes/users/create-role";
import { policyDeleteRoute } from "@jini-ai/user-management/admin-http/routes/users/delete-policy";
import { roleDeleteRoute } from "@jini-ai/user-management/admin-http/routes/users/delete-role";
import { policyUpdateRoute } from "@jini-ai/user-management/admin-http/routes/users/update-policy";
import { roleUpdateRoute } from "@jini-ai/user-management/admin-http/routes/users/update-role";
import { policyPermissionWriteRoute } from "@jini-ai/user-management/admin-http/routes/users/write-policy-permission";
import { assertActiveOwnerFloor, principalHoldsOwnerWildcard } from "@jini-ai/user-management/identity/delete-user-service";
import { mountAdminJsonRoute } from "#src/server/inbound/admin-http/admin-json-route-ports";
import { adminRouteMountOptions, adminRoutePortDeps } from "#src/server/inbound/admin-http/admin-request-ports";
import { identityServiceDepsFrom, type UsersRouteDeps, type UsersRouteRegistrar } from "#src/server/inbound/admin-http/routes/users/deps";

/**
 * @file The `users` server module's role/policy half (K1, RT-K1-adm-users): the role and policy
 * write routes and a policy's permission-row routes, as Jini route specs
 * (`@jini-ai/user-management/admin-http/routes/users/*`) mounted behind the admin ports.
 *
 * `createUsersModule` (`modules/users.ts`) keeps the registration order and imports these
 * registrars by their old names. `UsersRouteDeps` is read only here, at registration: each mount
 * builds that route's own small deps object. What the specs need from Tovu is injected here: the
 * identity services' deps bag (it binds Tovu's rename port), the permissions no role may be
 * granted (the publishing backstop), and each route's one identity service function, bound from
 * the `@jini-ai/user-management/server` node entry (the specs only see its type).
 *
 * Every write here is authorized inside the identity service (`role.manage`), never by the route,
 * so the mount mode is `"direct"`: none of them ever consulted the publishing-credential override.
 * The three read routes (`list-roles`, `list-policies`, `list-policy-permissions`) are the
 * exception: they asked `authorizeOrRespond` for `role.manage` themselves (no entity type, no
 * entity id — the port forwards neither key when the spec names none), so they mount `"guarded"`.
 * `remove-policy-permission` answers its 204 as a bodiless `routeReply` (a bare `send()`, as before);
 * the host owner guards it calls (`principalHoldsOwnerWildcard`, `assertActiveOwnerFloor`) are
 * Tovu's own and are injected here.
 */

/** Manual publishing is reserved for the owner and built-in admins: no custom role may carry it. */
const UNGRANTABLE_ROLE_PERMISSIONS: readonly string[] = ["publish.backstop", "publish_content.backstop"];
const UNGRANTABLE_ROLE_PERMISSION_REFUSAL = "Manual publishing is reserved for the owner and built-in admins; it cannot be granted to another role.";

/** The port fields plus the identity services' deps bag every role/policy mount passes. `authorize`
 *  and the bag are read per request, as the hand-written routes read `deps`, so a later
 *  reassignment of a `deps` field is still honoured. */
function accessDeps({ deps }: { deps: UsersRouteDeps }, _optional: Record<string, never> = {}) {
  return { ...adminRoutePortDeps({ deps }), identityServiceDeps: () => identityServiceDepsFrom(deps) };
}

export const registerAdminRoleListRoute: UsersRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  const listDeps = { ...accessDeps({ deps }), roleRepo: { list: (required: { workspaceId: string }) => deps.roleRepo.list(required) } };
  mountAdminJsonRoute({ errors, app, spec: roleListRoute, deps: listDeps }, adminRouteMountOptions({ operation: "routes/users/list-roles", authorization: "guarded" }));
};

export const registerAdminPolicyListRoute: UsersRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  const listDeps = { ...accessDeps({ deps }), policyRepo: { list: (required: { workspaceId: string }) => deps.policyRepo.list(required) } };
  mountAdminJsonRoute({ errors, app, spec: policyListRoute, deps: listDeps }, adminRouteMountOptions({ operation: "routes/users/list-policies", authorization: "guarded" }));
};

export const registerAdminPolicyPermissionListRoute: UsersRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  const listDeps = {
    ...accessDeps({ deps }),
    policyRepo: { findById: (required: { workspaceId: string; id: string }) => deps.policyRepo.findById(required) },
    policyPermissionRepo: { listByPolicyId: (required: { workspaceId: string; policyId: string }) => deps.policyPermissionRepo.listByPolicyId(required) },
  };
  mountAdminJsonRoute({ errors, app, spec: policyPermissionListRoute, deps: listDeps }, adminRouteMountOptions({ operation: "routes/users/list-policy-permissions", authorization: "guarded" }));
};

/** The transaction and the row read are bound per request, as the hand-written route read `deps`. */
export const registerAdminPolicyPermissionRemoveRoute: UsersRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  const removeDeps = {
    ...accessDeps({ deps }), removePolicyPermission, principalHoldsOwnerWildcard, assertActiveOwnerFloor,
    transactions: { run: <T>(required: { workspaceId: string; execute: () => Promise<T> }) => deps.transactions.run(required) },
    policyPermissionRepo: { listByPolicyId: (required: { workspaceId: string; policyId: string }) => deps.policyPermissionRepo.listByPolicyId(required) },
  };
  mountAdminJsonRoute({ errors, app, spec: policyPermissionRemoveRoute, deps: removeDeps }, adminRouteMountOptions({ operation: "routes/users/remove-policy-permission", authorization: "direct" }));
};

export const registerAdminRoleCreateRoute: UsersRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: roleCreateRoute, deps: { ...accessDeps({ deps }), createRole } }, adminRouteMountOptions({ operation: "routes/users/create-role", authorization: "direct" }));
};

export const registerAdminRoleUpdateRoute: UsersRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: roleUpdateRoute, deps: { ...accessDeps({ deps }), updateRole } }, adminRouteMountOptions({ operation: "routes/users/update-role", authorization: "direct" }));
};

export const registerAdminRoleDeleteRoute: UsersRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: roleDeleteRoute, deps: { ...accessDeps({ deps }), deleteRole } }, adminRouteMountOptions({ operation: "routes/users/delete-role", authorization: "direct" }));
};

export const registerAdminPolicyCreateRoute: UsersRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: policyCreateRoute, deps: { ...accessDeps({ deps }), createPolicy } }, adminRouteMountOptions({ operation: "routes/users/create-policy", authorization: "direct" }));
};

export const registerAdminPolicyUpdateRoute: UsersRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: policyUpdateRoute, deps: { ...accessDeps({ deps }), updatePolicy } }, adminRouteMountOptions({ operation: "routes/users/update-policy", authorization: "direct" }));
};

export const registerAdminPolicyDeleteRoute: UsersRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: policyDeleteRoute, deps: { ...accessDeps({ deps }), deletePolicy } }, adminRouteMountOptions({ operation: "routes/users/delete-policy", authorization: "direct" }));
};

export function policyPermissionWriteDeps({ deps }: { deps: UsersRouteDeps }, _optional = {}) {
  return {
    ...accessDeps({ deps }), writePolicyPermission,
    ungrantablePermissions: UNGRANTABLE_ROLE_PERMISSIONS, ungrantablePermissionRefusal: UNGRANTABLE_ROLE_PERMISSION_REFUSAL,
  };
}

export const registerAdminPolicyWritePermissionRoute: UsersRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  const writeDeps = policyPermissionWriteDeps({ deps });
  mountAdminJsonRoute({ errors, app, spec: policyPermissionWriteRoute, deps: writeDeps }, adminRouteMountOptions({ operation: "routes/users/write-policy-permission", authorization: "direct" }));
};
