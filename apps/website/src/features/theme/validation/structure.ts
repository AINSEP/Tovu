import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { join, relative, sep } from "node:path";

import { GENERATED_THEME_DIRS, STATIC_PORTABILITY_INDEX_FILENAME, isSourceDirGeneratedConflict } from "../theme-file-policy.js";
import { TRASH_DIR_NAME } from "@jini-ai/cms/themes/layout";
import type { ThemeBuildInfo } from "../render-contract.js";
import type { ThemeValidationIssue } from "@jini-ai/cms/themes/manifest-v2";

/**
 * @file Package-tree shape checks: file-count/depth/size/symlink ceilings (every schema version),
 * plus the v2-strict "only approved invariant roots" rule (§3/§4 of `theme-authoring-guide-v2.md`).
 *
 * Runs its OWN bounded directory walk rather than reusing `theme-files.ts`'s `listThemeFiles` — that
 * helper requires its target to sit under a recognized, already-configured `themesRoot`
 * (`isRecognizedThemeRoot`), which is the right constraint for a LIVE theme's per-file read/write
 * surface but wrong here: `tovu theme validate <dir>` must work against an arbitrary directory (a
 * downloaded zip extracted to a temp folder, a theme mid-authoring outside any themes root at all)
 * before that directory has ever been installed anywhere. Mirrors the same bounds and the same
 * symlink-refusing discipline independently rather than relaxing the production helper's contract to
 * accommodate this.
 */

/** Matches `theme-files.ts`'s own ceilings (`MAX_LISTED_FILES`/`MAX_WALK_DEPTH`) — same order of
 * magnitude reasoning: a pathological package should fail loudly, not hang the validator. */
const MAX_PACKAGE_FILES = 4_000;
const MAX_PACKAGE_DEPTH = 16;
/** One file over 16 MiB is already rejected by `checkBuiltThemeConformance` for a compiled theme's
 * generated tree (`build-conformance.ts`'s `MAX_HASHED_FILE_BYTES`); applied here uniformly to every
 * tracked file in the package, authored or generated, compiled or not. */
const MAX_FILE_BYTES = 16 * 1024 * 1024;

/** Roots `theme-authoring-guide-v2.md` §3 approves at an authored v2 theme's top level. Anything else
 * present in a v2-strict validation is an unrecognized root file/folder. `screenshots` is real
 * author-owned marketing content, deliberately distinct from `assets/previews/`'s specific
 * marketplace-card-thumbnail purpose — see `theme-files.ts`'s own `isGeneratedThemePath` doc comment
 * for why it's already treated as first-class content elsewhere in this codebase; every real theme on
 * disk ships one. `index.html` (Milestone 5, 2026-08-18) is `static-portability-index.ts`'s generated
 * root output for a `static`-tier theme — same "approved but generated, never hand-authored" framing
 * as `preview/` (named by `theme-file-policy.ts`'s `STATIC_PORTABILITY_INDEX_FILENAME`, this list's sibling
 * concept for a single file rather than a whole directory), optional (a theme need not have one yet),
 * and not itself tier-gated here — a non-`static` theme simply never produces one, matching
 * `screenshots`/`templates`' own precedent of an approved root that's semantically tier-specific
 * without a dedicated structural rule enforcing that. */
const V2_APPROVED_ROOTS: ReadonlySet<string> = new Set([
  "theme.json",
  "tokens.json",
  "AGENTS.md",
  "LICENSE",
  "NOTICE.md",
  "assets",
  "screenshots",
  "css",
  "render",
  "scripts",
  "ai",
  "locales",
  "tests",
  "package.json",
  STATIC_PORTABILITY_INDEX_FILENAME,
]);

/** Install-local metadata files a strict v2 structure check must NOT flag as unrecognized — they are
 * never part of the manifest/package a publisher authors, only what installing a copy adds alongside
 * it. Matched by exact name, not "any dotfile", so a real unexpected dotfile a package happens to ship
 * still gets flagged.
 *
 * `.tovu-lineage.json` was the theme marketplace's provenance sidecar (where a downloaded copy came
 * from). The marketplace and its `theme-lineage.ts` writer were deleted 2026-10-04 (fixture gone since
 * `8fb1f2fea`), but copies installed before then still carry the file, so it stays allowed here. Why it
 * was a sidecar and never a `theme.json` key (2026-08-18 schema decision): a strict v2 manifest schema
 * (`additionalProperties: false`) validates the RAW `theme.json`, so an unknown `lineage` key there
 * would fail validation even though `loadTheme()` never parsed it; a sibling file keeps install-local
 * metadata out of the publisher-facing manifest by construction. */
