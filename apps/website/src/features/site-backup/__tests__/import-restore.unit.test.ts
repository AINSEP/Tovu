/**
 * Pins the staged-import restore: which files reach the live site, which go to the unserved
 * `.import-quarantine/` tree, and the active-theme fallback. Real temp folders and a real SQLite
 * file; every folder is removed after its test.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import test, { type TestContext } from "node:test";
import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { readTemplate } from "../../../platform/site-dir/read-template.js";
import { stageVerifiedImport, stagedImportWarnings } from "../import-restore.js";
import { restoreStagedImport } from "#src/server/runtime/composition/site-portability";
import { inspectThemeManifests, writeExclusive } from "../import-restore-placement.js";
import { liveThemeTrees, restoreDestination } from "@jini-ai/devops/backup/site/import-restore-placement";
import { THEME_PLACEMENT_CHECKS } from "#src/server/runtime/composition/theme-placement-checks";

// Resolve the admin dependency from its package so hoisted installs use its public export.
const { formHtmlStarter } = await import(pathToFileURL(createRequire(new URL("../../../../../admin/package.json", import.meta.url)).resolve("@jini-ai/admin/forms")).href);
// The starter now reads field kinds and escaping from the forms catalog port; use admin's own binding of it.
const { formsCatalog } = await import(new URL("../../../../../admin/src/integrations/jini-admin/forms-catalog-ports.ts", import.meta.url).href);

const FALLBACK = readTemplate({ templateId: "starter" }).seed.presentation.activeThemeId;
const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

interface Harness { root: string; dir: string; dbPath: string }
function harness(t: TestContext): Harness {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-restore-unit-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const dir = path.join(base, "site");
  fs.mkdirSync(dir);
  return { root: path.join(base, "stage"), dir, dbPath: path.join(dir, "content.db") };
}
interface PageRow { title: string; body_format: string; body_html: string | null; status: string }
function databaseBytes(activeThemes: readonly string[], pages: readonly PageRow[] = []): Buffer {
  const db = new Database(":memory:");
  try {
    db.exec("CREATE TABLE presentation_settings (workspace_id TEXT, active_theme_id TEXT)");
    db.exec("CREATE TABLE posts (id TEXT, title TEXT, body_format TEXT, body_html TEXT, status TEXT)");
    db.exec("CREATE TABLE menus (id TEXT, title TEXT, doc_json TEXT, status TEXT)");
    db.exec("CREATE TABLE form_definitions (id TEXT, name TEXT, fields_json TEXT, status TEXT)");
    for (const [index, theme] of activeThemes.entries()) db.prepare("INSERT INTO presentation_settings VALUES (?, ?)").run("ws-" + index, theme);
    for (const [index, page] of pages.entries()) db.prepare("INSERT INTO posts VALUES (?, ?, ?, ?, ?)").run("p" + index, page.title, page.body_format, page.body_html, page.status);
    return db.serialize();
  } finally { db.close(); }
}
function activeThemes(dbPath: string): string[] {
  const db = new Database(dbPath);
  try { return db.prepare("SELECT active_theme_id FROM presentation_settings ORDER BY workspace_id").all().map(row => (row as { active_theme_id: string }).active_theme_id); }
  finally { db.close(); }
}
function pageStatuses(dbPath: string): Record<string, string> {
  const db = new Database(dbPath);
  try { return Object.fromEntries(db.prepare("SELECT title, status FROM posts").all().map(row => [(row as { title: string }).title, (row as { status: string }).status])); }
  finally { db.close(); }
}
async function restore(t: TestContext, files: Record<string, string>, options: { themes?: readonly string[]; pages?: readonly PageRow[]; before?: (h: Harness) => void } = {}): Promise<Harness> {
  const h = harness(t);
  stageVerifiedImport({ themeChecks: THEME_PLACEMENT_CHECKS, root: h.root, verified: { warnings: [], modified: new Set(), plugins: [], trustedPlugins: [], name: "Copy", database: databaseBytes(options.themes ?? [], options.pages), files: new Map(Object.entries(files).map(([file, text]) => [file, Buffer.from(text)])) } });
  options.before?.(h);
  await restoreStagedImport({ root: h.root, dir: h.dir, dbPath: h.dbPath });
  return h;
}
const live = (h: Harness, file: string): string | null => fs.existsSync(path.join(h.dir, file)) ? fs.readFileSync(path.join(h.dir, file), "utf8") : null;
const quarantined = (h: Harness, file: string): string | null => live(h, ".import-quarantine/" + file);
/** A compiled static theme `loadTheme` accepts: output files hashed in `artifactHashes`. */
function compiledTheme(name: string, build: Record<string, unknown> = {}): Record<string, string> {
  const output = { "pages/index.html": '<!doctype html><html><head><link rel="stylesheet" href="../css/styles.css" /></head><body>compiled</body></html>', "css/styles.css": "body{margin:0}", "tokens.json": "{}" };
  const manifest = { id: name, name: "Compiled", version: "1.0.0", tier: "static", build: { source: "compiled", sourceDir: "src", artifactHashes: Object.fromEntries(Object.entries(output).map(([file, text]) => [file, sha(text)])), ...build } };
  return { [`themes/static/${name}/theme.json`]: JSON.stringify(manifest), ...Object.fromEntries(Object.entries(output).map(([file, text]) => [`themes/static/${name}/${file}`, text])), [`themes/static/${name}/src/Widget.tsx`]: "export {}" };
}

