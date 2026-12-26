/**
 * @file The menus for windows whose own page is the admin (own-server and attach mode): every item
 * must act on the focused window itself, never send on a sites-home channel nobody there hears.
 */
import test from "node:test";
import assert from "node:assert/strict";
import type { MenuItemConstructorOptions } from "electron";
import { attachMenuTemplate, pageWindowMenus } from "./page-window-menu.ts";

type Clickable = { click(item: unknown, window: unknown): void };

function submenuOf({ template, label }: { template: MenuItemConstructorOptions[]; label: string }): MenuItemConstructorOptions[] {
  const entry = template.find((item) => item.label === label);
  assert.ok(entry && Array.isArray(entry.submenu), `${label} menu`);
  return entry.submenu;
}

function pageWindow({ destroyed = false } = {}) {
  const calls: string[] = [];
  return { calls, window: {
    isDestroyed: () => destroyed,
    webContents: {
      send: (channel: string) => calls.push(`send:${channel}`),
      navigationHistory: { goBack: () => calls.push("back"), goForward: () => calls.push("forward") },
    },
  } };
}

test("View reloads, opens DevTools, zooms and toggles full screen through Electron's own roles", () => {
  const view = submenuOf({ template: pageWindowMenus({}), label: "View" });
  assert.deepEqual(view.map((item) => item.role ?? item.type), [
    "reload", "forceReload", "toggleDevTools", "separator",
    "resetZoom", "zoomIn", "zoomIn", "zoomOut", "separator", "togglefullscreen",
  ]);
  assert.deepEqual(view.filter((item) => item.visible === false).map((item) => item.accelerator), ["CmdOrCtrl+="]);
  assert.ok(view.every((item) => item.click === undefined), "a role item ignores click; none may rely on one");
});

test("History moves the focused window's own page and sends nothing to its renderer", () => {
  const [back, forward] = submenuOf({ template: pageWindowMenus({}), label: "History" }) as unknown as [Clickable, Clickable];
  const { window, calls } = pageWindow();
  back.click({}, window);
  forward.click({}, window);
  assert.deepEqual(calls, ["back", "forward"]);
});

test("History does nothing with no focused window, a closed one, or one without a page", () => {
  const [back] = submenuOf({ template: pageWindowMenus({}), label: "History" }) as unknown as [Clickable];
  const closed = pageWindow({ destroyed: true });
  back.click({}, undefined);
  back.click({}, closed.window);
  back.click({}, { isDestroyed: () => false });
  assert.deepEqual(closed.calls, []);
});

test("attach mode: default menus with View and History, then the given Settings; the app menu on macOS only", () => {
  const settings = { label: "Settings" };
  const rest = ["File", "editMenu", "View", "History", "windowMenu", "help", "Settings"];
  for (const platform of ["darwin", "win32", "linux"] as const) {
    const template = attachMenuTemplate({ platform, settings });
    assert.deepEqual(template.map((item) => item.role ?? item.label), platform === "darwin" ? ["appMenu", ...rest] : rest, platform);
    assert.equal(template.at(-1), settings);
    assert.deepEqual(template.find((item) => item.label === "File")?.submenu, [{ role: "close" }], platform);
  }
});
