import "../helpers/isolated-catalog-home.js";
import { resolveSiteDatabasePaths } from "../../site-databases.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { openContentDbReadOnly } from "../../../db/sqlite/content-db.js";
import { posts as postsTable } from "../../../db/schema.sqlite.js";
import { ValidationError } from "../../errors.js";
import { describeSiteBinding as describeSiteBindingReal, describeSiteBindingForDir, includeServingSite, listSites as listSitesReal, listSitesForBinding, SITE_BINDING_NOT_SWITCHABLE_ENV, SITE_NAME_PATTERN, switcherBaseForBinding } from "../../site-registry.js";
import { createSite as createSiteReal } from "#src/server/runtime/composition/site-dir";

/** Existing switcher characterizations deliberately configure their checkout fixture as home.
 * New shared-home tests separately cover the visible default and cross-app registry behavior. */
function isolatedOptions(optional: Parameters<typeof listSitesReal>[0] = {}) {
  const cwd = optional.cwd ?? "/repo";
  return { ...optional, cwd, homeDir: cwd, env: { TOVU_SITES_HOME: path.join(cwd, "sites"), TOVU_SITE: "tovu-dev", ...optional.env } };
}
const listSites = (optional: Parameters<typeof listSitesReal>[0] = {}) => listSitesReal(isolatedOptions(optional));
const describeSiteBinding = (optional: Parameters<typeof describeSiteBindingReal>[0] = {}) => describeSiteBindingReal(isolatedOptions(optional));
const createSite = (required: Parameters<typeof createSiteReal>[0], optional: Parameters<typeof createSiteReal>[1] = {}) => createSiteReal(required, isolatedOptions(optional));

/**
 * @file 2026-09-04 sites-switcher decision — TDD for `site-registry.ts`'s list/create half.
 *
 * `createSite` is a thin wrapper over `initSite` (already certified by
 * `init-site.integration.test.ts`), so these tests do not re-prove `initSite`'s own layout
 * contract — they prove the wrapper's OWN job: folder-name validation, `sitesRoot` derivation,
 * `listSites`'s directory scan/skip-invalid/`active`-flag behavior, and that creation starts blank.
 * `createSite` shares `readTemplate` with `tovu init`; the starter theme can render its own index
 * without a '/' page, so the former seeded-homepage requirement needs no placeholder row.
 */

function mkSitesRoot(): { cwd: string; sitesDir: string } {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tovu-site-registry-")));
  const sitesDir = path.join(cwd, "sites");
  fs.mkdirSync(sitesDir);
  return { cwd, sitesDir };
}