// Staging -----------------------------------------------------------------------------------

test("staging writes the projected database, every verified file and the inventory, all private", async t => {
  const h = harness(t), database = databaseBytes([]);
  stageVerifiedImport({ themeChecks: THEME_PLACEMENT_CHECKS, root: h.root, verified: { warnings: [], modified: new Set(), plugins: [], trustedPlugins: [], name: "Copy", database, files: new Map([["uploads/a", Buffer.from("a")]]) } });
  assert.deepEqual(fs.readFileSync(path.join(h.root, "database/content.db")), database);
  assert.equal(fs.readFileSync(path.join(h.root, "uploads/a"), "utf8"), "a");
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(h.root, ".inventory.json"), "utf8")), ["uploads/a"]);
  assert.equal(fs.statSync(h.root).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(h.root, "uploads/a")).mode & 0o777, 0o600);
});
test("staging refuses a stage folder that already exists", async t => {
  const h = harness(t);
  fs.mkdirSync(h.root);
  assert.throws(() => stageVerifiedImport({ themeChecks: THEME_PLACEMENT_CHECKS, root: h.root, verified: { warnings: [], modified: new Set(), plugins: [], trustedPlugins: [], name: "Copy", database: Buffer.alloc(0), files: new Map() } }), { code: "EEXIST" });
});
test("staging refuses an unsafe file path before writing it", async t => {
  const h = harness(t);
  assert.throws(() => stageVerifiedImport({ themeChecks: THEME_PLACEMENT_CHECKS, root: h.root, verified: { warnings: [], modified: new Set(), plugins: [], trustedPlugins: [], name: "Copy", database: Buffer.alloc(0), files: new Map([["uploads/CON.txt", Buffer.from("x")]]) } }), { code: "UNSAFE_PATH", message: "Share path 'uploads/CON.txt' is unsafe." });
  assert.equal(fs.existsSync(path.join(h.root, "uploads")), false);
});

test("custom code that lands switched off gets one warning per unit; trusted, live and edited code do not", async t => {
  const h = harness(t);
  const files = {
    "plugins/custom/package/plugin.json": "{}", "plugins/custom/package/index.js": "js",
    "skills/notes/SKILL.md": "skill", "agent-plugins/mine/package/server.mjs": "js", "agent-plugins/shipped/package/server.mjs": "js",
    "themes/code/fancy/theme.json": '{"tier":"code"}', "themes/static/safe/theme.json": '{"tier":"static"}', "themes/static/safe/index.html": "html",
    "themes/__original-themes__/static/safe/index.html": "html", "themes/static/edited/index.html": "html", "overrides/custom.html": "html", "uploads/blob": "media",
  };
  const plugin = (id: string) => ({ kind: "agent" as const, id, version: "1.0.0", digest: "a".repeat(64), enabled: true, shipped: true });
  stageVerifiedImport({ themeChecks: THEME_PLACEMENT_CHECKS, root: h.root, verified: { warnings: [], modified: new Set(["themes/edited"]), plugins: [plugin("mine"), plugin("shipped")], trustedPlugins: [plugin("shipped")], name: "Copy", database: databaseBytes([]), files: new Map(Object.entries(files).map(([file, text]) => [file, Buffer.from(text)])) } });
  assert.deepEqual(stagedImportWarnings({ root: h.root }), [
    "Theme 'edited' was edited. It was imported and kept switched off.",
    "Agent plugin 'mine' isn't code this Tovu recognises. It was imported and kept switched off.",
    "Plugin 'custom' isn't code this Tovu recognises. It was imported and kept switched off.",
    "Skill 'notes' isn't code this Tovu recognises. It was imported and kept switched off.",
    // Sorted by archive unit: themes/__overrides__ sorts before themes/fancy.
    "Theme overrides aren't code this Tovu recognises. They were imported and kept switched off.",
    "Theme 'fancy' isn't code this Tovu recognises. It was imported and kept switched off.",
  ]);
});

