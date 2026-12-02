import "../../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import express from "express";

import Database from "better-sqlite3";
import { getEffective, resolveDefinitionRaw, type SettingRevisionRecord } from "@jini-ai/core/settings";

import { copyRowsIntoOlderSchema, migrateToBeforeSiteTitleMarker } from "#src/platform/db/__tests__/helpers/pre-site-title-marker-db";
import { contentKernel } from "#src/platform/db/content-kernel";
import { seedContentStore } from "#src/platform/db/prepare-content-store";
import { hydrateContentDbFromSeed } from "#src/platform/db/sqlite/hydrate-content-db-from-seed";
import { closeSiteDirBoot } from "#src/platform/site-dir/boot-site-dir";
import { bootSiteDir, initSite } from "#src/server/runtime/composition/site-dir";
import { duplicateSite } from "#src/platform/site-dir/duplicate-site";
import { removeFrozenPackageTree } from "#src/features/agent-plugins/lifecycle";
import { createNodeAtomicFilesystem, writeJsonFileAtomic } from "@jini-ai/platform/fs";
import { readTemplate } from "#src/platform/site-dir/read-template";
import { resolveSiteDatabasePaths } from "#src/platform/site-dir/site-databases";
import { type SiteTitlePreservationStorePort, SqlSiteTitlePreservationStore } from "@jini-ai/cms/settings/site/site-title-preservation";
import { resolveSiteTitleForRender } from "#src/server/inbound/public-http/routes/site/pages/render-context/site-title";
import { createCommerceSiteTestApp as createApp } from "../commerce-site-app.js";
import type { CommerceSiteTestDeps } from "../commerce-site-app.js";
import { createSiteRouteDeps, createSiteRouteDepsForWorkspace } from "#src/server/runtime/composition/deps";
import { builtInThemesDir } from "#src/server/runtime/composition/site-paths";
import type { RouteDeps } from "#src/server/routes/types";
import { bootAuthenticated, startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { dispatchHttpRequest } from "#src/server/__tests__/helpers/in-process-http";
import { seedSite } from "../../../../../../../../../../development/scripts/seed-site.mjs";

/**
 * @file SPEC-050 v0.2.0, Wiring Order Step 2, end to end: a real site directory, a real SQLite
 * database, the real SQLite composition root composed the way `tovu serve <dir>` composes it, and
 * every assertion over HTTP. Covers T-W1 (AC-10), T-W3 (AC-12), T-W4 (AC-13), AC-06, AC-07 and AC-08.
 * SPEC-050 v0.3.0 adds the database-copy paths over the same fixtures: `duplicateSite` (AC-20, AC-21),
 * and a `seed-site.mjs` seed hydrated into a fresh deploy (AC-23, AC-24).
 *
 * Both fixtures carry the config name "My Site". A pre-existing site that loses its pin therefore
 * flips to a visible, different title instead of passing by coincidence.
 */

// Same saturated-machine guard as `site-title.integration.test.ts`.
process.env.TOVU_THEME_RENDER_TIMEOUT_MS ??= "60000";

const LEGACY_TITLE = "Tovu Demo Site";
const SITE_NAME = "My Site";
const SYSTEM_PRINCIPAL_ID = "system-settings-migration";

interface BootedSite {
  deps: CommerceSiteTestDeps;
  baseUrl: string;
  cookie: string;
}

const siteClosers = new WeakMap<TestContext, Array<() => Promise<void>>>();

function tempSiteDir(t: TestContext): string {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "site-title-preservation-"));
  const closes = siteClosers.get(t) ?? [];
  siteClosers.set(t, closes);
  t.after(async () => {
    // Close every boot (including duplicates/restarts) before removing the shared fixture tree.
    try { await Promise.all(closes.splice(0).map((close) => close())); }
    finally { await removeFrozenPackageTree({ root: parent }); }
  });
  return path.join(parent, "site");
}

/** A site created with `tovu init --name "My Site"` after this feature shipped (REQ-05). */
/** Where `tovu serve` opens this site's content.db: `data.nosync/` for a site made since 1cffdf3cf.
 *  A second copy at the folder root would make boot refuse the site as ambiguous. */
function siteContentDbPath(dir: string): string {
  return resolveSiteDatabasePaths({ dir }).contentDbPath;
}

async function createNewSite(t: TestContext): Promise<string> {
  const dir = tempSiteDir(t);
  await initSite({ dir, name: SITE_NAME });
  return dir;
}

/**
 * The same site directory, but holding the database every site had before this feature: migrated to
 * just before the marker migration, then seeded, with a matching `.site-meta.json` stamp. Its first
 * boot runs the marker migration against an existing workspace row, as tovu-com's will.
 */
