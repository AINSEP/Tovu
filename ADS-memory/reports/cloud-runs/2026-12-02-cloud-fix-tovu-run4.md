# Cloud fix — Tovu run 4 (2026-12-02)

TARGET=tovu BRANCH=integ/all-1202-tovu (start head 18cc0753d9, Jini 0.7.5-next.3) RUN=4 HARD-STOP=01:30 UTC.
Run-4 difference: Jini fixes allowed on Jini branch `codex/fix-run4` (from Jini main), logged under JINI CHANGES.

## 2026-12-02T22:42:36Z — STARTED

- Tovu: integ/all-1202-tovu at 18cc0753d9; log worktree /home/user/tovu-log on cloud/fix-1202.
- Jini checkout: e2c01175 (branch: detached).
- Inputs: merge-fix-1202/tovu-ci-fails-run4.txt (14 tests), tovu-ci-run4-notes.md.
- Plan: (1) the 14 tests; (2) desktop pre-push gates (`apps/desktop: npm run gates`) — tests, renderer typecheck, typecheck-e2e; then push 71c76a5ad2 patch normally.

## 2026-12-02T22:49:35Z — PROGRESS

- Setup: Node v24.23.0, root/admin npm ci + rebuild native (same npm 11 allowScripts issue as run2), sdk+contracts built.
- Local run of the 9 root files from tovu-ci-fails-run4: 9 CI-listed tests failing; import-plugin-state ×2 and collections-entries-real-composition PASS locally (CI-only; recheck later).
- Pushed to integ/all-1202-tovu: 415974029e (onHealError wiring from Jini next.3 → publish-credentials.tw4 ×2; product-contracts sign-in approval; Chrome default ON per owner commit c5acd23f65), da0a7ec70d (Recharts approval + version pins → next.3; members-oidc no-pin premise).
- Desktop gates baseline (`apps/desktop: npm run gates`): tree-quiet OK, single-jini OK, typecheck red (renderer ChatBridgePort), typecheck-e2e red (Jini 0.7.5 type drift). Subagent dispatched on desktop gates.

## 2026-12-02T22:59:51Z — PROGRESS

- 14 CI-listed tests: 12 fixed in Tovu, 1 fixed in Jini (branch codex/fix-run4, needs publish), 1 ENV-ONLY. Pushed so far: 415974029e, da0a7ec70d, 15210fecdb, 0e4af37245; import-plugin-state fix 422a4bb516 is committed and rides the next desktop push (pre-push desktop gates run because the desktop subagent's commits are in the same push).
- JINI CHANGES: 0ff34eef0 on Jini codex/fix-run4 (from main e2c011756) — dropped the Arabic-only "Install plugin" copy → unblocks apps/admin untranslated-copy "lib/i18n-common.ts tPlugins" (verified by overlaying the edited dict into Tovu's apps/admin node_modules, then restored).
- ENV-ONLY: collections-entries-real-composition.unrun.integration — CI log shows every subtest passing, then V8 "Fatal error … Check failed: jit_page.has_value()" in Node 24.22.3 during the pglite case; passes locally on 24.23.0.

## 2026-12-02T23:22:59Z — PROGRESS

- Desktop gates subagent DONE: **all 8 desktop gates pass** (`8 gates: 8 pass, 0 fail, 0 DISABLED`), pushed through the normal pre-push hook; origin integ/all-1202-tovu = a22e5d8570. Tests 608/1165/1514/1540 were already green on 18cc0753d9 (fixed by earlier commits); run2 patch 71c76a5ad2's hunks were already present (skipped).
- Re-ran the 9 run4 root files + publish-credentials store/route on a22e5d8570: 228/228 pass.
- Full root `npm run test:ci` (TEST_CONCURRENCY=4) started to compare against CI 46981825899's failing set (333 distinct names from shards 1–7).