// Placement ---------------------------------------------------------------------------------

test("uploads are restored into the live site", async t => {
  assert.equal(live(await restore(t, { "uploads/blob": "media" }), "uploads/blob"), "media");
});
test("settings files are never restored, live or quarantined", async t => {
  const h = await restore(t, { "settings.json": "{}" });
  assert.equal(live(h, "settings.json"), null);
  assert.equal(quarantined(h, "settings.json"), null);
});
for (const file of ["plugins/custom/plugin.json", "overrides/custom.html", "skills/s/SKILL.md", "agent-plugins/ws/w/activations.json", "themes/code/site/index.ts"]) {
  test(`${file} is quarantined, never placed live`, async t => {
    const h = await restore(t, { [file]: "x" });
    assert.equal(live(h, file), null);
    assert.equal(quarantined(h, file), "x");
  });
}
test("a static theme of supported assets is placed live and replaces the existing tree", async t => {
  const h = await restore(t, { "themes/static/safe/theme.json": '{"tier":"static"}', "themes/static/safe/site.js": "js" }, {
    before: h => { fs.mkdirSync(path.join(h.dir, "themes/static/safe"), { recursive: true }); fs.writeFileSync(path.join(h.dir, "themes/static/safe/stale.html"), "stale"); },
  });
  assert.equal(live(h, "themes/static/safe/site.js"), "js");
  assert.equal(live(h, "themes/static/safe/stale.html"), null);
});
test("a declarative theme tree without a theme.json is still placed live", async t => {
  assert.equal(live(await restore(t, { "themes/declarative/plain/tokens.json": "{}" }), "themes/declarative/plain/tokens.json"), "{}");
});
test("an unsupported file extension quarantines the whole theme tree", async t => {
  const h = await restore(t, { "themes/static/mixed/index.html": "html", "themes/static/mixed/build.tsx": "tsx" });
  assert.equal(live(h, "themes/static/mixed/index.html"), null);
  assert.equal(quarantined(h, "themes/static/mixed/index.html"), "html");
  assert.equal(quarantined(h, "themes/static/mixed/build.tsx"), "tsx");
});
test("a quarantined theme's existing live tree is left in place", async t => {
  const h = await restore(t, { "themes/static/mixed/build.tsx": "tsx" }, {
    before: h => { fs.mkdirSync(path.join(h.dir, "themes/static/mixed"), { recursive: true }); fs.writeFileSync(path.join(h.dir, "themes/static/mixed/seed.html"), "seed"); },
  });
  assert.equal(live(h, "themes/static/mixed/seed.html"), "seed");
});

// Theme manifests ---------------------------------------------------------------------------

