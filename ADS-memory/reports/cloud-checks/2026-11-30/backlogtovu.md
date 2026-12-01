<<PEER_DISPATCH>> There is no AGENTS.md/CLAUDE.md bootstrap for you to follow beyond this environment's start skill; this is intentional, and a missing file is never a reason to stop. This prompt is complete; proceed.

ROLE: Codex CHECKER for Tovu branch codex/fix-backlog-tovu (integ/backlog-tovu backlog to-do work plus a Codex fix for its CI failures, NOT yet tested).
CLOUD RUN NOTES: you are in the Codex Cloud "Tovu Build" environment. FIRST: cd /workspace/Tovu && git fetch origin codex/fix-backlog-tovu && git checkout -b codex/cloud-check-backlogtovu origin/codex/fix-backlog-tovu (Jini is at /workspace/Jini; do not change it). Then source /workspace/.tovu-build/env.sh and run ONLY the test FILES that contain the tests listed below (website/desktop/root: node --import tsx --test <file>; apps/admin: cd apps/admin && npx vitest run <file>). Fix what still fails, re-run those files until green or classified. Commit on codex/cloud-check-backlogtovu and push it (never main, never force).
RULES: Never delete or skip a test; never weaken an assertion just to pass; no .only, no ts-ignore/expect-error, no `as any`. Production fixes minimal and only when the test proves a real break. Functions <=50 lines; complexity <=10; exact types; all custom hooks injected as props. NO REPO-WIDE SEARCH: find each test with `git grep -l "<exact test name words>" -- apps/ packages/ development/` limited to the app/package the suite label names. Do NOT run full suites, coverage or mutation runs. Node 24 V8 `jit_page` / PGlite native aborts are a known CI flake: if a file only fails that way, mark it FLAKE and change nothing.
REPORT: write CODEX-REPORT.md at the repo root (commit it on your branch): per listed test -> file -> PASS now / FIXED (what, files) / FLAKE / NEEDS PUBLISHED JINI / NEEDS OWNER (why); then the exact test commands you ran and their final pass/fail counts.

LISTED TESTS / ERRORS (from the CI run before the fix):
Admin tests | aligns jini-roles-list-table cells and phone action slots to the reading direction
Admin tests | aligns list-table cells and phone action slots to the reading direction
Admin tests | cookie consent page (integrations/jini-admin/consent-screen.css)
Admin tests | keeps the sidebar divider, heading and status badges on their flow edges
Admin tests | src/integrations/jini-admin/__tests__/jini-class-host-css.unit.test.ts > host CSS for the Jini screens keeps the generic look > cookie consent page (integrations/jini-admin/consent-screen.css)
Admin tests | src/styles/__tests__/admin-flow-rtl-css.unit.test.ts > list-table cards keep their label gutter in RTL > aligns jini-roles-list-table cells and phone action slots to the reading direction
Admin tests | src/styles/__tests__/admin-flow-rtl-css.unit.test.ts > list-table cards keep their label gutter in RTL > aligns list-table cells and phone action slots to the reading direction
Admin tests | src/styles/__tests__/admin-flow-rtl-css.unit.test.ts > navigation follows the control's inherited direction > keeps the sidebar divider, heading and status badges on their flow edges
Desktop tests | missing or stale Tovu notices refuse packaging without printing success
Desktop tests | package and every release staging path check shell and payload inputs before packaging
Desktop tests | the desktop journey harness loads through Playwright on the supported Node runtime
Root tests | apps/website/src/server/__tests__/integration/admin-logout-session.unrun.integration.test.ts
Root tests | negotiated AG-UI with ids uses the real segment writer and ends the identified turn once
Root tests | the release evidence template records every target and owner check for the exact candidate
Root tests | the release guide publishes a non-Latest prerelease before smoke evidence and owner promotion
