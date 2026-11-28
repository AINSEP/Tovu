# merge-30: merge everything, check Codex's quality work, full per-file coverage (runs MJ = Jini, MT = Tovu)

Owner 11-28: Codex does the quality work without running tests; "then we'll check it, test it, do the coverage analysis in the cloud." Two runs in parallel, one per repo. Your trigger names yours. Push only your own repo's integ branch.

## What gets merged (branch list, both repos unless noted)
1. **Base:** `origin/integ/merge-28-2026-11-26`. Tovu also merges `origin/main`.
2. **Coverage-test branches** (test-only), all Opus-verified:
   - Jini: `codex/w62-cov-*` (38).
   - Tovu: `codex/tv-w62-cov-*` (20). Skip the backups ending in `-b` / `-c4a-b`.
3. **`origin/fix/bugs-1128`:** 51 bug fixes with regression tests, 52 dead-code cuts and 15 + ~45 red-test fixes. Already tested in the cloud. Reports: Tovu `origin/cloud/bugfix-1128-BF` and `origin/cloud/redtests-1128-RT`.
4. **`codex/quality-1128`:** Codex's quality lanes, **UNTESTED**, based on the fix/bugs-1128 tips from before RT.
   - Jini: `origin/codex/quality-1128` (159b349f4).
   - Tovu: NOT on GitHub, because the owner's pre-push hook would run heavy desktop gates locally. It's a git bundle on this branch: `git fetch ADS-memory/reports/cloud-runs/briefs/quality-1128-tovu.bundle codex/quality-1128:codex/quality-1128` (base 71aed388db). It touches 6 apps/desktop files, so the desktop gates are required (Phase 2.3). Lane notes are at `ADS-memory/reports/cloud-runs/briefs/quality-1128-codex-notes.md` on this branch; the work list is `quality-lists-1128.md` next to it.
   - Lanes Q-T01..02 and Q-J01..11 do three things: split non-UI functions over 50 lines, bring complexity down to ≤ 10, and fix the args rule on exported functions (Jini lanes also updated the Tovu call sites). Q-T01/T02 also break 2 Tovu import cycles.
   - Lanes Q-TB01, Q-JB01, 02, 04, 05 triaged bug-pattern candidates. For each REAL one they wrote a failing test (`*.bug-1128b.test.*`, named `BUG Q-..-n:`).
   - Lane **Q-JB03** (33 candidates: Jini platform/identity upserts) was refused by OpenAI's safety filter. **You triage it** (section "### Q-JB03" of the list).

## ROLE
You and every subagent are the AI-Dev-Shop TDD / programmer / code-review agent. Read first (AI-Dev-Shop cloned next to Tovu/Jini): `agents/tdd/skills.md`, `skills/systematic-debugging/SKILL.md`, `skills/anti-over-engineering/SKILL.md`, `skills/refactor-patterns/SKILL.md`, `skills/coding-foundations/SKILL.md`, `skills/test-design/SKILL.md`, `skills/adversarial-test-design/references/testing-mistakes.md` lines 1-192, `harness-engineering/quality/coverage-integrity-policy.md`.

## Setup
See the Setup section of the RT report (`cloud/redtests-1128-RT`): Node 24, `chmod +x` gyp_main.py, Jini install + build, Tovu npm ci, contracts/sdk, then `link:jini`. **MT builds Jini from `origin/codex/quality-1128` + `fix/bugs-1128` merged**, because the Tovu quality lanes call the new Jini signatures. Merge those two locally for the build only; never push Jini from MT. MJ pushes Jini.

## Phase 1: merge (by 0 h 45)
1. Create `integ/merge-30-2026-11-28` from the merge-28 tip (Tovu: then merge `origin/main`). Merge, `--no-ff` and one at a time: the coverage branches, then `fix/bugs-1128`, then `codex/quality-1128`. List each merged branch and its SHA.
2. **Conflicts:**
   - Tests vs tests: keep both and dedupe.
   - `development/open-bugs.md`: take the union.
   - A quality split vs a bug fix in the same function: keep the bug fix's behaviour, inside the split shape.
   - Never drop an assertion.
3. Typecheck everything (Jini build per package; Tovu `npm run typecheck` + `npm run typecheck:tests` + admin / desktop typecheck). Fix every error. Push.

## Phase 2: check Codex's quality work
1. **Tests:** run every test file touching a file that `codex/quality-1128` changed, in batches. Find them by importer basename, plus the neighbouring `__tests__`.
   - A red test caused by a split or signature change: fix the PRODUCTION code back to the original behaviour. The test is the spec; never edit the assertion to match the refactor.
   - If a split can't be made correct cheaply, revert that item and report it.
