/**
 * @file END-TO-END tests for `scripts/hooks/pre-push`'s decision to run or skip the desktop gates.
 *
 * Every case runs the REAL hook with bash inside a throwaway repo that has a bare "origin", feeding
 * it the same `<local ref> <local sha> <remote ref> <remote sha>` lines git writes to a pre-push
 * hook's stdin. The repo's `apps/desktop/package.json` defines `gates` as an echo of a marker, so
 * "the gates ran" is observable without electron or the real gate suite.
 *
 * The case that motivated this file: a NEW branch has no @{push}, and the hook used to treat that
 * as "desktop changed" — so every new per-lot branch pushed from a cloud container (no electron)
 * was blocked by gates that could not run there.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HOOK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "hooks", "pre-push");
const ZERO = "0".repeat(40);
const GATES_RAN = "GATES-RAN-MARKER";

/** Environment for child git/bash: no GIT_* leaking in when these tests themselves run from a hook. */
const childEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));

/** Runs git in `cwd` with a fixed identity and no hooks, throwing on a non-zero exit. */
function git(cwd: string, ...args: string[]): string {
  const result = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args],
    { cwd, encoding: "utf8", env: childEnv }
  );
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

/** Writes `file` (relative to `work`) and commits it, returning the new HEAD sha. */
function commitFile(work: string, file: string, content: string): string {
  mkdirSync(path.dirname(path.join(work, file)), { recursive: true });
  writeFileSync(path.join(work, file), content);
  git(work, "add", "--", file);
  git(work, "commit", "-q", "-m", `edit ${file}`);
  return git(work, "rev-parse", "HEAD");
}

