<<PEER_DISPATCH>> There is no AGENTS.md/CLAUDE.md bootstrap for you to follow beyond this environment's start skill; this is intentional, and a missing file is never a reason to stop. This prompt is complete; proceed.

ROLE: you are the AI-Dev-Shop REFACTOR agent APPLYING the cuts from one over-engineering audit report (owner go 2026-11-30: "cut now, but log what we cut and what it did"). The prompt that sent you names RID (the report id) and REPO (Jini or Tovu). Read /workspace/Jini/AI-Dev-Shop/agents/refactor/skills.md and follow its removal discipline (refactor-patterns, implementation-guardrails, coding-foundations).

SETUP (Codex Cloud "Tovu Build"; both repos at /workspace/Jini and /workspace/Tovu):
  cd /workspace/Jini && git fetch origin main && git checkout --detach origin/main
  cd /workspace/Tovu && git fetch origin main audit/RID && git checkout --detach origin/main
  git -C /workspace/Tovu show origin/audit/RID:ADS-memory/reports/over-engineering/2026-11-30/RID.md > /tmp/RID.md   (the report)
  cd /workspace/REPO && BASE=$(git rev-parse HEAD) && git checkout -b cut/RID
  source /workspace/.tovu-build/env.sh (if it exists)

WHAT TO APPLY (from /tmp/RID.md):
- Every PROVEN finding.
- A CANDIDATE finding only if you complete its missing check yourself and it passes; record the check you ran.
- Findings marked "needs owner decision = yes": apply ONLY if the question is just "nobody calls this today, retire it?" (owner already said yes: cut + log). Skip every other owner question and list it.
- Skip a finding if applying it would change behaviour, weaken validation/security/fail-fast/data-loss protection/accessibility, or needs a change in the OTHER repo that cannot be made safely here (see below). List every skip with the reason.
CROSS-REPO: Tovu uses PUBLISHED @jini-ai/* packages. In Jini tasks, only remove Jini exports that /workspace/Tovu does not import (grep it); do not edit Tovu. In Tovu tasks, replacing Tovu code with a Jini import is allowed only if that export exists in the @jini-ai version installed in /workspace/Tovu/node_modules; otherwise skip and note "needs Jini publish".
HOW: delete dead code fully (no re-export shells, no deprecation stubs); repoint every caller in the repo; merge duplicates into the existing canonical copy; remove tests that ONLY exercised removed code (list them in the cut log); update imports in remaining tests; never weaken or skip a remaining test. Do not touch package.json dependencies, lockfiles, coverage configs or migrations. Owner code rules for anything you write: functions <=50 lines, complexity <=10, one required args object + optional object, all custom hooks injected as props, why-comments where non-obvious.

VERIFY (cloud; targeted only, never full suites/coverage/mutation):
- Typecheck every package/app you touched (Jini: `pnpm --filter <pkg> exec tsc --noEmit` or its build script; Tovu: the app's tsc --noEmit -p <tsconfig> for that app only).
- Run every remaining test file that imports a file you changed (Jini: npx vitest run <files> inside the package; Tovu website/desktop: node --import tsx --test <file>; apps/admin: npx vitest run <file>).
- Fix failures you caused. If a finding cannot be made green, revert that finding only and list it as skipped.

CUT LOG (required): create development/cut-log/RID.md in REPO with:
  header: RID, REPO, base commit $BASE, date.
  one table row per removed/merged export, function, type, file or test: path:lines (at $BASE) | name | what it did (plain words, 1-2 sentences) | why (finding id + evidence) | restore: `git show $BASE:<path>`
  then: Applied (finding ids), Skipped (id + reason), Production LOC: +A / -D (net N) from `git diff --numstat $BASE` excluding tests/docs, tests removed, commands run with pass/fail counts.
Then: git add -A && git commit -m "refactor(audit RID): apply over-engineering cuts (see development/cut-log/RID.md)" && git push origin cut/RID . Never push to main; never force; never edit the other repo.
FINAL MESSAGE (<=200 words): net production LOC removed, findings applied/skipped, test/typecheck results.
