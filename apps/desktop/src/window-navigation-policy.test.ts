/**
 * @file Proof for `window-navigation-policy.ts` — the popup and navigation boundary every
 * `createWindow` window gets, and the origin primitive the `<webview>` guest policy shares with it.
 *
 * The defect this pins: `createWindow` allowed any popup whose URL merely STARTED WITH the app's
 * origin, so `http://127.0.0.1:4567@evil.example/admin` (userinfo `127.0.0.1:4567`, host
 * `evil.example`) opened inside Electron and inherited the window's speech preload, `tovuFiles`
 * included. Every other URL went to `shell.openExternal` whatever its scheme, and the window had no
 * `will-navigate` policy at all.
 *
 * Where each policy is installed (createWindow, the sites home window, every webview guest) is
 * tested through the real modules in `src/main/windows/` (`app-window.test.ts`,
 * `sites-home-window.test.ts`, `guest-navigation.test.ts`).
 */
import test from "node:test";
import { EventEmitter } from "node:events";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";
import { installWebviewGuestPolicy } from "@jini-ai/desktop-host/shell/guest-navigation";
import * as signInLinks from "@tovu/contracts/hosted-sign-in-links";
import { createAppWindow } from "./main/windows/app-window.ts";
import { openSignInInBrowser } from "./main/windows/sign-in-browser-handoff.ts";
import { bindWindowSessionFetch } from "./main/boot/site-session-fetch.ts";
import { NOOP_OPERATION_TRACKER } from "@jini-ai/core/errors/reporter";
import { handSitePagesToBrowser } from "./main/windows/admin-link-handoff.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  installAppWindowNavigationPolicy,
  installGuestWindowOpenPolicy,
  installRendererNavigationPolicy,
  isExternalBrowserUrl,
  isSameOrigin,
  isShellPageUrl,
} from "@jini-ai/desktop-host/electron/navigation-policy";
import type { ElectronNavigableContents as NavigableContents, WindowOpenResponse } from "@jini-ai/desktop-host/electron/navigation-policy";
import { readMainSources } from "./test-support/main-source.test-support.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// The sign-in handoff reaches the window session through the tracked fetch adapter.
const signInFetchPorts = { bindWindowSessionFetch, desktopOperations: { trackOperation: () => NOOP_OPERATION_TRACKER } };

const APP_ORIGIN = "http://127.0.0.1:4567";

/** A `webContents` stand-in that keeps whatever the policy registers, plus every URL handed to the
 *  OS browser. */
function installOnFake(
  install: (args: { contents: NavigableContents; openExternal: (required: { url: string }) => void }) => void = ({ contents, openExternal }) =>
    installAppWindowNavigationPolicy({ contents, appOrigin: APP_ORIGIN, openExternal }),
) {
  let openHandler: ((details: { url: string }) => WindowOpenResponse) | undefined;
  let navigateListener: ((event: { preventDefault(): void }, url: string) => void) | undefined;
  let redirectListener: ((details: { url: string; isMainFrame: boolean; preventDefault(): void }) => void) | undefined;
  const opened: string[] = [];
  const contents: NavigableContents = {
    setWindowOpenHandler(handler) {
      openHandler = handler;
    },
    on(event, listener) {
      if (event === "will-navigate") navigateListener = listener as typeof navigateListener;
      if (event === "will-redirect") redirectListener = listener as typeof redirectListener;
      return contents;
    },
  };
  install({ contents, openExternal: ({ url }) => opened.push(url) });

  return {
    opened,
    windowOpen(url: string): WindowOpenResponse {
      assert.ok(openHandler, "expected a window-open handler to be registered");
      return openHandler({ url });
    },
    /** @returns whether the navigation was prevented. */
    navigate(url: string): boolean {
      assert.ok(navigateListener, "expected a will-navigate listener to be registered");
      let prevented = false;
      navigateListener({ preventDefault: () => (prevented = true) }, url);
      return prevented;
    },
    /** @returns whether the redirect's navigation was prevented. */
    redirect(url: string, isMainFrame: boolean): boolean {
      assert.ok(redirectListener, "expected a will-redirect listener to be registered");
      let prevented = false;
      redirectListener({ url, isMainFrame, preventDefault: () => (prevented = true) });
      return prevented;
    },
  };
}