async function createPreExistingSite(t: TestContext): Promise<string> {
  const dir = await createNewSite(t);
  // Sites created before 2026-10-08 were seeded with every stock theme; a new one gets only
  // tovu-starter, so put back the theme this pre-existing site renders on.
  fs.cpSync(path.join(builtInThemesDir(), "static", "tovu-theme"), path.join(dir, "themes", "static", "tovu-theme"), { recursive: true });
  const dbPath = siteContentDbPath(dir);
  for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(`${dbPath}${suffix}`, { force: true });

  const { seed: starterSeed } = readTemplate({ templateId: "starter" }, { withSampleContent: true });
  // Every pre-existing site was seeded on Tovu Theme (new sites start on Tovu Starter since
  // 2026-09-27, which has no `/pricing` page — the S2 surface below).
  const seed = { ...starterSeed, presentation: { ...starterSeed.presentation, activeThemeId: "tovu-theme" } };
  // The seed goes in through today's schema, restricted to the columns the pre-feature schema has.
  const lastPreFeatureMigration = await migrateToBeforeSiteTitleMarker(dbPath, (db) =>
    copyRowsIntoOlderSchema({
      target: db,
      tables: ["workspaces", "posts", "presentation_settings"],
      populate: (current) => seedContentStore({ kernel: contentKernel({ store: current }), ...seed }),
    })
  );

  const metaPath = path.join(dir, ".site-meta.json");
  const meta = JSON.parse(fs.readFileSync(metaPath, "utf8")) as Record<string, unknown>;
  fs.writeFileSync(
    metaPath,
    JSON.stringify({ ...meta, schemaVersion: lastPreFeatureMigration.idx, schemaTag: lastPreFeatureMigration.tag })
  );
  return dir;
}

/** Every boot-readiness promise `cli/commands/serve.ts` awaits before it spawns the agent daemon. */
async function drainBootReadiness(deps: RouteDeps): Promise<void> {
  await Promise.all([
    deps.identityReady,
    deps.settingsReady,
    deps.seoReady,
    deps.commentsReady,
    deps.commentsSettingsReady,
    deps.executionSettingsReady,
    deps.settingsUiTabsReady,
    deps.analyticsSettingsReady,
    deps.siteTitleReady,
  ]).catch(() => undefined);
}

/**
 * `/pricing` ships unpublished; flip it on in memory only, as `site-title.integration.test.ts` does.
 * Only a pre-existing site holds `tovu-theme`; a new site has tovu-starter alone, which has no `/pricing`.
 */
function publishPricingPage(deps: RouteDeps): void {
  const basic = deps.themes.find((theme) => theme.manifest.id === "tovu-theme");
  if (!basic) return;
  basic.manifest.publishedPages = [...(basic.manifest.publishedPages ?? []), "pricing"];
}

/**
 * Boots `dir` with the same `bootSiteDir` + `createSiteRouteDeps` overrides `tovu serve <dir>`
 * passes. `beforeBootChain` patches the preservation store's class before composition: since
 * 9b20083b6 `createSiteRouteDeps` awaits the vault normalization after its chained boot registrations
 * start, so the pin can already have read the store by the time it returns. Restored after the test.
 */
async function bootSiteDeps(t: TestContext, dir: string, beforeBootChain?: (store: SiteTitlePreservationStorePort) => void): Promise<CommerceSiteTestDeps> {
  if (beforeBootChain) {
    const store = SqlSiteTitlePreservationStore.prototype;
    const { listPendingWorkspaceIds, isPending } = store;
    t.after(() => {
      store.listPendingWorkspaceIds = listPendingWorkspaceIds;
      store.isPending = isPending;
    });
    beforeBootChain(store);
  }
  const boot = await bootSiteDir({ dir });
  let composed: { close(): Promise<void> } | undefined;
  siteClosers.get(t)!.push(() => closeSiteDirBoot(boot, { composed }));
  const deps = await createSiteRouteDeps({}, { dbPath: siteContentDbPath(dir), overrides: {
    db: boot.db,
    workspaceId: boot.workspaceId,
    onStoreOpened: ({ store }, _optional = {}) => { composed = store; },
    uploadsDir: path.join(dir, "uploads"),
    themesDir: path.join(dir, "themes"),
    siteBinding: { dir, name: path.basename(dir), dirOverridden: true, switcherCompatible: false },
  } });
  publishPricingPage(deps);
  return deps;
}

/** Adds the authenticated listening transport for the other site-title journeys. */
async function bootSite(t: TestContext, dir: string, beforeBootChain?: (store: SiteTitlePreservationStorePort) => void): Promise<BootedSite> {
  const deps = await bootSiteDeps(t, dir, beforeBootChain);
  const { baseUrl, cookie } = await bootAuthenticated(createApp(deps), t);
  return { deps, baseUrl, cookie };
}

