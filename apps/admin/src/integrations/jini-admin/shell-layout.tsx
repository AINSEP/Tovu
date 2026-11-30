import type { Dispatch, ReactNode, Ref, SetStateAction } from "react";
import { KitProvider } from "@jini-ai/ui-kit/react";
import type { AdminPanel } from "@jini-ai/admin/core";
import type { AdminShellHostProps, AdminShellPanel } from "@jini-ai/admin/react/shell";
import type { AdminUser } from "@jini-ai/core/contracts/site/user-management-react";
import { createAdminShellNavigation } from "@jini-ai/admin/browser/shell-navigation";
import { ADMIN_BASE } from "@jini-ai/admin/shell/lib/router";
import { BASE, WORKSPACE_ID } from "@jini-ai/admin/shell/lib/admin-http/config";
import { t } from "../../app-i18n";
import { tovuAgentAttrs, tovuKit } from "./kit";

/**
 * Layout rationale retained from App.chrome.tsx; the corresponding markup is now Jini's.
 *
 * `data-agent-page` is how the page driver reports where it is: `page.find_elements` tags
 * every handle with its nearest `[data-agent-page]` ancestor, and `page.navigate` reads it
 * back to say which page it left and which it landed on. The manifest agentPageId override, not
 * the sidebar panel id — they agree for every route but widget regions, where the published
 * page id and the highlighted sidebar row are genuinely different things.
 * `tabIndex={-1}` — without it, activating the skip link above scrolls `<main>` into
 * view but does not actually move keyboard focus there, since a plain `<main>` isn't
 * natively focusable; the skip link would then satisfy the letter of "skip navigation"
 * while missing the actual point (the next Tab press would resume from wherever focus
 * really was, not from main content). Not in the normal Tab order either way, since -1
 * only allows *programmatic* focus (the skip link's own `href` jump).
 * MailStatusBanner (components/MailStatusBanner) is not mounted while email is parked
 * (owner, 2026-10-23: "we aren't doing anything with email right now"); re-mount it in host content
 * with fetchStatus={api.getMailStatus} when email work resumes (development/todos.md).
 *
 * First focusable element in the app, deliberately before `<Sidebar>` — the auditor
 * measured 26 Tab presses to reach main content from a fresh load, because every route
 * repeats the full sidebar first, paid on every navigation by a keyboard/screen-reader
 * operator. Visually hidden until focused (`.jini-admin-skip-link` in styles.css); the target is
 * `#main-content` on Jini's `<main>`, not a route change, so this works identically
 * whichever section is currently rendered there.
 */

/** Tovu's authenticated shell snapshots and host-owned compositions; no second controller. */
export interface TovuShellLayoutInput {
  panels: readonly AdminPanel<unknown>[];
  route: { shellPath: string; unknownSectionId?: string };
  user: AdminUser;
  permissions: readonly string[] | undefined;
  logout: () => Promise<void>;
  drawer: { open: boolean; setOpen: Dispatch<SetStateAction<boolean>> };
  locale: string;
  className: string;
  contentEl: HTMLElement | null;
  mainRef: Ref<HTMLElement>;
  content: ReactNode;
  sidebar: ReactNode;
  beforeMain: ReactNode;
  afterMain: ReactNode;
  assistant: ReactNode;
  overlays: ReactNode;
  frame: (required: { children: ReactNode }) => ReactNode;
}

/** The page's overlays belong in the same allowed root and agent identity as their triggers. */
function pageContent({ input }: { input: TovuShellLayoutInput }, _optional = {}): ReactNode {
  return <KitProvider kit={tovuKit} agent={tovuAgentAttrs} overlayContainer={input.contentEl}>{input.content}</KitProvider>;
}

/** Keep the manifest's route/agent identity, while Tovu owns aliases, deployment gates and dispatch. */
function shellPanels({ input }: { input: TovuShellLayoutInput }, _optional = {}): readonly AdminShellPanel[] {
  const render = () => pageContent({ input });
  const panels = input.panels.map((panel) => ({ ...panel, render }));
  // Legacy /section/:id must retain its Placeholder identity rather than fall back to Overview.
  if (input.route.unknownSectionId !== undefined) panels.push({
    id: input.route.unknownSectionId, description: "Stored Tovu section", render,
  });
  return panels;
}

/** Only the authenticated layout is delegated: boot/login and their translated copy stay upstream. */
function shellLabels({ locale }: { locale: string }, _optional = {}): AdminShellHostProps["labels"] {
  return {
    openNavigation: t({ locale, key: "Open navigation" }), closeNavigation: t({ locale, key: "Close navigation" }),
    skipToContent: t({ locale, key: "Skip to content" }),
    // Host sidebar and session gates render their own copy; these slots are never selected.
    navigation: "", loading: "", sessionError: "", retry: "", expandSidebar: "", collapseSidebar: "", soon: "",
  };
}

/** Bind the published layout to Tovu's existing owners; snapshot hooks perform no IO or effects. */
export function createTovuShellLayout(input: TovuShellLayoutInput, _optional = {}): AdminShellHostProps {
  return {
    apiBase: BASE, workspace: { workspaceId: WORKSPACE_ID }, adminBase: ADMIN_BASE,
    ids: { sidebar: "admin-sidebar", main: "main-content" }, defaultPanelId: "dashboard",
    railStorageKey: "tovu-admin-sidebar-rail-collapsed", title: "Tovu",
    className: input.className.split(" ").filter((name) => name !== "jini-admin-layout").join(" "),
    mainRef: input.mainRef, panels: shellPanels({ input }), labels: shellLabels({ locale: input.locale }),
    navigation: createAdminShellNavigation({ location: window.location, window, document }),
    useHostSession: () => ({ state: { status: "authenticated", session: { user: input.user, effectivePermissions: input.permissions } },
      // No supplied slot calls refresh: login/bootstrap/permission reads belong to App's session.
      refresh: async () => {}, logout: input.logout }),
    useThemeHook: () => undefined, useRouteHook: () => input.route.shellPath, useDrawerHook: () => input.drawer,
    // Jini only mounts its mobile backdrop while open, so it cannot intercept closed-drawer clicks.
    // The host CSS hides off-canvas behavior above 900px, as with the previous composition.
    slots: {
      login: () => null, sidebar: () => input.sidebar, beforeMain: input.beforeMain, afterMain: input.afterMain,
      assistantAside: input.assistant, overlays: () => input.overlays, frame: input.frame,
      // Tovu orders alias redirects and the Sites hold/redirect before permission refusals.
      noAccess: () => pageContent({ input }),
    },
  };
}