test("a popup whose URL only STARTS WITH the app origin is denied — userinfo is not the host", () => {
  const fake = installOnFake();
  assert.deepEqual(fake.windowOpen("http://127.0.0.1:4567@evil.example/admin"), { action: "deny" });
});

test("a popup to the same host on a different port is denied", () => {
  const fake = installOnFake();
  assert.deepEqual(fake.windowOpen("http://127.0.0.1:4568/admin"), { action: "deny" });
  assert.deepEqual(fake.windowOpen("http://127.0.0.1:45670/admin"), { action: "deny" });
});

test("a popup to the same host and port over a different scheme is denied", () => {
  const fake = installOnFake();
  assert.deepEqual(fake.windowOpen("https://127.0.0.1:4567/admin"), { action: "deny" });
});

test("a same-origin popup is still allowed in the app, and nothing is handed to the OS", () => {
  const fake = installOnFake();
  assert.deepEqual(fake.windowOpen("http://127.0.0.1:4567/admin/pages?tab=drafts#top"), { action: "allow" });
  assert.deepEqual(fake.windowOpen("http://127.0.0.1:4567/"), { action: "allow" });
  assert.deepEqual(fake.opened, []);
});

test("a denied http(s) popup is handed to the OS browser, exactly as requested", () => {
  const fake = installOnFake();
  assert.deepEqual(fake.windowOpen("https://example.com/view?x=1"), { action: "deny" });
  assert.deepEqual(fake.opened, ["https://example.com/view?x=1"]);
});

test("a URL carrying credentials is refused and never handed to the OS browser", () => {
  const fake = installOnFake();
  for (const url of ["http://127.0.0.1:4567@evil.example/admin", "https://user:secret@example.com/"]) {
    assert.deepEqual(fake.windowOpen(url), { action: "deny" }, url);
    assert.equal(fake.navigate(url), true, url);
    assert.equal(fake.redirect(url, true), true, url);
  }
  assert.deepEqual(fake.opened, []);
});

test("a popup with any non-http(s) scheme is denied and never reaches shell.openExternal", () => {
  const fake = installOnFake();
  const refused = [
    "javascript:alert(1)",
    "file:///etc/passwd",
    "data:text/html,<script>alert(1)</script>",
    "smb://evil.example/share",
    "vscode://file/etc/passwd",
    "ms-msdt:/id",
    "not a url",
    "",
  ];
  for (const url of refused) {
    assert.deepEqual(fake.windowOpen(url), { action: "deny" }, url);
  }
  assert.deepEqual(fake.opened, []);
});

test("in-window navigation to another origin is prevented and handed to the OS browser", () => {
  const fake = installOnFake();
  assert.equal(fake.navigate("http://127.0.0.1:4567@evil.example/admin"), true);
  assert.equal(fake.navigate("http://127.0.0.1:4568/admin"), true);
  assert.equal(fake.navigate("https://example.com/"), true);
  assert.deepEqual(fake.opened, ["http://127.0.0.1:4568/admin", "https://example.com/"]);
});

test("in-window navigation to a non-http(s) scheme is prevented and never reaches shell.openExternal", () => {
  const fake = installOnFake();
  assert.equal(fake.navigate("javascript:alert(1)"), true);
  assert.equal(fake.navigate("file:///etc/passwd"), true);
  assert.equal(fake.navigate("smb://evil.example/share"), true);
  assert.equal(fake.navigate("not a url"), true);
  assert.deepEqual(fake.opened, []);
});