function realTitles(html: string): string[] {
  const withoutComments = html.replace(/<!--[\s\S]*?-->/g, "");
  return [...withoutComments.matchAll(/<title>([\s\S]*?)<\/title>/g)].map((match) => match[1] ?? "");
}

function assertSingleTitle(html: string, expected: string, surface: string): void {
  assert.deepEqual(realTitles(html), [expected], `${surface}: expected exactly one <title>${expected}</title>`);
}

/**
 * A surface that did not render at all — deliberately NOT an `assert.AssertionError`.
 *
 * AC-13 below proves the AC-10 check FAILS once preservation is disabled, and it does that with
 * `assert.rejects(assertSiteTitleSurfaces(...), <predicate>)`. `getHtml`'s status check used to be
 * an `assert.equal`, so "the site 500s on `/` and `/pricing`" produced exactly the same
 * `AssertionError` that "the title flipped to the display name" does — and a green AC-13 therefore
 * tolerated a completely broken site, which is strictly worse than having no AC-13 at all. Giving
 * "the route did not render" its own type separates the two outcomes structurally, for every
 * `getHtml` caller in this file rather than only for the one `assert.rejects`.
 */
class RouteDidNotRenderError extends Error {
  constructor(pathname: string, status: number, bodyPreview: string) {
    super(`GET ${pathname} must render, got ${status}: ${bodyPreview}`);
    this.name = "RouteDidNotRenderError";
  }
}

async function getHtml(baseUrl: string, pathname: string): Promise<string> {
  const res = await fetch(`${baseUrl}${pathname}`);
  const html = await res.text();
  if (res.status !== 200) throw new RouteDidNotRenderError(pathname, res.status, html.slice(0, 500));
  return html;
}

test("title-preservation oracle rejects an HTTP failure even when its body has the expected title", async (t) => {
  const app = express();
  app.get("/rendered", (_req, res) => res.status(200).send("<title>Tovu Demo Site</title>"));
  app.get("/unavailable", (_req, res) => res.status(503).send("<title>Tovu Demo Site</title>"));
  const baseUrl = await startTestServer(app, t);

  assertSingleTitle(await getHtml(baseUrl, "/rendered"), LEGACY_TITLE, "positive control");
  await assert.rejects(getHtml(baseUrl, "/unavailable"), (error: unknown) => {
    assert.ok(error instanceof RouteDidNotRenderError);
    assert.equal(error.name, "RouteDidNotRenderError");
    assert.equal(error.message, "GET /unavailable must render, got 503: <title>Tovu Demo Site</title>");
    assert.equal(error instanceof assert.AssertionError, false);
    return true;
  });
});

/** S1 needs a home with no published Page claiming `/`; the starter seed ships one ("Home"). */
async function unpublishHomePage(deps: RouteDeps): Promise<void> {
  const page = await deps.postRepo.findBySlug({ workspaceId: deps.workspaceId, slug: "/" });
  assert.ok(page, "expected the seeded Page claiming '/'");
  await deps.postRepo.save({ ...page, status: "draft" });
}

/** AC-01/AC-02: S1, S2, S3 and the header and footer chrome. Call after {@link unpublishHomePage}. */
async function assertSiteTitleSurfaces(site: BootedSite, expected: string): Promise<void> {
  assertSingleTitle(await getHtml(site.baseUrl, "/"), expected, "S1 GET / (no Page claims /)");
  assertSingleTitle(await getHtml(site.baseUrl, "/pricing"), expected, "S2 GET /pricing");
  const products = await getHtml(site.baseUrl, "/products");
  assertSingleTitle(products, expected, "S3 GET /products");
  assert.ok(products.includes(`<a class="wordmark" href="/">${expected}</a>`), `B: header wordmark ${expected}`);
  assert.ok(products.includes(`<span>${expected} — powered by Tovu</span>`), `B: footer ${expected}`);
}

async function systemPinRevisions(deps: RouteDeps): Promise<SettingRevisionRecord[]> {
  const definition = await resolveDefinitionRaw(
    { repo: deps.settingsRepo },
    { namespace: "core.site", key: "title", workspaceId: null }
  );
  assert.ok(definition, "core.site/title must be registered at boot");
  const revisions = await deps.settingsRepo.listRevisions({ settingId: definition.settingId });
  return revisions.filter((rev) => rev.op === "set" && rev.actor === SYSTEM_PRINCIPAL_ID && rev.workspaceId === deps.workspaceId);
}

