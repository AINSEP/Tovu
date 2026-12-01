import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Every file under `dir`, as `/`-separated paths relative to it. Shared by {@link syncThemeOriginals}'s
 * own tests and the drift canary so both compare generated output the same way discovery-order issues
 * cannot mask a difference (a missing or extra file, not just a byte mismatch).
 *
 * @param dir - Absolute path to a folder. Returns `[]` for a folder that does not exist, matching
 * "diff against nothing" rather than throwing.
 * @complexity O(f) in `dir`'s entry count — one `readdir` per directory, no file reads.
 */
export function relativeFilePaths({ dir }: { dir: string }, _optional = {}): string[] {
  if (!existsSync(dir)) return [];
  const walk = ({ current, prefix }: { current: string; prefix: string }, _optional = {}): string[] =>
    readdirSync(current, { withFileTypes: true }).flatMap((entry) => {
      const relativePath = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      return entry.isDirectory() ? walk({ current: join(current, entry.name), prefix: relativePath }) : [relativePath];
    });
  return walk({ current: dir, prefix: "" }).sort();
}

/**
 * Whether two folders hold the same set of files with byte-identical contents. Shared by
 * {@link syncThemeOriginals}'s own tests and the drift canary (regenerate-and-diff) for the exact
 * comparison both need: not just "same file list" and not just "same bytes for files present on both
 * sides", but both together, named separately, so a caller reporting a mismatch can say which kind it
 * is.
 *
 * @param aDir - First folder.
 * @param bDir - Second folder.
 * @returns `added` (in `aDir` only), `removed` (in `bDir` only), `changed` (present on both sides with
 * different bytes) — all empty iff the two folders are identical.
 * @complexity O(f) directory-listing calls plus O(bytes shared by both sides) file reads.
 */
export function diffThemeFolders({ aDir, bDir }: { aDir: string; bDir: string }, _optional = {}): { added: string[]; removed: string[]; changed: string[] } {
  const aPaths = relativeFilePaths({ dir: aDir });
  const bPaths = relativeFilePaths({ dir: bDir });
  const aSet = new Set(aPaths);
  const bSet = new Set(bPaths);

  const added = aPaths.filter((p) => !bSet.has(p));
  const removed = bPaths.filter((p) => !aSet.has(p));
  const changed = aPaths.filter(
    (p) => bSet.has(p) && !readFileSync(join(aDir, p)).equals(readFileSync(join(bDir, p)))
  );

  return { added, removed, changed };
}