test("in-window same-origin navigation is left alone — the admin has to keep working", () => {
  const fake = installOnFake();
  assert.equal(fake.navigate("http://127.0.0.1:4567/admin/login?next=%2Fadmin%2F"), false);
  assert.equal(fake.navigate("http://127.0.0.1:4567/"), false);
  assert.deepEqual(fake.opened, []);
});

test("a main-frame server redirect to another origin is prevented and handed to the OS browser", () => {
  // `will-navigate` does not fire for a 30x, and a site's own redirect rules may name an absolute,
  // allowlisted origin (`apps/website/src/features/redirects`). Without this, a same-origin click
  // that redirects lands a foreign origin in this window, preload and all.
  const fake = installOnFake();
  assert.equal(fake.redirect("https://partner.example/landing", true), true);
  assert.equal(fake.redirect("http://127.0.0.1:4567@evil.example/admin", true), true);
  assert.equal(fake.redirect("smb://evil.example/share", true), true);
  assert.deepEqual(fake.opened, ["https://partner.example/landing"]);
});

test("a same-origin main-frame redirect, and any subframe redirect, is left alone", () => {
  // A subframe never runs the preload (no `nodeIntegrationInSubFrames`), so an embed that redirects
  // across origins is the page's business, not this boundary's.
  const fake = installOnFake();
  assert.equal(fake.redirect("http://127.0.0.1:4567/admin/login", true), false);
  assert.equal(fake.redirect("https://video.example/embed/123", false), false);
  assert.deepEqual(fake.opened, []);
});

test("isSameOrigin compares parsed origins, and an opaque or unparseable origin never matches", () => {
  assert.equal(isSameOrigin({ candidate: "http://127.0.0.1:4567/admin", reference: "http://127.0.0.1:4567" }), true);
  assert.equal(isSameOrigin({ candidate: "http://127.0.0.1:4567/admin", reference: "http://127.0.0.1:4567/other/" }), true);
  assert.equal(isSameOrigin({ candidate: "http://127.0.0.1:4567@evil.example/", reference: "http://127.0.0.1:4567" }), false);
  assert.equal(isSameOrigin({ candidate: "http://127.0.0.1:45670/", reference: "http://127.0.0.1:4567" }), false);
  // Two opaque origins both serialize as "null"; equal strings, not the same origin.
  assert.equal(isSameOrigin({ candidate: "file:///a", reference: "file:///b" }), false);
  assert.equal(isSameOrigin({ candidate: "data:text/html,a", reference: "data:text/html,a" }), false);
  assert.equal(isSameOrigin({ candidate: "", reference: "" }), false);
  assert.equal(isSameOrigin({ candidate: "not a url", reference: "not a url" }), false);
});

test("isExternalBrowserUrl admits only parseable http and https URLs", () => {
  assert.equal(isExternalBrowserUrl({ raw: "https://example.com/" }), true);
  assert.equal(isExternalBrowserUrl({ raw: "http://127.0.0.1:4567/" }), true);
  assert.equal(isExternalBrowserUrl({ raw: "javascript:alert(1)" }), false);
  assert.equal(isExternalBrowserUrl({ raw: "file:///etc/passwd" }), false);
  assert.equal(isExternalBrowserUrl({ raw: "mailto:a@example.com" }), false);
  assert.equal(isExternalBrowserUrl({ raw: "not a url" }), false);
});

/** A `setWindowOpenHandler`-only stand-in for {@link installGuestWindowOpenPolicy}'s tests. */
function installGuestPopupOnFake(isSupervisedGuestUrl: (url: string) => boolean) {
  let openHandler: ((details: { url: string }) => WindowOpenResponse) | undefined;
  const opened: string[] = [];
  const contents: Pick<NavigableContents, "setWindowOpenHandler"> = {
    setWindowOpenHandler(handler) {
      openHandler = handler;
    },
  };
  installGuestWindowOpenPolicy({ contents, isSupervisedGuestUrl: ({ url }) => isSupervisedGuestUrl(url), openExternal: ({ url }) => opened.push(url) });
  return {
    opened,
    windowOpen(url: string): WindowOpenResponse {
      assert.ok(openHandler, "expected a window-open handler to be registered");
      return openHandler({ url });
    },
  };
}