test("AC-10, AC-01, AC-02, AC-07 (T-W1): a database seeded before this feature boots through the real SQLite root pinned to Tovu Demo Site on every surface", async (t) => {
  const site = await bootSite(t, await createPreExistingSite(t));
  await site.deps.siteTitleReady;

  // INV-06: entry routes keep the entry's own title on a pre-existing site too.
  assertSingleTitle(await getHtml(site.baseUrl, "/welcome"), "Welcome to Tovu", "S5 GET /welcome");
  // Owner decision 2026-10-03 (e47adfe0b): the home Page's <title> is its explicit SEO title, else
  // the workspace core.site.title, else its own title. The pin IS this site's workspace title, so
  // a pinned pre-existing site's home renders the legacy title like every other site surface.
  assertSingleTitle(await getHtml(site.baseUrl, "/"), LEGACY_TITLE, "S5 GET / with the seeded Page");

  await unpublishHomePage(site.deps);
  await assertSiteTitleSurfaces(site, LEGACY_TITLE);

  const effective = await getEffective(
    { deps: { repo: site.deps.settingsRepo }, namespace: "core.site", key: "title", scopeContext: { workspaceId: site.deps.workspaceId } },
  );
  assert.deepEqual({ value: effective?.value, sourceLayer: effective?.sourceLayer }, { value: LEGACY_TITLE, sourceLayer: "workspace" });
  assert.equal((await systemPinRevisions(site.deps)).length, 1, "exactly one op='set' revision by system-settings-migration");
});

test("AC-06 (REQ-05): a site created with tovu init --name \"My Site\" renders its display name and is never pinned", async (t) => {
  const site = await bootSite(t, await createNewSite(t));
  await site.deps.siteTitleReady;

  const products = await getHtml(site.baseUrl, "/products");
  assertSingleTitle(products, "My Site", "S3 GET /products");
  assert.ok(products.includes(`<a class="wordmark" href="/">My Site</a>`), "B: header wordmark");
  assert.equal((await systemPinRevisions(site.deps)).length, 0);
});

test("AC-12 (REQ-07, T-W3): with the definition registered and the pin held open, a pre-existing site renders Tovu Demo Site, never its display name", async (t) => {
  let releasePin: () => void = () => undefined;
  const pinGate = new Promise<void>((resolve) => {
    releasePin = resolve;
  });
  let signalPinReached: () => void = () => undefined;
  const pinReached = new Promise<void>((resolve) => {
    signalPinReached = resolve;
  });
  let deadline: ReturnType<typeof setTimeout> | undefined;

  try {
    const deps = await bootSiteDeps(t, await createPreExistingSite(t), (store) => {
      const listPendingWorkspaceIds = store.listPendingWorkspaceIds;
      store.listPendingWorkspaceIds = async function (this: SiteTitlePreservationStorePort) {
        signalPinReached();
        await pinGate;
        return listPendingWorkspaceIds.call(this);
      };
    });
    await pinReached;

    const definition = await resolveDefinitionRaw(
      { repo: deps.settingsRepo },
      { namespace: "core.site", key: "title", workspaceId: null }
    );
    assert.ok(definition, "the window under test: the definition is registered and the pin is not written");
    assert.equal((await systemPinRevisions(deps)).length, 0, "the pin must still be pending here");
    // Class guard: unrelated boot work cannot gate consent or public HTML. Keep the pin held
    // throughout both checks, and bound readiness separately from the HTTP transport's deadline.
    await Promise.race([
      deps.siteConsentReady,
      new Promise<never>((_resolve, reject) => {
        deadline = setTimeout(() => reject(new Error("Consent readiness waited on the held title pin")), 5000);
      }),
    ]);
    const app = createApp(deps);
    // The pending pin must supply the same site identity for every public page kind.
    // A post retains its entry title (INV-06); RSS discovery still names the legacy site.
    // `/products` is the retained, production-unwired theme adapter (`commerce-site-app.ts`): it
    // renders through `renderSite` with no SEO head fold, so its identity is the theme wordmark.
    const RSS_IDENTITY = /<link\b[^>]*type="application\/rss\+xml"[^>]*title="Tovu Demo Site"[^>]*>/;
    const WORDMARK_IDENTITY = /<a class="wordmark" href="\/">Tovu Demo Site<\/a>/;
    const surfaces = [
      { kind: "home seeded", url: "/", title: LEGACY_TITLE, identity: RSS_IDENTITY },
      { kind: "page", url: "/pricing", title: LEGACY_TITLE, identity: RSS_IDENTITY },
      { kind: "post", url: "/welcome", title: "Welcome to Tovu", identity: RSS_IDENTITY },
      { kind: "products", url: "/products", title: LEGACY_TITLE, identity: WORDMARK_IDENTITY },
      { kind: "home static index", url: "/", title: LEGACY_TITLE, identity: RSS_IDENTITY, unpublishHome: true },
    ];
    const renderedTitles = [];
    for (const surface of surfaces) {
      if (surface.unpublishHome) await unpublishHomePage(deps);
      const page = await dispatchHttpRequest({ app, method: "GET", url: surface.url });
      assert.equal(page.status, 200, page.body);
      assert.match(page.body, surface.identity, `${surface.kind}: legacy site identity`);
      renderedTitles.push({ kind: surface.kind, titles: realTitles(page.body) });
      assert.equal((await systemPinRevisions(deps)).length, 0, `${surface.kind}: the pin must remain pending`);
    }
    assert.deepEqual(renderedTitles, surfaces.map(({ kind, title }) => ({ kind, titles: [title] })), "pending titles across every public page kind");
    assert.equal((await systemPinRevisions(deps)).length, 0, "consent and public rendering must finish before the pin");

    // Preservation supplies only the home fallback; explicit per-entry SEO must still win.
    const home = await deps.postRepo.findBySlug({ workspaceId: deps.workspaceId, slug: "/" });
    assert.ok(home);
    await deps.postRepo.save({ ...home, status: "published", seoExtJson: JSON.stringify({ title: "Home SEO override" }) });
    const seoHome = await dispatchHttpRequest({ app, method: "GET", url: "/" });
    assert.equal(seoHome.status, 200, seoHome.body);
    assertSingleTitle(seoHome.body, "Home SEO override", "seeded home with explicit SEO while pending");
    assert.equal((await systemPinRevisions(deps)).length, 0, "explicit SEO rendering must finish before the pin");

    releasePin();
    await deps.siteTitleReady;
    const pinnedPage = await dispatchHttpRequest({ app, method: "GET", url: "/products" });
    assert.equal(pinnedPage.status, 200, pinnedPage.body);
    assertSingleTitle(pinnedPage.body, LEGACY_TITLE, "S3 GET /products after the pin");
  } finally {
    clearTimeout(deadline);
    releasePin();
  }
});

