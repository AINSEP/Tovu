import type { ReactNode } from "react";
import type { AdminPanel } from "@jini-ai/admin/core";
import type { UseAdminLocaleHook } from "@jini-ai/admin/react/kit";

/** Route data shared by panel renderers and the host's module bridge. */
export interface PanelRouteContext {
  readonly view: string | null;
  readonly params: Readonly<Record<string, string>>;
  readonly query: URLSearchParams;
}

/** The host supplies its fallback screen so the panel registry never imports navigation. */
export interface PanelRenderContext extends PanelRouteContext {
  readonly Placeholder: import("react").ComponentType<{ sectionId: string; agentHandle?: string; useAdminLocaleHook: UseAdminLocaleHook }>;
  /** The host's one locale hook, for route loading copy, the Placeholder and module mounts. */
  readonly useAdminLocaleHook: UseAdminLocaleHook;
}

/**
 * What a panel's render thunk receives for the sub-route within its own URL space.
 *
 * `view`/`params` are `null`/`{}` for the panel's own index route (`/posts`, not `/posts/abc`).
 * Each panel below does its own small `switch` on `view` rather than the router doing it, which is
 * what lets a panel own its URL space without editing a shared dispatch — see the file header.
 */
export type PanelRenderer = (ctx: PanelRenderContext, optional?: Record<string, never>) => ReactNode;

/**
 * A Tovu panel: Jini's `AdminPanel`, whose `anyOfPermissions` is the permission ids the panel's
 * landing server route checks. `@jini-ai/admin/core`'s `isPanelAccessible` / `withoutInaccessiblePanels`
 * read it to hide the nav row and gate a direct URL for an operator who holds none of them. NOT A
 * SECURITY BOUNDARY: this only decides whether a row shows and whether a screen mounts; every route
 * re-checks server-side. The point is UX: an editor used to see Users and Roles & Permissions and
 * land on a screen whose first read the server answered 403. An unknown permission list (the session
 * has not answered yet) shows every panel rather than flashing an empty nav.
 * `lib/__tests__/panel-access.unit.test.ts` pins each declared id against the server route file.
 */
export type TovuAdminPanel = AdminPanel<PanelRenderer>;