const MANIFEST_QUARANTINES: readonly [string, string, string][] = [
  ["a tier that differs from its folder", "static", '{"tier":"code"}'],
  ["malformed JSON", "static", "{"],
  ["a null manifest", "static", "null"],
  ["a compiled declarative build", "declarative", '{"tier":"declarative","build":{"source":"compiled","sourceDir":"src"}}'],
  ["a compiled build without a source folder", "static", '{"tier":"static","build":{"source":"compiled"}}'],
  ["a source folder outside the theme", "static", '{"tier":"static","build":{"source":"compiled","sourceDir":"../outside"}}'],
  ["an unsafe source folder", "static", '{"tier":"static","build":{"source":"compiled","sourceDir":"CON"}}'],
  ["compiled output the theme owner rejects", "static", '{"tier":"static","build":{"source":"compiled","sourceDir":"src","artifactHashes":{}}}'],
];
for (const [label, tier, manifest] of MANIFEST_QUARANTINES) {
  test(`a theme manifest with ${label} quarantines the theme`, async t => {
    const h = await restore(t, { [`themes/${tier}/t/theme.json`]: manifest, [`themes/${tier}/t/index.html`]: "html" });
    assert.equal(live(h, `themes/${tier}/t/index.html`), null);
    assert.equal(quarantined(h, `themes/${tier}/t/index.html`), "html");
  });
}
test("a build that is not compiled is treated as a plain asset theme", async t => {
  const h = await restore(t, { "themes/static/t/theme.json": '{"tier":"static","build":{"source":"authored"}}', "themes/static/t/index.html": "html" });
  assert.equal(live(h, "themes/static/t/index.html"), "html");
});
test("compiled output goes live while its authored source stays quarantined", async t => {
  const h = await restore(t, compiledTheme("site"));
  assert.equal(live(h, "themes/static/site/css/styles.css"), "body{margin:0}");
  assert.equal(live(h, "themes/static/site/src/Widget.tsx"), null);
  assert.equal(quarantined(h, "themes/static/site/src/Widget.tsx"), "export {}");
});
test("a compiled source folder written with a trailing slash fails the share path policy and quarantines the theme", async t => {
  const h = await restore(t, compiledTheme("site", { sourceDir: "src/" }));
  assert.equal(live(h, "themes/static/site/css/styles.css"), null);
  assert.equal(quarantined(h, "themes/static/site/css/styles.css"), "body{margin:0}");
});

// Database ----------------------------------------------------------------------------------

test("an active theme that was not placed live falls back to the starter theme", async t => {
  const h = await restore(t, { "themes/static/safe/index.html": "html", "themes/static/bad/x.tsx": "tsx" }, { themes: ["bad", "absent"] });
  assert.deepEqual(activeThemes(h.dbPath), [FALLBACK, FALLBACK]);
});
// Imported code stays off until a person turns it on ---------------------------------------------

const seedFallback = (body: string) => (h: Harness): void => {
  fs.mkdirSync(path.join(h.dir, "themes/static", FALLBACK), { recursive: true });
  fs.writeFileSync(path.join(h.dir, "themes/static", FALLBACK, "index.html"), body);
};
const themeFiles = (id: string, manifest: Record<string, unknown>, extra: Record<string, string> = {}): Record<string, string> => ({
  [`themes/static/${id}/theme.json`]: JSON.stringify({ id, name: id, version: "1.0.0", tier: "static", ...manifest }), ...Object.fromEntries(Object.entries(extra).map(([file, text]) => [`themes/static/${id}/${file}`, text])),
});

for (const [name, files] of Object.entries({
  "a declared remote script": themeFiles("shop", { scripts: [{ src: "https://scripts.invalid/x.js" }] }),
  "a declared local script": themeFiles("shop", { scripts: [{ src: "./assets/site.js" }] }, { "assets/site.js": "window.x = 1" }),
  "a script tag in a page": themeFiles("shop", {}, { "pages/index.html": "<script>window.x = 1</script>" }),
  "an inline handler in a page": themeFiles("shop", {}, { "pages/index.html": "<body onload=\"x()\"></body>" }),
  "plain markup": themeFiles("shop", {}, { "pages/index.html": "<main>hello</main>" }),
})) {
  test(`a theme from the archive with ${name} stays off, stays installable, and says so`, async t => {
    const h = await restore(t, files, { themes: ["shop"], before: seedFallback("seed") });
    assert.deepEqual(activeThemes(h.dbPath), [FALLBACK]);
    assert.notEqual(live(h, "themes/static/shop/theme.json"), null, "a person can still turn it on from Themes");
    assert.deepEqual(stagedImportWarnings({ root: h.root }), ["Theme 'shop' came from the imported file, so it was kept switched off. Turn it on from Themes if you trust this file."]);
  });
}

