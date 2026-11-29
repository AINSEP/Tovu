/**
 * One install, one module instance: desktop sources and the website sources they import must load
 * the SAME physical copy of every shared `@jini-ai/*` package (and `@tovu/contracts`).
 *
 * Why: desktop files import website files by relative path, and Node resolves a bare import from the
 * importing file's real path. With a second install under apps/desktop, a desktop file got
 * apps/desktop/node_modules/@jini-ai/core while the website file it called got the root copy, so an
 * `instanceof ClientFacingError` across that boundary failed and a 403 surfaced as a 500 (commit
 * 0d5e718915). The single-install plan (2026-11-29) makes apps/desktop a root workspace instead.
 *
 * `import.meta.resolve(specifier, parent)` honours the parent only under
 * `--experimental-import-meta-resolve`; without the flag both calls would resolve from THIS file and
 * the test would prove nothing. The test runner does not pass that flag, so resolution runs in a
 * child node that has it (the same flag scripts/verify-package.ts gives verify-staged-closure.ts).
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const DESKTOP_DIR = path.join(REPO_ROOT, "apps", "desktop");
// The two parents that cross the boundary today: the desktop chat imports the website's reporter,
// whose route-error path goes through jini-routes (a root-only `@jini-ai/http-kit` consumer).
const DESKTOP_PARENT = path.join(DESKTOP_DIR, "src", "desktop-chat-main.ts");
const WEBSITE_PARENT = path.join(REPO_ROOT, "apps", "website", "src", "platform", "express", "jini-routes.ts");

type Located = { dir: string; version: string } | { error: string };

const readJson = (file: string) => JSON.parse(fs.readFileSync(file, "utf8"));

/** Packages both installs declare: the ones a desktop→website import can load twice. */
function sharedPackages(): string[] {
  const desktop = readJson(path.join(DESKTOP_DIR, "package.json"));
  const root = readJson(path.join(REPO_ROOT, "package.json"));
  const rootDeps = { ...root.dependencies, ...root.devDependencies };
  return Object.keys({ ...desktop.dependencies, ...desktop.devDependencies })
    .filter((name) => (name.startsWith("@jini-ai/") || name === "@tovu/contracts") && name in rootDeps)
    .sort();
}

/**
 * Every bare specifier the desktop sources import, per package (some packages export no "."). A
 * package the desktop never imports directly cannot cross the boundary, so it is left out.
 */
function desktopSpecifiers(packages: string[]): Record<string, string[]> {
  const found: Record<string, Set<string>> = Object.fromEntries(packages.map((name) => [name, new Set<string>()]));
  const pattern = /from\s+["'](@(?:jini-ai|tovu)\/[^"']+)["']/g;
  for (const file of fs.readdirSync(path.join(DESKTOP_DIR, "src"), { recursive: true, encoding: "utf8" })) {
    if (!/\.tsx?$/.test(file)) continue;
    for (const [, specifier = ""] of fs.readFileSync(path.join(DESKTOP_DIR, "src", file), "utf8").matchAll(pattern)) {
      const name = specifier.split("/").slice(0, 2).join("/");
      found[name]?.add(specifier);
    }
  }
  const imported = Object.entries(found).filter(([, set]) => set.size > 0);
  return Object.fromEntries(imported.map(([name, set]) => [name, [name, ...[...set].sort()]]));
}

// Runs in the flagged child: resolve each package's candidates from one parent, then walk up from the
// resolved file to that package's own package.json and report its real directory and version.
const CHILD = `
import fs from "node:fs"; import path from "node:path"; import { fileURLToPath } from "node:url";
const { parent, candidates } = JSON.parse(process.argv[1]);
const locate = (name, list) => {
  for (const specifier of list) {
    let file; try { file = fileURLToPath(import.meta.resolve(specifier, parent)); } catch { continue; }
    for (let dir = path.dirname(file); dir !== path.dirname(dir); dir = path.dirname(dir)) {
      const manifest = path.join(dir, "package.json");
      if (!fs.existsSync(manifest)) continue;
      const json = JSON.parse(fs.readFileSync(manifest, "utf8"));
      if (json.name === name) return { dir: fs.realpathSync(dir), version: json.version };
    }
  }
  return { error: "unresolved: " + list.join(", ") };
};
console.log(JSON.stringify(Object.fromEntries(Object.entries(candidates).map(([n, l]) => [n, locate(n, l)]))));
`;

function locateFrom(parentFile: string, candidates: Record<string, string[]>): Record<string, Located> {
  const payload = JSON.stringify({ parent: pathToFileURL(parentFile).href, candidates });
  const result = spawnSync(process.execPath, ["--experimental-import-meta-resolve", "--input-type=module", "-e", CHILD, payload], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test("desktop and website sources load one physical copy of every shared Jini package", () => {
  const packages = sharedPackages();
  assert.ok(packages.includes("@jini-ai/core"), "the shared set must at least include @jini-ai/core");
  const candidates = desktopSpecifiers(packages);
  const fromDesktop = locateFrom(DESKTOP_PARENT, candidates);
  const fromWebsite = locateFrom(WEBSITE_PARENT, candidates);
  const unresolved = Object.entries({ ...fromDesktop, ...fromWebsite }).filter(([, found]) => "error" in found);
  assert.deepEqual(unresolved, [], "every shared package must resolve from both parents, or the comparison proves nothing");
  const split = Object.keys(candidates).filter((name) => JSON.stringify(fromDesktop[name]) !== JSON.stringify(fromWebsite[name]));
  assert.deepEqual(split.map((name) => ({ name, desktop: fromDesktop[name], website: fromWebsite[name] })), [],
    "a package resolved to two copies: apps/desktop must share the root install (npm workspaces)");
});

test("apps/desktop has no lockfile of its own; the root lock owns it as a workspace", () => {
  assert.equal(fs.existsSync(path.join(DESKTOP_DIR, "package-lock.json")), false,
    "apps/desktop/package-lock.json is back: a second install means a second @jini-ai/core");
  const rootLock = readJson(path.join(REPO_ROOT, "package-lock.json"));
  assert.ok(rootLock.packages["apps/desktop"], "the root package-lock.json must list apps/desktop as a workspace");
});
