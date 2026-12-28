import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { MAX_WALK_DEPTH, isRecognizedThemeRoot, ThemePathError } from "./theme-files.js";


/** Ceiling on one `theme_list_files` walk, so a pathological folder cannot produce an unbounded response. */
export const MAX_LISTED_FILES = 2_000;

/** One walk's accumulator: what was kept, and whether a limit left something out. */
type ThemeWalk = { base: string; found: string[]; depthCut: boolean; keep: (relativePath: string) => boolean };

/**
 * One directory entry's contribution to {@link walkThemeDir}'s file listing: skip symlinks entirely
 * (neither descended nor reported — see the caller's own header on why a link out of the folder can
 * neither enumerate nor leak anything beyond it), recurse into real subdirectories, and record real
 * files the caller wants (`walk.found` is mutated in place).
 */
function visitThemeDirEntry({ dir, name, depth, walk }: { dir: string; name: string; depth: number; walk: ThemeWalk }, _optional = {}): void {
  const full = join(dir, name);
  // lstatSync, NEVER statSync — statSync follows the link, so a circular symlink (a -> b -> a) made
  // it throw ELOOP straight out of `listThemeFiles`' own "throws only ThemePathError" contract (this
  // file's JSDoc on that function). lstatSync reports the link itself, never its target, so
  // `isSymbolicLink()` below catches every shape uniformly — normal, broken, or circular — before any
  // call that would follow it, so a symlink is neither descended nor reported as a file. Matches the
  // identical fix in `validation/structure.ts`'s `visitPackageEntry`.
  const stat = lstatSync(full, { throwIfNoEntry: false });
  if (!stat) return;
  if (stat.isSymbolicLink()) return;
  if (stat.isDirectory()) walkThemeDir({ dir: full, depth: depth + 1, walk });
  else if (stat.isFile()) {
    const relativePath = relative(walk.base, full).split(sep).join("/");
    // Filtered here, not after the walk, so hidden files never use up the ceiling.
    if (walk.keep(relativePath)) walk.found.push(relativePath);
  }
}

/**
 * Descends real directories under `base` only, collecting relative file paths into `found`
 * (mutated in place), bounded by {@link MAX_WALK_DEPTH} and {@link MAX_LISTED_FILES}. Split from
 * {@link visitThemeDirEntry} so the loop itself carries none of the per-entry branching.
 * `found` keeps one file past the ceiling so the caller can tell a full list from a cut one.
 */
function walkThemeDir({ dir, depth, walk }: { dir: string; depth: number; walk: ThemeWalk }, _optional = {}): void {
  if (depth > MAX_WALK_DEPTH) {
    walk.depthCut = true;
    return;
  }
  if (walk.found.length > MAX_LISTED_FILES) return;
  const names = readdirSync(dir);
  // render/ goes first: a media folder can hold more files than the cap, and must not hide the theme's own pages.
  for (const name of depth === 0 ? [...names.filter(entry => entry === "render"), ...names.filter(entry => entry !== "render")] : names) {
    if (walk.found.length > MAX_LISTED_FILES) return;
    visitThemeDirEntry({ dir, name, depth, walk });
  }
}

/**
 * List a theme folder's regular files and say whether a limit left any out.
 *
 * Descends real directories only — a symlinked directory is not followed, so a
 * link out of the folder can neither enumerate nor leak anything beyond it.
 * Bounded by {@link MAX_LISTED_FILES} and {@link MAX_WALK_DEPTH}.
 *
 * @param required.themeDir - The theme's own folder.
 * @param required.themesRoot - The configured themes root, for the recognized-root check.
 * @param optional.keep - Which files belong in the list; applied before the ceiling.
 * @returns Relative paths, sorted, using `/` separators, and `truncated`.
 * @throws {ThemePathError} If the folder is not at a recognized theme root.
 * @complexity O(n) in the file count under the folder.
 */
export function listThemeFilesWithStatus(
  { themeDir, themesRoot }: { themeDir: string; themesRoot: string },
  { keep = () => true }: { keep?: (relativePath: string) => boolean } = {}
): { files: string[]; truncated: boolean } {
  if (!isRecognizedThemeRoot({ themeDir, themesRoot })) {
    throw new ThemePathError({ message: `theme folder '${themeDir}' is not under a recognized theme root` });
  }
  if (!existsSync(themeDir)) return { files: [], truncated: false };

  const walk: ThemeWalk = { base: realpathSync(themeDir), found: [], depthCut: false, keep };
  walkThemeDir({ dir: walk.base, depth: 0, walk });

  return { files: walk.found.slice(0, MAX_LISTED_FILES).sort(), truncated: walk.depthCut || walk.found.length > MAX_LISTED_FILES };
}

/** {@link listThemeFilesWithStatus} for callers that only need the paths. @complexity O(n). */
export function listThemeFiles(
  required: { themeDir: string; themesRoot: string },
  _optional: Record<string, never> = {}
): string[] {
  return listThemeFilesWithStatus(required).files;
}
