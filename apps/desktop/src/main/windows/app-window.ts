/**
 * @file Host binding for the standalone admin window (own-server and attach modes): binds the
 * default title and the app-window navigation boundary onto Jini `desktop-host/electron/windows`,
 * which owns the window options and the setup ORDER. `main.ts` passes a `BrowserWindow` factory and
 * `shell.openExternal` in.
 */
import { installAppWindowNavigationPolicy, type ElectronNavigableContents } from "@jini-ai/desktop-host/electron/navigation-policy";
import {
  createAppWindow as createGuardedAppWindow,
  type AppWindow,
  type AppWindowOptions,
} from "@jini-ai/desktop-host/electron/windows";

/** Attach mode's title, and any window opened without a site name. Every site's admin page sets the
 *  same `document.title`, which the Jini window pins away, so this is what the Window menu shows. */
const DEFAULT_TITLE = "Tovu";

/**
 * Create, guard and load one standalone admin window.
 *
 * @param url the admin URL to load; its parsed origin is the only one the window may stay on.
 * @param openExternal hands a foreign URL to the operator's own browser.
 * @param assertPartitionHeld `desktop-partition-lock.ts`'s guard; throws for a managed partition this
 *   process has not acquired, so no window opens on a jar a partition pass may be renaming.
 * @throws the guard's `PartitionNotHeldError` before any `BrowserWindow` exists.
 * @param trackWindow the self-test tracker's `add`, when this launch has one.
 * @returns the window, already loading `url`.
 * @complexity O(1).
 */
function createAppWindow<W extends AppWindow<ElectronNavigableContents>>(
  { url, createBrowserWindow, preloadPath, openExternal, assertPartitionHeld }: {
    url: string; createBrowserWindow: (options: AppWindowOptions) => W; preloadPath: string; openExternal: (required: { url: string }) => void;
    assertPartitionHeld: (required: { partition: string | undefined }) => void;
  },
  { title, partition, selftest = false, trackWindow }: {
    title?: string; partition?: string; selftest?: boolean; trackWindow?: (window: W) => void;
  } = {},
): W {
  // Electron creates the partition's session implicitly inside `new BrowserWindow`, so the hold is
  // checked here, before the factory, rather than trusted to every caller.
  assertPartitionHeld({ partition });
  return createGuardedAppWindow({ url, title: title ?? DEFAULT_TITLE, preloadPath, ports: {
    createBrowserWindow,
    installNavigationPolicy: ({ contents, appOrigin }) => installAppWindowNavigationPolicy({ contents, appOrigin, openExternal }),
  } }, { partition, selftest, trackWindow });
}

export { createAppWindow };