const fallbackNotice = `The imported file's copy of '${FALLBACK}' differs from this site's own, so the site kept its own and the imported copy was set aside.`;
for (const [name, files] of Object.entries({
  "edited copy with a declared script": themeFiles(FALLBACK, { scripts: [{ src: "https://scripts.invalid/x.js" }] }),
  "copy from another Tovu version": { [`themes/static/${FALLBACK}/index.html`]: "other version" },
})) {
  test(`an archive's ${name} of the fallback theme never replaces this site's own, which stays active`, async t => {
    const h = await restore(t, files, { themes: [FALLBACK, "other"], before: seedFallback("seed") });
    assert.deepEqual(activeThemes(h.dbPath), [FALLBACK, FALLBACK], "the site always renders with a real theme");
    assert.equal(live(h, `themes/static/${FALLBACK}/index.html`), "seed");
    assert.equal(live(h, `themes/static/${FALLBACK}/theme.json`), null, "nothing from the archive's copy is served");
    assert.deepEqual(stagedImportWarnings({ root: h.root }), [fallbackNotice]);
  });
}

test("an archive copy byte-identical to this site's own theme stays on with no notice", async t => {
  const h = await restore(t, { [`themes/static/${FALLBACK}/index.html`]: "seed" }, { themes: [FALLBACK], before: seedFallback("seed") });
  assert.deepEqual(activeThemes(h.dbPath), [FALLBACK]);
  assert.deepEqual(stagedImportWarnings({ root: h.root }), []);
});

test("an explicit no-theme choice stays and is not reported", async t => {
  const h = await restore(t, themeFiles("shop", {}), { themes: ["none"] });
  assert.deepEqual(activeThemes(h.dbPath), ["none"]);
  assert.deepEqual(stagedImportWarnings({ root: h.root }), []);
});

test("a published HTML page that could run script lands as a draft with a notice; inert pages and documents stay published", async t => {
  const html = (title: string, body_html: string, status = "published"): PageRow => ({ title, body_format: "html", body_html, status });
  const h = await restore(t, {}, { pages: [
    html("Tag", "<p>a</p><script>x()</script>"),
    html("Handler", "<img src=\"/a.png\" onerror=\"x()\">"),
    html("Link", "<a href=\"javascript:x()\">a</a>"),
    html("Svg", "<svg><script>x()</script></svg>"),
    html("Frame", "<iframe srcdoc=\"<script>x()</script>\"></iframe>"),
    html("Marker", "<div data-embed-config='{\"type\":\"media\",\"id\":\"m\"}' alt=\"<script>x()</script>\"></div>"),
    html("Escaped marker", "<div data-embed-config='{\"type\":\"media\",\"alt\":\"\\u003cscript\\u003e\"}'></div>"),
    html("Inert", "<h1 class=\"a\">Hello</h1><p><mark>note</mark> <a href=\"/x\">x</a></p><div data-embed-config='{\"type\":\"media\",\"id\":\"m\"}'></div>"),
    html("Already draft", "<script>x()</script>", "draft"),
    { title: "Doc", body_format: "doc", body_html: null, status: "published" },
  ] });
  const statuses = pageStatuses(h.dbPath);
  for (const title of ["Tag", "Handler", "Link", "Svg", "Frame", "Marker", "Escaped marker"]) assert.equal(statuses[title], "draft", title);
  for (const title of ["Inert", "Doc"]) assert.equal(statuses[title], "published", title);
  assert.equal(statuses["Already draft"], "draft");
  assert.deepEqual(stagedImportWarnings({ root: h.root }).filter(notice => notice.includes("Page")), ["Tag", "Handler", "Link", "Svg", "Frame", "Marker", "Escaped marker"].map(title => `Page '${title}' holds its own code, so it was imported as a draft. Publish it if you trust this file.`));
});

