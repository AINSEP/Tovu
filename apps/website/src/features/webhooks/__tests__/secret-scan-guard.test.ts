import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  scanRepoForSecrets,
  scanGitHistoryForSecrets,
  isAllowlisted,
} from "../../../../../../development/scripts/check-secret-scan.js";
import { PEM_PATTERN_NAME, scanTextForSecrets } from "@jini-ai/diagnostics/redaction/secrets-only";

// Use a reviewed fixture that still matches a real scanner pattern; the deleted Google fixture
// never matched its exact-length pattern. Assemble the header to keep this test itself clean.
const reviewedFixture = {
  file: "ADS-memory/reports/swarm-consensus/offloads/2026-08-12-deploy/sonnet5-round3.md",
  patternName: PEM_PATTERN_NAME,
  value: ["-----BEGIN", "PRIVATE", "KEY-----"].join(" "),
};

/**
 * @file Two things, matching `seal-aad-invariant.test.ts`'s own split (see that file for why):
 *
 *  1. Parser-shape unit tests against synthetic text — including the exact-length trap the AIza
 *     format needs (see `secret-scan-guard.ts`'s header) and one positive/negative pair per vendor
 *     pattern.
 *
 *  2. A REAL regression test against the actual tracked repo, proving it is clean today (given the
 *     ALLOWLIST) and that this check genuinely goes RED on a real hit — verified by hand: staging a
 *     realistic-length fake credential in a tracked scratch file and re-running this exact check
 *     failed, naming that file and line, before the file was removed and unstaged. See this task's
 *     handoff for the pasted before/after run output; this test's job is to keep failing that way
 *     forever, not to re-prove it once by hand.
 *
 * None of the strings below are real credentials — every one is synthetic, built only to match the
 * vendor's real character alphabet and length so the regex is exercised correctly. This is the same
 * technique the real leaked fixture in `secret-sealer.aesgcm.test.ts` should have used from the
 * start (see that file's history for the fix).
 */

test("a Google AIza key of the real 39-char length is flagged", () => {
  const fakeKey = `AIza${"x".repeat(35)}`; // 39 chars total — the real fixed length
  const hits = scanTextForSecrets({ text: `const key = "${fakeKey}";` });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].patternName, "Google API key (AIza)");
});

test("EXACT-LENGTH TRAP: a longer valid-charset run than 39 chars is NOT flagged as a 39-char AIza key", () => {
  // This is the shape that would trip an unanchored `{35}` pattern — see the file header's
  // exact-length-trap note. All 44 characters are within AIza's valid charset.
  const longerRun = `AIza${"x".repeat(40)}`;
  assert.deepEqual(scanTextForSecrets({ text: `const key = "${longerRun}";` }), []);
});

test("an Anthropic-shaped fixture shorter than the real ~90+ char minimum is not flagged", () => {
  const shortFixture = `sk-ant-${"x".repeat(21)}`; // 28 chars total — this repo's real fixture length
  assert.deepEqual(scanTextForSecrets({ text: shortFixture }), []);
});

test("a real-length Anthropic key (90+ chars after sk-ant-) is flagged", () => {
  const realLength = `sk-ant-${"x".repeat(95)}`;
  const hits = scanTextForSecrets({ text: realLength });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].patternName, "Anthropic API key (sk-ant-)");
});

test("a GitHub classic PAT-shaped fixture shorter than 36 chars after ghp_ is not flagged", () => {
  assert.deepEqual(scanTextForSecrets({ text: `ghp_${"x".repeat(29)}` }), []); // this repo's real fixture length
});

test("a real-length GitHub classic PAT (exactly 36 chars after ghp_) is flagged", () => {
  const hits = scanTextForSecrets({ text: `ghp_${"x".repeat(36)}` });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].patternName, "GitHub personal access token (classic, ghp_)");
});

test("a GitHub fine-grained PAT-shaped fixture shorter than 80 chars is not flagged", () => {
  assert.deepEqual(scanTextForSecrets({ text: `github_pat_${"x".repeat(32)}` }), []); // this repo's real fixture length
});

