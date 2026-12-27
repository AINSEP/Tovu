import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

import { createApp, createRouteDeps } from "#src/server/runtime/composition/app";
import { bootAuthenticated } from "#src/server/__tests__/helpers/http-test-server";
import { exportSite } from "../../site-export/site-exporter.js";
import { renderStaticPage } from "../static-render.js";
import { generateStaticPortabilityIndex } from "../static-portability-index.js";
import { listThemeFiles } from "../theme-file-listing.js";
import { readThemeFile } from "../theme-files.js";
import { loadTheme } from "../theme.js";
import { validateThemePackage } from "../validation/validate-theme-package.js";

const layouts = [
  { version: 1, pages: "pages", nav: "nav.html", css: "css/styles.css", scripts: "js" },
  { version: 2, pages: "render/pages", nav: "render/partials/nav.html", css: "css/theme.css", scripts: "scripts" },
] as const;

const THEME_ID = "layout-fixture";
const NAV = "<nav>Fixture navigation</nav>";
const CSS = "body { color: navy; }";

function themeFixture(t: TestContext, layout: typeof layouts[number]) {
  const root = mkdtempSync(path.join(tmpdir(), "theme-layout-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const themesRoot = path.join(root, "themes");
  const themeDir = path.join(themesRoot, "static", THEME_ID);
  const index = `${layout.pages}/index.html`;
  const hidden = `${layout.pages}/hidden.html`;
  const script = `${layout.scripts}/fixture.js`;
  const source = `<!doctype html><html><head><title>Layout fixture</title>
    <link rel="stylesheet" href="../${layout.css}" />
    <script src="../${script}"></script></head><body>
    <div data-embed-config='{"type":"partial","id":"nav"}'></div><h1>Fixture home</h1></body></html>`;
  const manifest = {
    id: THEME_ID, name: "Layout fixture", version: "1.0.0", tier: "static",
    ...(layout.version === 2
      ? { apiVersion: 2, description: "Layout compatibility fixture.", license: { spdx: "MIT" }, partials: { nav: { source: layout.nav } } }
      : { engine: 1, slots: { nav: { source: layout.nav } } }),
  };
  const files = {
    "theme.json": JSON.stringify(manifest), "tokens.json": "{}",
    [index]: source, [hidden]: "<main>Unpublished theme page</main>", [layout.nav]: NAV,
    [layout.css]: CSS, [script]: "globalThis.layoutFixture = true;",
  };
  for (const [relativePath, bytes] of Object.entries(files)) {
    const target = path.join(themeDir, relativePath);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  }
  return { outputDir: path.join(root, "export"), themeDir, themesRoot, source, index, hidden, script, files };
}

async function assertExplore({ t, deps, fixture }: {
  t: TestContext; deps: ReturnType<typeof createRouteDeps>; fixture: ReturnType<typeof themeFixture>;
}) {
  const { baseUrl, cookie } = await bootAuthenticated(createApp(deps), t);
  const base = `${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/themes/${THEME_ID}`;
  const detail = await fetch(base, { headers: { cookie } });
  assert.equal(detail.status, 200);
  const { files } = await detail.json() as { files: Array<{ path: string; group: string; readable: boolean }> };
  const index = files.find(({ path }) => path === fixture.index);
  assert.equal(index?.group, "page");
  assert.equal(index?.readable, true);

  const source = await fetch(`${base}/file?path=${encodeURIComponent(fixture.index)}`, { headers: { cookie } });
  assert.equal(source.status, 200);
  const { content } = await source.json() as { content: string };
  assert.equal(content, fixture.source);
}

for (const layout of layouts) {
  test(`static layout v${layout.version} works across source, rendering, export and portability`, async (t) => {
    const fixture = themeFixture(t, layout);
    assert.deepEqual(listThemeFiles(fixture), Object.keys(fixture.files).sort(), "Explore lists the actual package tree");
    assert.equal(readThemeFile({ ...fixture, relativePath: fixture.index }), fixture.source);
    const validation = validateThemePackage({ themeDir: fixture.themeDir, id: THEME_ID, profile: "author" });
    assert.equal(validation.schemaVersion, layout.version);
    assert.deepEqual(validation.errors, []);

    const theme = loadTheme({ themeDir: fixture.themeDir, id: THEME_ID, source: "site" });
    assert.equal(theme.status, "valid", JSON.stringify(theme.errors));
    assert.ok(renderStaticPage({ theme, pageId: "index" })?.includes(NAV), "live render resolves the authored partial");

    const deps = createRouteDeps();
    await deps.siteTitleReady;
    // The seeded Home page takes precedence over the theme's index until it is unpublished.
    const seededHome = await deps.postRepo.findBySlug({ workspaceId: deps.workspaceId, slug: "/" });
    assert.ok(seededHome, "The layout fixture has a seeded homepage");
    await deps.postRepo.save({ ...seededHome, status: "draft" });
    deps.themes = [theme];
    deps.themesDir = fixture.themesRoot;
    const presentation = await deps.presentationRepo.findByWorkspaceId({ workspaceId: deps.workspaceId });
    assert.ok(presentation, "The layout fixture has presentation settings");
    await deps.presentationRepo.save({ ...presentation, activeThemeId: THEME_ID });
    await assertExplore({ t, deps, fixture });
    const report = await exportSite({ routeDeps: deps, outputDir: fixture.outputDir, includeThemePreviews: false });
    const home = report.routes.succeeded.find((route) => route.path === "/");
    assert.ok(home, JSON.stringify(report.routes.failed));
    assert.match(readFileSync(path.join(fixture.outputDir, home.outputFile), "utf8"), /Fixture home/);
    assert.ok(report.unreferencedThemeFiles.includes(fixture.hidden), "The export reports the unreferenced theme asset");
    for (const used of [fixture.index, layout.css, fixture.script]) {
      assert.ok(!report.unreferencedThemeFiles.includes(used), `${used} is used by the exported home`);
    }
    const stylesheet = report.assets.succeeded.find((asset) => asset.url.endsWith(`/${layout.css}`));
    assert.ok(stylesheet, JSON.stringify(report.assets.failed));
    assert.equal(readFileSync(path.join(fixture.outputDir, stylesheet.outputFile), "utf8"), CSS);

    const generated = generateStaticPortabilityIndex({ themeDir: fixture.themeDir, id: THEME_ID });
    assert.equal(generated.status, "written");
    const portable = readFileSync(generated.path, "utf8");
    assert.ok(portable.includes(NAV), "The portable page contains the authored navigation");
    assert.ok(portable.includes(`href="${layout.css}"`), "The portable page references the layout stylesheet");
    assert.ok(portable.includes(`src="${fixture.script}"`), "The portable page references the authored script");
  });
}
