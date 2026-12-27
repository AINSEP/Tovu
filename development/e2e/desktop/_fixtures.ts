import { makeDirectoryTreeWritable } from '@jini-ai/platform/fs';
// @unrun: authored 2026-10-04 by an agent, NEVER EXECUTED; selectors and flows unverified.
import { _electron as electron, expect, type ElectronApplication, type Locator, type Page } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";

import { initSiteDir } from "../../../apps/desktop/src/site-dir-store.ts";
import { SITE_ORIGIN, sitesFilePath, trackSite } from "../../../apps/desktop/src/tracked-sites.ts";
import { IS_PACKAGED_DESKTOP, resolvePackagedDesktopApp } from "./_app-target.js";

export { IS_PACKAGED_DESKTOP } from "./_app-target.js";

/**
 * Shared harness for every `*.desktop.ts` journey (SCOPE.md §3.2, E2E-H2 minimal stand-in).
 *
 * Lifted by copy from `development/e2e/desktop-shell.spec.ts` (that spec is not edited): the explicit
 * Electron path, the scratch `TOVU_DESKTOP_USER_DATA_DIR` per launch and the guard that refuses to
 * run against the operator's real userData. Added here:
 *  - a SCRUBBED env built from an allowlist, not `...process.env`, so the operator's `.env` values
 *    (real site key, vendor keys, `TOVU_ADMIN_PASSWORD`, `NODE_OPTIONS`) never reach the app or the
 *    `tovu serve` children it spawns. The site key is a fixed fake (`"a".repeat(64)`, the
 *    `playwright.media-providers.config.ts` precedent). `TOVU_ADMIN_PASSWORD` is left UNSET on
 *    purpose: the desktop signs in with the per-launch boot token, and a set password changes how a
 *    site seeds its owner.
 *  - `TOVU_ADMIN_DEV_PORT=0`, which `src/admin-dev-proxy.ts` treats as "no candidates", so the guest
 *    admin comes from the site server's `apps/admin/dist` and never from someone's :5173 Vite.
 *  - blank-window guards installed in the MAIN process on every webContents (host window and
 *    `<webview>` guests): uncaught renderer errors, `render-process-gone`, and `did-fail-load`
 *    (except -3, an aborted navigation). Checked by {@link closeDesktop}.
 *  - a preload-bridge presence check (`window.tovuRunner`), which catches a stale preload build.
 *
 * NO single-instance lock is assumed anywhere (owner ruling 2026-09-20): every launch gets its own
 * userData and several may run at once (`multi-instance.desktop.ts`).
 *
 * The checkout's own `sites/tovu-dev` may appear as a seeded card (`seedDevFallbackSite` in
 * `main.ts`). Journeys address cards by their own fixture names only and never touch that card.
 *
 * `TOVU_DESKTOP_E2E_APP` selects a released .app (or its Contents/MacOS binary). It receives no
 * source args/cwd; the same env isolation applies, and userData must match the requested scratch
 * directory exactly. Fixture sites use its bundled CLI so their schema matches the release.
 */
export const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..", "..");
export const DESKTOP_DIR = path.join(REPO_ROOT, "apps", "desktop");
const desktopRequire = createRequire(path.join(DESKTOP_DIR, "package.json"));
const PACKAGED_APP = IS_PACKAGED_DESKTOP ? resolvePackagedDesktopApp({ appPath: process.env.TOVU_DESKTOP_E2E_APP! }) : undefined;
export const ELECTRON_BIN: string = PACKAGED_APP?.executablePath ?? desktopRequire("electron");

/** The dev real userData directory no journey may touch. */
export const REAL_USER_DATA_DIR = path.join(os.homedir(), "Library", "Application Support", "tovu-desktop");
const REAL_PACKAGED_USER_DATA_DIR = path.join(os.homedir(), "Library", "Application Support", "Tovu");

/** Resolve symlinks even when a requested directory has not been created yet. */
function canonicalPath(dir: string): string {
  const absolute = path.resolve(dir);
  if (fs.existsSync(absolute)) return fs.realpathSync(absolute);
  const parent = path.dirname(absolute);
  return parent === absolute ? absolute : path.join(canonicalPath(parent), path.basename(absolute));
}

/** Also refuse subdirectories and symlink aliases before seeding any tracked sites. */
function refuseRealUserData(userDataDir: string): void {
  const requested = canonicalPath(userDataDir);
  for (const realDir of [REAL_USER_DATA_DIR, REAL_PACKAGED_USER_DATA_DIR]) {
    const real = canonicalPath(realDir);
    if (requested === real || requested.startsWith(`${real}${path.sep}`)) {
      throw new Error(`e2e isolation failure: userData is inside the real ${realDir}. Refusing to continue.`);
    }
  }
}

