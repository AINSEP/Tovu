import { spawnSync } from "node:child_process";

/**
 * Read a ledger from the reviewed commit. A working-tree edit cannot grant its own allowance.
 * The CI event supplies the base explicitly, so an empty or unresolved ref must fail closed.
 * @param {{ root: string; file: string }} required
 * @param {{ baseRef?: string; runGit?: typeof spawnSync }} [optional]
 * @returns {unknown}
 */
export function debtAtBase({ root, file }, { baseRef = "HEAD", runGit = spawnSync } = {}) {
  /** @type {import("node:child_process").SpawnSyncOptionsWithStringEncoding} */
  const options = { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 };
  const commit = runGit("git", ["rev-parse", "--verify", "--end-of-options", baseRef + "^{commit}"], options);
  if (commit.status !== 0) throw new Error("Cannot resolve debt base " + (baseRef || "(empty)") + ".");
  const sha = commit.stdout.trim();
  const result = runGit("git", ["show", sha + ":" + file], options);
  if (result.status !== 0) throw new Error("Cannot read debt file " + file + " at " + sha + ".");
  try {
    return JSON.parse(result.stdout);
  } catch {
    throw new Error("Invalid JSON in debt file " + file + " at " + sha + ".");
  }
}
