import type { MenuOrder } from "@/lib/admin-live-content";
import { useAdminDetailPanel, recordPaths } from "@/lib/admin-detail-panel.hooks";
import { useRouteGuardedMenuEditor as jiniUseRouteGuardedMenuEditor } from "@jini-ai/admin/screens/menus/hooks/use-route-guarded-menu-editor.hooks";
import { BEFORE_LINK_NAVIGATION_EVENT } from "@jini-ai/admin/browser";
import { useCallback } from "react";
import { useMenuEditor, type MenuEditorController } from "@jini-ai/admin/screens/menus/hooks/use-menu-editor.hooks";
import { navigate as realNavigate } from "@jini-ai/admin/shell/lib/router";

import { useAdminLocale } from "@/hooks/use-admin-locale.hooks";
import { t as translate } from "../menus-i18n";
import { defaultMenusPort, menusHostKit } from "../menus-host-ports";

/**
 * @file This host's binding of `@jini-ai/admin`'s `useMenuEditor`: the real menus port, the real
 * `lib/router` `navigate`, a `MENUS_DICT`-bound translator and the menus host kit.
 */

/**
 * Binds the real `/api/.../menus` client, the real `lib/router` `navigate`, and a
 * `MENUS_DICT`-bound translator — see `@jini-ai/admin`'s `menus-dependencies.hooks.ts`.
 *
 * The zero-argument-dependencies half of the `useX(dependencies)` / `useWiredX()` pair, so
 * `MenuEditor.tsx` composes this and a test composes `useMenuEditor` with
 * `createFakeMenusPort`.
 */
export function useWiredMenuEditor({ menuId }: { menuId: string | null }, _optional = {}): MenuEditorController {
  const locale = useAdminLocale();
  const t = (key: string): string => translate({ locale: locale, key: key });
  const navigate = useCallback((routePath: string, options?: { replace?: boolean }) => options === undefined ? realNavigate({ routePath }) : realNavigate({ routePath }, options), []);
  const controller = useMenuEditor({ menuId, dependencies: { port: defaultMenusPort, navigate, t, kit: menusHostKit } });
  const { menu, items, mode, loading, saving } = controller;
  useAdminDetailPanel({ paths: recordPaths({ base: "/menus", row: menu }),
    panel: menu && menuId && !loading
      ? { kind: "menu", id: menu.id, version: menu.version, mode, order: menuOrder(items) } : null }, {
    order: items,
    move({ itemId, direction }) {
      const paths = menuPaths(items, itemId, direction);
      if (saving || mode !== "items" || paths.length !== 1 || !paths[0]) return false;
      controller.moveAt({ path: paths[0], direction });
      return true;
    },
  });
  return controller;
}

// The sidebar never calls the header; bind the dirty check while mounted and let the router own Back too.
export function useRouteGuardedMenuEditor({ menuId }: { menuId: string | null }, _optional = {}): MenuEditorController {
  const subscribeBeforeNavigation = useCallback((listener: (event: Event) => void) => {
    window.addEventListener(BEFORE_LINK_NAVIGATION_EVENT, listener);
    return () => window.removeEventListener(BEFORE_LINK_NAVIGATION_EVENT, listener);
  }, []);
  return jiniUseRouteGuardedMenuEditor({ menuId, useMenuEditorHook: useWiredMenuEditor, subscribeBeforeNavigation });
}

type Items = MenuEditorController["items"];

function menuOrder(items: Items): MenuOrder[] {
  return items.map(({ id, children }) => children?.length ? { id, children: menuOrder(children) } : { id });
}

/** Duplicate draft IDs must never select an arbitrary node, even at a sibling boundary. */
function menuPaths(items: Items, id: string, direction: number, parent: number[] = []): (number[] | null)[] {
  const matches: (number[] | null)[] = [];
  items.forEach((item, index) => {
    const path = [...parent, index];
    if (item.id === id) matches.push(items[index + direction] ? path : null);
    if (item.children) matches.push(...menuPaths(item.children, id, direction, path));
  });
  return matches;
}