2. **Over-engineering review** of the quality diff, per the anti-over-engineering skill:
   - Remove forwarding helpers that only pass arguments through. Remove factory wrappers that add nothing.
   - Check no function over 50 lines remains in the listed items, and no complexity over 10 (run the repo's eslint size/complexity rules on the changed files).
   - Report `Production LOC +A/-D` for the quality diff before and after your review.
3. **Desktop (MT):** if apps/desktop changed, run the desktop gates exactly as `origin/integ/merge-28-2026-11-26:cloud-results/merge-28.md` describes. Push only after 6/6 pass.

## Phase 3: the bug-triage tests
For every `*.bug-1128b.test.*`, plus your own Q-JB03 triage (write the failing test first, as the lanes did):
- **CONFIRMED** (fails for the stated reason): fix it if the fix is ≤ about 40 production lines and local. Show the test going green. Otherwise leave the test red and report the proposed fix.
- **NOT-A-BUG** (passes once the test itself is corrected, or the scenario can't happen): delete the test and give the reason.

## Phase 4: full per-file coverage, the real goal
Same method as the merge-29 brief (`ADS-memory/reports/cloud-runs/briefs/merge-29-full-coverage.md` on Tovu `origin/cloud/merge-29`), "Phase 2" there:
- Measure EVERY source file. Jini: `--coverage.all --coverage.include='src/**'` on the CLI; do not edit configs. Tovu: per-app node:test coverage, with the corrected lcov merger from the C4b report.
- Commit `development/coverage-full-2026-11-28.md` (`path | L% | B% | F% | uncovered`) and `development/coverage-exceptions.md`.
- Classify every row below 100/100/100:
  - **GAP**: write the test.
  - **EXCEPTION**: only barrel / type-only files, other-OS paths, and deterministic sort tie-breakers.
  - **REFACTOR**: unreachable code. List it; don't test it.
  - **BUG**: write a failing test, then fix it if small.
- Fill the GAP rows with the keep-dispatching loop until time runs out. UI components count, but commerce coverage is deferred (owner): skip `packages/commerce`.

## The loop (mandatory)
- Start with `date +%s > /tmp/run-start`. Keep up to 4 subagents busy, each in its own worktree and scratch dir. When one returns with work left, dispatch a fresh one right away.
- Stop new dispatches at 2 h 30. By 2 h 55: push, final tables, report.
- Subagent cap: about 200k tokens / 90 tool calls. Commit after every file. Only YOU push.
- Ending early with work and time left is a failure.

## Rules (owner, always)
- Code rules: inject everything; hooks are REQUIRED props; args `(required, _optional = {})`; fn ≤ 80 lines (≤ 50 target, non-UI); complexity ≤ 10; no re-export shells. Jini stays vendor- and server-neutral, with no 'tovu' text. Themes untouched. DO NOT TOUCH packages/commerce or PageEditorChrome.tsx. Files over 500 lines are NOT a target. Don't split UI components or hooks for size.
- Never silence a check: no guard allowlist or baseline / size-exception edits, no ts-ignore / expect-error, no `as any`, no skips, no coverage exclusions, no lowered thresholds, never `--no-verify`.
- Secrets: run gitleaks if it is installed; otherwise review `git diff --cached` by eye and say so. Fakes are short and low-entropy. Never `gitleaks:allow`; never edit `.gitleaks.toml`.
- Branches: push only `integ/merge-30-2026-11-28` (your repo) and your report branch. Never main, release/*, other integ/*, codex/* or fix/*. Never publish or tag. No RemoteTrigger. No codebase-memory tools.

## Caps (iron rule)
Opus high; 3 h wall clock; 300k context for you (near ~280k: push, report PARTIAL); 350 tool calls; at most 4 subagents; one heavy command at a time under a global flock; any single test command at most 20 min, a coverage measuring command at most 40 min.

## Report
Push to the Tovu branch `cloud/merge-30-<run>` (from this branch) with `cloud-results/merge-30-<run>.md`.
- FIRST LINE: `DONE|PARTIAL run <MJ|MT> | merged <n>/<n> | quality items kept n reverted n | triage CONFIRMED n fixed n NOT-A-BUG n | files 100% X/Y | EXCEPTION n | REFACTOR n | BUG n | GAP left n`.
- Then:
  - start and end times, and subagents run in total;
  - the integ SHA;
  - conflicts and how they were resolved;
  - quality reverts with reasons;
  - the over-engineering review, with LOC before and after;
  - the bug table;
  - the coverage tables;
  - Jini configs that measure subsets;
  - owner decisions.
- Append the BUGs to `development/open-bugs.md` on the report branch.