test("AC-12 compatibility: without a pending pin or workspace title, home and marketing pages retain authored titles", async (t) => {
  const deps = await bootSiteDeps(t, await createPreExistingSite(t), (store) => {
    store.listPendingWorkspaceIds = async () => [];
    store.isPending = async () => false;
  });
  await deps.siteTitleReady;
  const app = createApp(deps);
  const surfaces = [
    { url: "/", title: "Home" },
    { url: "/pricing", title: "Pricing — Tovu" },
    { url: "/", title: "Tovu", unpublishHome: true },
  ];
  for (const surface of surfaces) {
    if (surface.unpublishHome) await unpublishHomePage(deps);
    const page = await dispatchHttpRequest({ app, method: "GET", url: surface.url });
    assert.equal(page.status, 200, page.body);
    assertSingleTitle(page.body, surface.title, `unconfigured GET ${surface.url}`);
  }
  assert.equal((await systemPinRevisions(deps)).length, 0);
});

test("AC-13 (T-W4): with preservation disabled in the harness, the AC-10 check fails, so AC-10 does not pass by coincidence", async (t) => {
  const site = await bootSite(t, await createPreExistingSite(t), (store) => {
    store.listPendingWorkspaceIds = async () => [];
    store.isPending = async () => false;
  });
  await site.deps.siteTitleReady;
  await unpublishHomePage(site.deps);

  // 2d878729e keeps a static page's authored title when preservation supplies no explicit one.
  const theme = site.deps.themes.find(theme => theme.manifest.id === "tovu-theme");
  assert.ok(theme);
  const authoredHomeTitles = realTitles(fs.readFileSync(path.join(theme.dir, "render/pages/index.html"), "utf8"));
  assert.equal(authoredHomeTitles.length, 1, "the negative control needs an authored home title");
  assert.notDeepEqual(authoredHomeTitles, [LEGACY_TITLE], "the authored title must expose a missing legacy pin");

  // Pinned to the EXACT assertion expected to fail, not merely to "something threw an
  // AssertionError": the point of T-W4 is that AC-10 passes for the right reason, and a predicate
  // that accepts any assertion failure cannot tell "the title flipped" from "S1 asserted on a
  // different surface" — nor, before `RouteDidNotRenderError` above, from "the site 500ed".
  await assert.rejects(assertSiteTitleSurfaces(site, LEGACY_TITLE), (err: unknown) => {
    if (!(err instanceof assert.AssertionError)) {
      assert.fail(
        `AC-10 must fail because the title flipped, not because a surface stopped rendering: ${err instanceof Error ? `${err.name}: ${err.message}` : String(err)}`
      );
    }
    // `startsWith`, not `equal`: `assertSingleTitle` uses `assert.deepEqual`, which appends its own
    // value diff to a caller-supplied message. Check the structured values independently below.
    assert.ok(
      err.message.startsWith(`S1 GET / (no Page claims /): expected exactly one <title>${LEGACY_TITLE}</title>`),
      `AC-10 must fail on its FIRST surface, checking the site title: ${err.message}`
    );
    assert.deepEqual(err.actual, authoredHomeTitles, "the title must flip to the unpreserved authored theme title");
    assert.deepEqual(err.expected, [LEGACY_TITLE], "the negative control must still assert legacy preservation");
    return true;
  });
  assertSingleTitle(await getHtml(site.baseUrl, "/products"), SITE_NAME, "the unpreserved pre-existing site flips to its display name");
});