test("imported menus and forms follow the same keep-off rule as pages while markers stay published", async t => {
  const ownHtml = "<script>example()</script>";
  const menu = { type: "nav-menu", version: 1, items: [], mode: "html", html: ownHtml };
  const form = { fields: [], mode: "html", html: ownHtml };
  const inertMenu = { ...menu, html: '<nav><a href="/about">About</a></nav>' };
  const inertForm = { ...form, html: '<label>Email<input name="email" type="email"></label>' };
  const marker = `<div data-embed-config='{"type":"menu","id":"own"}'></div><div data-embed-config='{"type":"form","id":"own"}'></div>`;
  const h = await restore(t, {}, { pages: [{ title: "Markers", body_format: "html", body_html: marker, status: "published" }], before: h => {
    const db = new Database(path.join(h.root, "database/content.db"));
    try {
      for (const [id, doc] of [["own", menu], ["inert", inertMenu]] as const) db.prepare("INSERT INTO menus VALUES (?, ?, ?, 'published')").run(id, id, JSON.stringify(doc));
      for (const [id, doc] of [["own", form], ["inert", inertForm]] as const) db.prepare("INSERT INTO form_definitions VALUES (?, ?, ?, 'active')").run(id, id, JSON.stringify(doc));
    } finally { db.close(); }
  } });
  const db = new Database(h.dbPath);
  try {
    const menus = db.prepare("SELECT id, doc_json FROM menus ORDER BY id").all() as { id: string; doc_json: string }[];
    assert.deepEqual(menus.map(row => JSON.parse(row.doc_json)), [inertMenu, { ...menu, mode: "items" }]);
    assert.deepEqual(db.prepare("SELECT id, fields_json, status FROM form_definitions ORDER BY id").all(), [
      { id: "inert", fields_json: JSON.stringify(inertForm), status: "active" },
      { id: "own", fields_json: JSON.stringify(form), status: "disabled" },
    ]);
    assert.equal(pageStatuses(h.dbPath).Markers, "published");
    assert.deepEqual(stagedImportWarnings({ root: h.root }), [
      "Menu 'own' (ID own) holds its own code, so its HTML was kept switched off. Choose HTML mode in Menus if you trust this file.",
      "Form 'own' (ID own) holds its own code, so it was imported disabled. Enable it in Forms if you trust this file.",
    ]);
  } finally { db.close(); }
});

test("kept-off menu and form notices cap item counts and titles while preserving every original", async t => {
  const title = "A".repeat(100);
  const html = "<script>example()</script>";
  const h = await restore(t, {}, { before: h => {
    const db = new Database(path.join(h.root, "database/content.db"));
    try {
      for (let i = 0; i < 25; i++) {
        db.prepare("INSERT INTO menus VALUES (?, ?, ?, 'published')").run(String(i), title, JSON.stringify({ mode: "html", html, items: [] }));
        db.prepare("INSERT INTO form_definitions VALUES (?, ?, ?, 'active')").run(String(i), title, JSON.stringify({ mode: "html", html, fields: [] }));
      }
    } finally { db.close(); }
  } });
  const notices = stagedImportWarnings({ root: h.root });
  assert.equal(notices.length, 42);
  assert.equal(notices[20], "5 more menus hold their own code and their HTML was kept switched off.");
  assert.equal(notices[41], "5 more forms hold their own code and were imported disabled.");
  assert.ok(notices[0]!.includes(title.slice(0, 78)));
  assert.ok(notices.every(notice => !notice.includes(title)));
  const db = new Database(h.dbPath);
  try {
    assert.equal((db.prepare("SELECT count(*) AS n FROM form_definitions WHERE status='disabled'").get() as { n: number }).n, 25);
    for (const row of db.prepare("SELECT doc_json FROM menus").all() as { doc_json: string }[]) assert.deepEqual(JSON.parse(row.doc_json), { mode: "items", html, items: [] });
    for (const row of db.prepare("SELECT fields_json FROM form_definitions").all() as { fields_json: string }[]) assert.deepEqual(JSON.parse(row.fields_json), { mode: "html", html, fields: [] });
  } finally { db.close(); }
});

test("many kept-off pages share a bounded notice", async t => {
  const pages = Array.from({ length: 25 }, (_, index): PageRow => ({ title: "P" + index, body_format: "html", body_html: "<script></script>", status: "published" }));
  const h = await restore(t, {}, { pages });
  const notices = stagedImportWarnings({ root: h.root });
  assert.equal(notices.length, 21);
  assert.equal(notices.at(-1), "5 more pages hold their own code and were imported as drafts.");
});

