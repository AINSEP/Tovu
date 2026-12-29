/**
 * @file `app-window.ts`: the standalone admin window, built through a fake `BrowserWindow` factory
 * with the real navigation policy installed on a fake `webContents`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { createAppWindow } from "./app-window.ts";
import type { AppWindow, AppWindowOptions } from "@jini-ai/desktop-host/electron/windows";
import type { ElectronNavigableContents, WindowOpenResponse } from "@jini-ai/desktop-host/electron/navigation-policy";

const APP = "http://127.0.0.1:4567";

/** A window fake that records every step in `log`, in order, plus the registered handlers. */
function fakeWindowFactory() {
  const log: string[] = [];
  const created: AppWindowOptions[] = [];
  let popup: ((details: { url: string }) => WindowOpenResponse) | undefined;
  const navigations: ((event: { preventDefault(): void }, url: string) => void)[] = [];
  let titleUpdated: ((event: { preventDefault(): void }) => void) | undefined;
  const window: AppWindow<ElectronNavigableContents & { getURL(): string }> = {
    webContents: {
      setWindowOpenHandler(handler) { log.push("policy"); popup = handler; },
      on(event: string, listener: unknown) {
        if (event === "will-navigate") navigations.push(listener as (typeof navigations)[number]);
        return undefined;
      },
      getURL: () => `${APP}/admin/`,
    },
    on(event, listener) {
      log.push(event);
      titleUpdated = listener;
      return undefined;
    },
    async loadURL(url) {
      log.push(`load ${url}`);
      // The boundary must already answer by the time the first load starts.
      assert.ok(popup, "policy must be installed before loadURL");
      assert.deepEqual(popup({ url: "https://evil.example/" }), { action: "deny" });
    },
  };
  return {
    log, created, window,
    create: (options: AppWindowOptions) => { created.push(options); log.push("create"); return window; },
    popup: (url: string) => popup!({ url }), // `!`: only called after createAppWindow registered it.
    /** @returns whether the navigation was prevented. */
    navigate(url: string): boolean {
      let prevented = false;
      for (const listener of navigations) listener({ preventDefault: () => { prevented = true; } }, url);
      return prevented;
    },
    /** @returns whether the title update was prevented. */
    updateTitle(): boolean {
      let prevented = false;
      titleUpdated!({ preventDefault: () => { prevented = true; } }); // `!`: registered by createAppWindow.
      return prevented;
    },
  };
}

test("admin window options: 1360x900 with a 1024x700 floor, sandboxed, speech preload, titled Tovu by default", () => {
  const fake = fakeWindowFactory();
  createAppWindow({ url: APP, preloadPath: "/speech.cjs", createBrowserWindow: fake.create, assertPartitionHeld: () => {}, openExternal: () => {} });
  assert.deepEqual(fake.created[0], {
    width: 1360, height: 900, minWidth: 1024, minHeight: 700, title: "Tovu", show: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: "/speech.cjs" },
  });
});

test("a site's partition and title are applied; a self-test window stays hidden", () => {
  const fake = fakeWindowFactory();
  createAppWindow({ url: APP, preloadPath: "/speech.cjs", createBrowserWindow: fake.create, assertPartitionHeld: () => {}, openExternal: () => {} },
    { title: "My Site", partition: "persist:site-a", selftest: true });
  const options = fake.created[0]!;
  assert.equal(options.title, "My Site");
  assert.equal(options.show, false);
  assert.equal(options.webPreferences.partition, "persist:site-a");
});

test("no partition means no partition key at all (attach mode keeps the default session)", () => {
  for (const partition of [undefined, ""]) {
    const fake = fakeWindowFactory();
    createAppWindow({ url: APP, preloadPath: "/p", createBrowserWindow: fake.create, assertPartitionHeld: () => {}, openExternal: () => {} }, { partition });
    const options = fake.created[0]!;
    assert.equal("partition" in options.webPreferences, false, JSON.stringify(partition));
  }
});

test("setup order: create, track, pin title, install the boundary, then load", () => {
  const fake = fakeWindowFactory();
  const tracked: AppWindow[] = [];
  const window = createAppWindow(
    { url: `${APP}/admin`, createBrowserWindow: fake.create, preloadPath: "/speech.cjs", assertPartitionHeld: () => {}, openExternal: () => {} },
    { title: "Site A", partition: "persist:a", trackWindow: (w) => { tracked.push(w); fake.log.push("track"); } },
  );
  assert.equal(window, fake.window);
  assert.deepEqual(tracked, [fake.window]);
  assert.deepEqual(fake.log, ["create", "track", "page-title-updated", "policy", `load ${APP}/admin`]);
  assert.equal(fake.created[0]?.title, "Site A");
  assert.equal(fake.created[0]?.webPreferences.partition, "persist:a");
  assert.equal(fake.created[0]?.show, true);
});

test("without a tracker the window still opens and loads", () => {
  const fake = fakeWindowFactory();
  createAppWindow({ url: `${APP}/admin`, createBrowserWindow: fake.create, preloadPath: "/p", assertPartitionHeld: () => {}, openExternal: () => {} }, { selftest: true });
  assert.deepEqual(fake.log, ["create", "page-title-updated", "policy", `load ${APP}/admin`]);
  assert.equal(fake.created[0]?.show, false);
  assert.equal(fake.created[0]?.title, "Tovu");
});

