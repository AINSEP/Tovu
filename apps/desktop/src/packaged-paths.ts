import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { createRequire } from "node:module";
import path from "node:path";

import { DESKTOP_APP_NAME } from "./desktop-user-data-dir.ts";

/** A packaged build's `userData` folder name: `electron-builder.yml`'s `productName`, pinned there by
 *  `packaged-paths.test.ts`. */
const PACKAGED_APP_DATA_NAME = "Tovu";

/** {@link resolveDesktopRoots}'s input. */
interface DesktopRootsInput {
  isPackaged: boolean;
  resourcesPath: string;
  repoRoot: string;
  documentsDir: string;
  appDataDir: string;
}

/** Finds an installed package's folder from `fromDir` the way Node's resolver does, or `undefined`. */
type FindPackageDir = (input: { fromDir: string; depName: string }) => string | undefined;

/** {@link resolveDesktopRoots}'s injectable lookups (dev mode only). */
interface DesktopRootsOptions {
  findPackageDir?: FindPackageDir;
}

/**
 * The default {@link FindPackageDir}: `require.resolve` of `<name>/package.json` from `fromDir`.
 * A missing package is `undefined`, not a throw, so a dev checkout without npm installed still
 * boots and only the bundled-npx feature reports the missing folder, as before.
 */
const findInstalledPackageDir: FindPackageDir = ({ fromDir, depName }) => {
  try {
    return path.dirname(createRequire(path.join(fromDir, "package.json")).resolve(`${depName}/package.json`));
  } catch (error) {
    console.debug("Could not resolve an installed package", describeErrorForLog({ err: error }));
    return undefined;
  }
};

/** The roots {@link resolveDesktopRoots} decides. */
interface DesktopRoots {
  payloadRoot: string;
  devFallbackSiteDir: string | null;
  siteScanRoots: string[];
  defaultCliMode: "source" | "compiled";
  userDataDir: string;
  /** The bundled npm package's root — `bin/npx-cli.js` and `bin/npm-cli.js` live under it. Read by
   *  `@jini-ai/desktop-host/shell/node-toolchain`'s toolchain writer, never by this module (see plan
   *  `plan-desktop-bundled-npx-2026-09-24.md` §2, §6 S3). */
  npmRoot: string;
}

/**
 * The roots this shell resolves differently in a checkout than in a packaged `.app`, decided
 * in ONE place so the dev and packaged answers cannot drift apart call site by call site.
 *
 * `main.js` used to derive the first four from a single `REPO_ROOT = path.resolve(__dirname, "..", "..")`,
 * which is the checkout root in dev and points at `…/Tovu.app/Contents/` in a packaged build —
 * where none of them exist. This function is the seam that fixes that, and it is a PURE function of
 * its inputs precisely so the packaged answers are assertable without building a `.app`.
 *
 * **Dev mode is byte-identical to what `main.js` computed before this module existed** — every
 * packaged-mode branch is additive. That is the property `packaged-paths.test.ts` pins first.
 *
 * ## The payload root
 *
 * In a checkout the runnable Tovu tree IS the checkout: `dist/src/cli/main.js`, `apps/admin/dist`,
 * `apps/site-chat/dist` and `node_modules` all sit at their repo-relative paths. A packaged build
 * stages that same shape under `Contents/Resources/tovu/` (see
 * `apps/desktop/scripts/stage-payload.ts`), so every consumer — `resolveCliEntry`,
 * `buildServeEnv`'s admin/site-chat dirs — keeps ONE `path.join` that is correct in both modes.
 * Preserving the repo-relative layout is what makes that possible; a flatter staged layout would
 * force every consumer to branch on mode individually.
 *
 * ## The delete-guard boundary moves with `payloadRoot` — deliberately, and it is narrower than it
 * looks
 *
 * `project-delete-guard.ts`'s containment rule is "nothing under `repoRoot` may be erased", and
 * `main.ts` passes this function's `payloadRoot` as that `repoRoot`. In dev that is the checkout,
 * exactly as before. In a packaged app it becomes the read-only staged payload — which contains no
 * user site and never will, so the rule is vacuous there rather than wrong. What it does NOT do is
 * protect a user's own site folders; that was never this rule's job (it only ever guarded the
 * developer's checkout), and the `origin === "created"` and `isStillTheRecordedSite` conditions in
 * `mayEraseSiteDirectory` remain the real gates. Flagged here because the boundary is
 * security-relevant and a future reader must not assume a packaged build inherits a protection it
 * does not.
 *
 * ## The data folder
 *
 * Electron's default `userData` is `<appData>/<package.json name>`, and the packaged `package.json`
 * is the same file dev runs, so without an explicit answer a packaged build shares the dev app's
 * `tovu-desktop` folder — its projects list, site-process registry and MRU. The dev answer is that
 * same default, now stated rather than inherited, so existing dev data keeps working.
 *
 * @param input
 * @param input.isPackaged Electron's `app.isPackaged`. Available at module load — it is
 *   derived from the executable path, not from `whenReady`.
 * @param input.resourcesPath `process.resourcesPath` (`…/Tovu.app/Contents/Resources`).
 *   Read only when `isPackaged`.
 * @param input.repoRoot the checkout root, as `main.ts` derives it from `__dirname`.
 * @param input.documentsDir `app.getPath("documents")`. Read only when `isPackaged`.
 * @param input.appDataDir `app.getPath("appData")`, the per-user root `userDataDir` is joined under.
 * @param options.findPackageDir dev-mode package lookup; defaults to Node's own resolution.
 * @complexity O(1).
 */
