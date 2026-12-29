#!/usr/bin/env node
/**
 * Install the root dependencies WITHOUT the `apps/desktop` workspace, then prove no desktop-only
 * package got in. Every website-only install uses it: the Dockerfile's build stage, ci.yml,
 * route-coverage.yml, memory-soak.yml's server job, nightly.yml and jini-published-typecheck.yml.
 *
 *     node development/scripts/install-without-desktop.mjs            # npm ci
 *     node development/scripts/install-without-desktop.mjs ci --foo   # npm ci --foo
 *
 * Why it moves `apps/desktop/package.json` aside instead of filtering with npm flags: since
 * apps/desktop became a root workspace (2026-11-29) its packages sit in the one shared lockfile.
 * Measured that day, `npm ci --workspace packages/contracts --workspace packages/sdk
 * --include-workspace-root` and `npm ci --no-workspaces` both still installed 77 desktop-only
 * packages (electron, node-pty, Radix, shiki, ...), because the lock holds them and root packages
 * name them as optional peers (`@jini-ai/devops` → electron), and npm follows those edges to any
 * package the lock contains. With the desktop manifest absent, `npm ci` installed exactly the
 * pre-workspace root tree: 807 packages, none extra, every version identical. The production image
 * copies its whole build tree, and deploy is a push to main, so the leak check fails the install.
 */
import { spawnSync } from "node:child_process";
import * as nodeFs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Desktop-only packages (and the workspace link) that must never reach a website install. */
export const DESKTOP_ONLY = ["electron", "electron-builder", "app-builder-lib", "electron-updater", "node-pty", "tovu-desktop"];

/** The desktop manifest and where it waits while the install runs. */
export function desktopManifestPaths({ root }, _optional = {}) {
  const manifest = path.join(root, "apps", "desktop", "package.json");
  return { manifest, parked: `${manifest}.parked-for-website-install` };
}

/** Every {@link DESKTOP_ONLY} entry present in `<root>/node_modules`. */
export function desktopLeaks({ root }, { fs = nodeFs } = {}) {
  return DESKTOP_ONLY.filter((name) => fs.existsSync(path.join(root, "node_modules", name)));
}

/** Put a manifest an interrupted earlier run left parked back first, so it is never lost. */
function restoreParked({ manifest, parked }, { fs }) {
  if (fs.existsSync(parked) && !fs.existsSync(manifest)) fs.renameSync(parked, manifest);
}

/**
 * Run `npm <npmArgs>` at `root` with the desktop manifest parked, restore it whatever happens, then
 * check for leaks.
 * @returns the process exit code: npm's own on failure, 1 on a leak, else 0.
 */
export function installWithoutDesktop({ root, npmArgs }, { fs = nodeFs, spawn = spawnSync, log = console.error, env = process.env } = {}) {
  const paths = desktopManifestPaths({ root });
  restoreParked(paths, { fs });
  fs.renameSync(paths.manifest, paths.parked);
  let status;
  try {
    // npm run ci prepends this directory. A project-local npm would remove itself mid-install.
    const projectBin = path.join(root, "node_modules", ".bin");
    const runnerPath = env.PATH?.split(path.delimiter).filter(entry => entry !== projectBin).join(path.delimiter);
    status = spawn("npm", npmArgs, { cwd: root, stdio: "inherit", env: { ...env, PATH: runnerPath } }).status ?? 1;
  } finally {
    fs.renameSync(paths.parked, paths.manifest);
  }
  if (status !== 0) return status;
  const leaks = desktopLeaks({ root }, { fs });
  if (leaks.length === 0) return 0;
  log(`install-without-desktop: desktop-only packages reached the website install: ${leaks.join(", ")}. The website image and CI must not carry them; check how apps/desktop's dependencies entered the root lockfile.`);
  return 1;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  process.exitCode = installWithoutDesktop({ root, npmArgs: args.length > 0 ? args : ["ci"] });
}