const FAKE_SITE_KEY = "a".repeat(64);

/** Env keys copied from the runner; everything else is dropped. */
const ENV_ALLOWLIST = ["PATH", "TMPDIR", "LANG", "LC_ALL", "USER", "LOGNAME", "SHELL", "TERM"];

// Electron needs the runner's display and its authorization even with a disposable HOME.
const DISPLAY_ENV = ["DISPLAY", "XAUTHORITY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR"];

/**
 * Every scratch dir this worker created. Per-launch dirs (userData, HOME, empty folders) have no
 * owning `afterAll` and a relaunch journey reuses its userData after `closeDesktop`, so they are
 * removed when the worker exits rather than per test. Without this every run left them in $TMPDIR.
 */
const createdScratchDirs = new Set<string>();
process.on("exit", () => {
  for (const root of createdScratchDirs) {
    try {
      removeScratchTree({ root }, {});
    } catch {
      // A child that outlived its app may still hold files; the rest are still removed.
    }
  }
});

/** A fresh scratch directory under the OS temp dir, removed when the worker exits. */
export function scratchDir(label: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `tovu-desktop-journey-${label}-`));
  createdScratchDirs.add(dir);
  return dir;
}

/** The immutable plugin store belongs to the product; only discarded scratch trees get u+w. */
export function removeScratchTree({ root }: { root: string }, _optional = {}): void {
  makeDirectoryTreeWritable({ root }, {});
  fs.rmSync(root, { recursive: true, force: true });
}

/**
 * A scratch HOME shaped like a real macOS home: "Create website" puts sites under
 * ~/Documents/Tovu (2ffba0dd3) and reports the sites home unavailable without ~/Documents.
 */
function scratchHome(): string {
  const home = scratchDir("home");
  fs.mkdirSync(path.join(home, "Documents"));
  return home;
}

/** An empty folder, for the "create" and "refuse" paths. */
export function emptyFolder(label: string): string {
  const dir = path.join(scratchDir(label), "folder");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * A real initialized site (`tovu init` through the shipping store), named `name`. Slow (the CLI
 * boots under tsx), so call it from `beforeAll`.
 * Packaged mode uses the release's compiled CLI and Electron's own Node instead of current source.
 */
export async function makeSite(root: string, name: string): Promise<string> {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  const packagedApp = PACKAGED_APP;
  if (packagedApp) {
    const home = scratchDir("init-home");
    await initSiteDir({
      repoRoot: packagedApp.payloadRoot,
      dir,
      name,
      cliMode: "compiled",
      baseEnv: { ...scrubbedEnv(), HOME: home, TOVU_SITE_DIR: dir, TOVU_SITE_KEY: FAKE_SITE_KEY, TOVU_DISABLE_DEV_TLS: "1" },
      // initSiteDir supplies ELECTRON_RUN_AS_NODE=1 and its own piped stdio. Keep stdin piped: init
      // always reads the admin password as JSON from `--create-input-stdin`, so an ignored stdin fails init.
      spawnFn: (_command, args, options) => spawn(packagedApp.executablePath, args, { ...options, cwd: home, stdio: ["pipe", "pipe", "pipe"] }),
    });
  } else {
    await initSiteDir({ repoRoot: REPO_ROOT, dir, name, cliMode: "source", baseEnv: { ...scrubbedEnv(), TOVU_SITE_DIR: dir } });
  }
  expect(fs.existsSync(path.join(dir, "config.json")), `${name}: config.json`).toBe(true);
  expect(fs.existsSync(siteContentDb(dir)), `${name}: content.db`).toBe(true);
  return dir;
}

/** A site's content database. In-folder sites keep it under `data.nosync/` since 59a036e49. */
export function siteContentDb(dir: string): string {
  return path.join(dir, "data.nosync", "content.db");
}

function scrubbedEnv(keys = ENV_ALLOWLIST): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of keys) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

export interface DesktopLaunch {
  app: ElectronApplication;
  win: Page;
  userDataDir: string;
}

export interface LaunchOptions {
  /** Reuse a userData dir (relaunch journeys). Default: a fresh scratch dir. */
  userDataDir?: string;
  /** Site dirs written to the projects file before launch, as adopted cards. */
  trackedSites?: readonly string[];
  /** Extra env, applied last. */
  env?: Record<string, string>;
}

