<<PEER_DISPATCH>> There is no AGENTS.md/CLAUDE.md bootstrap for you to follow beyond this environment's start skill; this is intentional, and a missing file is never a reason to stop. This prompt is complete; proceed.

ROLE: Codex CHECKER for Tovu branch codex/fix-cov-tovu (integ/cov-tovu coverage gap-fill tests plus a Codex fix for its CI failures, NOT yet tested). A wrong new coverage test gets fixed to assert real intended behaviour; a real production bug gets a minimal fix plus a 'BUG ... FIXED' row in development/coverage-exceptions.md in its format.
CLOUD RUN NOTES: you are in the Codex Cloud "Tovu Build" environment. FIRST: cd /workspace/Tovu && git fetch origin codex/fix-cov-tovu && git checkout -b codex/cloud-check-covtovu origin/codex/fix-cov-tovu (Jini is at /workspace/Jini; do not change it). Then source /workspace/.tovu-build/env.sh and run ONLY the test FILES that contain the tests listed below (website/desktop/root: node --import tsx --test <file>; apps/admin: cd apps/admin && npx vitest run <file>). Fix what still fails, re-run those files until green or classified. Commit on codex/cloud-check-covtovu and push it (never main, never force).
RULES: Never delete or skip a test; never weaken an assertion just to pass; no .only, no ts-ignore/expect-error, no `as any`. Production fixes minimal and only when the test proves a real break. Functions <=50 lines; complexity <=10; exact types; all custom hooks injected as props. NO REPO-WIDE SEARCH: find each test with `git grep -l "<exact test name words>" -- apps/ packages/ development/` limited to the app/package the suite label names. Do NOT run full suites, coverage or mutation runs. Node 24 V8 `jit_page` / PGlite native aborts are a known CI flake: if a file only fails that way, mark it FLAKE and change nothing.
REPORT: write CODEX-REPORT.md at the repo root (commit it on your branch): per listed test -> file -> PASS now / FIXED (what, files) / FLAKE / NEEDS PUBLISHED JINI / NEEDS OWNER (why); then the exact test commands you ran and their final pass/fail counts.

LISTED TESTS / ERRORS (from the CI run before the fix):
Admin tests | src/__tests__/unit/main-entry-render-error.unit.test.tsx [ src/__tests__/unit/main-entry-render-error.unit.test.tsx ]
Root tests | BYOK composition rechecks durable plugin-run liveness when an attempt observer fails
Root tests | a form provider whose metadata starts throwing keeps its last readable label and working plan
Root tests | a lowered turn whose tracing port rejects ends with Stop and releases its run and close listener
Root tests | a successful import forwards the caller's exact abort signal to the guarded GET
Root tests | access confirmation renders fixed grants and includes all rows by default
Root tests | access confirmation renders fixed grants and omits selected rows
Root tests | an enabled public assistant with no saved credential does not emit a broken widget
Root tests | isHeld refuses an absent record and checks ownership again after recovery
Root tests | isHeld refuses an unreadable record and checks ownership again after recovery
Root tests | measurement sums every ops folder and cleanup shares one removal limit across them
Root tests | the Handlebars worker removes both real template require hooks while preserving the JSON loader
