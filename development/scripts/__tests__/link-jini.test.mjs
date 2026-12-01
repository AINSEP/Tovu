import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * End-to-end test of `link-jini.mjs`: the real script is copied into a throwaway repo layout (the
 * script locates its repo from its own path, so a copy is the only way to point it at a fixture)
 * and run as a subprocess against a fake Jini packages directory. Nothing under the real checkout
 * is touched. The failure class pinned here: a consumer app whose `node_modules/@jini-ai` is left
 * on registry copies because the script's consumer list did not name it (apps/desktop once was;
 * its gates then ran against published packages and failed with ERR_PACKAGE_PATH_NOT_EXPORTED).
 */
const scriptsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function writeJson({ file, value }) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
}

function buildFixture({ workspaces } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "link-jini-")));
  const repo = path.join(root, "repo");
  const jini = path.join(root, "Jini", "packages");
  fs.mkdirSync(path.join(repo, "development", "scripts"), { recursive: true });
  for (const name of ["link-jini.mjs", "jini-links.mjs", "unlink-jini.mjs"]) {
    fs.copyFileSync(path.join(scriptsDir, name), path.join(repo, "development", "scripts", name));
  }
  writeJson({ file: path.join(repo, "package.json"), value: { workspaces, dependencies: { "@jini-ai/core": "^0.7.0" } } });
  const apps = { admin: ["core"], desktop: ["core", "platform"], "site-chat": ["core"], "later-app": ["platform"], "no-jini-app": [] };
  for (const [app, names] of Object.entries(apps)) {
    const dependencies = Object.fromEntries(names.map((name) => [`@jini-ai/${name}`, "^0.7.0"]));
    writeJson({ file: path.join(repo, "apps", app, "package.json"), value: { dependencies } });
  }
  for (const name of ["core", "platform"]) fs.mkdirSync(path.join(jini, name), { recursive: true });
  // An app that has never been installed: a registry copy must be replaced, a missing scope created.
  fs.mkdirSync(path.join(repo, "apps", "desktop", "node_modules", "@jini-ai", "platform"), { recursive: true });
  fs.writeFileSync(path.join(repo, "apps", "desktop", "node_modules", "@jini-ai", "platform", "package.json"), "{}");
  return { root, repo, jini };
}

function runLink({ repo, jini }, args = [], script = "link-jini.mjs") {
  return execFileSync(process.execPath, [path.join(repo, "development", "scripts", script), ...args], {
    env: { ...process.env, JINI_PACKAGES_DIR: jini },
    encoding: "utf8",
  });
}

function linkTarget({ repo, app, name }) {
  const linkPath = path.join(repo, ...app, "node_modules", "@jini-ai", name);
  if (!fs.existsSync(linkPath)) return null;
  return fs.lstatSync(linkPath).isSymbolicLink() ? fs.realpathSync(linkPath) : null;
}

test("link-jini links every app that depends on @jini-ai/*, including apps/desktop and apps added later", () => {
  const fixture = buildFixture();
  try {
    runLink(fixture);
    const expected = [
      [["."], "core"],
      [["apps", "admin"], "core"],
      [["apps", "site-chat"], "core"],
      [["apps", "desktop"], "core"],
      [["apps", "desktop"], "platform"],
      [["apps", "later-app"], "platform"],
    ];
    for (const [app, name] of expected) {
      assert.equal(linkTarget({ repo: fixture.repo, app, name }), path.join(fixture.jini, name), `${app.join("/")} -> ${name}`);
    }
    assert.equal(fs.existsSync(path.join(fixture.repo, "apps", "no-jini-app", "node_modules")), false);
  } finally { fs.rmSync(fixture.root, { recursive: true, force: true }); }
});

test("link-jini --dry-run changes nothing and a second run is a no-op", () => {
  const fixture = buildFixture();
  try {
    runLink(fixture, ["--dry-run"]);
    assert.equal(linkTarget({ repo: fixture.repo, app: ["apps", "desktop"], name: "core" }), null);
    assert.equal(fs.existsSync(path.join(fixture.repo, "development", ".jini-link-state.json")), false);
    runLink(fixture);
    assert.match(runLink(fixture), /\(0 link\(s\) changed\)/);
  } finally { fs.rmSync(fixture.root, { recursive: true, force: true }); }
});

test("link-jini dry-run preserves an installed package until a real link replaces it", () => {
  const fixture = buildFixture();
  try {
    const installed = path.join(fixture.repo, "apps", "desktop", "node_modules", "@jini-ai", "platform");
    const manifest = path.join(installed, "package.json");
    const bytes = '{"name":"@jini-ai/platform","version":"0.7.0","marker":"registry-copy"}\n';
    fs.writeFileSync(manifest, bytes);
    assert.equal(linkTarget({ repo: fixture.repo, app: ["apps", "desktop"], name: "platform" }), null);
    runLink(fixture, ["--dry-run"]);
    assert.equal(linkTarget({ repo: fixture.repo, app: ["apps", "desktop"], name: "platform" }), null);
    assert.equal(fs.readFileSync(manifest, "utf8"), bytes);
    assert.equal(fs.existsSync(path.join(fixture.repo, "development", ".jini-link-state.json")), false);
    runLink(fixture);
    assert.equal(linkTarget({ repo: fixture.repo, app: ["apps", "desktop"], name: "platform" }), path.join(fixture.jini, "platform"));
    assert.deepEqual(fs.readdirSync(path.join(fixture.jini, "platform")), [], "the installed copy must not be moved into the source checkout");
  } finally { fs.rmSync(fixture.root, { recursive: true, force: true }); }
});

/*
 * apps/desktop is a root workspace member: its @jini-ai/* deps are hoisted into the ROOT
 * node_modules, so linking them again under apps/desktop/node_modules would recreate the second
 * module instance the single install removed, and `npm install` inside a member is a second root
 * install. A package npm had to NEST under the member (a version conflict) is still linked there,
 * so a linked checkout never leaves a nested registry copy behind.
 */
test("link-jini links a workspace member's direct deps at the root and only its nested copies in the member", () => {
  const fixture = buildFixture({ workspaces: ["packages/*", "apps/desktop"] });
  try {
    runLink(fixture);
    assert.equal(linkTarget({ repo: fixture.repo, app: ["."], name: "platform" }), path.join(fixture.jini, "platform"));
    assert.equal(linkTarget({ repo: fixture.repo, app: ["apps", "desktop"], name: "core" }), null);
    assert.equal(linkTarget({ repo: fixture.repo, app: ["apps", "desktop"], name: "platform" }), path.join(fixture.jini, "platform"));
    const unlinkPlan = runLink(fixture, ["--dry-run"], "unlink-jini.mjs");
    assert.match(unlinkPlan, /would run npm install in \.\n/);
    assert.doesNotMatch(unlinkPlan, /npm install in apps\/desktop/);
    assert.match(unlinkPlan, /would unlink platform/);
  } finally { fs.rmSync(fixture.root, { recursive: true, force: true }); }
});
