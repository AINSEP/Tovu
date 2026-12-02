# Cloud fix — Tovu run 2 (2026-12-02)

TARGET=tovu BRANCH=integ/all-1202-tovu RUN=2 HARD-STOP=20:00 UTC.

## 2026-12-02T17:03:25Z — STARTED

- Tovu: integ/all-1202-tovu checked out at 0dc6634064b917c83448987b6927379faf4c60f3 (ok). Log in worktree /home/user/tovu-log on cloud/fix-1202.
- Jini (read-only): 5275010fe069c730225cc5d41d9358161dc3c418 (branch: detached).
- Input tovu-ci-fails.txt has 328 entries. ASSUMPTION: `tovu-ci-failed.log` is NOT present on cloud/fix-1202 (only tovu-ci-fails.txt + jini-new-fails.txt exist) — will derive errors by running tests locally.
- Next: Node 24 + npm ci + sdk/contracts build, then run failing test files grouped by file.

## 2026-12-02T17:11:01Z — PROGRESS

- Setup: Node v24.23.0 tarball; `npm ci` root + admin OK (exit 0). FAILURE-ish: npm 11 `allowScripts` skipped install scripts for better-sqlite3, argon2, esbuild, node-pty — fixed with `npm rebuild better-sqlite3 argon2 esbuild node-pty` (root) and `npm rebuild esbuild` (admin). sdk + contracts built.
- Full admin vitest and full root `npm run test:ci` (TEST_CONCURRENCY=2) running in background to get the real local failure list.
- `tsc -p tsconfig.tests.json` (exit 2, 239 errors total; most are type-only and may pre-exist on main) used to enumerate missing exports/modules.
- Fixed + pushed to integ/all-1202-tovu: 0ef30a6012 (routing adapter / project-key host / media contributions), plus a second commit: tests retargeted at cut owners, export modifiers restored, pre-consent-cache seam restored. 14 root test files now pass locally.

## 2026-12-02T17:30:24Z — PROGRESS

- Admin full vitest (pre-fix): 13027 tests, 183 failed across 68 files. Admin assistant-transport cluster (48 tests, 9 files) fixed by subagent, commit 66e41a51dc: Jini chat 0.7.5 (bbb3970b, owner-approved "agui-default") makes AG-UI the default when `getAgUiEnabled` is absent; production passes isAgUiTransportEnabled (false by default) so the Local CLI tests now build the transport via a `createLocalCliTransport` helper with `getAgUiEnabled: () => false`. No assertions changed.
- Root: retargeted chat-attachment-directory + route-helpers tests at the live owners (commit ac49c505dd).
- Running the 91 mapped root files: 1756 tests, 142 fail. Now 2 subagents: (1) admin remaining 59 files, (2) root features/** + platform/**. Coordinator takes root server/**, assistant/**, cli/**.

## 2026-12-02T17:52:49Z — PROGRESS

- Admin subagent 2 done (21 CI-listed admin tests fixed; details in DONE entry). Root subagents running: features/platform, server/inbound.
- Coordinator (server/runtime, assistant): pushed 37cea512ea (identity expectedVersion — Jini p10-s2 optimistic concurrency; site-title folded deps), c35047234d, project-store WAL retry (Jini 0.7.5 openSqliteConnection closes the handle on pragma failure → real first-boot regression, fixed in Tovu), trash-retention fixture, temp-roots graceMs RESTORED (w2-221), Recharts approval re-pinned to 0.7.5-next.2 (only package-license.json version string changed), BYOK legacy meta-tool fallback RESTORED (cut contradicted cut-log B15), daemon-supervisor test cleanup leak, desktop site-tool grant refusal 403.
- REAL BUG (left red): provider-settings-chat-card "credential-save contributor ... project usage" — provider is reapplied twice (project-key use + saveProviderSettings reapply) after extract2-project-keys; production wires both to providerPlugins.reapply.

## 2026-12-02T18:03:38Z — PROGRESS

- Root features/platform subagent DONE: 91 → 37 failing in its 44 files (54 fixed; rest NEEDS JINI / owner decision — see DONE). Root server/inbound subagent DONE: 20 of 25 fixed.
- serve-command.integration: the 8 CI-listed tests (B1 ×2, BR-02 ×2, CR-R04, AC-08, identity re-seed) PASS locally; the Article VIII OTLP test hung to my 500 s timeout under 4-core load — re-running alone.
- New subagent: residual root files found by name search (async-route ×5, oauth-error-mapping ×2, credential-setup-search, assistant-byok-routes ×2, worker-import-graph ×3, create-app-route-table) + the 3 Desktop tests.

## 2026-12-02T18:34:36Z — PROGRESS

- Verification of the 94 CI-mapped root files: 1862 tests, 46 fail; 44 of those are CI-listed and every one is in the NEEDS JINI / owner-decision lists (see DONE). Since then the 11 static-copy download tests were fixed (dfa7e357c8: the fixture's page marker was root-relative and the Jini 0.7.5 download rewriter relativizes it).
- Full admin vitest rerun: 13027 tests, 114 failing (was 183); CI-listed still failing: 4 (admin-themes ×2, untranslated-copy tPlugins, ExternalMcpSettingsPanel refresh) — all documented.
- serve-command.integration: all CI-listed tests pass; Article VIII OTLP test passes when the box is quiet (timed out only under load avg ~5.8).
- FAILURE: `git push origin integ/all-1202-tovu` with a residual-subagent desktop test commit (71c76a5ad2) was refused by the repo pre-push desktop gates (exit 1): GATE tests "not ok 608 - main binds chat to the exact live sites-home window…", "not ok 1165 - the default retry scheduler…", "not ok 1514 - REGRESSION: desktop source CLI creation…", "not ok 1540 - initSiteDir creates a complete blank site…"; GATE typecheck: renderer ChatBridgePort type errors; GATE typecheck-e2e: smtp.nodemailer.ts, members/post-app.ts, PostRepoPort missing, etc. (Jini 0.7.5 type drift). Bypassing the hook was NOT done. Non-desktop commits pushed from a clean worktree; the desktop commit is saved as `merge-fix-1202/tovu-run2-desktop-tests-71c76a5ad2.patch` on this branch.
- Stopped the stale full-root `npm run test:ci` (started on pre-fix code, ~1/3 done, could not finish by 20:00).
