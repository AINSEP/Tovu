import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, type Page, type Locator } from "@playwright/test";
import type { IsolatedJourneySite } from "../support/isolated-journey-site.js";
import { seed, type Seeded } from "./ui-pass.seed.js";
import { FIRST, REST, type Screen } from "./ui-pass.screens.js";

/**
 * @file Photographs and measures every admin screen, tab, menu and dialog. It never asserts on
 * looks: each state saves a picture plus one JSON of measurements, console errors and failed
 * requests, and a state that cannot be reached is logged and skipped.
 */
const OUT = path.resolve(import.meta.dirname, "../../test-results/ui-pass/shots");
const MEASURE = readFileSync(path.join(import.meta.dirname, "measure.browser.js"), "utf8").replace(/^\/\/.*\n/, "");
const SHARD = Number(process.env.UI_SHARD ?? 1);
const SHARDS = Number(process.env.UI_SHARDS ?? 1);
// "rest" repeats only what the first run could not finish, then everything after the first ten.
const REDO = ["post-editor", "post-editor-long", "media", "themes", "sites", "import-export", "ai-assistant"];
const SCOPE = process.env.UI_SCOPE === "first" ? FIRST
  : process.env.UI_SCOPE === "rest" ? [...FIRST.filter((x) => REDO.includes(x.name)), ...REST] : [...FIRST, ...REST];
const MINE = SCOPE.filter((_, i) => i % SHARDS === SHARD - 1);
const DEADLINE = Date.now() + Number(process.env.UI_BUDGET_MIN ?? 25) * 60_000;

interface Variant { width: "desktop" | "phone"; scheme: "light" | "dark" }
const SIZE = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } };
const ALL: Variant[] = [{ width: "desktop", scheme: "light" }, { width: "phone", scheme: "light" }, { width: "desktop", scheme: "dark" }, { width: "phone", scheme: "dark" }];
const THREE = ALL.slice(0, 3);
const label = (v: Variant) => `${v.width}-${v.scheme}`;

const OVERLAY = "dialog[open],[role=dialog],[role=alertdialog],[role=menu],[role=listbox],[aria-modal=true]";
const OPENS = /^(new|add|create|upload|edit|invite|manage|configure|settings|details|preview|choose|browse|view|customi[sz]e|rename|duplicate|delete|remove|import|move to trash|actions|more|options|open|filter|columns|insert|schedule|history|revisions|help|\+)\b|actions for|more actions|options for|\bmenu\b/i;
const NEVER = /publish|deploy|push|send|\bpay|\bbuy|subscribe|sync|\brun\b|generate|connect|install|authori[sz]e|sign (in|out)|log ?out|restart|update now|open in|open site|view site|visit/i;

const log: string[] = [];
const note = (line: string) => { log.push(line); console.log(`[ui-pass] ${line}`); };
const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "x";

let consoleErrors: string[] = [];
let failedRequests: string[] = [];