const INSTALL_LOCAL_FILES: ReadonlySet<string> = new Set([".tovu-lineage.json"]);

/** `tokens.<mode>.json` (e.g. `tokens.light.json`) — the one approved-root shape that isn't a fixed
 * literal name, so it needs a pattern rather than a set membership check. */
const TOKENS_MODE_FILE_PATTERN = /^tokens\.[a-z0-9-]+\.json$/;

function isApprovedV2Root({ name }: { name: string }, _optional = {}): boolean {
  return name === TRASH_DIR_NAME || V2_APPROVED_ROOTS.has(name) || INSTALL_LOCAL_FILES.has(name) || TOKENS_MODE_FILE_PATTERN.test(name);
}

export interface PackageWalkEntry {
  readonly relativePath: string;
  readonly absolutePath: string;
  // RESTORED (w2-206 cut): each file's checked size, needed by structure.test.ts.
  readonly sizeBytes: number;
}

interface PackageWalkResult {
  readonly files: readonly PackageWalkEntry[];
  readonly issues: readonly ThemeValidationIssue[];
}

/**
 * Walk a theme package directory, bounded and symlink-refusing. Never throws on a bad theme — a
 * ceiling breach, an oversized file, or a symlink is reported as an issue, not an exception, matching
 * every other check module's contract (`validate-theme-package.ts` aggregates issues, it never relies
 * on a check module throwing).
 *
 * @complexity O(n) in the package's own file count, bounded by {@link MAX_PACKAGE_FILES}.
 */
/** One directory entry's full disposition during `walkThemePackage`'s walk: records a symlink
 * rejection or a found file directly (mutating `files`/`issues`), and reports where to recurse for
 * a directory. Pulled the WHOLE loop body out of `walk` — not just its most-nested branch — because
 * cognitive complexity charges a nesting bonus per structure: the same ifs sitting one (or two, for
 * the file-size check) levels inside `walk`'s own `for` loop cost far more there than they do at a
 * function's own top level (the same lesson `build-conformance.ts`'s `walk` needed today). */
function visitPackageEntry(
  {
    dir,
    name,
    base,
    files,
    issues,
  }: {
    dir: string;
    name: string;
    base: string;
    files: PackageWalkEntry[];
    issues: ThemeValidationIssue[];
  },
  _optional = {}
): { recurseInto: string } | undefined {
  const full = join(dir, name);
  // lstatSync, NEVER statSync — statSync follows the link, so a circular symlink (a -> b -> a) makes
  // it throw ELOOP straight out of this "never throws" validator, and a broken (dangling-target) link
  // makes it return `undefined` here, silently skipping the very entry `structure-symlink-forbidden`
  // exists to catch. lstatSync reports the link itself, never its target, so `isSymbolicLink()` below
  // catches every shape uniformly — normal, broken, or circular — before any call that would follow it.
  const stat = lstatSync(full, { throwIfNoEntry: false });
  if (!stat) return undefined;

  const relPath = relative(base, full).split(sep).join("/");
  if (stat.isSymbolicLink()) {
    issues.push({ ruleId: "structure-symlink-forbidden", message: `'${relPath}' is a symlink, which a theme package must not contain`, path: relPath });
    return undefined;
  }
  // Recovery bytes are not live package markup; retain the symlink refusal above this boundary.
  if (stat.isDirectory()) return relPath === TRASH_DIR_NAME ? undefined : { recurseInto: full };
  if (stat.isFile()) {
    if (stat.size > MAX_FILE_BYTES) {
      issues.push({ ruleId: "structure-max-file-size", message: `'${relPath}' is ${stat.size} bytes, exceeding the ${MAX_FILE_BYTES}-byte per-file ceiling`, path: relPath });
    }
    files.push({ relativePath: relPath, absolutePath: full, sizeBytes: stat.size });
  }
  return undefined;
}