/** A work repo whose `main` is already pushed to a bare origin, plus a cleanup function. */
function makeRepo(): { work: string; cleanup: () => void } {
  const root = mkdtempSync(path.join(os.tmpdir(), "tovu-prepush-"));
  const bare = path.join(root, "origin.git");
  const work = path.join(root, "work");
  git(root, "init", "-q", "--bare", bare);
  git(root, "init", "-q", "-b", "main", work);
  commitFile(work, "README.md", "base\n");
  commitFile(work, "apps/desktop/package.json", JSON.stringify({ scripts: { gates: `echo ${GATES_RAN}` } }));
  git(work, "remote", "add", "origin", bare);
  git(work, "push", "-q", "origin", "main");
  return { work, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/** Runs the real hook in `work` with `stdin` as git's ref lines; status is read off the child directly. */
function runHook(work: string, stdin: string): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync("bash", [HOOK, "origin", path.join(work, "..", "origin.git")], {
    cwd: work,
    input: stdin,
    encoding: "utf8",
    env: childEnv,
  });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

test("a NEW branch with no apps/desktop changes skips the gates", () => {
  const { work, cleanup } = makeRepo();
  try {
    git(work, "checkout", "-q", "-b", "lot-1");
    const sha = commitFile(work, "README.md", "lot change\n");
    const { status, stdout } = runHook(work, `refs/heads/lot-1 ${sha} refs/heads/lot-1 ${ZERO}\n`);
    assert.equal(status, 0);
    assert.match(stdout, /skipping desktop gates/);
    assert.doesNotMatch(stdout, new RegExp(GATES_RAN));
  } finally {
    cleanup();
  }
});

test("a NEW branch that changes apps/desktop runs the gates", () => {
  const { work, cleanup } = makeRepo();
  try {
    git(work, "checkout", "-q", "-b", "lot-2");
    const sha = commitFile(work, "apps/desktop/src/x.ts", "export {};\n");
    const { status, stdout } = runHook(work, `refs/heads/lot-2 ${sha} refs/heads/lot-2 ${ZERO}\n`);
    assert.equal(status, 0);
    assert.match(stdout, new RegExp(GATES_RAN));
  } finally {
    cleanup();
  }
});

test("a NEW branch that changes only eslint.config.mjs runs the gates, matching the workflow filter", () => {
  const { work, cleanup } = makeRepo();
  try {
    git(work, "checkout", "-q", "-b", "lot-3");
    const sha = commitFile(work, "eslint.config.mjs", "export default [];\n");
    const { stdout } = runHook(work, `refs/heads/lot-3 ${sha} refs/heads/lot-3 ${ZERO}\n`);
    assert.match(stdout, new RegExp(GATES_RAN));
  } finally {
    cleanup();
  }
});

test("an EXISTING branch keeps its behaviour: skip without desktop changes, gates with them", () => {
  const { work, cleanup } = makeRepo();
  try {
    const remoteSha = git(work, "rev-parse", "origin/main");
    const plainSha = commitFile(work, "README.md", "more\n");
    const skipped = runHook(work, `refs/heads/main ${plainSha} refs/heads/main ${remoteSha}\n`);
    assert.equal(skipped.status, 0);
    assert.match(skipped.stdout, /skipping desktop gates/);

    const desktopSha = commitFile(work, "apps/desktop/src/y.ts", "export {};\n");
    const gated = runHook(work, `refs/heads/main ${desktopSha} refs/heads/main ${remoteSha}\n`);
    assert.match(gated.stdout, new RegExp(GATES_RAN));
  } finally {
    cleanup();
  }
});

test("deleting a remote branch skips the gates", () => {
  const { work, cleanup } = makeRepo();
  try {
    const remoteSha = git(work, "rev-parse", "origin/main");
    const { status, stdout } = runHook(work, `(delete) ${ZERO} refs/heads/old-lot ${remoteSha}\n`);
    assert.equal(status, 0);
    assert.match(stdout, /skipping desktop gates/);
  } finally {
    cleanup();
  }
});

test("a NEW branch with no remote-tracking refs to compare against fails safe and runs the gates", () => {
  const { work, cleanup } = makeRepo();
  try {
    git(work, "update-ref", "-d", "refs/remotes/origin/main");
    git(work, "checkout", "-q", "-b", "lot-4");
    const sha = commitFile(work, "README.md", "no base\n");
    const { stdout } = runHook(work, `refs/heads/lot-4 ${sha} refs/heads/lot-4 ${ZERO}\n`);
    assert.match(stdout, new RegExp(GATES_RAN));
  } finally {
    cleanup();
  }
});

test("a failing gate still aborts the push with a non-zero exit", () => {
  const { work, cleanup } = makeRepo();
  try {
    commitFile(work, "apps/desktop/package.json", JSON.stringify({ scripts: { gates: "exit 1" } }));
    git(work, "checkout", "-q", "-b", "lot-5");
    const sha = git(work, "rev-parse", "HEAD");
    const { status } = runHook(work, `refs/heads/lot-5 ${sha} refs/heads/lot-5 ${ZERO}\n`);
    assert.equal(status, 1);
  } finally {
    cleanup();
  }
});

// 2026-11-28: tovu-2a pushed 937dbd77aa from a checkout at c91a325. The hook gated the checked-out
// tree, passed, and CI's gates then failed on the pushed commit. Gating a different tree proves nothing.
test("pushing gated changes from a commit other than the checked-out HEAD refuses instead of gating the wrong tree", () => {
  const { work, cleanup } = makeRepo();
  try {
    git(work, "checkout", "-q", "-b", "lot-6");
    const sha = commitFile(work, "apps/desktop/src/y.ts", "export {};\n");
    git(work, "checkout", "-q", "main");
    const { status, stdout, stderr } = runHook(work, `refs/heads/lot-6 ${sha} refs/heads/lot-6 ${ZERO}\n`);
    assert.equal(status, 1);
    assert.doesNotMatch(stdout, new RegExp(GATES_RAN));
    assert.match(stderr, new RegExp(`pushed commit ${sha.slice(0, 10)} is not the checked-out HEAD`));
  } finally {
    cleanup();
  }
});

for (const change of ["unstaged", "staged", "untracked"] as const) {
  test(`a gated push refuses ${change} files before running gates`, () => {
    const { work, cleanup } = makeRepo();
    try {
      const sha = commitFile(work, "apps/desktop/scripts/gate-input.ts", "export {};\n");
      const file = change === "untracked" ? "packages/shared-input.ts" : "apps/desktop/scripts/gate-input.ts";
      mkdirSync(path.dirname(path.join(work, file)), { recursive: true });
      writeFileSync(path.join(work, file), "export const localFix = true;\n");
      if (change === "staged") git(work, "add", "--", file);
      const result = runHook(work, `refs/heads/main ${sha} refs/heads/main ${ZERO}\n`);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /uncommitted files.*desktop gates would test files outside the pushed commit/);
      assert.doesNotMatch(result.stdout, new RegExp(GATES_RAN));
    } finally {
      cleanup();
    }
  });
}

test("an uncommitted shared website input blocks desktop gates even outside the desktop tree", () => {
  const { work, cleanup } = makeRepo();
  try {
    commitFile(work, "apps/website/src/shared.ts", "export {};\n");
    const sha = commitFile(work, "apps/desktop/src/x.ts", "export {};\n");
    writeFileSync(path.join(work, "apps/website/src/shared.ts"), "export const localFix = true;\n");
    const result = runHook(work, `refs/heads/main ${sha} refs/heads/main ${ZERO}\n`);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /uncommitted files/);
    assert.doesNotMatch(result.stdout, new RegExp(GATES_RAN));
  } finally {
    cleanup();
  }
});