test("remaining vendor formats are detected at their minimum length and reject one character less", () => {
  for (const [prefix, length, patternName] of [
    ["sk-", 40, "generic sk- secret key (OpenAI-shaped)"],
    ["gho_", 36, "GitHub OAuth token (gho_)"],
    ["github_pat_", 80, "GitHub fine-grained PAT"],
    ["fm2_", 20, "Fastmail app password (fm2_)"],
  ] as const) {
    const value = prefix + "x".repeat(length);
    assert.deepEqual(scanTextForSecrets({ text: `token="${value}"` }), [{ patternName, index: 7, value }]);
    assert.deepEqual(scanTextForSecrets({ text: prefix + "x".repeat(length - 1) }), [], patternName);
  }
});

test("an npm access token of the real length is flagged", () => {
  const hits = scanTextForSecrets({ text: `npm_${"x".repeat(36)}` });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].patternName, "npm access token");
});

test("an AWS access key ID is flagged", () => {
  const hits = scanTextForSecrets({ text: `AKIA${"Q".repeat(16)}` });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].patternName, "AWS access key ID");
});

test("a Slack token is flagged", () => {
  const hits = scanTextForSecrets({ text: `xoxb-${"1".repeat(20)}` });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].patternName, "Slack token");
});

test("a PEM private key block is flagged regardless of surrounding content", () => {
  // Assembled at runtime rather than written as a literal: a literal PEM header in this file
  // would be a tracked credential-shaped string, so the repo-wide scan below would flag this
  // very test and the suite could never go green. Concatenation keeps the assertion honest --
  // `scanTextForSecrets` still receives the exact byte sequence it must detect.
  const pemHeader = ["-----BEGIN", "PRIVATE", "KEY-----"].join(" ");
  const pemFooter = ["-----END", "PRIVATE", "KEY-----"].join(" ");
  const src = `${pemHeader}\nMIIEv...\n${pemFooter}`;
  const hits = scanTextForSecrets({ text: src });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].patternName, "PEM private key block");
});

test("ordinary opaque ids (uuids, long hex hashes) are never flagged", () => {
  const src = `id: "550e8400-e29b-41d4-a716-446655440000", sha: "${"a".repeat(64)}"`;
  assert.deepEqual(scanTextForSecrets({ text: src }), []);
});

test("REGRESSION: the real tracked repo has zero un-allowlisted credential-shaped strings today", () => {
  const violations = scanRepoForSecrets();
  assert.deepEqual(
    violations,
    [],
    `expected zero credential-shaped strings in tracked files, got: ${JSON.stringify(violations, null, 2)}`,
  );
});

/**
 * @file (continued) The scoping tests below close a gap a Codex adversarial review found on
 * 2026-09-03: `isAllowlisted` used to key only on (file, patternName). Once a file was allowlisted
 * for a pattern, ANY string matching that pattern anywhere in that file was silently allowed —
 * including a genuinely different, real secret added later. It now also requires the exact matched
 * value to equal the allowlisted one.
 */

test("ALLOWLIST SCOPING: the exact reviewed fixture value in its allowlisted (file, pattern) pair IS allowlisted", () => {
  assert.equal(
    isAllowlisted(reviewedFixture),
    true,
  );
});

test("ALLOWLIST SCOPING: a DIFFERENT value matching the same allowlisted (file, pattern) pair is NOT allowlisted", () => {
  // This is the exact gap the old (file, patternName)-only scoping had: a real credential added
  // later to an already-allowlisted file, matching the same pattern, used to pass silently.
  assert.equal(
    isAllowlisted({ ...reviewedFixture, value: ["-----BEGIN", "RSA PRIVATE", "KEY-----"].join(" ") }),
    false,
  );
});

test("ALLOWLIST SCOPING: the reviewed value is refused in a different file or pattern", () => {
  assert.equal(isAllowlisted({ ...reviewedFixture, file: "unreviewed.md" }), false);
  assert.equal(isAllowlisted({ ...reviewedFixture, patternName: "Google API key (AIza)" }), false);
});

/**
 * @file (continued) Closes a second gap from the same 2026-09-03 Codex adversarial review:
 * `scanRepoForSecrets` only ever looked at the current tip. A secret committed and later removed
 * in a subsequent commit was still fully recoverable via `git log`/`git show`, yet the guard
 * reported clean. `scanGitHistoryForSecrets` walks every blob reachable from any local branch/tag,
 * not just the tip, closing that gap.
 */