test("AC-08 (REQ-06): after the owner resets the pinned title, two restarts append no system pin and the site renders its display name", async (t) => {
  const dir = await createPreExistingSite(t);
  const first = await bootSite(t, dir);
  await first.deps.siteTitleReady;
  assert.equal((await systemPinRevisions(first.deps)).length, 1);

  const reset = await fetch(`${first.baseUrl}/api/admin/v1/workspaces/${first.deps.workspaceId}/settings/value`, {
    method: "DELETE",
    headers: { "content-type": "application/json", cookie: first.cookie },
    body: JSON.stringify({ namespace: "core.site", key: "title", scope: "workspace" }),
  });
  assert.equal(reset.status, 200, "the owner reset must be accepted");
  await drainBootReadiness(first.deps);

  let latest = first;
  for (const restart of [1, 2]) {
    latest = await bootSite(t, dir);
    await latest.deps.siteTitleReady;
    assert.equal((await systemPinRevisions(latest.deps)).length, 1, `restart ${restart} must not re-pin`);
  }
  assertSingleTitle(await getHtml(latest.baseUrl, "/products"), SITE_NAME, "S3 GET /products after the reset and two restarts");
});

const DUPLICATE_NAME = "Client B";
const OWNER_TITLE = "Acme Field Notes";

interface SiteTitleCopyState {
  /** Every `core.site/title` workspace-layer row for the workspace: who wrote it, and the stored JSON. */
  titleRows: Array<{ updatedBy: string; valueJson: string | null }>;
  /** That workspace's `site_title_preexisting_workspaces` rows, pending or resolved. */
  markerRows: number;
}

/** The two tables a database copy must reset (REQ-12, REQ-14), read straight from the file. */
function readSiteTitleCopyState(dbPath: string, workspaceId: string): SiteTitleCopyState {
  const db = new Database(dbPath, { readonly: true });
  try {
    const titleRows = db
      .prepare(
        `SELECT updated_by AS updatedBy, value_json AS valueJson FROM setting_values_workspace
         WHERE workspace_id = ? AND setting_id IN (SELECT setting_id FROM setting_definitions WHERE namespace = 'core.site' AND key = 'title')`
      )
      .all(workspaceId) as SiteTitleCopyState["titleRows"];
    const { count } = db
      .prepare("SELECT COUNT(*) AS count FROM site_title_preexisting_workspaces WHERE workspace_id = ?")
      .get(workspaceId) as { count: number };
    return { titleRows, markerRows: count };
  } finally {
    db.close();
  }
}

/** A pre-existing site, booted until its pin has landed and every boot write has settled. */
async function bootPinnedPreExistingSite(t: TestContext): Promise<{ dir: string; site: BootedSite }> {
  const dir = await createPreExistingSite(t);
  const site = await bootSite(t, dir);
  await site.deps.siteTitleReady;
  await drainBootReadiness(site.deps);
  return { dir, site };
}

/** A booted pre-existing site's own database: the system pin and a resolved marker. */
const PINNED_COPY_STATE: SiteTitleCopyState = {
  titleRows: [{ updatedBy: SYSTEM_PRINCIPAL_ID, valueJson: JSON.stringify(LEGACY_TITLE) }],
  markerRows: 1,
};

