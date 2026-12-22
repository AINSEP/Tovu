/**
 * @file A link in the admin to one of the site's own pages opens in the person's default browser,
 * not in the window that holds the admin (owner rule: the desktop app opens outside pages there).
 * The site shares the admin's origin, so Jini's same-origin rule alone would let it take that window.
 */
import { isSameOrigin } from "@jini-ai/desktop-host/electron/navigation-policy";

/** The slice of a `WebContents` this rule touches. */
type AdminContents = {
  getURL(): string;
  on(event: "will-navigate", listener: (event: { preventDefault(): void }, url: string) => void): unknown;
};

const isUnder = ({ url, prefix }: { url: string; prefix: string }): boolean => {
  const { pathname } = new URL(url);
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
};

/**
 * Only a navigation that leaves the admin: a window already showing the public site (the app's own
 * site view) keeps browsing it, and `/api` round trips (sign-ins, exports) need the admin's session.
 */
function leavesAdminForSitePage({ url, currentUrl }: { url: string; currentUrl: string }): boolean {
  if (!isSameOrigin({ candidate: url, reference: currentUrl })) return false;
  if (!isUnder({ url: currentUrl, prefix: "/admin" })) return false;
  return !isUnder({ url, prefix: "/admin" }) && !isUnder({ url, prefix: "/api" });
}

/**
 * `will-navigate` is main-frame only and never fires for `loadURL` or in-page routing, so preview
 * frames, the view toggle and the admin's own router are untouched.
 */
function handSitePagesToBrowser({ contents, openExternal }: {
  contents: AdminContents;
  openExternal: (required: { url: string }) => void;
}, _optional = {}): void {
  contents.on("will-navigate", (event, url) => {
    if (!leavesAdminForSitePage({ url, currentUrl: contents.getURL() })) return;
    event.preventDefault();
    openExternal({ url });
  });
}

export { handSitePagesToBrowser };
