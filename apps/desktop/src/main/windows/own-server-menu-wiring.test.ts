/**
 * @file Behaviour tests for `own-server-menu-wiring.ts`: own-server mode's application menu, its
 * "Open Site…" and "Open Recent" entries and the site-open ports they run with. The menu template,
 * the open actions, the folder prompt and the site-dir store are captured so each binding can be driven.
 */
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import * as settingsMenu from "../updates/settings-menu.ts";
import * as siteDirStore from "../../site-dir-store.ts";
import { type SiteOpenCtx } from "../boot/open-site-types.ts";
import type { OwnServerMenuWiring } from "./own-server-menu-wiring.ts";
import type { SiteOpenActionPorts } from "./site-open-actions.ts";

type Template = { platform: string; recents: string[]; settings: unknown; openNewSite: () => void; openRecent: (input: { dir: string }) => void };
const calls: { what: string; input: unknown; options?: unknown }[] = [];
const last = (what: string) => calls.filter((call) => call.what === what).at(-1) ?? assert.fail(`no ${what}`);
const installed: unknown[] = [];
const errorBoxes: [string, string][] = [];
let template: Template | undefined;
let actionPorts: SiteOpenActionPorts | undefined;
const electron = {
  dialog: { showOpenDialog: async (options: unknown) => { calls.push({ what: "showOpenDialog", input: options }); return { canceled: true, filePaths: [] }; },
    showErrorBox: (title: string, message: string) => errorBoxes.push([title, message]) },
  Menu: { buildFromTemplate: (items: unknown) => ({ built: items }), setApplicationMenu: (menu: unknown) => installed.push(menu) },
};

mock.module("electron", { namedExports: electron });
mock.module(new URL("../updates/settings-menu.ts", import.meta.url).href, { namedExports: {
  ...settingsMenu, ownServerMenuTemplate: (input: Template) => { template = input; return ["template"]; },
} });
mock.module(new URL("../../site-dir-store.ts", import.meta.url).href, { namedExports: {
  ...siteDirStore,
  adoptSiteDir: (input: unknown) => { calls.push({ what: "adoptSiteDir", input }); return "adopted"; },
  existingRecentSiteDirs: (input: unknown, options: unknown) => { calls.push({ what: "recents", input, options }); return ["/sites/recent"]; },
} });
mock.module(new URL("./site-folder-prompt.ts", import.meta.url).href, { namedExports: {
  promptForSiteDir: (input: { dialog: { showOpenDialog: (options: unknown) => unknown }; selftest: boolean }) => {
    calls.push({ what: "prompt", input: input.selftest });
    return input.dialog.showOpenDialog({ properties: ["openDirectory"] });
  },
} });
mock.module(new URL("./site-open-actions.ts", import.meta.url).href, { namedExports: {
  promptAndOpenNewSite: async ({ ports }: { ports: SiteOpenActionPorts }) => { actionPorts = ports; calls.push({ what: "promptAndOpenNewSite", input: ports }); },
  adoptAndOpenSite: async ({ dir, ports }: { dir: string; ports: SiteOpenActionPorts }) => { actionPorts = ports; calls.push({ what: "adoptAndOpenSite", input: dir }); },
} });

const { refreshAppMenu, promptAndOpenNewSite } = await import("./own-server-menu-wiring.ts");

const ctx: SiteOpenCtx = { cliMode: "source" as never, statePath: "/profile/state.json", registryPath: "/profile/registry" };
const records: unknown[] = [];
let runFailure: Error | undefined;
const sharedSites = { workspace: true } as unknown as OwnServerMenuWiring["sharedSites"];
const wiring: OwnServerMenuWiring = {
  selftest: true, payloadRoot: "/payload", sharedSites,
  desktopReporter: { record: (input: unknown) => { records.push(input); return undefined; } } as never,
  serializer: { run: ({ key, fn }: { key: string; fn: () => Promise<unknown> }) => {
    calls.push({ what: "serialize", input: key });
    return runFailure ? Promise.reject(runFailure) : fn();
  } } as never,
  settingsMenu: () => ({ label: "Settings" }),
  openSiteWindow: async (input) => { calls.push({ what: "openSiteWindow", input }); return { window: true } as never; },
};
const menu = () => template ?? assert.fail("no menu template was built");
const ports = () => actionPorts ?? assert.fail("no site-open ports were bound");
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("the installed menu is built for this platform from the existing recent sites and the Settings menu", () => {
  refreshAppMenu(ctx, wiring);
  assert.deepEqual(installed.at(-1), { built: ["template"] });
  assert.equal(menu().platform, process.platform);
  assert.deepEqual(menu().recents, ["/sites/recent"]);
  assert.deepEqual(last("recents"), { what: "recents", input: { statePath: ctx.statePath }, options: { workspace: sharedSites } });
  assert.deepEqual(menu().settings, { label: "Settings" });
});

test("Open Site… runs the new-site prompt under its own serializer key", async () => {
  menu().openNewSite();
  await settle();
  assert.equal(last("serialize").input, "__open_new__");
  assert.equal(last("promptAndOpenNewSite").what, "promptAndOpenNewSite");
});

test("Open Recent adopts and opens that folder under its own key", async () => {
  menu().openRecent({ dir: "/sites/recent" });
  await settle();
  assert.equal(last("serialize").input, "/sites/recent");
  assert.equal(last("adoptAndOpenSite").input, "/sites/recent");
});

test("a failed open from the menu is reported to the launch's incident owner, never thrown", async () => {
  runFailure = new Error("open failed");
  menu().openNewSite();
  menu().openRecent({ dir: "/sites/recent" });
  await settle();
  runFailure = undefined;
  assert.deepEqual(records.slice(-2), [1, 2].map(() => ({ error: new Error("open failed"), operation: "desktop.site.open-menu", step: "Open a site from the application menu" })));
});

test("the site-open ports adopt into the shared workspace and open windows with this launch's ctx", async () => {
  await promptAndOpenNewSite(ctx, wiring);
  assert.equal(ports().adoptSiteDir({ dir: "/sites/new" }), "adopted");
  assert.deepEqual(last("adoptSiteDir").input, { dir: "/sites/new", sharedSites, repoRoot: "/payload", statePath: ctx.statePath, cliMode: ctx.cliMode });
  await ports().openSiteWindow({ siteDir: "/sites/new" });
  assert.deepEqual(last("openSiteWindow").input, { siteDir: "/sites/new", ctx });
  const before = installed.length;
  ports().refreshAppMenu();
  assert.equal(installed.length, before + 1);
});

test("the folder prompt is the native open dialog, honouring selftest; errors show a native error box", async () => {
  await promptAndOpenNewSite(ctx, wiring);
  assert.deepEqual(await ports().promptForSiteDir(), { canceled: true, filePaths: [] });
  assert.equal(last("prompt").input, true);
  assert.deepEqual(last("showOpenDialog").input, { properties: ["openDirectory"] });
  ports().showErrorBox({ title: "Could not open", message: "not a site" });
  assert.deepEqual(errorBoxes.at(-1), ["Could not open", "not a site"]);
});
