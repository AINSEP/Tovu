/**
 * @file The View and History menus for a window whose own page IS the admin (own-server and attach
 * mode), and attach mode's whole application menu.
 *
 * The sites-home menus (`boot-sequence.ts`'s `appWideMenuTemplate`) only send a command to the
 * sites-home preload, which routes it to the visible tab. These windows load the speech preload,
 * which subscribes to none of those channels, so the same items would do nothing here. There is no
 * tab to route to either: the focused window's own page is always the target, so Zoom uses
 * Electron's roles and Back/Forward act on that page directly.
 *
 * No Find menu: these windows have no find bar to open.
 *
 * No runtime `electron` import, so it can be tested under plain `node --test`.
 */
import type { MenuItemConstructorOptions } from "electron";
import { viewMenu } from "@jini-ai/desktop-host/electron/usability";

/** Hidden `=` alias: Plus needs Shift on most keyboards, as `zoom-menu.ts` explains. */
const PAGE_ZOOM_ITEMS: MenuItemConstructorOptions[] = [
  { role: "resetZoom" },
  { role: "zoomIn" },
  { role: "zoomIn", accelerator: "CmdOrCtrl+=", visible: false },
  { role: "zoomOut" },
];

/** Native role items that own-server and attach mode both show, declared once. */
export const CLOSE_ITEM = { role: "close" } as const;
export const EDIT_MENU = { role: "editMenu" } as const;
export const WINDOW_MENU = { role: "windowMenu" } as const;

/** The application menu exists on macOS only. @complexity O(1). */
export function appMenus({ platform }: { platform: NodeJS.Platform }, _optional = {}): MenuItemConstructorOptions[] {
  return platform === "darwin" ? [{ role: "appMenu" }] : [];
}

/** The focused window as a menu click hands it over; a `BaseWindow` has no `webContents`. */
interface PageWindow {
  isDestroyed(): boolean;
  webContents?: { navigationHistory: { goBack(): void; goForward(): void } };
}

export type PageHistoryDirection = "goBack" | "goForward";

/** Move the focused window's own page through its history. @complexity O(1). */
export function navigatePage({ window, direction }: { window: PageWindow | undefined; direction: PageHistoryDirection }, _optional = {}): boolean {
  if (!window || window.isDestroyed() || !window.webContents) return false;
  window.webContents.navigationHistory[direction]();
  return true;
}

/** View (reload, DevTools, zoom, full screen) and History (Back, Forward). @complexity O(1). */
export function pageWindowMenus(_required: Record<string, never>, _optional = {}): MenuItemConstructorOptions[] {
  return [
    viewMenu({ label: "View", zoomItems: PAGE_ZOOM_ITEMS }),
    {
      label: "History",
      submenu: [
        { label: "Back", accelerator: "CmdOrCtrl+[", click: (_item, window) => navigatePage({ window, direction: "goBack" }) },
        { label: "Forward", accelerator: "CmdOrCtrl+]", click: (_item, window) => navigatePage({ window, direction: "goForward" }) },
      ],
    },
  ];
}

/** Attach mode's application menu: Electron's default menus with working View and History, then Settings. @complexity O(1). */
export function attachMenuTemplate({ platform, settings }: { platform: NodeJS.Platform; settings: MenuItemConstructorOptions }, _optional = {}): MenuItemConstructorOptions[] {
  return [
    ...appMenus({ platform }),
    { label: "File", submenu: [CLOSE_ITEM] },
    EDIT_MENU,
    ...pageWindowMenus({}),
    WINDOW_MENU,
    { role: "help", submenu: [] },
    settings,
  ];
}