/** Launches the sites-home UI with a scrubbed env, the userData guard and the blank-window guards.
 * Optional electronArgs precede the source entry point (for example, main-process GC in soaks). */
export async function launchDesktop(options: LaunchOptions = {}, { electronArgs = [] }: { electronArgs?: string[] } = {}): Promise<DesktopLaunch> {
  const userDataDir = options.userDataDir ?? scratchDir("userdata");
  refuseRealUserData(userDataDir);
  if (PACKAGED_APP && options.env?.TOVU_DESKTOP_USER_DATA_DIR !== undefined && options.env.TOVU_DESKTOP_USER_DATA_DIR !== userDataDir) {
    throw new Error("e2e isolation failure: packaged launches cannot override TOVU_DESKTOP_USER_DATA_DIR through options.env.");
  }
  for (const siteDir of options.trackedSites ?? []) trackSite({ beforeAddedRows: () => {}, projectsPath: sitesFilePath({ userDataDir }), siteDir }, { origin: SITE_ORIGIN.adopted });
  const app = await electron.launch({
    executablePath: ELECTRON_BIN,
    ...(PACKAGED_APP ? { args: electronArgs } : { args: [...electronArgs, "."], cwd: DESKTOP_DIR }),
    env: {
      ...scrubbedEnv([...ENV_ALLOWLIST, ...DISPLAY_ENV]),
      HOME: scratchHome(),
      TOVU_DESKTOP_USER_DATA_DIR: userDataDir,
      TOVU_DESKTOP_UI: "runner",
      TOVU_DESKTOP_SITE_DIR: "",
      TOVU_DESKTOP_SITE_DIRS: "",
      TOVU_DESKTOP_URL: "",
      TOVU_DESKTOP_DISABLE_UPDATER: "1",
      TOVU_SITE_KEY: FAKE_SITE_KEY,
      TOVU_DISABLE_DEV_TLS: "1",
      TOVU_ADMIN_DEV_PORT: "0",
      ANTHROPIC_API_KEY: "",
      OPENAI_API_KEY: "",
      GEMINI_API_KEY: "",
      GOOGLE_API_KEY: "",
      ...options.env,
    },
    timeout: 150_000,
  });
  const resolved = await retryTransientEvaluate(() => app.evaluate(({ app: electronApp }) => electronApp.getPath("userData")));
  try {
    refuseRealUserData(resolved);
    if (PACKAGED_APP && canonicalPath(resolved) !== canonicalPath(userDataDir)) {
      throw new Error(`e2e isolation failure: packaged app ${PACKAGED_APP.inputPath} (${PACKAGED_APP.version}) ignored TOVU_DESKTOP_USER_DATA_DIR: requested ${userDataDir}, Electron resolved ${resolved}. Refusing to continue.`);
    }
  } catch (error) {
    await app.close().catch(() => {});
    throw error;
  }
  await installBlankWindowGuards(app);
  const win = await app.firstWindow({ timeout: 150_000 });
  await win.waitForLoadState("domcontentloaded");
  await expect(win.locator(".app")).toBeVisible();
  await expectPreloadBridge(win);
  return { app, win, userDataDir };
}

type Problems = string[];

/** Chromium can answer a main-process `app.evaluate` with "Promise was collected": V8 collected
 * Playwright's pending promise under load (Electron 27+), and Playwright reports it as "Execution
 * context was destroyed". 0.1.33 CI hit it in 5 of 9 shared-daemon runs, on reads as plain as
 * `takeProblems`. The function may already have run, so ONLY read-only or idempotent calls may use this.
 * @complexity O(attempts) calls. */
export async function retryTransientEvaluate<T>(call: () => Promise<T>, { attempts = 3 }: { attempts?: number } = {}): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await call();
    } catch (error) {
      const transient = error instanceof Error && /Execution context was destroyed|Promise was collected/.test(error.message);
      if (!transient || attempt >= attempts) throw error;
    }
  }
}