test("listSites: returns [] when sites/ does not exist at all (fresh checkout, before any tovu init)", async () => {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tovu-site-registry-nodir-")));
  try {
    assert.deepEqual(listSites({ cwd }), []);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("listSites: skips a non-directory entry and a directory missing .site-meta.json, without throwing", async () => {
  const { cwd, sitesDir } = mkSitesRoot();
  try {
    fs.writeFileSync(path.join(sitesDir, ".DS_Store"), "not a site");
    fs.mkdirSync(path.join(sitesDir, "half-written"));
    fs.writeFileSync(path.join(sitesDir, "half-written", "config.json"), JSON.stringify({ name: "x", domain: null, port: null }));
    // No `.site-meta.json` written — simulates an interrupted `initSite` that never reached its
    // commit marker (INV-02); `readSiteDir` must reject it, and `listSites` must skip it silently.

    assert.deepEqual(listSites({ cwd }), []);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("createSite: rejects an invalid folder name before writing anything to disk", async () => {
  const { cwd, sitesDir } = mkSitesRoot();
  try {
    await assert.rejects(() => createSite({ name: "Not Valid!" }, { cwd }), ValidationError);
    assert.deepEqual(fs.readdirSync(sitesDir), [], "nothing may be written for a rejected name");
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("SITE_NAME_PATTERN: accepts lowercase/digits/dashes only, rejecting anything that could escape sitesRoot", async () => {
  assert.equal(SITE_NAME_PATTERN.test("my-second-site"), true);
  assert.equal(SITE_NAME_PATTERN.test("Has-Upper"), false);
  assert.equal(SITE_NAME_PATTERN.test("has space"), false);
  assert.equal(SITE_NAME_PATTERN.test("../escape"), false);
  assert.equal(SITE_NAME_PATTERN.test("nested/path"), false);
  assert.equal(SITE_NAME_PATTERN.test(""), false);
});

test("createSite + listSites: a created site is listed with the right name/dir/displayName, and is NOT marked active under an unrelated cwd/env", async () => {
  const { cwd } = mkSitesRoot();
  try {
    const result = await createSite({ name: "my-second-site" }, { cwd });
    assert.equal(result.name, "my-second-site");
    assert.equal(result.dir, path.join(cwd, "sites", "my-second-site"));
    assert.match(result.siteId, /^[0-9a-f-]{36}$/i);

    const sites = listSites({ cwd, env: {} });
    assert.equal(sites.length, 1);
    assert.equal(sites[0]?.name, "my-second-site");
    assert.equal(sites[0]?.dir, result.dir);
    assert.equal(sites[0]?.displayName, "my-second-site", "createSite passes `name` through as initSite's display-name default");
    assert.match(sites[0]?.createdAt ?? "", /^\d{4}-\d{2}-\d{2}T/);
    // `resolveSiteRoot({cwd})` with no TOVU_SITE_DIR/TOVU_SITE override resolves to
    // `<cwd>/sites/tovu-dev` (`site-root.ts`'s own default), never this freshly created site.
    assert.equal(sites[0]?.active, false);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("listSites: marks the site matching TOVU_SITE as active, and every sibling as not", async () => {
  const { cwd } = mkSitesRoot();
  try {
    await createSite({ name: "site-a" }, { cwd });
    await createSite({ name: "site-b" }, { cwd });

    const sites = listSites({ cwd, env: { TOVU_SITE: "site-b" } });
    const byName = Object.fromEntries(sites.map((s) => [s.name, s.active]));
    assert.deepEqual(byName, { "site-a": false, "site-b": true });
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("createSite: the resulting content.db starts with only the Blog listing page", async () => {
  const { cwd } = mkSitesRoot();
  try {
    const result = await createSite({ name: "root-page-check" }, { cwd });
    const db = openContentDbReadOnly({ filePath: resolveSiteDatabasePaths({ dir: result.dir }).contentDbPath });
    try {
      const rows = db.select().from(postsTable).all();
      assert.deepEqual(rows.map(({ id, kind, slug, templateChoice }) => ({ id, kind, slug, templateChoice })), [
        { id: "page-blog", kind: "page", slug: "blog", templateChoice: "listing-default.html" },
      ]);
    } finally {
      db.$client.close();
    }
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("describeSiteBinding: falls back to the default site name when neither override is set", async () => {
  const binding = describeSiteBinding({ cwd: "/repo", env: {} });
  assert.equal(binding.dir, path.join("/repo", "sites", "tovu-dev"));
  assert.equal(binding.name, "tovu-dev");
  assert.equal(binding.dirOverridden, false);
});

test("describeSiteBinding: TOVU_SITE names a folder under sites/, and is NOT reported as an override", async () => {
  const binding = describeSiteBinding({ cwd: "/repo", env: { TOVU_SITE: "second-site" } });
  assert.equal(binding.dir, path.join("/repo", "sites", "second-site"));
  assert.equal(binding.name, "second-site");
  assert.equal(binding.dirOverridden, false, "TOVU_SITE is the vocabulary activate writes — it is not what defeats an activate");
});

test("describeSiteBinding: TOVU_SITE_DIR is reported as an override, because it OUTRANKS the TOVU_SITE line activate writes", async () => {
  const binding = describeSiteBinding({ cwd: "/repo", env: { TOVU_SITE_DIR: "/elsewhere/my-site", TOVU_SITE: "queued-site" } });
  assert.equal(binding.dir, path.resolve("/elsewhere/my-site"));
  assert.equal(binding.name, "my-site");
  assert.equal(binding.dirOverridden, true);
});

test("describeSiteBindingForDir: the process's own folder keeps its binding; any other folder gets a pinned, non-switchable one", () => {
  const options = isolatedOptions({ cwd: "/repo", env: {} });
  const own = describeSiteBinding({ cwd: "/repo", env: {} });
  assert.deepEqual(describeSiteBindingForDir({ dir: `${own.dir}${path.sep}` }, options), own);
  assert.equal(own.switcherCompatible, true);
  const other = path.join("/tmp", "scratch", "disposable-site");
  assert.deepEqual(describeSiteBindingForDir({ dir: other }, options), {
    dir: other, name: "disposable-site", dirOverridden: false, switcherBase: path.join("/tmp", "scratch"), switcherCompatible: false,
  });
});

test("describeSiteBinding: switcherCompatible stays true for every binding that really is <cwd>/sites-relative", async () => {
  // The two precedence branches whose result is, by construction, the same `<cwd>/sites/<name>` the
  // switcher's own write paths resolve.
  assert.equal(describeSiteBinding({ cwd: "/repo", env: {} }).switcherCompatible, true);
  assert.equal(describeSiteBinding({ cwd: "/repo", env: { TOVU_SITE: "second-site" } }).switcherCompatible, true);
});

test("describeSiteBinding: a TOVU_SITE_DIR pointing OUTSIDE <cwd>/sites is not switcher-compatible (2026-09-07)", async () => {
  // This assertion was `true` until 2026-09-07, on the reasoning that every binding this function
  // produces is `{cwd, env}`-resolved like the switcher's own root. `resolveSiteRoot` honors
  // `TOVU_SITE_DIR` outright, so that never held for an override naming a path elsewhere on disk:
  // the binding claimed to be switchable while `listSites`/`createSite`/`sites_duplicate_site`
  // would have written under an unrelated `<cwd>/sites`.
  assert.equal(
    describeSiteBinding({ cwd: "/repo", env: { TOVU_SITE_DIR: "/elsewhere/my-site" } }).switcherCompatible,
    false
  );
  // An override that names a real `<cwd>/sites` child is still switchable — the rule is about where
  // the directory IS, not about the variable being set.
  assert.equal(
    describeSiteBinding({ cwd: "/repo", env: { TOVU_SITE_DIR: "/repo/sites/second-site" } }).switcherCompatible,
    true
  );
});

test("describeSiteBinding: an install-dir-pinned boot marks its binding non-switchable for every process that inherits its env", async () => {
  // The channel `tovu serve <dir>` uses to tell the agent daemon — a SEPARATE process that rebuilds
  // its own RouteDeps, and the process where `sites_duplicate_site` actually runs — what the API
  // already knows. Needed even when `<dir>` sits under `<cwd>/sites`, which no path check can
  // distinguish from a switcher-chosen site.
  const env = { [SITE_BINDING_NOT_SWITCHABLE_ENV]: "1", TOVU_SITE_DIR: "/repo/sites/second-site" };
  assert.equal(describeSiteBinding({ cwd: "/repo", env }).switcherCompatible, false);
});

test("describeSiteBinding: agrees with listSites()'s own `active` flag for a real created site", async () => {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tovu-binding-")));
  try {
    fs.mkdirSync(path.join(cwd, "sites"));
    await createSite({ name: "bound-site" }, { cwd });
    const env = { TOVU_SITE: "bound-site" };
    const binding = describeSiteBinding({ cwd, env });
    const listed = listSites({ cwd, env });
    const active = listed.filter((site) => site.active);
    assert.equal(active.length, 1);
    assert.equal(active[0].dir, binding.dir, "the two derivations must never disagree about which site is live");
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

/**
 * `includeServingSite` — the served-but-unregistered case (2026-09-05 sites-listing fix).
 *
 * This repo's own `sites/tovu-dev` carries neither `config.json` nor `.site-meta.json` (verified on
 * disk), so `readSiteDir` rejects it and `listSites` silently drops it — the admin Sites screen
 * rendered "All sites 0" while that very directory was being served. These tests fix the shape of
 * the composer that closes that gap WITHOUT loosening the validator: `listSites` keeps meaning
 * "directories `tovu serve` would accept", and the extra entry carries `registration:
 * "unregistered"` so the fact never goes missing.
 */

/** A serving directory that exists but carries no init markers — exactly `sites/tovu-dev`. */
function mkUnregisteredServingDir(): { cwd: string; dir: string } {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tovu-unregistered-")));
  const dir = path.join(cwd, "sites", "tovu-dev");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "content.db"), "not a real db, but the folder is plainly in use");
  return { cwd, dir };
}

test("includeServingSite: appends the served directory as `unregistered` when it carries no init markers", async () => {
  const { cwd, dir } = mkUnregisteredServingDir();
  try {
    const binding = describeSiteBinding({ cwd, env: {} });
    assert.equal(binding.dir, dir, "precondition: the default binding resolves to this folder");
    assert.deepEqual(listSites({ cwd, env: {} }), [], "precondition: the strict listing still drops it");

    const composed = includeServingSite({ sites: listSites({ cwd, env: {} }), binding });

    assert.equal(composed.length, 1, "the site being served must appear in the listing");
    assert.equal(composed[0]?.name, "tovu-dev");
    assert.equal(composed[0]?.dir, dir);
    assert.equal(composed[0]?.registration, "unregistered", "the card must still be able to say `tovu serve` would reject this folder");
    assert.equal(composed[0]?.active, true, "the only entry this ever appends is the one being served");
    assert.equal(composed[0]?.displayName, "tovu-dev", "no config.json exists to read a display name from — the folder name is the honest answer");
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("includeServingSite: marks a real initialized site `registered` and appends nothing", async () => {
  const { cwd } = mkSitesRoot();
  try {
    await createSite({ name: "bound-site" }, { cwd });
    const env = { TOVU_SITE: "bound-site" };
    const binding = describeSiteBinding({ cwd, env });

    const composed = includeServingSite({ sites: listSites({ cwd, env }), binding });

    assert.equal(composed.length, 1, "a served site already in the strict listing must not be duplicated");
    assert.equal(composed[0]?.name, "bound-site");
    assert.equal(composed[0]?.registration, "registered");
    assert.equal(composed[0]?.active, true);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("includeServingSite: appends nothing when the served directory does not exist on disk", async () => {
  const { cwd } = mkSitesRoot();
  try {
    const binding = describeSiteBinding({ cwd, env: { TOVU_SITE: "never-created" } });
    assert.equal(fs.existsSync(binding.dir), false, "precondition: nothing was ever created there");

    assert.deepEqual(includeServingSite({ sites: listSites({ cwd, env: {} }), binding }), [], "a card for a folder that is not there would be its own lie");
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("includeServingSite: appends nothing when the served path is a FILE rather than a directory", async () => {
  const { cwd, sitesDir } = mkSitesRoot();
  try {
    fs.writeFileSync(path.join(sitesDir, "a-file"), "not a directory");
    const binding = describeSiteBinding({ cwd, env: { TOVU_SITE: "a-file" } });

    assert.deepEqual(includeServingSite({ sites: listSites({ cwd, env: {} }), binding }), []);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("includeServingSite: keeps every registered sibling, and the appended entry is the ONLY active one", async () => {
  const { cwd } = mkUnregisteredServingDir();
  try {
    await createSite({ name: "site-a" }, { cwd });
    await createSite({ name: "site-b" }, { cwd });
    const binding = describeSiteBinding({ cwd, env: {} });

    const composed = includeServingSite({ sites: listSites({ cwd, env: {} }), binding });

    assert.deepEqual(
      composed.map((site) => [site.name, site.registration, site.active]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
      [
        ["site-a", "registered", false],
        ["site-b", "registered", false],
        ["tovu-dev", "unregistered", true],
      ],
      "the two real sites keep their own state; only the served folder is added, and only it is active",
    );
    // The invariant the Activate button leans on: an `unregistered` entry is ALWAYS the serving one,
    // and the UI disables Activate for whatever is already serving. That is what keeps the activate
    // route's own strict `listSites()` 404 unreachable from this screen — see `sites-route.test.ts`.
    for (const site of composed) {
      if (site.registration === "unregistered") assert.equal(site.active, true);
    }
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("includeServingSite: does NOT loosen readSiteDir — a half-written site is still absent from both the strict and the composed listing", async () => {
  const { cwd, sitesDir } = mkSitesRoot();
  try {
    // A `config.json` but no `.site-meta.json` commit marker: an interrupted `initSite` (INV-02).
    const halfWritten = path.join(sitesDir, "half-written");
    fs.mkdirSync(halfWritten);
    fs.writeFileSync(path.join(halfWritten, "config.json"), JSON.stringify({ name: "x", domain: null, port: null }));
    const binding = describeSiteBinding({ cwd, env: { TOVU_SITE: "some-other-site" } });

    const composed = includeServingSite({ sites: listSites({ cwd, env: {} }), binding });

    assert.deepEqual(
      composed.map((site) => site.name),
      [],
      "only the SERVED directory is ever added — a half-written folder nobody is serving stays out",
    );
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// The Sites routes/tools are rooted at the SERVED binding, never `process.cwd()`
// (development/todos.md, "The sites route and `sites_duplicate_site` re-derive the site binding
// from `process.cwd()`"). The route/tool-level wrong-cwd proofs live in
// `server/__tests__/routes/sites-route-served-site-binding.test.ts` and
// `features/sites/__tests__/served-site-binding.unit.test.ts`; these pin the two helpers' edges.
// ---------------------------------------------------------------------------

test("switcherBaseForBinding: the base above <base>/sites for a switchable binding, null for an install dir", () => {
  assert.equal(switcherBaseForBinding({ dir: "/repo/sites/alpha", name: "alpha", dirOverridden: false, switcherCompatible: true }), "/repo");
  assert.equal(switcherBaseForBinding({ dir: "/anywhere/my-site", name: "my-site", dirOverridden: false, switcherCompatible: false }), null);
});

test("listSitesForBinding: a switchable binding lists its own base, with `active` read against the binding, not the env", () => {
  const seen: Array<string | undefined> = [];
  const binding = { dir: "/repo/sites/beta", name: "beta", dirOverridden: false, switcherCompatible: true };
  const listed = listSitesForBinding({ binding }, {
    listSites: (optional) => {
      seen.push(optional?.cwd);
      return [
        { name: "alpha", dir: "/repo/sites/alpha", displayName: "Alpha", createdAt: "t", active: true },
        { name: "beta", dir: "/repo/sites/beta", displayName: "Beta", createdAt: "t", active: false },
      ];
    },
  });
  assert.deepEqual(seen, ["/repo"]);
  assert.deepEqual(listed.map((site) => [site.name, site.active]), [["alpha", false], ["beta", true]]);
});

test("listSitesForBinding: an install-dir binding without init markers lists nothing, and never scans a sites/ root", () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tovu-site-registry-install-")));
  try {
    const listed = listSitesForBinding(
      { binding: { dir, name: path.basename(dir), dirOverridden: false, switcherCompatible: false } },
      { listSites: () => assert.fail("an install-dir boot has no sites/ root to scan") },
    );
    assert.deepEqual(listed, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("listSitesForBinding: an install dir that cannot be read logs why once, not on every poll", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tovu-site-registry-unreadable-")));
  try {
    const binding = { dir, name: path.basename(dir), dirOverridden: false, switcherCompatible: false };
    assert.deepEqual(listSitesForBinding({ binding }), []);
    assert.deepEqual(listSitesForBinding({ binding }), []);
    assert.equal(warn.mock.callCount(), 1);
    const line = warn.mock.calls[0]!.arguments.join(" ");
    assert.match(line, /config\.json is missing/);
    assert.doesNotMatch(line, new RegExp(dir));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
