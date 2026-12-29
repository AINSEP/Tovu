import { useCallback } from "react";
import { useContentRefreshSubscription } from "@jini-ai/admin/shell/hooks/use-content-refresh-subscription.hooks";
import { useLocalizedUsers, useUsers as useJiniUsers, type LocalizedUsersController } from "@jini-ai/user-management/react";
import type { UsersPort } from "@jini-ai/core/contracts/site/user-management-react";
import { useAdminLocale } from "@/hooks/use-admin-locale.hooks";
import { navigate as realNavigate } from "@jini-ai/admin/shell/lib/router";
import { WORKSPACE_ID } from "@jini-ai/admin/shell/lib/admin-http/config";
import { defaultUsersPort } from "../users-host-binding";
import { t } from "@jini-ai/admin/users/users-i18n";

/**
 * @file This host's composition of Jini's `useLocalizedUsers`: binds the admin locale hook,
 * `WORKSPACE_ID` and the users dictionary translator. `useUsers` takes the port (a test passes
 * `createFakeUsersPort`); `useWiredUsers` binds the live port and the real router.
 */

/** Bind host locale, workspace scope and dictionary; Jini owns the controller. */
export function useUsers({ port, openOwnPasswordReset, navigate }: { port: UsersPort; openOwnPasswordReset?: boolean; navigate?: (path: string) => void }, _optional: Record<string, never> = {}): LocalizedUsersController {
  // The host owns the deep-link close route (rv1123l FIX 9): back to the Users list. A normal
  // row-menu reset never calls this.
  const onOwnPasswordResetClosed = useCallback(() => navigate?.("/users"), [navigate]);
  return useLocalizedUsers({ port, openOwnPasswordReset, onOwnPasswordResetClosed, useUsers: useJiniUsers, useAdminLocale, queryScope: WORKSPACE_ID, t });
}

const navigateToUserRoute = (routePath: string) => realNavigate({ routePath });

/** Bind the real API and route callback for the product panel. */
export function useWiredUsers(options: { openOwnPasswordReset?: boolean } = {}): LocalizedUsersController {
  const controller = useUsers({ port: defaultUsersPort, navigate: navigateToUserRoute, ...options });
  useContentRefreshSubscription({ resource: "users", onRefresh: () => { void controller.listRetry?.run(); } });
  return controller;
}