test("AC-20 (REQ-12, INV-07): a duplicate of a pinned pre-existing site carries neither the pin nor its marker, and renders its own name", async (t) => {
  const { dir: sourceDir, site: source } = await bootPinnedPreExistingSite(t);
  const workspaceId = source.deps.workspaceId;
  const sourceDbPath = siteContentDbPath(sourceDir);
  assert.deepEqual(readSiteTitleCopyState(sourceDbPath, workspaceId), PINNED_COPY_STATE, "precondition: the source is pinned and marked");

  const targetDir = path.join(path.dirname(sourceDir), "client-b");
  await duplicateSite({ sourceDir, targetDir, name: DUPLICATE_NAME });

  assert.deepEqual(readSiteTitleCopyState(siteContentDbPath(targetDir), workspaceId), { titleRows: [], markerRows: 0 });
  assert.deepEqual(readSiteTitleCopyState(sourceDbPath, workspaceId), PINNED_COPY_STATE, "duplicating must not reset the source itself");

  const duplicate = await bootSite(t, targetDir);
  await duplicate.deps.siteTitleReady;
  const products = await getHtml(duplicate.baseUrl, "/products");
  assertSingleTitle(products, DUPLICATE_NAME, "S3 GET /products on the duplicate");
  assert.ok(products.includes(`<a class="wordmark" href="/">${DUPLICATE_NAME}</a>`), "B: header wordmark on the duplicate");
});

test("AC-21 (REQ-12, INV-07, EC-09): an owner's own title travels into a duplicate; only the marker is reset", async (t) => {
  const { dir: sourceDir, site: source } = await bootPinnedPreExistingSite(t);
  const workspaceId = source.deps.workspaceId;
  const write = await fetch(`${source.baseUrl}/api/admin/v1/workspaces/${workspaceId}/settings/value`, {
    method: "PUT",
    headers: { "content-type": "application/json", cookie: source.cookie },
    body: JSON.stringify({ namespace: "core.site", key: "title", scope: "workspace", valueJson: OWNER_TITLE }),
  });
  assert.equal(write.status, 200, "the owner write must be accepted");
  await drainBootReadiness(source.deps);

  const sourceState = readSiteTitleCopyState(siteContentDbPath(sourceDir), workspaceId);
  assert.equal(sourceState.titleRows.length, 1, "precondition: one core.site/title row");
  assert.equal(sourceState.titleRows[0]?.valueJson, JSON.stringify(OWNER_TITLE), "precondition: the owner's title replaced the pin");
  assert.notEqual(sourceState.titleRows[0]?.updatedBy, SYSTEM_PRINCIPAL_ID, "precondition: attributed to the owner, not the system");
  assert.equal(sourceState.markerRows, 1, "precondition: the source is still marked");

  const targetDir = path.join(path.dirname(sourceDir), "client-b");
  await duplicateSite({ sourceDir, targetDir, name: DUPLICATE_NAME });

  assert.deepEqual(readSiteTitleCopyState(siteContentDbPath(targetDir), workspaceId), {
    titleRows: sourceState.titleRows,
    markerRows: 0,
  });

  const duplicate = await bootSite(t, targetDir);
  await duplicate.deps.siteTitleReady;
  assertSingleTitle(await getHtml(duplicate.baseUrl, "/products"), OWNER_TITLE, "S3 GET /products on the duplicate");
});

const DEPLOY_NAME = "Fresh Deploy";

test("AC-23, AC-24 (REQ-14, INV-07): a seed published from a pinned site ships neither the pin nor its marker, and a deploy hydrated from it renders its own name", async (t) => {
  const { dir: liveDir, site: live } = await bootPinnedPreExistingSite(t);
  const liveDbPath = siteContentDbPath(liveDir);
  assert.deepEqual(readSiteTitleCopyState(liveDbPath, live.deps.workspaceId), PINNED_COPY_STATE, "precondition: the live site is pinned and marked");

  const seedDbPath = path.join(path.dirname(liveDir), "content.seed.db");
  await seedSite({ siteName: "site-title-seed", liveDir, liveDbPath, seedDbPath });

  // AC-23 is about whole tables, not one workspace: a shipped seed carries no marker and no system pin.
  const seed = new Database(seedDbPath, { readonly: true });
  try {
    const { markers } = seed.prepare("SELECT COUNT(*) AS markers FROM site_title_preexisting_workspaces").get() as { markers: number };
    const { pins } = seed
      .prepare(
        `SELECT COUNT(*) AS pins FROM setting_values_workspace
         WHERE updated_by = ? AND setting_id IN (SELECT setting_id FROM setting_definitions WHERE namespace = 'core.site' AND key = 'title')`
      )
      .get(SYSTEM_PRINCIPAL_ID) as { pins: number };
    assert.deepEqual({ markers, pins }, { markers: 0, pins: 0 }, "AC-23: the published seed");
  } finally {
    seed.close();
  }

  // AC-24: a clean container deploy hydrates its content.db from that seed and boots under its own name.
  const deployDir = path.join(path.dirname(liveDir), "deploy");
  await initSite({ dir: deployDir, name: DEPLOY_NAME });
  const deployDbPath = siteContentDbPath(deployDir);
  for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(`${deployDbPath}${suffix}`, { force: true });
  assert.equal(hydrateContentDbFromSeed({ seedDbPath, dbPath: deployDbPath }).status, "seeded");

  const deploy = await bootSite(t, deployDir);
  await deploy.deps.siteTitleReady;
  const products = await getHtml(deploy.baseUrl, "/products");
  assertSingleTitle(products, DEPLOY_NAME, "S3 GET /products on the hydrated deploy");
  assert.ok(products.includes(`<a class="wordmark" href="/">${DEPLOY_NAME}</a>`), "B: header wordmark on the hydrated deploy");
});

