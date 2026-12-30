import { refuseUnexpectedKeysPort, requireString, ToolInputError } from "@jini-ai/core";
import type { RolesController } from "@jini-ai/admin/roles/hooks/use-roles.hooks";
import { REQUEST_POLICY_PERMISSION_REMOVAL_CAPABILITY } from "@tovu/contracts/admin-chat-actions";
import { useAdminScreenAction } from "../../../lib/admin-screen-action";

function prepareRemovePermission({ controller, input }: { controller: RolesController; input: Record<string, unknown> }) {
  refuseUnexpectedKeysPort(input, ["policyId", "policyPermissionId"]);
  const policyId = requireString({ input, key: "policyId" });
  const permissionId = requireString({ input, key: "policyPermissionId" });
  const policy = controller.policies?.find(candidate => candidate.id === policyId);
  if (!policy || policy.isBuiltin || policy.isFrozen) throw new ToolInputError({ message: "Select a mutable custom policy in Roles & Permissions." });
  if (controller.pendingPermissionRemove) throw new ToolInputError({ message: "The current permission removal is already waiting for the operator." });
  if (controller.permissionPolicyId !== policyId) {
    controller.togglePermissionForm({ policyId });
    return { status: "loading-permissions", policyId };
  }
  if (controller.permissionsLoading) return { status: "loading-permissions", policyId };
  const row = controller.permissionRows.find(candidate => candidate.id === permissionId && candidate.policyId === policyId);
  if (!row) throw new ToolInputError({ message: "The permission row was not found on the selected policy." });
  // This is the same pending selection set by the row's Remove button.
  controller.setPendingPermissionRemove({ policyId, row });
  return { status: "confirmation-required", policyId, policyPermissionId: row.id };
}

export function usePolicyPermissionChat({ controller }: { controller: RolesController }, _optional = {}) {
  useAdminScreenAction({ id: REQUEST_POLICY_PERMISSION_REMOVAL_CAPABILITY.id, handler: input => prepareRemovePermission({ controller, input }) });
}