async function prepare(page: Page): Promise<void> {
  page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") consoleErrors.push(`${m.type()}: ${m.text().slice(0, 240)}`); });
  page.on("pageerror", (e) => consoleErrors.push(`pageerror: ${e.message.slice(0, 240)}`));
  page.on("response", (r) => { if (r.status() >= 400) failedRequests.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`); });
  // Accept the leave-page prompt so the next state can load (it is still recorded); refuse every other.
  page.on("dialog", (d) => { consoleErrors.push(`native ${d.type()} dialog: ${d.message().slice(0, 200)}`); void (d.type() === "beforeunload" ? d.accept() : d.dismiss()); });
  // Nothing may leave the runner except web fonts.
  await page.context().route((url) => !["127.0.0.1", "localhost", "fonts.googleapis.com", "fonts.gstatic.com"].includes(url.hostname) && url.protocol.startsWith("http"), (route) => route.abort());
}

async function setScheme(page: Page, scheme: Variant["scheme"]): Promise<void> {
  const res = await page.request.put("/api/admin/v1/workspaces/workspace-local/settings/value", {
    data: { namespace: "core.appearance", key: "theme", scope: "user", valueJson: scheme },
  });
  if (!res.ok()) note(`could not set ${scheme}: ${res.status()} ${(await res.text()).slice(0, 160)}`);
  await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
}

async function settle(page: Page): Promise<boolean> {
  await page.waitForLoadState("networkidle", { timeout: 4_000 }).catch(() => {});
  const loaded = await page.waitForFunction(() => {
    const root = document.querySelector(".jini-admin-content") ?? document.body;
    return !root.querySelector('[aria-busy="true"]') && !/\bLoading\b/i.test((root as HTMLElement).innerText);
  }, undefined, { timeout: 6_000 }).then(() => true, () => false);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(250);
  return loaded;
}

/** Saves `<screen>/<state>__<variant>.jpg` and `.json`. `whole` grows the viewport to the content height. */
async function capture(page: Page, screen: string, state: string, v: Variant, { whole = true, extra = {} as Record<string, unknown> } = {}): Promise<void> {
  const dir = path.join(OUT, screen);
  mkdirSync(dir, { recursive: true });
  const base = path.join(dir, `${state}__${label(v)}`);
  const loaded = await settle(page);
  const measure = await page.evaluate(`(${MEASURE})()`).catch((e) => ({ error: String(e).slice(0, 200) }));
  const buttons = await page.getByRole("button").evaluateAll((els) => els.filter((e) => (e as HTMLElement).offsetParent).map((e) => (e.getAttribute("aria-label") || (e as HTMLElement).innerText || "").replace(/\s+/g, " ").trim().slice(0, 40)).slice(0, 60)).catch(() => []);
  const size = SIZE[v.width];
  const more = whole ? await page.evaluate(() => {
    const els = [document.scrollingElement!, ...document.querySelectorAll(".jini-admin-content, main")];
    return Math.max(0, ...els.map((el) => el.scrollHeight - el.clientHeight));
  }) : 0;
  if (more > 0) await page.setViewportSize({ width: size.width, height: Math.min(size.height + more, 4000) });
  await page.screenshot({ path: `${base}.jpg`, type: "jpeg", quality: 72, animations: "disabled" });
  if (more > 0) await page.setViewportSize(size);
  writeFileSync(`${base}.json`, JSON.stringify({ screen, state, variant: label(v), loaded, scrollMore: more, measure, buttons, console: consoleErrors.slice(0, 15), failed: [...new Set(failedRequests)].slice(0, 20), ...extra }));
  consoleErrors = [];
  failedRequests = [];
}

async function open(page: Page, url: string, tab?: number): Promise<void> {
  await page.goto(url);
  await settle(page);
  if (tab !== undefined) {
    await tabsOf(page).nth(tab).click();
    await settle(page);
  }
}

const tabsOf = (page: Page): Locator => page.locator(".jini-admin-content [role=tab]:visible, main [role=tab]:visible");

async function openers(page: Page): Promise<Array<{ name: string; index: number }>> {
  const names = await page.locator(".jini-admin-content").getByRole("button").evaluateAll((els) => els.map((e) => ({
    name: (e.getAttribute("aria-label") || e.getAttribute("title") || (e as HTMLElement).innerText || "").replace(/\s+/g, " ").trim(),
    popup: e.hasAttribute("aria-haspopup"),
    shown: !!(e as HTMLElement).offsetParent && !(e as HTMLButtonElement).disabled && e.getAttribute("role") !== "tab",
  }))).catch(() => []);
  const seen = new Set<string>();
  const out: Array<{ name: string; index: number }> = [];
  names.forEach((b, index) => {
    if (!b.shown || NEVER.test(b.name) || !(b.popup || OPENS.test(b.name))) return;
    const key = b.name.replace(/["“'].*|\bfor .*/, "").trim().toLowerCase() || "unnamed";
    if (!seen.has(key)) { seen.add(key); out.push({ name: key, index }); }
  });
  return out.slice(0, 9);
}

/** Opens one button and photographs whatever it shows, plus a delete confirm found inside a menu. */
async function explore(page: Page, screen: Screen, url: string, tab: number | undefined, stateName: string, target: { name: string; index: number }, v: Variant): Promise<void> {
  await open(page, url, tab);
  const before = await page.locator(OVERLAY).filter({ visible: true }).count();
  const from = page.url();
  const button = page.locator(".jini-admin-content").getByRole("button").nth(target.index);
  await button.focus();
  await button.click();
  await page.waitForTimeout(500);
  const overlays = page.locator(OVERLAY).filter({ visible: true });
  const opened = (await overlays.count()) > before;
  const moved = page.url() !== from;
  if (!opened && !moved) {
    await capture(page, screen.name, `${stateName}click-${slug(target.name)}`, v, { whole: false, extra: { opened: false } });
    return;
  }
  const focusInside = await page.evaluate((selector) => !!document.activeElement?.closest(selector), OVERLAY);
  const menuItems = await page.getByRole("menuitem").allInnerTexts().catch(() => []);
  await capture(page, screen.name, `${stateName}open-${slug(target.name)}`, v, { whole: moved && !opened, extra: { opened, moved, focusInside, menuItems } });
  const danger = page.getByRole("menuitem", { name: /delete|trash|remove/i }).first();
  if (await danger.isVisible().catch(() => false)) {
    await danger.click();
    await page.waitForTimeout(500);
    await capture(page, screen.name, `${stateName}confirm-${slug(target.name)}`, v, { whole: false });
  }
  if (opened) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    const stillOpen = (await overlays.count()) > before;
    if (stillOpen) note(`${screen.name} ${stateName}${target.name} ${label(v)}: still open after Escape`);
  }
}

async function photograph(page: Page, screen: Screen, seeded: Seeded): Promise<void> {
  const url = typeof screen.url === "string" ? screen.url : screen.url(seeded);
  let tabNames: string[] = [];
  const attempt = async (what: string, run: () => Promise<void>) => {
    if (Date.now() > DEADLINE) return note(`out of time, skipped ${screen.name} ${what}`);
    await run().catch((error) => note(`FAILED ${screen.name} ${what}: ${String(error).split("\n")[0].slice(0, 200)}`));
  };
  for (const v of ALL) {
    await setScheme(page, v.scheme);
    await page.setViewportSize(SIZE[v.width]);
    await attempt(`base ${label(v)}`, async () => {
      await open(page, url);
      tabNames = await tabsOf(page).allInnerTexts();
      await capture(page, screen.name, "base", v);
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      if (v.width === "desktop" && v.scheme === "light") {
        for (let i = 0; i < 5; i++) await page.keyboard.press("Tab");
        await capture(page, screen.name, "focus", v, { whole: false });
      }
    });
    // Tabs beyond the first (the base picture already shows the selected one).
    for (let t = 1; t < Math.min(tabNames.length, 10); t++) {
      await attempt(`tab ${tabNames[t]} ${label(v)}`, async () => {
        await open(page, url, t);
        await capture(page, screen.name, `tab-${slug(tabNames[t])}`, v);
      });
    }
  }
  for (const v of THREE) {
    await setScheme(page, v.scheme);
    await page.setViewportSize(SIZE[v.width]);
    // Dark dialogs differ only in colour, so the first tab is enough there.
    for (let t = 0; t < Math.max(1, Math.min(tabNames.length, v.scheme === "dark" ? 1 : 8)); t++) {
      const tab = t === 0 ? undefined : t;
      const stateName = t === 0 ? "" : `tab-${slug(tabNames[t])}-`;
      let found: Array<{ name: string; index: number }> = [];
      await attempt(`list buttons ${stateName}${label(v)}`, async () => { await open(page, url, tab); found = await openers(page); });
      for (const target of found) await attempt(`${stateName}${target.name} ${label(v)}`, () => explore(page, screen, url, tab, stateName, target, v));
    }
  }
  if (screen.fail) {
    for (const v of ALL.slice(0, 2)) {
      await attempt(`error ${label(v)}`, async () => {
        await setScheme(page, v.scheme);
        await page.setViewportSize(SIZE[v.width]);
        let blocked = 0;
        const matcher = (u: URL) => u.pathname.startsWith("/api/") && screen.fail!.test(u.pathname + u.search);
        await page.route(matcher, (route) => {
          if (route.request().method() !== "GET") return route.continue();
          blocked += 1;
          return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Made-up failure" }) });
        });
        try {
          await page.goto(url);
          await page.waitForTimeout(3_000);
          await capture(page, screen.name, "error", v, { extra: { blocked } });
        } finally {
          await page.unroute(matcher);
        }
      });
    }
  }
}

const seededFile = (site: IsolatedJourneySite) => path.join(site.runtimeDir, "ui-pass-seed.json");
const siteOf = () => test.info().config.metadata.isolatedJourneySite as IsolatedJourneySite;

test.afterEach(() => {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(path.join(OUT, `log-shard${SHARD}-${test.info().workerIndex}.txt`), `${log.join("\n")}\n`);
});

test("empty lists, before anything is seeded", async ({ page }) => {
  test.setTimeout(12 * 60_000);
  await prepare(page);
  for (const screen of MINE.filter((s) => s.list)) {
    for (const v of THREE) {
      if (Date.now() > DEADLINE) return;
      try {
        await setScheme(page, v.scheme);
        await page.setViewportSize(SIZE[v.width]);
        const mock = screen.emptyMock;
        const matcher = (u: URL) => u.pathname.startsWith("/api/") && !!mock?.path.test(u.pathname + u.search);
        if (mock) await page.route(matcher, (route) => (route.request().method() === "GET" ? route.fulfill({ json: mock.body }) : route.continue()));
        await open(page, typeof screen.url === "string" ? screen.url : "/admin");
        await capture(page, screen.name, "empty", v);
        if (mock) await page.unroute(matcher);
      } catch (error) {
        note(`FAILED empty ${screen.name} ${label(v)}: ${String(error).split("\n")[0].slice(0, 200)}`);
      }
    }
  }
});

test("seed made-up content", async ({ page, request, browser }) => {
  const seeded = await seed({ request, browser });
  for (const failure of seeded.failures) note(`seed ${failure}`);
  writeFileSync(seededFile(siteOf()), JSON.stringify(seeded));
  await page.close();
});

/** Buttons outside the content area: top bar, sidebar, chat launcher and their menus. */
async function outsideButtons(page: Page): Promise<string[]> {
  const names = await page.getByRole("button").evaluateAll((els) => els
    .filter((e) => (e as HTMLElement).offsetParent !== null || getComputedStyle(e).position === "fixed")
    .filter((e) => !e.closest(".jini-admin-content") && !(e as HTMLButtonElement).disabled)
    .map((e) => (e.getAttribute("aria-label") || (e as HTMLElement).innerText || "").replace(/\s+/g, " ").trim()));
  return [...new Set(names.filter((n) => n && !NEVER.test(n)))].slice(0, 16);
}

async function chat(page: Page, v: Variant): Promise<void> {
  const dock = page.locator('[data-testid="admin-chat-driver-root"]');
  await open(page, "/admin/posts");
  if (!(await dock.isVisible().catch(() => false))) {
    await page.getByRole("button", { name: /assistant|chat/i }).first().click();
    await page.waitForTimeout(1_500);
  }
  await capture(page, "chat", "panel", v, { whole: false });
  const composer = page.getByRole("textbox").last();
  // Without an agent CLI on the runner the composer may refuse input; settings must still be captured.
  if (await composer.isEditable().catch(() => false)) {
    await composer.fill(`${"A made-up long message that has to wrap over several lines. ".repeat(4)}\n${"Unbrokenword".repeat(10)}`);
    await capture(page, "chat", "composer-long", v, { whole: false });
    await composer.fill("");
  }
  await page.getByRole("button", { name: /settings/i }).last().click();
  await page.waitForTimeout(1_000);
  await capture(page, "chat", "settings", v, { whole: false });
  const tabs = page.locator("[role=dialog] [role=tab]:visible, dialog[open] [role=tab]:visible");
  const names = await tabs.allInnerTexts();
  for (let i = 1; i < Math.min(names.length, 14); i++) {
    await tabs.nth(i).click();
    await page.waitForTimeout(500);
    await capture(page, "chat", `settings-tab-${slug(names[i])}`, v, { whole: false });
  }
  await page.keyboard.press("Escape");
}

async function preview(page: Page, v: Variant, seeded: Seeded, scale: number): Promise<void> {
  await open(page, `/admin/pages/${seeded.ids.page}`);
  await page.getByRole("tab", { name: /preview/i }).or(page.getByRole("button", { name: /^preview/i })).first().click();
  await page.waitForTimeout(2_500);
  const frames = await page.locator("iframe").evaluateAll((els) => els.map((e) => ({ title: e.getAttribute("title"), width: e.getBoundingClientRect().width, css: (e as HTMLElement).offsetWidth, parent: e.parentElement?.getBoundingClientRect().width })));
  await capture(page, "page-preview", `scale${scale}`, v, { whole: false, extra: { frames, scale } });
}

test("shell, chat, sign-in and page preview", async ({ page, browser }) => {
  test.setTimeout(10 * 60_000);
  test.skip(SHARD !== SHARDS, "one shard only");
  const file = seededFile(siteOf());
  const seeded: Seeded = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { ids: {}, failures: [] };
  await prepare(page);
  const attempt = async (what: string, run: () => Promise<void>) => run().catch((e) => note(`FAILED ${what}: ${String(e).split("\n")[0].slice(0, 200)}`));
  for (const v of ALL) {
    await setScheme(page, v.scheme);
    await page.setViewportSize(SIZE[v.width]);
    await attempt(`chat ${label(v)}`, () => chat(page, v));
  }
  for (const v of THREE) {
    await setScheme(page, v.scheme);
    await page.setViewportSize(SIZE[v.width]);
    let names: string[] = [];
    await attempt("shell list", async () => { await open(page, "/admin/posts"); names = await outsideButtons(page); });
    for (const name of names) {
      await attempt(`shell ${name} ${label(v)}`, async () => {
        await open(page, "/admin/posts");
        await page.getByRole("button", { name, exact: true }).first().click();
        await page.waitForTimeout(600);
        await capture(page, "shell", `open-${slug(name)}`, v, { whole: false });
        await page.keyboard.press("Escape");
      });
    }
  }
  for (const scale of [1, 2]) {
    const context = await browser.newContext({ baseURL: siteOf().adminURL, storageState: siteOf().storageState, viewport: SIZE.desktop, deviceScaleFactor: scale });
    const other = await context.newPage();
    await prepare(other);
    await setScheme(other, "light");
    await attempt(`preview scale ${scale}`, () => preview(other, ALL[0], seeded, scale));
    await context.close();
  }
  const signedOut = await browser.newContext({ baseURL: siteOf().adminURL, storageState: { cookies: [], origins: [] } });
  const login = await signedOut.newPage();
  await prepare(login);
  for (const v of ALL) {
    await attempt(`sign-in ${label(v)}`, async () => {
      await login.emulateMedia({ colorScheme: v.scheme });
      await login.setViewportSize(SIZE[v.width]);
      await login.goto("/admin");
      await capture(login, "sign-in", "base", v);
      await login.locator("input").first().fill("made-up-user");
      await login.locator("input[type=password]").first().fill("wrong-made-up");
      await login.locator("input[type=password]").first().press("Enter");
      await login.waitForTimeout(1_500);
      await capture(login, "sign-in", "wrong-password", v);
    });
  }
  await signedOut.close();
});

for (const screen of MINE) {
  test(screen.name, async ({ page }) => {
    test.setTimeout(12 * 60_000);
    test.skip(Date.now() > DEADLINE, "out of time budget");
    const file = seededFile(siteOf());
    const seeded: Seeded = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { ids: {}, failures: [] };
    await prepare(page);
    await photograph(page, screen, seeded);
  });
}