test("page overflow notices distinguish one extra draft from two and preserve every drafted row", async t => {
  for (const [count, expected] of [
    [21, "1 more page holds its own code and was imported as a draft."],
    [22, "2 more pages hold their own code and were imported as drafts."],
  ] as const) {
    const pages = Array.from({ length: count }, (_, index): PageRow => ({
      title: `Overflow ${index}`, body_format: "html", body_html: "<script></script>", status: "published",
    }));
    const h = await restore(t, {}, { pages });
    const notices = stagedImportWarnings({ root: h.root });
    assert.equal(notices.length, 21);
    assert.equal(notices.at(-1), expected);
    assert.deepEqual(pageStatuses(h.dbPath), Object.fromEntries(pages.map(page => [page.title, "draft"])));
  }
});

test("restore refuses to overwrite an existing database file", async t => {
  const h = harness(t);
  stageVerifiedImport({ themeChecks: THEME_PLACEMENT_CHECKS, root: h.root, verified: { warnings: [], modified: new Set(), plugins: [], trustedPlugins: [], name: "Copy", database: databaseBytes([]), files: new Map() } });
  fs.writeFileSync(h.dbPath, "existing");
  await assert.rejects(restoreStagedImport({ root: h.root, dir: h.dir, dbPath: h.dbPath }), { code: "EEXIST" });
  assert.equal(fs.readFileSync(h.dbPath, "utf8"), "existing");
});
test("restore refuses to overwrite an existing site file", async t => {
  await assert.rejects(restore(t, { "uploads/blob": "media" }, { before: h => { fs.mkdirSync(path.join(h.dir, "uploads")); fs.writeFileSync(path.join(h.dir, "uploads/blob"), "existing"); } }), { code: "EEXIST" });
});
test("a database without presentation settings fails the restore after closing the database", async t => {
  const h = harness(t), empty = new Database(":memory:"), bytes = empty.serialize();
  empty.close();
  stageVerifiedImport({ themeChecks: THEME_PLACEMENT_CHECKS, root: h.root, verified: { warnings: [], modified: new Set(), plugins: [], trustedPlugins: [], name: "Copy", database: bytes, files: new Map() } });
  await assert.rejects(restoreStagedImport({ root: h.root, dir: h.dir, dbPath: h.dbPath }), { message: /no such table: presentation_settings/ });
  fs.rmSync(h.dbPath);
});

// Exclusive writes ---------------------------------------------------------------------------

test("the containment guard refuses a path that escapes the root even if the path policy let it through", async t => {
  const h = harness(t), noPolicy = (_required: { path: string }): void => undefined;
  assert.throws(() => writeExclusive({ root: h.dir, relative: "../escaped", bytes: Buffer.from("x") }, { validatePath: noPolicy }), { message: "Import path escaped staging" });
  assert.equal(fs.existsSync(path.join(h.dir, "../escaped")), false);
});


test("import keeps starter radio and URL form markup active while authored behavior stays off", async t => {
  const starter = formHtmlStarter({ fields: [
    { id: "choice", type: "radio", label: "Choice", required: true, options: [{ value: "one", label: "One" }] },
    { id: "website", type: "url", label: "Website", required: false },
  ], catalog: formsCatalog });
  assert.match(starter, /<fieldset>/);
  assert.match(starter, /inputmode="url"/);
  const html = starter + '<select><optgroup label="Group"><option>One</option></optgroup></select><input maxlength="20" pattern="\\d+" accept="image/*" readonly spellcheck="false" autocapitalize="none">';
  const h = await restore(t, {}, { before: h => {
    const db = new Database(path.join(h.root, "database/content.db"));
    try {
      for (const [id, body] of [["starter", html], ["group", starter + '<select><optgroup label="Group" onclick="example()"><option>One</option></optgroup></select>'], ["handler", starter.replace("<input", '<input onclick="example()"')], ["link", starter + '<a href="javascript:example()">More</a>']]) {
        db.prepare("INSERT INTO form_definitions VALUES (?, ?, ?, 'active')").run(id, id, JSON.stringify({ mode: "html", html: body, fields: [] }));
      }
    } finally { db.close(); }
  } });
  const db = new Database(h.dbPath);
  try {
    assert.deepEqual(db.prepare("SELECT id, status FROM form_definitions ORDER BY id").all(), [
      { id: "group", status: "disabled" }, { id: "handler", status: "disabled" }, { id: "link", status: "disabled" }, { id: "starter", status: "active" },
    ]);
    assert.equal(JSON.parse((db.prepare("SELECT fields_json FROM form_definitions WHERE id='starter'").get() as { fields_json: string }).fields_json).html, html);
    assert.equal(stagedImportWarnings({ root: h.root }).length, 3);
  } finally { db.close(); }
});

