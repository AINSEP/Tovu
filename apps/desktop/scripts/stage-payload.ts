/**
 * Assemble the runnable Tovu payload this shell spawns as a child, into
 * `apps/desktop/staging/tovu-payload/`, which `electron-builder.yml` ships as `extraResources`
 * at `Contents/Resources/tovu/`.
 *
 * ## Why it lives here and not in `development/scripts/`
 *
 * `main.ts`'s own header states the invariant: "`apps/desktop` is deliberately additive: nothing
 * outside it imports it." (It shares the root install as a workspace since 2026-11-29.) A staging
 * script in the repo's shared `development/scripts/` would be the first thing to break that. Everything packaging-related
 * therefore stays under `apps/desktop/`, and this script reaches UP into the repo for its inputs
 * rather than the repo reaching down for it.
 *
 * ## What ships, and why it keeps its repo-relative shape
 *
 * The shell never imports Tovu — it spawns `tovu serve` as a child (`src/tovu-server.ts`), so what
 * must ship is a whole *runnable* tree. It is staged at the SAME relative paths it occupies in the
 * checkout (`dist/`, `apps/admin/dist`, `apps/site-chat/dist`, `package.json`, `node_modules/`),
 * because that is exactly what lets `resolveCliEntry` and `buildServeEnv` keep one `path.join`
 * against `packaged-paths.ts`'s `payloadRoot` that is correct in dev and packaged alike. A flatter
 * staged layout would force every one of those consumers to branch on mode individually.
 *
 * Only the `dependencies` closure is staged. devDependencies (astro, drizzle-kit, tsx, typescript…)
 * are build- and test-only and would add hundreds of MB.
 *
 * ## Provenance
 *
 * Adapted from `/Users/la/Programming/Tovu-Runner/development/scripts/stage-tovu-runtime.mjs`,
 * which solves this same problem for a separate repo. Its hard-won pieces are carried over intact —
 * `materializeSymlinks` (codesign rejects absolute symlinks inside a bundle), `assertClosureComplete`
 * (a tree can ship incomplete and still pass every local test, because `staging/` sits inside a repo
 * whose own `node_modules` silently satisfies the gap), and reading `cliEntry` from
 * `runtime-manifest.json` rather than hardcoding `dist/src/cli/main.js`.
 *
 * Two things are deliberately NOT carried over:
 * - Runner's `assertNodeMajorInSync()`, which pins a `TOVU_MIN_NODE_MAJOR` constant in Runner's own
 *   source. This shell spawns Electron's own Node (`ELECTRON_RUN_AS_NODE=1`), so there is no
 *   system-Node version to agree with.
 * - Runner's source `tovuDir` indirection — the source here IS this repo.
 *
 * ## Shape
 *
 * Every precondition, staging step and summary line lives in `../src/stage-payload-run.ts`, tested
 * there against real temporary trees; this file only binds the real filesystem, the
 * staging steps, the environment and the output streams.
 *
 * Usage: node scripts/stage-payload.ts [--repo-root <checkout>]   (default: this checkout)
 * Exit codes: 0 = payload and bundled npm staged; 1 = a precondition or staged-tree check refused.
 */
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, unlinkSync } from "node:fs";
import path from "node:path";
import { createNodePackagingFilesystem, diskBytes, stagePayloadFiles, stripNonRuntimeFiles } from "@jini-ai/devops/packaging/electron";
import { fileURLToPath } from "node:url";

import { assertDistImportsDeclared } from "../src/dist-import-check.ts";
import {
  assertClosureComplete,
  declaredDependencies,
  ensurePtyHelpersExecutable,
  findPackageDir,
  installElectronDist,
  newestMtime,
  pruneNativePrebuilds,
  STAGED_SHELLS,
  stageBundledNpm,
  stageDir,
  stageTransitiveDependencies,
  SOURCE_MAP_KEEP_SCOPES,
} from "../src/stage-payload-lib.ts";
import { stagePayloadCli } from "../src/stage-payload-run.ts";

const packagingFs = createNodePackagingFilesystem({});

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

process.exitCode = stagePayloadCli({ argv: process.argv.slice(2), desktopDir, ports: {
  fs: { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, unlinkSync },
  steps: {
    declaredDependencies,
    stagePayloadFiles: ({ repoRoot, outDir }) => stagePayloadFiles({ repoRoot, outDir, fs: packagingFs,
      relativePaths: ["package.json", "dist", ...STAGED_SHELLS.map(shell => shell.relative)] }),
    stageDir, stageTransitiveDependencies, pruneNativePrebuilds,
    // Removes what the packaged app can never execute (declarations, most source maps, vitest coverage
    // reports: roughly a third of the staged node_modules). `outDir` is the staging output, NEVER the
    // repo's own node_modules: stripping declarations there would break the next typecheck. Coverage
    // reports are present because pnpm-linked local Jini checkouts stage whole, not as tarballs.
    stripNonRuntimeFiles: ({ outDir }) => stripNonRuntimeFiles({ outDir, keepScopes: SOURCE_MAP_KEEP_SCOPES, fs: packagingFs }),
    assertClosureComplete, assertDistImportsDeclared, stageBundledNpm, ensurePtyHelpersExecutable,
    findPackageDir, installElectronDist, diskBytes: ({ abs }) => diskBytes({ absolutePath: abs, fs: packagingFs }), newestMtime,
  },
  shells: STAGED_SHELLS,
  env: process.env,
  host: process,
  stdout: process.stdout,
  stderr: process.stderr,
} });
