import "../helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSitesWorkspace } from "../../sites-home.js";
import { desktopProjectPaths, relocateDesktopProjects, sitesProjectReferences } from "../../sites-project-references.js";

test("desktop catalog paths cover OS profile conventions and isolate an explicit custom profile", () => {
  assert.deepEqual(desktopProjectPaths({ homeDir: "/users/a", appData: "/users/a/Library/Application Support/Tovu", platform: "darwin", env: {} }), [
    "/users/a/Library/Application Support/Tovu/desktop-projects.json", "/users/a/Library/Application Support/tovu-desktop/desktop-projects.json",
  ]);
  assert.deepEqual(desktopProjectPaths({ homeDir: "C:\\Users\\a", appData: "D:\\Roaming\\Tovu", platform: "win32", env: {} }), [
    "D:\\Roaming\\Tovu\\desktop-projects.json", "D:\\Roaming\\tovu-desktop\\desktop-projects.json",
  ]);
  assert.deepEqual(desktopProjectPaths({ homeDir: "/users/a", appData: "/custom", platform: "linux", env: { XDG_CONFIG_HOME: "/config", TOVU_DESKTOP_USER_DATA_DIR: "/custom" } }), [
    "/custom/desktop-projects.json",
  ]);
});
test("desktop migration preserves every unrelated field and rejects target collisions or invalid catalogs", () => {
  const value = { projects: [{ siteDir: "/old", createdAt: "date", origin: "created", siteId: "id", displayNameAlias: "Alias" }], dismissed: ["/old", "/other"], metadata: 1 };
  const moved = relocateDesktopProjects({ value, from: "/old", to: "/new" });
  assert.deepEqual(moved, { ...value, projects: [{ ...value.projects[0], siteDir: "/new" }], dismissed: ["/new", "/other"] });
  assert.equal(value.projects[0].siteDir, "/old");
  assert.deepEqual(relocateDesktopProjects({ value: moved, from: "/old", to: "/new" }), moved);
  assert.equal(relocateDesktopProjects({ value: undefined, from: "/old", to: "/new" }), undefined);
  assert.throws(() => relocateDesktopProjects({ value: { projects: [...value.projects, { siteDir: "/new", createdAt: "date" }] }, from: "/old", to: "/new" }), /already tracked/);
  for (const bad of [null, [], { projects: "invalid" }, { projects: [], dismissed: [null] }]) assert.throws(() => relocateDesktopProjects({ value: bad, from: "/old", to: "/new" }), /catalog is invalid/);
});

test("desktop migration moves valid rows while preserving unusable rows exactly", () => {
  const invalid = [null, "garbage", {}, { siteDir: "/old" }, { createdAt: "date" }, { siteDir: "/new" }];
  const valid = { siteDir: "/old", createdAt: "date", origin: "created", siteId: "id" };
  const value = { projects: [...invalid, valid], dismissed: [] };
  assert.deepEqual(relocateDesktopProjects({ value, from: "/old", to: "/new" }), {
    ...value, projects: [...invalid, { ...valid, siteDir: "/new" }],
  });
  assert.equal(valid.siteDir, "/old");
});

test("a catalog without dismissals gains none when its rows move", () => {
  assert.deepEqual(relocateDesktopProjects({ value: { projects: [{ siteDir: "/old", createdAt: "date" }] }, from: "/old", to: "/new" }), { projects: [{ siteDir: "/new", createdAt: "date" }] });
});

test("dismissals that are not a list make the catalog invalid", () => {
  assert.throws(() => relocateDesktopProjects({ value: { projects: [], dismissed: "/old" }, from: "/old", to: "/new" }), { message: "Desktop projects catalog is invalid." });
});

test("Linux desktop profiles follow XDG_CONFIG_HOME when it is set", () => {
  assert.deepEqual(desktopProjectPaths({ homeDir: "/home/a", appData: "/data/Tovu", env: { XDG_CONFIG_HOME: "/xdg" }, platform: "linux" }),
    ["/data/Tovu/desktop-projects.json", "/xdg/Tovu/desktop-projects.json", "/xdg/tovu-desktop/desktop-projects.json"]);
});