function resolveDesktopRoots(input: DesktopRootsInput, { findPackageDir = findInstalledPackageDir }: DesktopRootsOptions = {}): DesktopRoots {
  if (!input.isPackaged) {
    const desktopDir = path.join(input.repoRoot, "apps", "desktop");
    return {
      payloadRoot: input.repoRoot,
      devFallbackSiteDir: path.join(input.repoRoot, "sites", "tovu-dev"),
      siteScanRoots: [path.join(input.repoRoot, "sites")],
      // `tsx` over current TypeScript: a checkout's `dist/` is only as fresh as its last manual
      // `npm run build`, which is why source mode exists at all (see `resolveDevCliEntry`).
      defaultCliMode: "source",
      userDataDir: path.join(input.appDataDir, DESKTOP_APP_NAME),
      // apps/desktop's own pinned npm devDependency. Since apps/desktop became a root workspace
      // (2026-11-29), npm hoists it to the root `node_modules` (or nests it under apps/desktop on a
      // version conflict), so it is looked up like Node would; the fallback is the hoisted spot.
      npmRoot: findPackageDir({ fromDir: desktopDir, depName: "npm" }) ?? path.join(input.repoRoot, "node_modules", "npm"),
    };
  }

  return {
    payloadRoot: path.join(input.resourcesPath, "tovu"),
    // `<repo>/sites/tovu-dev` has no packaged counterpart. `null` rather than a path that cannot
    // exist: packaged startup has no checkout fixture to migrate or seed.
    devFallbackSiteDir: null,
    // The staged payload is read-only, so a packaged app has no `sites/` of its own to scan. This
    // is the user-writable place a site would plausibly live. Deliberately NOT created here —
    // `discoverSiteDirs` tolerates a missing root, and creating a folder in someone's Documents as
    // a side effect of launching is not this function's call to make.
    siteScanRoots: [path.join(input.documentsDir, "Tovu")],
    // A packaged app ships no `apps/website/src/` and no `tsx`, so source mode cannot work. It is
    // also what keeps the agent daemon off `npx`: `daemon-supervisor.ts` spawns `npx tsx` for a
    // `.ts` daemon path and `process.execPath` for a compiled `.js` one, so compiled mode is what
    // removes this app's last dependency on a system Node being installed.
    defaultCliMode: "compiled",
    userDataDir: path.join(input.appDataDir, PACKAGED_APP_DATA_NAME),
    // Staged next to `tovu/`, not inside it: `apps/desktop/scripts/stage-payload.ts`'s tree mirrors the
    // checkout's repo-relative shape, which has no `node_modules/npm` of its own to preserve — npm
    // is staged as a sibling resource instead (plan §5, S5's staging guard).
    npmRoot: path.join(input.resourcesPath, "npm"),
  };
}

export { resolveDesktopRoots };