test("guest popup: an ordinary https(s) link is denied in-app and handed to the OS browser", () => {
  // The defect this pins: a `window.open` from inside the admin webview (a chat card's sign-in
  // link, say) used to be silently swallowed — the guest's popup handler only forwarded a
  // SUPERVISED site's own url, never an ordinary external link, unlike the standalone
  // `createWindow` path's `installAppWindowNavigationPolicy`.
  const fake = installGuestPopupOnFake(() => false); // no site this launch supervises matches
  assert.deepEqual(fake.windowOpen("https://example.com/sign-in?token=abc"), { action: "deny" });
  assert.deepEqual(fake.windowOpen("http://example.com/x"), { action: "deny" });
  assert.deepEqual(fake.opened, ["https://example.com/sign-in?token=abc", "http://example.com/x"]);
});

test("guest popup: a supervised site's own url is still handed to the OS browser", () => {
  const fake = installGuestPopupOnFake((url) => url.startsWith("http://127.0.0.1:4567/"));
  assert.deepEqual(fake.windowOpen("http://127.0.0.1:4567/admin/pages"), { action: "deny" });
  assert.deepEqual(fake.opened, ["http://127.0.0.1:4567/admin/pages"]);
});

test("guest popup: a non-http(s) scheme is denied and never reaches shell.openExternal", () => {
  const fake = installGuestPopupOnFake(() => false);
  for (const url of ["javascript:alert(1)", "file:///etc/passwd", "not a url", ""]) {
    assert.deepEqual(fake.windowOpen(url), { action: "deny" }, url);
  }
  assert.deepEqual(fake.opened, []);
});

test("guest popup: a throwing openExternal never escapes the handler — a guest callback throw blanks the window", () => {
  const contents: Pick<NavigableContents, "setWindowOpenHandler"> = {
    setWindowOpenHandler(handler) {
      assert.deepEqual(
        handler({ url: "https://example.com/" }),
        { action: "deny" },
        "the handler must still return deny even when openExternal throws",
      );
    },
  };
  installGuestWindowOpenPolicy({
    contents,
    isSupervisedGuestUrl: () => false,
    openExternal: () => {
      throw new Error("boom");
    },
  });
});

const RENDERER = "file:///Applications/Tovu.app/Contents/Resources/app/dist/renderer/index.html";
const pages = () => ({
  isSupervisedSite: ({ url }: { url: string }) => url.startsWith("http://127.0.0.1:4567/"), // the fake's own shortcut; the real one is isSupervisedGuestUrl
  rendererFileUrl: RENDERER,
});

test("isShellPageUrl admits a supervised site's pages", () => {
  assert.equal(isShellPageUrl({ raw: "http://127.0.0.1:4567/admin/", pages: pages() }), true);
  assert.equal(isShellPageUrl({ raw: "http://127.0.0.1:4568/admin/", pages: pages() }), false);
});

test("isShellPageUrl admits attach mode's origin by parsed origin, and nothing when there is no attach url", () => {
  const attach = { attachUrl: "http://localhost:5173" };
  assert.equal(isShellPageUrl({ raw: "http://localhost:5173/admin/pages", pages: pages() }, attach), true);
  assert.equal(isShellPageUrl({ raw: "http://localhost:5173@evil.example/admin/", pages: pages() }, attach), false);
  assert.equal(isShellPageUrl({ raw: "http://localhost:51730/admin/", pages: pages() }, attach), false);
  assert.equal(isShellPageUrl({ raw: "http://localhost:5173/admin/", pages: pages() }), false);
  assert.equal(isShellPageUrl({ raw: "http://localhost:5173/admin/", pages: pages() }, { attachUrl: "" }), false);
});