test("reference participants default to the workspace's desktop profiles, once each, and relocate rows", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-project-references-"));
  try {
    const workspace = createSitesWorkspace({}, { homeDir: home, cwd: home, env: {}, platform: "linux" });
    const changes = sitesProjectReferences({ workspace: { ...workspace, projectsPaths: ["/p/a.json", "/p/a.json", "/p/b.json"] }, from: "/old", to: "/new" });
    assert.deepEqual(changes.map((change) => change.filePath), ["/p/a.json", "/p/b.json"]);
    assert.deepEqual(changes[0]?.transform({ projects: [{ siteDir: "/old", createdAt: "date" }] }), { projects: [{ siteDir: "/new", createdAt: "date" }] });
    assert.deepEqual(sitesProjectReferences({ workspace, from: "/old", to: "/new" }, { projectsPaths: ["/only.json"] }).map((change) => change.filePath), ["/only.json"]);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test("Linux desktop catalogs use the home config directory when XDG_CONFIG_HOME is absent", () => {
  assert.deepEqual(desktopProjectPaths({ homeDir: "/home/owner", appData: "/data/Tovu", platform: "linux", env: {} }), [
    "/data/Tovu/desktop-projects.json",
    "/home/owner/.config/Tovu/desktop-projects.json",
    "/home/owner/.config/tovu-desktop/desktop-projects.json",
  ]);
});

test("a blank custom desktop profile keeps both installed and source catalog participants", () => {
  assert.deepEqual(desktopProjectPaths({ homeDir: "/home/owner", appData: "/data/Tovu", platform: "linux",
    env: { TOVU_DESKTOP_USER_DATA_DIR: " \t ", XDG_CONFIG_HOME: "/config" } }), [
    "/data/Tovu/desktop-projects.json", "/config/Tovu/desktop-projects.json", "/config/tovu-desktop/desktop-projects.json",
  ]);
});

for (const [label, dismissed] of [
  ["first", [null, "/old", "/keep"]],
  ["middle", ["/old", null, "/keep"]],
  ["last", ["/old", "/keep", null]],
] as const) {
  test(`desktop relocation refuses a non-string dismissal in the ${label} position`, () => {
    assert.throws(() => relocateDesktopProjects({ value: { projects: [], dismissed }, from: "/old", to: "/new" }), {
      name: "Error", message: "Desktop projects catalog is invalid.",
    });
  });
}

test("desktop relocation merges dismissal tombstones without changing unrelated rows or the input", () => {
  const value = { projects: [
    { siteDir: "/first", createdAt: "2026-10-01" },
    { siteDir: "/old", createdAt: "2026-10-02", origin: "created", displayNameAlias: "My blog" },
    { siteDir: "/last", createdAt: "2026-10-03" },
  ], dismissed: ["/new", "/keep", "/old", "/old", "/keep"], version: 7 };
  assert.deepEqual(relocateDesktopProjects({ value, from: "/old", to: "/new" }), {
    projects: [
      { siteDir: "/first", createdAt: "2026-10-01" },
      { siteDir: "/new", createdAt: "2026-10-02", origin: "created", displayNameAlias: "My blog" },
      { siteDir: "/last", createdAt: "2026-10-03" },
    ], dismissed: ["/new", "/keep"], version: 7,
  });
  assert.deepEqual(value, { projects: [
    { siteDir: "/first", createdAt: "2026-10-01" },
    { siteDir: "/old", createdAt: "2026-10-02", origin: "created", displayNameAlias: "My blog" },
    { siteDir: "/last", createdAt: "2026-10-03" },
  ], dismissed: ["/new", "/keep", "/old", "/old", "/keep"], version: 7 });
});

test("desktop relocation preserves rows with non-string identity fields without treating them as collisions", () => {
  const invalid = [{ siteDir: 17, createdAt: "date" }, { siteDir: "/new", createdAt: 17 }];
  assert.deepEqual(relocateDesktopProjects({ value: { projects: [...invalid, { siteDir: "/old", createdAt: "date" }] }, from: "/old", to: "/new" }), {
    projects: [{ siteDir: 17, createdAt: "date" }, { siteDir: "/new", createdAt: 17 }, { siteDir: "/new", createdAt: "date" }],
  });
});

test("explicit desktop references deduplicate files and apply the relocation to every selected catalog", () => {
  const changes = sitesProjectReferences({ workspace: { projectsPaths: ["/ignored.json"] }, from: "/old", to: "/new" },
    { projectsPaths: ["/second.json", "/first.json", "/second.json"] });
  assert.deepEqual(changes.map(({ filePath }) => filePath), ["/second.json", "/first.json"]);
  for (const change of changes) {
    assert.deepEqual(change.transform({ projects: [{ siteDir: "/old", createdAt: "date", origin: "created" }], dismissed: ["/old"] }), {
      projects: [{ siteDir: "/new", createdAt: "date", origin: "created" }], dismissed: ["/new"],
    }, change.filePath);
  }
});
