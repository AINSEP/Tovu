#!/usr/bin/env node
/**
 * @file The single-jini gate (registered in `quality-gates.json`): fails when any `@jini-ai/*`
 * package exists at more than one real path across the repo's single install (the root plus its
 * workspace members). The rule and why lives in `src/duplicate-package-instances.ts`; this file
 * only wires the repo root and turns the result into an exit code.
 *
 * The usual cause on a developer machine is an `apps/desktop/node_modules` left over from before
 * apps/desktop became a root workspace (2026-11-29), so the hint names that cleanup.
 *
 * Usage: node scripts/check-single-jini.ts
 * Exit codes: 0 = one copy of every package. 1 = a duplicate (each named with its paths), or a
 *             failure to read the install.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

import { duplicatePackageInstances, workspaceInstallRoots, type PackageInstances } from "../src/duplicate-package-instances.ts";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** Where the check writes; production wires `process.stdout`/`process.stderr`. */
interface CheckOutput {
  out: (text: string) => void;
  err: (text: string) => void;
}

/** Duplicates under the real repo's single install. */
function repoDuplicates(): PackageInstances[] {
  return duplicatePackageInstances({ roots: workspaceInstallRoots({ root: REPO_ROOT }), scope: "@jini-ai" });
}

/** One duplicate as an indented block of repo-relative paths. */
function describe({ duplicate, root }: { duplicate: PackageInstances; root: string }): string {
  const lines = duplicate.paths.map((p) => "      " + (path.relative(root, p) || ".") + "\n");
  return `  - ${duplicate.name}\n${lines.join("")}`;
}

/**
 * The whole check over its effects: finding duplicates, and writing the verdict.
 * @returns the exit code: 0 clean, 1 for any duplicate or a failure to read the install.
 */
function runSingleJiniCheck({ findDuplicates, root, out, err }: CheckOutput & { findDuplicates: () => PackageInstances[]; root: string }): number {
  try {
    const duplicates = findDuplicates();
    if (duplicates.length === 0) {
      out("check-single-jini: OK — one copy of every @jini-ai/* package\n");
      return 0;
    }
    err("check-single-jini: these @jini-ai/* packages are installed more than once, so desktop and website code would load two module instances:\n");
    for (const duplicate of duplicates) err(describe({ duplicate, root }));
    err("Fix: delete the stale copies (usually `rm -rf apps/desktop/node_modules`) and run `npm install` at the repo root.\n");
    return 1;
  } catch (error) {
    err(`check-single-jini: could not read the install: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

/** Run only when this file IS the process, never when a test imports it. */
if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = runSingleJiniCheck({
    findDuplicates: repoDuplicates,
    root: REPO_ROOT,
    out: process.stdout.write.bind(process.stdout),
    err: process.stderr.write.bind(process.stderr),
  });
}

export { repoDuplicates, runSingleJiniCheck };
