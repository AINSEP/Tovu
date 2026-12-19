/**
 * @file Host binding for the standalone admin window (own-server and attach modes): binds the
 * default title and the app-window navigation boundary onto Jini `desktop-host/electron/windows`,
 * which owns the window options and the setup ORDER. `main.ts` passes a `BrowserWindow` factory and
 * `shell.openExternal` in.
 */
import { installAppWindowNavigationPolicy, isSameOrigin, type ElectronNavigableContents } from "@jini-ai/desktop-host/electron/navigation-policy";
import {
  createAppWindow as createGuardedAppWindow,
  type AppWindow,
  type AppWindowOptions,
} from "@jini-ai/desktop-host/electron/windows";
import { isHostedMcpSignInLinkPath, isHostedSignInLinkPath } from "@tovu/contracts/hosted-sign-in-links";

function isLoopbackPreviewUrl({ url }: { url: string }, _optional = {}): boolean {
  const { hostname, pathname } = new URL(url);
  return hostname === "127.0.0.1" && pathname !== "/admin" && !pathname.startsWith("/admin/") &&
    pathname !== "/api" && !pathname.startsWith("/api/");
}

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
  { url, createBrowserWindow, preloadPath, openExternal, openExternalSignIn, assertPartitionHeld }: {
    url: string; createBrowserWindow: (options: AppWindowOptions) => W; preloadPath: string; openExternal: (required: { url: string }) => void;
    openExternalSignIn?: (required: { url: string; contents: W["webContents"] }) => void;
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
    installNavigationPolicy: ({ contents, appOrigin }) => {
      const isExternalSignInUrl = ({ url: target }: { url: string }): boolean => {
        if (!openExternalSignIn) return false;
        if (!isSameOrigin({ candidate: target, reference: appOrigin })) return false;
        const { pathname } = new URL(target);
        return isHostedMcpSignInLinkPath({ pathname }) || isHostedSignInLinkPath({ pathname });
      };
      const previewAwareContents: ElectronNavigableContents = {
        on: contents.on.bind(contents),
        setWindowOpenHandler: (handler) => contents.setWindowOpenHandler(details => {
          const result = handler(details);
          if (result.action === "deny" || !isLoopbackPreviewUrl(details)) return result;
          openExternal({ url: details.url });
          return { action: "deny" };
        }),
      };
      installAppWindowNavigationPolicy({ contents: previewAwareContents, appOrigin, isExternalSignInUrl, openExternal: ({ url: target }) => {
        if (isExternalSignInUrl({ url: target })) openExternalSignIn?.({ url: target, contents });
        else openExternal({ url: target });
      } });
    },
  } }, { partition, selftest, trackWindow });
}

export { createAppWindow };