test("isShellPageUrl admits the sites home renderer's own file, whatever its hash or query, and no other file", () => {
  assert.equal(isShellPageUrl({ raw: RENDERER, pages: pages() }), true);
  assert.equal(isShellPageUrl({ raw: `${RENDERER}#/projects`, pages: pages() }), true);
  assert.equal(isShellPageUrl({ raw: `${RENDERER}?tab=1`, pages: pages() }), true);
  assert.equal(isShellPageUrl({ raw: "file:///tmp/index.html", pages: pages() }), false);
  assert.equal(isShellPageUrl({ raw: "file://evil-host/Applications/Tovu.app/Contents/Resources/app/dist/renderer/index.html", pages: pages() }), false);
});

test("isShellPageUrl refuses foreign pages and garbage without throwing", () => {
  for (const raw of ["https://evil.example/admin/", "javascript:alert(1)", "data:text/html,x", "about:blank", "", "not a url"]) {
    assert.equal(isShellPageUrl({ raw, pages: pages() }, { attachUrl: "http://localhost:5173" }), false, raw);
  }
});

// Source text on purpose: `isShellPage` is a one-line binding in the Electron entry
// (`src/main/index.ts`), which imports "electron" at module scope and cannot load under node --test.
// `isShellPageUrl` itself is covered above; this pins only that the entry feeds it the live inputs.
test("main.ts registers the speech channels with the shell-page sender check and incident reporter", () => {
  const source = readMainSources();
  assert.match(source, /registerNativeSpeechIpc\(\s*\{ ipcMain, isTrustedSender: \(\{ senderUrl \}\) => isShellPage\(\{ raw: senderUrl \}\), host, port: speechPort \},\s*\{ reporter: desktopReporter \},?\s*\)/);
  const shellPage = source.slice(source.indexOf("function isShellPage("), source.indexOf("function registerGuestNavigationPolicy("));
  assert.match(
    shellPage,
    /isShellPageUrl\(\{ raw, pages: \{\s*isSupervisedSite: \(\{ url \}\) => isSupervisedGuestUrl\(\{ raw: url \}\),\s*rendererFileUrl: pathToFileURL\(SITES_RENDERER_PATH\)\.href,\s*\} \}, \{ attachUrl: process\.env\.TOVU_DESKTOP_URL\?\.trim\(\) \}\)/,
  );
});

// The sites home window (`openSitesHomeWindow`) runs `sandbox: false` with the `tovuRunner` bridge
// (project create/delete/start/stop/openExternal — none of whose IPC handlers checks the sender).
// Its `script-src 'self'` CSP only covers the page it is on: a link dropped onto the window, or any
// other top-level navigation, replaced the page with a remote one that got the SAME preload and none
// of the CSP. Only the renderer's own file may load there.
const installSitesHome = ({ contents, openExternal }: { contents: NavigableContents; openExternal: (required: { url: string }) => void }) =>
  installRendererNavigationPolicy({ contents, rendererFileUrl: RENDERER, openExternal });

test("sites home: navigating the window to a remote page is prevented and handed to the OS browser", () => {
  const fake = installOnFake(installSitesHome);
  assert.equal(fake.navigate("https://evil.example/"), true);
  assert.equal(fake.navigate("http://127.0.0.1:4567/admin/"), true);
  assert.deepEqual(fake.opened, ["https://evil.example/", "http://127.0.0.1:4567/admin/"]);
});

test("sites home: navigating to any other file, or a non-http(s) scheme, is prevented and never reaches the OS", () => {
  const fake = installOnFake(installSitesHome);
  assert.equal(fake.navigate("file:///Users/someone/Downloads/dropped.html"), true);
  assert.equal(fake.navigate("file://evil-host/Applications/Tovu.app/Contents/Resources/app/dist/renderer/index.html"), true);
  assert.equal(fake.navigate("javascript:alert(1)"), true);
  assert.equal(fake.navigate("data:text/html,<script>tovuRunner</script>"), true);
  assert.deepEqual(fake.opened, []);
});

