import { spawnSync } from "node:child_process";

function git({ root, args }) {
  return spawnSync("git", args, { cwd: root, encoding: "utf8" });
}

/**
 * Mirrors Jini's Git reader. Tovu requires both tables to exist on the base, so a missing file
 * cannot turn a change into the first baseline. A zero push SHA uses the default branch.
 * @param {{ root: string; file: string }} required
 * @param {{ baseRef?: string; defaultRef?: string }} [optional]
 * @returns {{ ok: true; data: unknown } | { ok: false; problem: string }}
 */
export function debtAtBase({ root, file }, { baseRef = "HEAD", defaultRef = "refs/remotes/origin/HEAD" } = {}) {
  const ref = /^0{40}$/.test(baseRef) ? defaultRef : baseRef;
  const commit = git({ root, args: ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`] });
  if (commit.status !== 0) return { ok: false, problem: `Cannot resolve debt base ${ref} for ${file}` };

  const sha = commit.stdout.trim();
  const show = git({ root, args: ["show", `${sha}:${file}`] });
  if (show.status !== 0) return { ok: false, problem: `Cannot read ${file} from debt base ${sha}` };
  try {
    return { ok: true, data: JSON.parse(show.stdout) };
  } catch {
    return { ok: false, problem: `Invalid JSON in ${file} at debt base ${sha}` };
  }
}