export function walkThemePackage(
  required: { themeDir: string },
  _optional: Record<string, never> = {}
): PackageWalkResult {
  const { themeDir } = required;
  const files: PackageWalkEntry[] = [];
  const issues: ThemeValidationIssue[] = [];
  let truncated = false;

  // Real-path the ROOT once before walking, then compare every descendant's realpath against THAT —
  // never against a non-realpathed `full`. `os.tmpdir()` (every fixture in this validator's own test
  // suite) resolves through a symlink on macOS (`/tmp` -> `/private/tmp`), so comparing an entry's
  // realpath to its own non-realpathed path would flag every single file as a symlink, not just real
  // ones. Same fix `theme-files.ts`'s `listThemeFiles` already applies (`const base =
  // realpathSync(themeDir)`) — mirrored here rather than rediscovered differently.
  const base = realpathSync(themeDir);

  const walk = ({ dir, depth }: { dir: string; depth: number }, _optional = {}): void => {
    if (truncated) return;
    if (depth > MAX_PACKAGE_DEPTH) {
      issues.push({ ruleId: "structure-max-depth", message: `package exceeds the ${MAX_PACKAGE_DEPTH}-directory depth ceiling under '${relative(base, dir)}'` });
      return;
    }
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch (err) {
      issues.push({ ruleId: "structure-unreadable-dir", message: `cannot read directory '${relative(base, dir)}': ${(err as Error).message}` });
      return;
    }
    for (const name of entries) {
      if (files.length >= MAX_PACKAGE_FILES) {
        truncated = true;
        issues.push({ ruleId: "structure-max-files", message: `package exceeds the ${MAX_PACKAGE_FILES}-file ceiling` });
        return;
      }
      const next = visitPackageEntry({ dir, name, base, files, issues });
      if (next) walk({ dir: next.recurseInto, depth: depth + 1 });
    }
  };
  walk({ dir: base, depth: 0 });

  return { files, issues };
}

/**
 * v2-strict-only: every top-level entry of the package must be one of §3's approved invariant roots
 * (or an install-local sidecar file). A no-op for a v1-shaped theme — v1's real, flat `pages/`/`css/`/
 * `js/`/root-`.html` layout is intentionally NOT re-validated here; changing what v1 themes are
 * allowed to contain is out of scope for this validator (see this file's own header).
 */
export function checkApprovedRoots(
  required: { themeDir: string },
  _optional: Record<string, never> = {}
): ThemeValidationIssue[] {
  const { themeDir } = required;
  const issues: ThemeValidationIssue[] = [];
  let entries: string[];
  try {
    entries = readdirSync(themeDir);
  } catch (err) {
    return [{ ruleId: "structure-unreadable-dir", message: `cannot read theme directory: ${(err as Error).message}` }];
  }
  for (const name of entries) {
    if (!isApprovedV2Root({ name })) {
      issues.push({
        ruleId: "structure-unapproved-root",
        message: `'${name}' is not an approved schema v2 root (theme-authoring-guide-v2.md §3) — approved roots are: ${[...V2_APPROVED_ROOTS].join(", ")}`,
        path: name,
      });
    }
  }
  return issues;
}

/**
 * A compiled theme's `sourceDir` must be canonical (no `.`/`..`), contained inside the package (never
 * absolute, never escaping via traversal), non-root, non-symlinked, and disjoint from EVERY reserved
 * root — not just `preview/` (the Milestone-1 narrow fix this generalizes). `isSourceDirGeneratedConflict`
 * already covers the generated-directory half (`GENERATED_THEME_DIRS`, currently `["preview"]`); this
 * adds the v2-strict half — a `sourceDir` naming (or nesting inside, or being an ancestor of) one of
 * §3's OTHER invariant roots (`css`, `render`, `scripts`, `assets`, `ai`, `locales`, `tests`) is just
 * as much a collision as naming `preview` is: a `sourceDir: "css"` would make the generated
 * `css/theme.css` indistinguishable from hand-authored source the same way `sourceDir: "preview"`
 * made generated preview output indistinguishable from source.
 *
 * v2-strict only, deliberately — `loadTheme()`'s own production enforcement
 * (`isSourceDirGeneratedConflict`, `theme.ts`) stays exactly as narrow as Milestone 1 left it
 * (`GENERATED_THEME_DIRS` only); widening what an EXISTING v1 compiled theme's `sourceDir` may name
 * is a live-behavior change this validator does not make on its own.
 */
