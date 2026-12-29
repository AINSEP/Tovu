import { StrictMode, type ComponentType, type ReactNode } from "react";
import type { createRoot as createReactRoot, Root } from "react-dom/client";
import { KitProvider } from "@jini-ai/ui-kit/react";
import { AdminKitProvider } from "@jini-ai/admin/react/kit";
import { UiKitProvider } from "@jini-ai/ui/react-kit";
import { UserManagementKitProvider } from "@jini-ai/user-management/react/kit";
import { ChatSurfacesProvider } from "@jini-ai/chat/react";
import { chatSurfaces } from "./integrations/jini-surfaces";
import { adminKit, uiKit, userManagementKit } from "./integrations/jini-kits";
import { useHostAdminLocale } from "./hooks/admin-locale-dependencies.hooks";
import { tovuAgentAttrs, tovuKit } from "./integrations/jini-admin/kit";
import { App } from "./App";
import { useAdminSession } from "./App.hooks";
import { CommentQueueScopeProvider } from "@jini-ai/admin/comments/react";
import { createCommentsQueueScope } from "./integrations/jini-admin/comments-ports";
import { TovuAdminFailureNotice, TovuServerRestartingBanner } from "./lib/shell-notices-wiring";
import { AdminRecoveryBoundary, ownsAdminRenderFailure } from "./lib/admin-recovery-boundary";
import { createReactRootErrorHandlers } from "@jini-ai/admin/browser";
import { adminTelemetry, reportAdminBrowserFailure } from "./lib/browser-telemetry";
import { adminLogger } from "./lib/shell-collaborators";
import { orFallbackSync } from "@jini-ai/core/errors/idioms";

/** Keep one session owner above App so Jini receives the current queue identity before rendering.
 * Boot and login still use App's existing gates. O(1) composition; session I/O stays in its hook.
 */
function SessionApp(
  { session }: { session: ReturnType<typeof useAdminSession> },
  _optional = {},
): ReactNode {
  // The same function `adminKit.hooks.useAdminLocale` holds: one host locale hook, two references.
  const app = <App useSession={() => session} useAdminLocaleHook={useHostAdminLocale} />;
  if (session.checking || !session.user) return app;
  return <CommentQueueScopeProvider scope={createCommentsQueueScope({ principalId: session.user.id })}>
    {app}
  </CommentQueueScopeProvider>;
}

type QueryProvider = ComponentType<{ children: ReactNode }>;

type AdminGuestRecovery = { report(payload: { code: "ADMIN_RENDER_FAILED"; errorId: string }): void };

function AdminProviders(
  { useAdminSessionHook, queryProvider: QueryScope }: { useAdminSessionHook: typeof useAdminSession; queryProvider: QueryProvider },
  _optional = {},
): ReactNode {
  const session = useAdminSessionHook();
  // Query keys within the shell are shared across screens. Their cache belongs to one sign-in.
  const sessionKey = session.user ? `signed-in:${session.user.id}` : "signed-out";
  return (
    <KitProvider kit={tovuKit} agent={tovuAgentAttrs}>
      <QueryScope key={sessionKey}>
        <UiKitProvider kit={uiKit}>
          <ChatSurfacesProvider surfaces={chatSurfaces}>
            <AdminKitProvider kit={adminKit}>
              <UserManagementKitProvider kit={userManagementKit}>
                {/* Outside App so the notices also show on login and boot screens. */}
                <TovuServerRestartingBanner />
                <TovuAdminFailureNotice />
                <SessionApp session={session} />
              </UserManagementKitProvider>
            </AdminKitProvider>
          </ChatSurfacesProvider>
        </UiKitProvider>
      </QueryScope>
    </KitProvider>
  );
}

/** Production mount shared with the recovery integration tests. */
export function mountAdminRoot(
  { element, createRoot, queryProvider }: { element: HTMLElement; createRoot: typeof createReactRoot; queryProvider: QueryProvider },
  { useAdminSessionHook = useAdminSession, guestRecovery }: {
    useAdminSessionHook?: typeof useAdminSession;
    guestRecovery?: AdminGuestRecovery;
  } = {},
): Root {
  const report = (error: unknown): string => {
    const { errorId } = reportAdminBrowserFailure({ error, operation: "admin.root.render" });
    // The preload binds the reference to the current trusted guest navigation.
    orFallbackSync({
      work: () => guestRecovery?.report({ code: "ADMIN_RENDER_FAILED", errorId }),
      fallback: undefined,
      step: "Admin guest recovery notification",
    });
    return errorId;
  };
  const rootErrors = createReactRootErrorHandlers({
    telemetry: adminTelemetry,
    report: ({ error }) => adminLogger.error({ message: "An admin React boundary caught a render failure." }, { error }),
  });
  const root = createRoot(element, {
    onCaughtError: (error, info) => {
      // Recovery surfaces own the incident shown in their fallback. Other boundaries keep the root hook.
      if (!ownsAdminRenderFailure({ boundary: info.errorBoundary })) rootErrors.onCaughtError(error, info);
    },
    onUncaughtError: (error) => { report(error); },
  });
  root.render(
    <StrictMode>
      <AdminRecoveryBoundary
        operation="admin.root.render" reportFailure={({ error }) => ({ errorId: report(error) })}
      >
        <AdminProviders useAdminSessionHook={useAdminSessionHook} queryProvider={queryProvider} />
      </AdminRecoveryBoundary>
    </StrictMode>,
  );
  return root;
}