test("a gated push fails closed when Git cannot inspect checkout cleanliness", () => {
  const { work, cleanup } = makeRepo();
  try {
    const sha = commitFile(work, "apps/desktop/src/x.ts", "export {};\n");
    // HEAD remains readable, but status cannot read this index. Do not confuse failed inspection
    // with the empty output of a clean checkout.
    writeFileSync(path.join(work, ".git/index"), "invalid index\n");
    const result = runHook(work, `refs/heads/main ${sha} refs/heads/main ${ZERO}\n`);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /could not inspect checkout cleanliness/);
    assert.doesNotMatch(result.stdout, new RegExp(GATES_RAN));
  } finally {
    cleanup();
  }
});

for (const change of ["edit", "commit"] as const) {
  test(`a successful gate cannot approve a checkout changed by ${change} during the run`, () => {
    const { work, cleanup } = makeRepo();
    try {
      // A real child changes the fixture after the hook's initial checkout check.
      const edit = "printf 'changed during gates\\n' >> ../../README.md";
      const commit = "git -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false -c core.hooksPath=/dev/null commit -q -am gate-change";
      const gates = `echo ${GATES_RAN} && ${edit}${change === "commit" ? ` && ${commit}` : ""}`;
      const sha = commitFile(work, "apps/desktop/package.json", JSON.stringify({ scripts: { gates } }));
      const result = runHook(work, `refs/heads/main ${sha} refs/heads/main ${ZERO}\n`);
      assert.equal(result.status, 1);
      assert.match(result.stdout, new RegExp(GATES_RAN));
      assert.match(result.stderr, change === "commit" ? /HEAD changed while desktop gates ran/ : /uncommitted files/);
    } finally {
      cleanup();
    }
  });
}

test("ignored build output does not invalidate a clean gated push", () => {
  const { work, cleanup } = makeRepo();
  try {
    commitFile(work, ".gitignore", "apps/desktop/dist/\n");
    const sha = commitFile(work, "apps/desktop/src/x.ts", "export {};\n");
    mkdirSync(path.join(work, "apps/desktop/dist"));
    writeFileSync(path.join(work, "apps/desktop/dist/output.js"), "generated\n");
    const result = runHook(work, `refs/heads/main ${sha} refs/heads/main ${ZERO}\n`);
    assert.equal(result.status, 0);
    assert.match(result.stdout, new RegExp(GATES_RAN));
  } finally {
    cleanup();
  }
});

test("a desktop-free push still skips gates with unrelated uncommitted files", () => {
  const { work, cleanup } = makeRepo();
  try {
    const sha = commitFile(work, "README.md", "committed docs\n");
    writeFileSync(path.join(work, "README.md"), "local docs\n");
    const result = runHook(work, `refs/heads/main ${sha} refs/heads/main ${ZERO}\n`);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /skipping desktop gates/);
    assert.doesNotMatch(result.stdout, new RegExp(GATES_RAN));
  } finally {
    cleanup();
  }
});