test("HISTORY SCANNING: a secret committed then removed in a later commit is still caught, even though the current tip is clean", () => {
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "secret-scan-guard-history-test-"));
  try {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: tmpRepo, encoding: "utf8" });
    git("init", "-q");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");

    const secretFile = path.join(tmpRepo, "leaked-credential.txt");
    const realLengthGithubPat = `ghp_${"a".repeat(36)}`; // real 36-char classic-PAT length after ghp_

    fs.writeFileSync(secretFile, `token = "${realLengthGithubPat}"\n`);
    git("add", "leaked-credential.txt");
    git("commit", "-q", "-m", "add credential");

    fs.writeFileSync(secretFile, `token = "revoked-and-removed"\n`);
    git("add", "leaked-credential.txt");
    git("commit", "-q", "-m", "remove credential");

    // The current tip is genuinely clean: the secret is gone from the working tree.
    const tipContent = fs.readFileSync(secretFile, "utf8");
    assert.equal(tipContent.includes(realLengthGithubPat), false);

    // But it is still fully recoverable from history, and this must catch it.
    const historyViolations = scanGitHistoryForSecrets({ repoRoot: tmpRepo });
    assert.deepEqual(
      historyViolations.map((v) => ({ file: v.file, patternName: v.patternName })),
      [{ file: "leaked-credential.txt", patternName: "GitHub personal access token (classic, ghp_)" }],
    );
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});

test("the real CLI succeeds on a clean repository and rejects text, binary and history-only leaks", (t) => {
  const repoRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "secret-scan-cli-")));
  t.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
  // Preserve the CLI's root-relative layout; copy today's source verbatim, with no test rewrite.
  const script = path.join(repoRoot, "development/scripts/check-secret-scan.ts");
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.copyFileSync(path.resolve(import.meta.dirname, "../../../../../../development/scripts/check-secret-scan.ts"), script);
  // Use the real built packages consumed by the copied scanner, keeping dependencies out of git.
  fs.symlinkSync(path.resolve("node_modules"), path.join(repoRoot, "node_modules"), "dir");
  fs.writeFileSync(path.join(repoRoot, ".gitignore"), "node_modules/\n");
  fs.writeFileSync(path.join(repoRoot, "package.json"), '{"type":"module"}');
  const allowlisted = path.join(repoRoot, "apps/admin/.certs.disabled/localhost-key.pem");
  fs.mkdirSync(path.dirname(allowlisted), { recursive: true });
  fs.writeFileSync(allowlisted, reviewedFixture.value);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" });
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  const commit = () => {
    git("add", ".");
    git("commit", "-q", "-m", "fixture");
  };
  const run = () => spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), script], { cwd: repoRoot, encoding: "utf8", timeout: 30_000, env: { ...process.env, TSX_TSCONFIG_PATH: path.resolve("apps/site-chat/tsconfig.json") } });
  commit();
  const clean = run();
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stdout, /OK: no credential-shaped string/);
  const secret = "ghp_" + "a".repeat(36);
  fs.writeFileSync(path.join(repoRoot, "leak.txt"), `ordinary text\ntoken="${secret}"\n`);
  fs.writeFileSync(path.join(repoRoot, "leak.db"), Buffer.concat([Buffer.from([0]), Buffer.from(secret)]));
  commit();
  const leaking = run();
  assert.equal(leaking.status, 1, leaking.stderr);
  assert.ok(leaking.stderr.includes("leak.txt:2 [GitHub personal access token (classic, ghp_)]"));
  assert.ok(leaking.stderr.includes("leak.db:binary [GitHub personal access token (classic, ghp_)]"));
  assert.equal(leaking.stderr.includes("localhost-key.pem"), false, "the reviewed exact allowlist pair is accepted");
  // Deleted reviewed fixtures still need their exemption when the scanner visits history.
  fs.rmSync(allowlisted);
  fs.writeFileSync(path.join(repoRoot, "leak.txt"), "removed");
  fs.writeFileSync(path.join(repoRoot, "leak.db"), "removed");
  commit();
  const historical = run();
  assert.equal(historical.status, 1, historical.stderr);
  assert.match(historical.stderr, /found in git history/);
  assert.equal(historical.stderr.includes("found in tracked files"), false);
  assert.ok(historical.stderr.includes("leak.txt:2 [GitHub personal access token (classic, ghp_)]"));
  assert.equal(historical.stderr.includes("localhost-key.pem"), false, "the deleted reviewed fixture is accepted in history");
});