const RENAMED_SITE_NAME = "Renamed Site";

/** Renames a running site the way the desktop rename does: `config.json` rewritten with temp file + rename. */
function renameSiteConfig(dir: string, name: string): void {
  const configPath = path.join(dir, "config.json");
  const config = JSON.parse(fs.readFileSync(configPath, "utf8")) as Record<string, unknown>;
  writeJsonFileAtomic({ filePath: configPath, data: { ...config, name }, fs: createNodeAtomicFilesystem({}, {}) }, {});
}

test("AC-22 (REQ-13, EC-01): a config.json rename on a running new site renders on the next request with no restart, and an owner title still wins over a later one", async (t) => {
  const dir = await createNewSite(t);
  const site = await bootSite(t, dir);
  await site.deps.siteTitleReady;
  assertSingleTitle(await getHtml(site.baseUrl, "/products"), SITE_NAME, "S3 GET /products before the rename");

  renameSiteConfig(dir, RENAMED_SITE_NAME);
  const products = await getHtml(site.baseUrl, "/products");
  assertSingleTitle(products, RENAMED_SITE_NAME, "S3 GET /products after the rename, same process, same deps");
  assert.ok(products.includes(`<a class="wordmark" href="/">${RENAMED_SITE_NAME}</a>`), "B: header wordmark after the rename");

  const write = await fetch(`${site.baseUrl}/api/admin/v1/workspaces/${site.deps.workspaceId}/settings/value`, {
    method: "PUT",
    headers: { "content-type": "application/json", cookie: site.cookie },
    body: JSON.stringify({ namespace: "core.site", key: "title", scope: "workspace", valueJson: OWNER_TITLE }),
  });
  assert.equal(write.status, 200, "the owner write must be accepted");
  renameSiteConfig(dir, "Renamed Again");
  assertSingleTitle(await getHtml(site.baseUrl, "/products"), OWNER_TITLE, "S3 GET /products: the owner title wins over a later rename");
});

test("AC-22 (REQ-13, INV-01): a config.json rename never moves a pinned pre-existing site off Tovu Demo Site", async (t) => {
  const { dir, site } = await bootPinnedPreExistingSite(t);
  renameSiteConfig(dir, RENAMED_SITE_NAME);

  // S3 and the chrome only, as AC-20/AC-21/AC-24 assert: in a test after this file's first, `GET /`
  // and `GET /pricing` answer `<h1>Site error</h1>` whether or not config.json was renamed (2026-09-14
  // diagnosis, cause not found), so neither can carry this assertion.
  const products = await getHtml(site.baseUrl, "/products");
  assertSingleTitle(products, LEGACY_TITLE, "S3 GET /products after the rename");
  assert.ok(products.includes(`<a class="wordmark" href="/">${LEGACY_TITLE}</a>`), "B: header wordmark after the rename");
});

test("AC-22 (REQ-13): the root the agent daemon builds (createSiteRouteDepsForWorkspace) resolves a config.json rename too", async (t) => {
  const dir = await createNewSite(t);
  // Every `siteDir()`-derived path (themes, uploads, the site binding) then points into the temp
  // site, as `tovu serve`'s `pinServedSiteDirIntoEnv` arranges for the real daemon.
  const previousSiteDir = process.env.TOVU_SITE_DIR;
  process.env.TOVU_SITE_DIR = dir;
  let deps: RouteDeps | undefined;
  let composed: { close(): Promise<void> } | undefined;
  try {
    deps = await createSiteRouteDepsForWorkspace({ workspaceIdOverride: undefined }, {
      dbPath: siteContentDbPath(dir), onStoreOpened: ({ store }, _optional = {}) => { composed = store; },
    });
    await deps.siteTitleReady;
    assert.equal(await resolveSiteTitleForRender(deps), SITE_NAME, "before the rename");

    renameSiteConfig(dir, RENAMED_SITE_NAME);
    assert.equal(await resolveSiteTitleForRender(deps), RENAMED_SITE_NAME, "after the rename, same deps");
  } finally {
    await composed?.close();
    if (previousSiteDir === undefined) delete process.env.TOVU_SITE_DIR;
    else process.env.TOVU_SITE_DIR = previousSiteDir;
  }
});