test("sites home: the renderer's own file still loads, whatever its hash or query", () => {
  const fake = installOnFake(installSitesHome);
  assert.equal(fake.navigate(RENDERER), false);
  assert.equal(fake.navigate(`${RENDERER}#/projects`), false);
  assert.deepEqual(fake.opened, []);
});

test("sites home: a remote popup is denied and handed to the OS browser; a main-frame redirect off the renderer is prevented", () => {
  const fake = installOnFake(installSitesHome);
  assert.deepEqual(fake.windowOpen("https://evil.example/"), { action: "deny" });
  assert.deepEqual(fake.opened, ["https://evil.example/"]);
  assert.equal(fake.redirect("https://evil.example/", true), true);
});

/** Execute the real registrar without booting the Electron application. */
function registeredSignInGuest(current = `${APP_ORIGIN}/admin`, { mintStatus = 200 }: { mintStatus?: number } = {}) {
  const mints: { url: string; init: { method: string; credentials: string; body: string } }[] = [];
  class Contents extends EventEmitter {
    session = {
      fetch: async (url: string, init: { method: string; credentials: string; body: string }) => {
        mints.push({ url, init });
        return { ok: mintStatus === 200, status: mintStatus, json: async () => ({ url: "/api/sign-in-handoff/ONE-USE-TOKEN" }) };
      },
    };
    open!: (details: { url: string }) => WindowOpenResponse;
    getType() { return "webview"; }
    getURL() { return current; }
    isDestroyed() { return false; }
    setWindowOpenHandler(handler: Contents["open"]) { this.open = handler; }
  }
  const windows: unknown[] = [];
  const dialogs: string[] = [];
  const app = new EventEmitter();
  const guest = new Contents();
  const opened: string[] = [];
  const source = fs.readFileSync(path.join(__dirname, "main/index.ts"), "utf8");
  const start = source.indexOf("function registerGuestNavigationPolicy(");
  const registrar = source.slice(start, source.indexOf("\n}\n", start) + 2);
  runInNewContext(`${stripTypeScriptTypes(registrar)}; registerGuestNavigationPolicy();`, {
    app, URL, SELFTEST: false, openSignInInBrowser, ...signInFetchPorts,
    BrowserWindow: class { constructor() { windows.push(this); } static fromWebContents() { return { isDestroyed: () => false }; } },
    dialog: { showMessageBox: async (_parent: unknown, options: { detail: string }) => { dialogs.push(options.detail); } },
    desktopReporter: { record: () => ({ errorId: "ERR-0000-0000-0000-0001" }) },
    shell: { openExternal: async (url: string) => { opened.push(url); } },
    installWebviewGuestPolicy, isSameOrigin, handSitePagesToBrowser, ...signInLinks,
    isSupervisedGuestUrl: ({ raw }: { raw: string }) => { try { return [APP_ORIGIN, "http://127.0.0.1:4568"].includes(new URL(raw).origin); } catch { return false; } },
  });
  app.emit("web-contents-created", {}, guest);
  return { guest, windows, opened, mints, dialogs };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

const SIGN_IN_PATHS = [
  "/api/admin/v1/workspaces/ws-1/mcp-servers/widget/oauth/sign-in",
  `/api/admin/v1/workspaces/ws-1/agent-plugins/connections/sign-in/${"a".repeat(43)}`,
];

/** Execute the real standalone-window composition without booting Electron. */
function registeredSignInAppWindow() {
  const mints: { url: string; init: { method: string; credentials: string; body: string } }[] = [];
  const opened: string[] = [];
  class Contents {
    open!: (details: { url: string }) => WindowOpenResponse;
    session = { fetch: async (url: string, init: { method: string; credentials: string; body: string }) => {
      mints.push({ url, init });
      return { ok: true, status: 200, json: async () => ({ url: "/api/sign-in-handoff/ONE-USE-TOKEN" }) };
    } };
    isDestroyed() { return false; }
    setWindowOpenHandler(handler: Contents["open"]) { this.open = handler; }
    getURL() { return `${APP_ORIGIN}/admin/`; }
    navigations: NavigationListener[] = [];
    on(event: string, listener: NavigationListener) { if (event === "will-navigate") this.navigations.push(listener); return this; }
  }
  class Window {
    static instances: Window[] = [];
    static fromWebContents(contents: Contents) { return Window.instances.find((window) => window.webContents === contents); }
    webContents = new Contents();
    constructor() { Window.instances.push(this); }
    isDestroyed() { return false; }
    on() { return this; }
    async loadURL() {}
  }
  const source = fs.readFileSync(path.join(__dirname, "main/index.ts"), "utf8");
  const start = source.indexOf("function createWindow(");
  const composition = source.slice(start, source.indexOf("\n}\n", start) + 2);
  const create = runInNewContext(`${stripTypeScriptTypes(composition)}; createWindow;`, {
    createAppWindow, BrowserWindow: Window, SPEECH_PRELOAD_PATH: "/speech.cjs", SELFTEST: false,
    shell: { openExternal: async (url: string) => { opened.push(url); } },
    desktopPartitions: { assertPartitionHeld() {} }, trackAppWindow() {}, openSignInInBrowser, ...signInFetchPorts,
    desktopReporter: { record: () => ({ errorId: "ERR-0000-0000-0000-0001" }) },
    dialog: { showMessageBox: async () => undefined },
  }) as (required: { url: string }) => Window;
  return { window: create({ url: `${APP_ORIGIN}/admin` }), mints, opened };
}

test("own-server app windows send hosted sign-ins through the session's one-use browser handoff", async () => {
  const { window, mints, opened } = registeredSignInAppWindow();
  const url = APP_ORIGIN + SIGN_IN_PATHS[1];
  assert.deepEqual(window.webContents.open({ url }), { action: "deny" });
  await settle();
  assert.deepEqual(mints.map(({ url: mintUrl, init }) => ({ url: mintUrl, method: init.method, credentials: init.credentials, body: JSON.parse(init.body) })), [
    { url: `${APP_ORIGIN}${signInLinks.SIGN_IN_HANDOFF_MINT_PATH}`, method: "POST", credentials: "include", body: { path: SIGN_IN_PATHS[1] } },
  ]);
  assert.deepEqual(opened, [`${APP_ORIGIN}/api/sign-in-handoff/ONE-USE-TOKEN`]);
});

// Regression (owner 2026-12-07, again 2026-12-10): Higgsfield sign-in opened in a blank app window on
// the site's session instead of the user's logged-in default browser.
for (const pathname of SIGN_IN_PATHS) {
  test(`registered guest sends a same-site sign-in link to the default browser through a one-use handoff: ${pathname}`, async () => {
    const { guest, windows, opened, mints } = registeredSignInGuest();
    assert.deepEqual(guest.open({ url: APP_ORIGIN + pathname }), { action: "deny" });
    await settle();
    assert.equal(windows.length, 0, "no app window, on any session");
    assert.deepEqual(mints.map(({ url, init }) => ({ url, method: init.method, credentials: init.credentials, body: JSON.parse(init.body) })),
      [{ url: `${APP_ORIGIN}${signInLinks.SIGN_IN_HANDOFF_MINT_PATH}`, method: "POST", credentials: "include", body: { path: pathname } }]);
    assert.deepEqual(opened, [`${APP_ORIGIN}/api/sign-in-handoff/ONE-USE-TOKEN`]);
  });
}

test("a refused handoff opens nothing and tells the user with a reference", async () => {
  const { guest, windows, opened, dialogs } = registeredSignInGuest(undefined, { mintStatus: 401 });
  guest.open({ url: APP_ORIGIN + SIGN_IN_PATHS[0] });
  await settle();
  assert.equal(windows.length, 0);
  assert.deepEqual(opened, []);
  assert.deepEqual(dialogs, ["Open the sign-in link again from the site. Reference ERR-0000-0000-0000-0001."]);
});

test("registered guest sends other paths, origins, ports and schemes straight to the OS browser", async () => {
  const { guest, windows, opened, mints } = registeredSignInGuest();
  const urls = [
    `${APP_ORIGIN}/admin`, `https://provider.example${SIGN_IN_PATHS[0]}`,
    `http://127.0.0.1:4568${SIGN_IN_PATHS[0]}`, `https://127.0.0.1:4567${SIGN_IN_PATHS[0]}`,
    `${APP_ORIGIN}@evil.example${SIGN_IN_PATHS[0]}`, `${APP_ORIGIN}${SIGN_IN_PATHS[0]}/more`,
    `${APP_ORIGIN}/api/admin/v1/workspaces/ws-1/mcp-servers//oauth/sign-in`,
    `${APP_ORIGIN}${SIGN_IN_PATHS[1]!.slice(0, -1)}`, "file:///etc/passwd", "javascript:alert(1)", "not a url",
  ];
  for (const url of urls) assert.deepEqual(guest.open({ url }), { action: "deny" }, url);
  await settle();
  assert.equal(windows.length, 0);
  assert.deepEqual(mints, []);
  assert.deepEqual(opened, urls.filter((raw) => isExternalBrowserUrl({ raw })));
  assert.equal(signInLinks.isHostedSignInLinkPath({ pathname: SIGN_IN_PATHS[0]! }), false);
});

test("registered guest requires a supervised site before minting a handoff", async () => {
  const { guest, windows, opened, mints } = registeredSignInGuest("https://unmanaged.example/admin");
  const url = `https://unmanaged.example${SIGN_IN_PATHS[0]}`;
  assert.deepEqual(guest.open({ url }), { action: "deny" });
  await settle();
  assert.equal(windows.length, 0);
  assert.deepEqual(mints, []);
  assert.deepEqual(opened, [url]);
});

type NavigationListener = (event: { preventDefault(): void }, url: string) => void;

/** Fire `will-navigate` on every listener; answers whether any of them kept the window where it was. */
function navigate(listeners: readonly unknown[], url: string): boolean {
  let prevented = false;
  for (const listener of listeners as NavigationListener[]) listener({ preventDefault: () => { prevented = true; } }, url);
  return prevented;
}

// Regression: a chat link to the site's own preview took over the app's Site tab.
test("registered guest: a link from the admin to a site page opens in the default browser", () => {
  const { guest, opened } = registeredSignInGuest(`${APP_ORIGIN}/admin/pages`);
  assert.equal(navigate(guest.listeners("will-navigate"), `${APP_ORIGIN}/preview-home`), true);
  assert.deepEqual(opened, [`${APP_ORIGIN}/preview-home`]);
});

test("registered guest: the admin, its api round trips and the app's site view stay in the app", () => {
  const admin = registeredSignInGuest(`${APP_ORIGIN}/admin/`);
  for (const pathname of ["/admin", "/admin/pages", "/api/admin/v1/exports"]) {
    assert.equal(navigate(admin.guest.listeners("will-navigate"), APP_ORIGIN + pathname), false, pathname);
  }
  const siteView = registeredSignInGuest(`${APP_ORIGIN}/`);
  assert.equal(navigate(siteView.guest.listeners("will-navigate"), `${APP_ORIGIN}/about`), false);
  assert.deepEqual([...admin.opened, ...siteView.opened], []);
});

test("own-server app window: a link from the admin to a site page opens in the default browser", () => {
  const { window, opened } = registeredSignInAppWindow();
  assert.equal(navigate(window.webContents.navigations, `${APP_ORIGIN}/preview-home`), true);
  assert.equal(navigate(window.webContents.navigations, `${APP_ORIGIN}/admin/posts`), false);
  assert.deepEqual(opened, [`${APP_ORIGIN}/preview-home`]);
});