/** Main-process hooks on every current and future webContents; findings land in `globalThis.__journeyProblems`. */
async function installBlankWindowGuards(app: ElectronApplication): Promise<void> {
  // Idempotent (installs once), so a transient evaluate failure may retry it.
  await retryTransientEvaluate(() => app.evaluate(({ app: electronApp, webContents }) => {
    const state = globalThis as typeof globalThis & { __journeyProblems?: string[] };
    if (state.__journeyProblems) return;
    state.__journeyProblems = [];
    const watch = (contents: {
      getType(): string;
      getURL(): string;
      on(event: string, listener: (...args: never[]) => void): void;
    }) => {
      const label = () => `${contents.getType()} ${contents.getURL()}`;
      contents.on("render-process-gone", ((_event: unknown, details: { reason: string }) => {
        state.__journeyProblems!.push(`render-process-gone (${details.reason}) in ${label()}`);
      }) as never);
      contents.on("did-fail-load", ((_event: unknown, code: number, description: string, url: string, isMainFrame: boolean) => {
        if (code !== -3 && isMainFrame) state.__journeyProblems!.push(`did-fail-load ${code} ${description} ${url}`);
      }) as never);
      contents.on("console-message", ((details: { level?: string; message?: string }) => {
        if (details?.level === "error" && /^Uncaught\b/.test(details.message ?? "")) {
          state.__journeyProblems!.push(`uncaught in ${label()}: ${details.message}`);
        }
      }) as never);
    };
    for (const contents of webContents.getAllWebContents()) watch(contents);
    electronApp.on("web-contents-created", (_event: unknown, contents: Parameters<typeof watch>[0]) => watch(contents));
  }));
}

/** Catches a stale preload: the bridge object is missing or a known method is undefined. */
export async function expectPreloadBridge(win: Page): Promise<void> {
  const bridge = await win.evaluate(() => {
    const runner = (window as unknown as { tovuRunner?: Record<string, unknown> }).tovuRunner;
    return runner ? { listSites: typeof runner.listSites } : null;
  });
  expect(bridge, "window.tovuRunner is missing: stale or broken preload").not.toBeNull();
  expect(bridge!.listSites).toBe("function");
}

/** Returns the blank-window findings not yet taken. Read, then move a cursor to a fixed index:
 * both steps are idempotent, so a transient evaluate failure can retry either without losing or
 * repeating a finding (the old read-and-clear lost them when its result was dropped). */
export async function takeProblems(app: ElectronApplication): Promise<Problems> {
  type ProblemState = typeof globalThis & { __journeyProblems?: string[]; __journeyProblemsTaken?: number };
  const { found, end } = await retryTransientEvaluate(() => app.evaluate(() => {
    const state = globalThis as ProblemState;
    const all = state.__journeyProblems ?? [];
    return { found: all.slice(state.__journeyProblemsTaken ?? 0), end: all.length };
  }));
  await retryTransientEvaluate(() => app.evaluate((_electron, taken) => { (globalThis as ProblemState).__journeyProblemsTaken = taken; }, end));
  return found;
}

/** Asserts the window is still drawn and nothing blanked it, then closes the app.
 * Soft: callers run this in `finally`, where a hard throw would replace the body's own failure
 * in the report. Soft failures still fail the test, and both errors are listed. */
export async function closeDesktop(launch: DesktopLaunch): Promise<void> {
  try {
    if (!launch.win.isClosed()) await expect.soft(launch.win.locator(".app"), "blank window: .app is gone").toBeVisible();
    expect.soft(await takeProblems(launch.app), "renderer crashes, failed loads or uncaught errors").toEqual([]);
  } finally {
    await launch.app.close();
  }
}

/** One card on the sites home grid, by its exact display name. */
export function siteCard(win: Page, name: string): Locator {
  const exact = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
  return win.locator(".card").filter({ has: win.locator(".jini-site-card__name", { hasText: exact }) });
}

/**
 * Presses the card's Start and waits for Running (a cold `tovu serve` under tsx is over a minute).
 *
 * A Start that comes back running opens the site's tab (`runPowerToggle` in
 * `renderer/use-site-power.hooks.ts`), which unmounts the card grid, so the card cannot be watched
 * for Running. Waits for that tab instead, then returns to All and checks the card there, leaving
 * callers on the grid as before.
 */
export async function startSite(win: Page, name: string): Promise<void> {
  const card = siteCard(win, name);
  await card.getByRole("button", { name: `Start ${name}`, exact: true }).click();
  const tabs = win.getByRole("tablist", { name: "Open websites" });
  await expect(tabs.getByRole("tab", { name, exact: true }), "a Start that comes back running opens the site")
    .toHaveAttribute("aria-selected", "true", { timeout: 150_000 });
  await tabs.getByRole("tab", { name: "All", exact: true }).click();
  await expect(card.locator(".jini-site-card__status")).toHaveText("Running");
}

/**
 * Opens the site's tab and waits for its admin guest to finish loading.
 * Menu commands sent to an unready guest are dropped by design.
 */