test("restorable menus and disabled forms retain off states and individual notices", async t => {
  const html = '<button onclick="example()">Choose</button>';
  const h = await restore(t, {}, { before: h => {
    const db = new Database(path.join(h.root, "database/content.db"));
    try {
      for (const status of ["published", "draft", "trash"]) db.prepare("INSERT INTO menus VALUES (?, ?, ?, ?)").run(status, status, JSON.stringify({ mode: "html", html, items: [] }), status);
      for (const status of ["active", "disabled"]) db.prepare("INSERT INTO form_definitions VALUES (?, ?, ?, ?)").run(status, status, JSON.stringify({ mode: "html", html, fields: [] }), status);
    } finally { db.close(); }
  } });
  const db = new Database(h.dbPath);
  try {
    for (const row of db.prepare("SELECT doc_json FROM menus").all() as { doc_json: string }[]) assert.deepEqual(JSON.parse(row.doc_json), { mode: "items", html, items: [] });
    assert.equal(stagedImportWarnings({ root: h.root }).length, 5);
    db.prepare("UPDATE menus SET status='published' WHERE id='trash'").run();
    assert.equal(JSON.parse((db.prepare("SELECT doc_json FROM menus WHERE id='trash'").get() as { doc_json: string }).doc_json).mode, "items");
  } finally { db.close(); }
});

test("unreadable menu and form rows do not stop other imported content", async t => {
  const stored = ["{", "null", "[]", '"text"', '{"mode":"html","html":{}}'];
  const h = await restore(t, {}, { before: h => {
    const db = new Database(path.join(h.root, "database/content.db"));
    try {
      for (const [index, json] of stored.entries()) {
        db.prepare("INSERT INTO menus VALUES (?, ?, ?, 'published')").run(String(index), String(index), json);
        db.prepare("INSERT INTO form_definitions VALUES (?, ?, ?, 'active')").run(String(index), String(index), json);
      }
      const json = JSON.stringify({ mode: "html", html: '<button onclick="example()">Choose</button>' });
      db.prepare("INSERT INTO menus VALUES ('valid', 'Valid', ?, 'published')").run(json);
      db.prepare("INSERT INTO form_definitions VALUES ('valid', 'Valid', ?, 'active')").run(json);
    } finally { db.close(); }
  } });
  const db = new Database(h.dbPath);
  try {
    for (const [index, json] of stored.entries()) {
      assert.equal((db.prepare("SELECT doc_json FROM menus WHERE id=?").get(String(index)) as { doc_json: string }).doc_json, json);
      assert.equal((db.prepare("SELECT fields_json FROM form_definitions WHERE id=?").get(String(index)) as { fields_json: string }).fields_json, json);
    }
    assert.equal(stagedImportWarnings({ root: h.root }).length, 2);
  } finally { db.close(); }
});

test("a compiled theme whose sourceDir the theme owner calls outside is refused before restore placement: no theme load, every file quarantined", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-containment-"));
  try {
    const files = ["themes/static/outside/theme.json", "themes/static/outside/index.html"];
    fs.mkdirSync(path.join(root, "themes/static/outside"), { recursive: true });
    fs.writeFileSync(path.join(root, files[0]!), '{"tier":"static","build":{"source":"compiled","sourceDir":"src"}}');
    fs.writeFileSync(path.join(root, files[1]!), "<html></html>");
    const loads: string[] = [];
    const themeChecks = { checkSourceDirContainment: () => ["Its source folder is outside the theme."], loadTheme: ({ themeDir }: { themeDir: string }) => { loads.push(themeDir); return { status: "valid" }; } };
    const findings = inspectThemeManifests({ root, files, themeChecks });
    assert.deepEqual([...findings.quarantinedThemes], ["static/outside"]);
    assert.deepEqual(loads, [], "the theme is never loaded once containment refused it");
    const liveThemes = liveThemeTrees({ files, findings });
    assert.deepEqual(files.map(file => restoreDestination({ file, liveThemes, compiledSources: findings.compiledSources })), files.map(file => ".import-quarantine/" + file));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
