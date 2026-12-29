import { useRowActionGuard } from "@/hooks/use-row-action-guard.hooks";
import { useRoles, type RolesController } from "@jini-ai/admin/roles/hooks/use-roles.hooks";
import { useAdminLocale } from "@/hooks/use-admin-locale.hooks";
import { defaultRolesPort } from "./roles-dependencies.hooks";
import { ROLES_API_ERRORS } from "../roles-host-binding";

/**
 * Binds the real `/api/.../roles` and `/policies` clients — see `roles-dependencies.hooks.ts`. The
 * zero-argument half of the `useX(dependencies)` / `useWiredX()` pair, so `Roles.tsx` composes this
 * and a test composes {@link useRoles} with `createFakeRolesPort`.
 *
 * @returns The same `RolesController` {@link useRoles} returns, wired to the live API client.
 */
export function useWiredRoles(): RolesController {
  const guard = useRowActionGuard();
  const controller = useRoles({ port: defaultRolesPort, errors: ROLES_API_ERRORS, useAdminLocale });
  return {
    ...controller,
    onSaveRole: input => guard({ row: `role:${input.roleId}`, run: () => controller.onSaveRole(input) }),
    onSavePolicy: input => guard({ row: `policy:${input.policyId}`, run: () => controller.onSavePolicy(input) }),
    onDeleteRole: () => {
      const role = controller.pendingRoleDelete;
      return role ? guard({ row: `role:${role.id}`, run: controller.onDeleteRole }) : Promise.resolve();
    },
    onDeletePolicy: () => {
      const policy = controller.pendingPolicyDelete;
      return policy ? guard({ row: `policy:${policy.id}`, run: controller.onDeletePolicy }) : Promise.resolve();
    },
  };
}