export async function openSiteTab(app: ElectronApplication, win: Page, name: string): Promise<void> {
  await siteCard(win, name).locator(".jini-site-card__name").click();
  await expect(win.locator("webview")).toBeVisible();
  await expect.poll(() => guestUrl(app), { timeout: 60_000 }).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/admin\//);
  await expect.poll(() => retryTransientEvaluate(() => app.evaluate(({ webContents }) => {
    const guest = webContents.getAllWebContents().find((c: { getType(): string }) => c.getType() === "webview");
    return guest ? (guest as { isLoading(): boolean }).isLoading() : null;
  })), { timeout: 60_000 }).toBe(false);
}

/** The first `<webview>` guest's URL, or null. Journeys open one site tab at a time. */
export async function guestUrl(app: ElectronApplication): Promise<string | null> {
  return retryTransientEvaluate(() => app.evaluate(({ webContents }) => {
    const guest = webContents.getAllWebContents().find((c: { getType(): string }) => c.getType() === "webview");
    return guest ? (guest as { getURL(): string }).getURL() : null;
  }));
}

/** Runs `code` in the first `<webview>` guest (the site's own page) and returns its result. */
export async function guestEval<T>(app: ElectronApplication, code: string): Promise<T> {
  return app.evaluate(async ({ webContents }, source) => {
    const guest = webContents.getAllWebContents().find((c: { getType(): string }) => c.getType() === "webview");
    if (!guest) throw new Error("no <webview> guest");
    return (guest as { executeJavaScript(code: string): Promise<unknown> }).executeJavaScript(source);
  }, code) as Promise<T>;
}

/** Types into whatever has focus inside the guest, through Chromium's real input path. */
export async function guestInsertText(app: ElectronApplication, text: string): Promise<void> {
  await app.evaluate(async ({ webContents }, value) => {
    const guest = webContents.getAllWebContents().find((c: { getType(): string }) => c.getType() === "webview");
    if (!guest) throw new Error("no <webview> guest");
    (guest as { focus(): void }).focus();
    await (guest as { insertText(text: string): Promise<void> }).insertText(value);
  }, text);
}

/** `fetch` from inside the guest (its own origin and cookie jar), returning status and JSON body. */
export async function guestFetch(app: ElectronApplication, url: string): Promise<{ status: number; body: any }> {
  return guestEval(app, `(async () => {
    const r = await fetch(${JSON.stringify(url)}, { credentials: "include" });
    let body = null;
    try { body = await r.json(); } catch {}
    return { status: r.status, body };
  })()`);
}

/**
 * Replaces Electron's native folder picker for the next calls. `null` = the operator cancelled.
 * Every step after the picker (classification, init, the projects file, spawn) is the shipping path.
 */
export async function stubFolderPicker(app: ElectronApplication, dir: string | null): Promise<void> {
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => (chosen === null ? { canceled: true, filePaths: [] } : { canceled: false, filePaths: [chosen] });
  }, dir);
}

/** Clicks an application-menu item by label (searched recursively), passing the first window as the focused window. */
export async function clickAppMenuItem(app: ElectronApplication, label: string): Promise<void> {
  await app.evaluate(({ Menu, BrowserWindow }, wanted) => {
    type Item = { label: string; submenu?: { items: Item[] }; click: (event?: unknown, window?: unknown, contents?: unknown) => void };
    const find = (items: Item[] | undefined): Item | undefined => {
      for (const item of items ?? []) {
        if (item.label === wanted) return item;
        const nested = find(item.submenu?.items);
        if (nested) return nested;
      }
      return undefined;
    };
    const item = find(Menu.getApplicationMenu()?.items as Item[] | undefined);
    if (!item) throw new Error(`application menu item "${wanted}" not found`);
    const window = BrowserWindow.getAllWindows()[0];
    item.click(undefined, window, window?.webContents);
  }, label);
}

/** The sites list exactly as the renderer gets it from main (status, port, origin). */
export async function listSites(win: Page): Promise<Array<{ id: string; displayName: string; status: string; port: number; installDir: string; deleteErasesFiles: boolean }>> {
  return win.evaluate(() => (window as unknown as { tovuRunner: { listSites(): Promise<unknown> } }).tovuRunner.listSites()) as never;
}

/** True when something answers HTTP on `port` on loopback. */
export async function portAnswers(port: number): Promise<boolean> {
  try {
    await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(3_000) });
    return true;
  } catch {
    return false;
  }
}