/** The escapes-check and the root-check together: both reject `build.sourceDir` outright (the
 * caller reports just that one issue and stops), so both live in one function returning either the
 * normalized path or the single issue to report — one `if` at the call site instead of two. */
function normalizeSourceDirOrIssue(
  { sourceDir }: { sourceDir: string },
  _optional = {}
): { normalized: string } | { issue: ThemeValidationIssue } {
  if (sourceDir.startsWith("/") || sourceDir.includes("..")) {
    return {
      issue: { ruleId: "structure-sourcedir-escapes", message: `build.sourceDir '${sourceDir}' must be a relative, contained path (no leading '/', no '..')` },
    };
  }
  const withoutPrefix = sourceDir.replace(/^\.\/+/, "");
  let end = withoutPrefix.length;
  while (end > 0 && withoutPrefix[end - 1] === "/") end--;
  const normalized = withoutPrefix.slice(0, end);
  if (normalized === "" || normalized === ".") {
    return { issue: { ruleId: "structure-sourcedir-root", message: "build.sourceDir must not be the theme root itself" } };
  }
  return { normalized };
}

/** v2-strict only: does `normalized`'s first path segment collide with one of §3's OTHER invariant
 * roots (not `package.json`, and not a dotted `tokens.<mode>.json`-style pattern entry)? */
function checkSourceDirRootConflict(
  { sourceDir, normalized }: { sourceDir: string; normalized: string },
  _optional = {}
): ThemeValidationIssue | undefined {
  const firstSegment = normalized.split("/")[0] ?? "";
  const otherReservedRoots = [...V2_APPROVED_ROOTS].filter((root) => root !== "package.json" && !root.includes("."));
  if (!otherReservedRoots.includes(firstSegment)) return undefined;
  return {
    ruleId: "structure-sourcedir-root-conflict",
    message: `build.sourceDir '${sourceDir}' collides with the approved invariant root '${firstSegment}' — a schema v2 package's generated tree and its sourceDir must be fully disjoint`,
  };
}

/**
 * `build.source: "compiled"`'s `sourceDir` containment rule: the generated-dir-conflict check
 * (`isSourceDirGeneratedConflict`) always runs; `checkSourceDirRootConflict` is v2-strict only.
 *
 * `schemaVersion` is typed as the literal `2`, not `1 | 2`, even though `ValidateThemePackageResult`
 * elsewhere in this feature carries a genuine `1 | 2` (a v1-shaped package is real and validated —
 * see `validate-theme-package.ts`'s `runV1FallbackCheck`). Traced exhaustively: every real call site
 * in this repo, including `migrate-theme.ts`'s staging-verification pass (which validates the
 * MIGRATED v2 output, not the v1 source), reaches this function only through
 * `checkV2BuildContainment`, which hardcodes `2`. A v1 package's `build.sourceDir` is never routed
 * through this check at all — `runV1FallbackCheck` defers entirely to `loadTheme()`'s own build
 * validation instead. So `schemaVersion: 1` was never reachable here, and the type now says so.
 */
export function checkSourceDirContainment(
  required: { build: Pick<ThemeBuildInfo, "source" | "sourceDir">; schemaVersion: 2 },
  _optional: Record<string, never> = {}
): ThemeValidationIssue[] {
  const { build, schemaVersion } = required;
  if (build.source !== "compiled" || !build.sourceDir) return [];

  const resolved = normalizeSourceDirOrIssue({ sourceDir: build.sourceDir });
  if ("issue" in resolved) return [resolved.issue];
  const { normalized } = resolved;

  const issues: ThemeValidationIssue[] = [];
  if (isSourceDirGeneratedConflict({ sourceDir: normalized })) {
    issues.push({
      ruleId: "structure-sourcedir-generated-conflict",
      message: `build.sourceDir '${build.sourceDir}' must not name or contain a reserved generated directory (${GENERATED_THEME_DIRS.join(", ")})`,
    });
  }
  if (schemaVersion === 2) {
    const rootConflict = checkSourceDirRootConflict({ sourceDir: build.sourceDir, normalized });
    if (rootConflict) issues.push(rootConflict);
  }
  return issues;
}