test("the page may not retitle the window", () => {
  const fake = fakeWindowFactory();
  createAppWindow({ url: `${APP}/admin`, createBrowserWindow: fake.create, preloadPath: "/p", assertPartitionHeld: () => {}, openExternal: () => {} });
  assert.equal(fake.updateTitle(), true);
});

test("the boundary is the loaded URL's parsed origin, not a string prefix", () => {
  const fake = fakeWindowFactory();
  const opened: string[] = [];
  createAppWindow({ url: `${APP}/admin/pages?x=1`, createBrowserWindow: fake.create, preloadPath: "/p", assertPartitionHeld: () => {}, openExternal: ({ url }) => opened.push(url) });
  assert.equal(fake.navigate(`${APP}/admin/media`), false, "same origin stays in the window");
  assert.equal(fake.navigate(`${APP}@evil.example/admin`), true, "userinfo is not the host");
  assert.equal(fake.navigate("http://127.0.0.1:4568/admin"), true, "another port is another origin");
  assert.deepEqual(fake.popup("https://example.com/"), { action: "deny" });
  assert.ok(opened.includes("https://example.com/"), "a foreign http(s) popup goes to the OS browser");
  assert.ok(opened.includes("http://127.0.0.1:4568/admin"), "a foreign navigation goes to the OS browser");
  assert.equal(opened.includes(`${APP}@evil.example/admin`), false, "a URL carrying credentials goes nowhere");
});

test("same-origin hosted sign-ins leave the app window through the dedicated browser handoff", () => {
  const fake = fakeWindowFactory();
  const opened: string[] = [];
  const handedOff: string[] = [];
  const pluginSignIn = `${APP}/api/admin/v1/workspaces/ws-1/agent-plugins/connections/sign-in/${"a".repeat(43)}`;
  const mcpSignIn = `${APP}/api/admin/v1/workspaces/ws-1/mcp-servers/widget/oauth/sign-in`;
  createAppWindow({
    url: `${APP}/admin`, createBrowserWindow: fake.create, preloadPath: "/p", assertPartitionHeld: () => {},
    openExternal: ({ url }) => opened.push(url),
    openExternalSignIn: ({ url, contents }) => {
      assert.equal(contents, fake.window.webContents);
      handedOff.push(url);
    },
  });
  // `fakeWindowFactory.loadURL` probes the already-installed policy with one foreign URL to pin
  // setup order. That probe exercises `openExternal`; it is not part of this sign-in scenario.
  opened.length = 0;

  assert.deepEqual(fake.popup(pluginSignIn), { action: "deny" });
  assert.equal(fake.navigate(mcpSignIn), true);
  assert.deepEqual(handedOff, [pluginSignIn, mcpSignIn]);
  assert.deepEqual(opened, []);

  assert.deepEqual(fake.popup(`${APP}/admin/pages`), { action: "allow" }, "ordinary same-origin pages stay in-app");
  const foreignSignIn = `https://provider.example${new URL(pluginSignIn).pathname}`;
  assert.deepEqual(fake.popup(foreignSignIn), { action: "deny" });
  assert.deepEqual(opened, [foreignSignIn], "a lookalike path on another origin uses the ordinary external-link path");
  assert.deepEqual(handedOff, [pluginSignIn, mcpSignIn]);
});

test("an unparseable URL throws before anything loads", () => {
  const fake = fakeWindowFactory();
  assert.throws(
    () => createAppWindow({ url: "not a url", createBrowserWindow: fake.create, preloadPath: "/p", assertPartitionHeld: () => {}, openExternal: () => {} }),
    { name: "TypeError" },
  );
  assert.equal(fake.log.some((step) => step.startsWith("load")), false);
});

test("a site's app window is refused before any BrowserWindow exists when its partition is not held", () => {
  const fake = fakeWindowFactory();
  let created = 0;
  const checked: Array<string | undefined> = [];
  const refusal = new Error("Partition persist:site-a was used before it was acquired.");
  assert.throws(() => createAppWindow(
    { url: `${APP}/admin`, createBrowserWindow: (options) => { created++; return fake.create(options); }, preloadPath: "/p",
      assertPartitionHeld: ({ partition }) => { checked.push(partition); throw refusal; }, openExternal: () => {} },
    { partition: "persist:site-a" },
  ), refusal);
  assert.equal(created, 0, "Electron would create the partition's session inside `new BrowserWindow`");
  assert.deepEqual(checked, ["persist:site-a"]);
  // A held partition opens normally, checked once and before the factory runs.
  const order: string[] = [];
  createAppWindow(
    { url: `${APP}/admin`, createBrowserWindow: (options) => { order.push(`create ${options.webPreferences.partition}`); return fake.create(options); }, preloadPath: "/p",
      assertPartitionHeld: ({ partition }) => { order.push(`held ${partition}`); }, openExternal: () => {} },
    { partition: "persist:site-a" },
  );
  assert.deepEqual(order, ["held persist:site-a", "create persist:site-a"]);
});
