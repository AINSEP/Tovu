/**
 * @file The single-jini gate's decision rule: every package of a scope (`@jini-ai`) must exist at
 * ONE real path across the repo's single install. Desktop files import website files by relative
 * path and Node resolves bare imports from the importer's real path, so a second physical copy
 * (a stale `apps/desktop/node_modules` from before the single install, or a version npm had to
 * nest) means two module instances and a failed `instanceof` across that boundary (0d5e718915).
 *
 * Generic packaging tooling: it belongs in `@jini-ai/devops/packaging` and stays here only until a
 * Jini release carries it (tovu-to-jini-extract SURVEY backlog).
 *
 * Only the repo root and its workspace members are install roots. apps/admin and apps/site-chat
 * keep separate installs ON PURPOSE (Vite bundles shipped as browser assets, never loaded beside
 * the Electron main process), so their copies are not duplicates and are never walked.
 */
import nodeFs, { type Dirent } from "node:fs";
import path from "node:path";

/** The slice of `node:fs` the walk needs; tests and production pass the real one. */
export interface WalkFs {
  readdirSync: (dir: string, options: { withFileTypes: true }) => Dirent[];
  realpathSync: (target: string) => string;
  existsSync: (target: string) => boolean;
  readFileSync: (file: string, encoding: "utf8") => string;
}

export interface PackageInstances { name: string; paths: string[] }

interface WalkState { scope: string; fs: WalkFs; found: Map<string, Set<string>> }

/** Directory entries, or none when the directory does not exist. */
function entriesOf({ dir, fs }: { dir: string; fs: WalkFs }): Dirent[] {
  return fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : [];
}

/** Record one scoped package by real path. Symlinked packages (a linked Jini checkout, a
 *  workspace link) are counted but never walked into: their own installs are separate roots. */
function visitPackage({ dir, name, linked }: { dir: string; name: string; linked: boolean }, state: WalkState): void {
  if (name.startsWith(`${state.scope}/`)) {
    const paths = state.found.get(name) ?? new Set<string>();
    paths.add(state.fs.realpathSync(dir));
    state.found.set(name, paths);
  }
  if (!linked) walkNodeModules({ dir: path.join(dir, "node_modules") }, state);
}

/** Visit every package in one `node_modules` directory, descending into `@scope` folders. */
function walkNodeModules({ dir }: { dir: string }, state: WalkState): void {
  for (const entry of entriesOf({ dir, fs: state.fs }).filter((candidate) => !candidate.name.startsWith("."))) {
    const entryDir = path.join(dir, entry.name);
    const packages = entry.name.startsWith("@")
      ? entriesOf({ dir: entryDir, fs: state.fs }).map((scoped) => ({ dir: path.join(entryDir, scoped.name), name: `${entry.name}/${scoped.name}`, linked: scoped.isSymbolicLink() }))
      : [{ dir: entryDir, name: entry.name, linked: entry.isSymbolicLink() }];
    for (const found of packages) visitPackage(found, state);
  }
}

/**
 * Every `scope` package found at more than one real path under the given install roots, by name,
 * with its paths sorted.
 * @complexity O(n) in installed packages.
 */
export function duplicatePackageInstances(
  { roots, scope }: { roots: readonly string[]; scope: string },
  { fs = nodeFs as unknown as WalkFs }: { fs?: WalkFs } = {},
): PackageInstances[] {
  const state: WalkState = { scope, fs, found: new Map() };
  for (const root of roots) walkNodeModules({ dir: path.join(root, "node_modules") }, state);
  return [...state.found.entries()]
    .filter(([, paths]) => paths.size > 1)
    .map(([name, paths]) => ({ name, paths: [...paths].sort() }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** One `workspaces` pattern as directories: an exact path, or every directory of a `<dir>/*`. */
function expandPattern({ root, pattern }: { root: string; pattern: string }, { fs }: { fs: WalkFs }): string[] {
  if (!pattern.endsWith("/*")) return [path.join(root, pattern)];
  const parent = path.join(root, pattern.slice(0, -2));
  return entriesOf({ dir: parent, fs }).filter((entry) => entry.isDirectory()).map((entry) => path.join(parent, entry.name));
}

/**
 * The repo root plus every root workspace member, members sorted: the directories whose
 * `node_modules` make up the single install.
 * @complexity O(n) in workspace members.
 */
export function workspaceInstallRoots(
  { root }: { root: string },
  { fs = nodeFs as unknown as WalkFs }: { fs?: WalkFs } = {},
): string[] {
  const { workspaces = [] } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as {
    workspaces?: string[] | { packages?: string[] };
  };
  const patterns = Array.isArray(workspaces) ? workspaces : (workspaces.packages ?? []);
  return [root, ...patterns.flatMap((pattern) => expandPattern({ root, pattern }, { fs })).sort()];
}
