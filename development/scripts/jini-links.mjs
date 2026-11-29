/**
 * What `link-jini.mjs` links and `unlink-jini.mjs` unlinks, in one place so the two can never
 * disagree about which consumers or which packages are involved.
 *
 * Per consumer (the repo root plus every directory under `apps/`) the package set is its direct
 * `@jini-ai/*` dependencies plus every `@jini-ai/*` npm installed there transitively. A consumer
 * with no direct `@jini-ai/*` dependency is left out entirely.
 *
 * The apps are discovered, not listed: a hard-coded list silently skipped `apps/desktop` once, so
 * its gates ran against registry copies of `@jini-ai/*` and failed with
 * `ERR_PACKAGE_PATH_NOT_EXPORTED`, and any app added later would have repeated that.
 *
 * An app that is a root workspace member (apps/desktop) has no install of its own: npm hoists its
 * `@jini-ai/*` deps into the ROOT node_modules, so they are linked there. Linking them again
 * under the member would recreate the second module instance the single install removed. Only
 * what npm had to nest under the member (a version conflict) is linked in place, and the member
 * is marked `workspaceMember` so unlink-jini restores it with the root install, not its own.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(__dirname, "..", "..");
export const stateFile = path.join(repoRoot, "development", ".jini-link-state.json");

/** The repo root plus every `apps/<name>` that has a `package.json`, in name order. */
function consumerDirs({ root }) {
  const appsDir = path.join(root, "apps");
  const apps = readdirSync(appsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(path.join(appsDir, entry.name, "package.json")))
    .map((entry) => path.join(appsDir, entry.name))
    .sort();
  return [root, ...apps];
}

function readManifest(dir) {
  return JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
}

/** Absolute dirs the root `workspaces` field names: exact entries plus `<dir>/*` globs. */
function workspaceMemberDirs({ root }) {
  const { workspaces = [] } = readManifest(root);
  const patterns = Array.isArray(workspaces) ? workspaces : (workspaces.packages ?? []);
  return new Set(patterns.flatMap((pattern) => {
    if (!pattern.endsWith("/*")) return [path.join(root, pattern)];
    const parent = path.join(root, pattern.slice(0, -2));
    if (!existsSync(parent)) return [];
    return readdirSync(parent, { withFileTypes: true }).filter((entry) => entry.isDirectory())
      .map((entry) => path.join(parent, entry.name));
  }));
}

function jiniDepsOf(consumerDir) {
  const pkg = readManifest(consumerDir);
  const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
  return Object.keys(allDeps)
    .filter((name) => name.startsWith("@jini-ai/"))
    .map((name) => name.slice("@jini-ai/".length));
}

function installedJiniPackagesIn(scopeDir) {
  try {
    return readdirSync(scopeDir).filter((name) => !name.startsWith("."));
  } catch {
    return [];
  }
}

function consumerAt({ dir, direct, workspaceMember }) {
  const scopeDir = path.join(dir, "node_modules", "@jini-ai");
  const names = [...new Set([...direct, ...installedJiniPackagesIn(scopeDir)])].sort();
  return { dir, scopeDir, direct, names, workspaceMember };
}

/**
 * `{ dir, scopeDir, direct, names, workspaceMember }` per consumer: the root (its own direct deps
 * plus every workspace member's), each non-member app with a direct `@jini-ai/*` dependency, and
 * each member app that has nested `@jini-ai/*` copies of its own.
 */
export function jiniConsumers({ root }, _optional = {}) {
  const members = workspaceMemberDirs({ root });
  const [, ...apps] = consumerDirs({ root });
  const hoisted = apps.filter((dir) => members.has(dir)).flatMap(jiniDepsOf);
  const rootConsumer = consumerAt({ dir: root, direct: [...new Set([...jiniDepsOf(root), ...hoisted])], workspaceMember: false });
  const appConsumers = apps.map((dir) => members.has(dir)
    ? consumerAt({ dir, direct: [], workspaceMember: true })
    : consumerAt({ dir, direct: jiniDepsOf(dir), workspaceMember: false }));
  return [rootConsumer, ...appConsumers]
    .filter((consumer) => (consumer.workspaceMember ? consumer.names.length > 0 : consumer.direct.length > 0));
}
