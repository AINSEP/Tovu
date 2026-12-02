# Brief: run the tests and fix what fails, on the merged release branches (12-02 day runs)

**Unattended cloud run. Decide, log the decision, keep going.** Owner 12-02: "use Opus in the cloud, because then it can just run the tests and then fix what it sees." Goal: the branch is green and working so the owner can deploy.

Read `ADS-memory/reports/cloud-runs/briefs/2026-12-02-merge-fix.md` first. Its sections **0 (hard limits), 1 (setup), 2 (run log), 5 (code rules) and 6 (never)** apply unchanged, with these differences:
- Run log file: `ADS-memory/reports/cloud-runs/2026-12-02-cloud-fix-<TARGET>-run<RUN>.md` (Tovu repo, branch `cloud/fix-1202`).
- Hard stop and budgets come from your start line.

## Inputs

- `ADS-memory/reports/cloud-runs/merge-fix-1202/<TARGET>-ci-fails.txt` and `<TARGET>-ci-failed.log` on `cloud/fix-1202` (if present): the latest GitHub Actions failures on BRANCH, already filtered to tests that pass on main. Grep the log per test; never read it whole.
- Old failures that also fail on main are NOT yours unless a fix is one line and obvious; list them.

## TARGET=tovu

BRANCH `integ/all-1202-tovu` merges 51 branches: Tovu-side deep-pass cuts and their restores, the Tovu→Jini extraction (Tovu now imports the moved code from published `@jini-ai/*@0.7.5-next.2`), two feature branches and new coverage tests written without running them.
1. Setup per merge-fix brief section 1 (Tovu). Build what the tests need (`npm run build --workspace=packages/sdk`, `packages/contracts`).
2. Start from the CI failure list: group by test file, run each group with vitest (`npx vitest run <files>`; admin tests from `apps/admin` with its own config), see the real error, fix, re-run.
3. Typical causes: an import still pointing at the pre-extraction Tovu path, or at a Jini name/subpath that moved; a coverage test with a wrong expectation (fix it to the real intended behaviour after checking the code + git history); a merge-resolution mistake; a cut that removed something still needed (restore from the cut-log SHA, note `RESTORED: needed by <test>`).
4. If the fix belongs in Jini (a Jini export or behaviour is missing/wrong), do NOT edit Jini. Log it under `NEEDS JINI` with the exact name/subpath and the failing Tovu test, and move on.
5. When the list is done and time remains: run the full root suite shard by shard (`npx vitest run --shard=N/8`) and fix new failures you find the same way.

## TARGET=jini

BRANCH is given in the start line (the Codex cleanup branch on top of Jini main `5275010fe`, which already published as 0.7.5-next.2).
1. Setup per section 1 (Jini). `pnpm --no-bail -r build`.
2. Run `pnpm guard`. Main before the merge had 59 violations; fix every violation beyond those that came from the 12-01 merge (subpath-isolation `SI-domain`, `HW3` module state, `HW8` provider URLs, `HW1` env defaults, `R15` vendor names, `R6`, `N1`, `HW2`). Never grow a debt/allowance file. Skip `R13-model-fallback-freshness` (live model lists). Keep behaviour identical; never delete a capability.
3. Run `pnpm -r --no-bail test` (or package by package) and the root `scripts/__tests__` suite; fix anything that fails on BRANCH but passes on `origin/main`.
4. Also run the publish gates: `pnpm guard:plugins`, `pnpm guard:plugins:catalog`, `pnpm test:agent-plugins:content`, `pnpm guard:plugins:packed`. Any agent plugin whose shipped files change needs its `plugin.json` version advanced and the catalog regenerated (`pnpm --filter @jini-ai/plugin-catalog run generate`).
5. Do NOT bump package versions or publish; the coordinator does that.

## Done

Final log entry lists: fixed (test/violation → cause → commit), ENV-ONLY, NEEDS JINI (tovu only), REAL BUG left red with one-line cause, not reached. Push everything.
