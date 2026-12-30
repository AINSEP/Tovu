import { refuseUnexpectedKeysPort, requireString, ToolInputError } from "@jini-ai/core";
import type { LocalizedUsersController } from "@jini-ai/user-management/react";
import { OPEN_USER_PASSWORD_RESET_CAPABILITY } from "@tovu/contracts/admin-chat-actions";
import { useAdminScreenAction } from "../../../lib/admin-screen-action";

function openPasswordForm({ controller, input }: { controller: LocalizedUsersController; input: Record<string, unknown> }) {
  refuseUnexpectedKeysPort(input, ["principalId"]);
  const principalId = requireString({ input, key: "principalId" });
  const user = controller.users?.find(candidate => candidate.principalId === principalId);
  if (!user || !controller.rowCapabilities(user).canResetPassword) {
    throw new ToolInputError({ message: "Password reset is not available for this user in the attached Users screen." });
  }
  if (controller.resetPasswordFor || controller.passwordSaving) {
    throw new ToolInputError({ message: "Finish or cancel the password reset already open." });
  }
  controller.openResetPassword(user);
  return { status: "input-required", principalId };
}

export function usePasswordResetChat({ controller }: { controller: LocalizedUsersController }, _optional = {}) {
  useAdminScreenAction({ id: OPEN_USER_PASSWORD_RESET_CAPABILITY.id, handler: input => openPasswordForm({ controller, input }) });
}
