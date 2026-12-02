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

## 2026-12-02T18:50:10Z — DONE (PARTIAL: everything left red needs Jini or an owner decision)

**Branch `integ/all-1202-tovu` head after this run: `dfa7e357c8`** (48 `fix(merge-1202)` commits + 1 cut-log doc commit since 0dc6634064; `git log --grep merge-1202`). One desktop-only commit could not be pushed — see BLOCKED PUSH.

### Results against tovu-ci-fails.txt (328)
- **Admin (146 listed):** full admin vitest 183 → 114 failing of 13027; **CI-listed still red: 4** (below). The other ~110 failures are not CI-listed (fail on main too / not branch-specific).
- **Root (179 listed):** verification run over the 94 CI-mapped files: 1862 tests, 46 failing, 44 CI-listed — then 11 static-copy tests fixed (dfa7e357c8) and the residual agent fixed 10 more → **~33 CI-listed root tests still red, all in NEEDS JINI / OWNER DECISION below.** serve-command.integration: all CI-listed tests pass locally (Article VIII OTLP test only times out under load avg ~5.8; passes when quiet).
- **Desktop (3 listed):** 2 fixed in local commit 71c76a5ad2 (unpushed, saved as patch); 1 is an owner decision.

### Fixed — main causes (commit)
- Admin assistant-transport ×48: Jini chat 0.7.5 (bbb3970b, owner-approved agui-default) defaults to AG-UI when `getAgUiEnabled` is absent; production passes isAgUiTransportEnabled (false) → tests build via `createLocalCliTransport` (66e41a51dc).
- Admin ×21 (f2bc38e080 367bca10b7 2b65bc41ed 633f351239 3ad0491d88 a79cd0f7c2 0910b36f8f 11d6d958e8 0e50a64a3f): Jini 0.7.5 defaults/copy/markup (showThinking default on, trash key conditional, turn-off copy, svg attr order, moved oauth route…). **Owner please review a79cd0f7c2** (use-access-tokens: Jini JB22 now drops edits to not-yet-loaded rows; 3 tests now assert that and were renamed).
- Root cut fallout — tests retargeted at the canonical owner named by the cut-log, or export/seam RESTORED (0ef30a6012 4da26dfa02 ac49c505dd d0e62cc6af c35047234d 37cea512ea 36604e46df).
- Root Jini 0.7.5 contract changes in tests: identity expectedVersion (p10-s2), healAccountLabel basis, copy-first credential wording, vendor-neutral tool keywords/queries baseline (07260412c3), media provenance/version, overlay `<system-instructions>`, newsletter save guard, Recharts approval re-pinned to 0.7.5-next.2 (only package-license.json version string changed; 28bd341a6f), dependency-line pins (c539856062), consent client hash (3e046d8773).
- **Real source bugs fixed:**
  - project-store WAL retry: Jini 0.7.5 `openSqliteConnection` closes the handle on pragma failure, so a first-boot SQLITE_BUSY became "database connection is not open" (81e1f6759b).
  - `asyncRoute`: rejections of false/0/""/"route"/"router" fell through as Express routing instructions (829322f3d3).
  - BYOK legacy createRun-less surface fallback removed by a deep pass despite cut-log B15 (de79492cea).
  - desktop site-tool grant refusal returned redacted 500 instead of 403 (8a3fd5b704).
  - static-publish warn port captured console.warn at import time (52698b9ed1).
  - member-login accepted only `tovu/<id>` bundled presets; Jini now ships `jini/<id>` (926420b693).
  - external-MCP browser sign-in GET reported "could not be loaded" copy (fed1d41826, packages/contracts).
  - public page render imported @jini-ai/cookie-consent root instead of /contract leaf (b400313981).
- RESTORED (cut-log entries annotated in fde4ac967a): w2-198, w2-201, w2-206, w2-211, w2-217, w2-218, w2-219, w2-220, w2-221, P23.

### NEEDS JINI (do not fix in Tovu)
1. `@jini-ai/user-management/newsletter/repo-subscribers` SqlNewsletterListRepo.save / SqlNewsletterSubscriptionRepo.save: `onConflict().doUpdateSet().where("status",…)` unqualified `status` is ambiguous with `excluded` (Postgres/pglite) — **REAL BUG**, repo-subscribers.ts:93,194 → repo.dialects ×11, subscription.list-cursor.
2. `@jini-ai/user-management/project-keys/service` createProjectKeySavedResult calls use() → reapply after the save already reapplied → provider reapplied twice (possible double restart) → provider-settings-chat-card "credential-save contributor…".
3. `@jini-ai/devops/deploy/site/static-publish/verify` heals the account label and swallows failures; needs an onHealError hook (Tovu's own heal in system-credentials.ts buildVerifyAfterSave is now dead) → publish-credentials.tw4 ×2.
4. `@jini-ai/mcp/external` testExternalMcpConnection removed the configuration-check fallback → static-token-setup ×3, tool-registrations.external-mcp ×1.
5. `@jini-ai/oauth` fetchAuthorizationServerMetadata dropped `allowOriginFallback` → oauth/discovery.
6. `@jini-ai/integrations/credentialed-http/sets/vault-repo.js` imports ../../vendor-credentials/vault-adapter.js → extract-s8-c1-source-scan.
7. `@jini-ai/cms/publish/content/ui/{replan,report-rows}.js` import ../plan-rows.js outside ui/ → ui-stays-client-safe ×2.
8. `@jini-ai/devops/backup/site/import-index/mode` classifyOpenError does not map SQLITE_CANTOPEN to IMPORT_HISTORY_DAMAGED → import-history-mode (or map in Tovu site-import-index-state.ts).
9. Worker module budgets (+25 each): `@jini-ai/cms/dist/posts/slug.js` imports trimCharsEnd from the @jini-ai/core/primitives barrel (needs a leaf subpath); `cms/media/site/public-path.js` imports ../import/index.js → worker-import-graph handlebars/liquid.
10. Admin: Arabic plugins dict still has "Install plugin" (packages/admin/src/screens/plugins/i18n/plugins-dict-9.ts:106) → untranslated-copy tPlugins; `@jini-ai/mcp/react/external-mcp/ExternalMcpSourceRow` no longer passes refreshing/onRefresh to SourceConfigItemCard (Refresh button gone, no cut-log entry) → ExternalMcpSettingsPanel.

### OWNER DECISION needed (left red)
- **OD-4 Chrome default:** Jini 6d879555 registers useClaudeInChrome default **true**; Tovu runtime-preferences keeps **false** → browser-lease OD-4 ×3, settings/admin-interface ×3. Security-relevant (controls the person's logged-in Chrome).
- Vendor-neutral search: "connect OpenAI for images" no longer ranks credential_save top-3 (credential-setup-search t10) after Jini removed vendor names.
- admin-themes ×2: Jini admin.css declares --jini-admin-site-preview-bg on :root; Tovu supplies it via jini-admin-tokens.css which the cascade test doesn't read.
- seo/cover-image-head: Jini 391560e8 keeps the transient OG image out of twitter:image.
- site-backup/archive-fixture: Jini buildArchiveManifest now validates media/plugins at build time; the test's premise can't be built.
- Desktop "main binds chat to the exact live sites-home window": tfeatb2 test expects main/index.ts to register workspace:chat:site-surface-answer; tfeat3 moved it to workspace-chat-ipc.ts (registering twice is rejected by Electron) — pick one design.

### BLOCKED PUSH
- 71c76a5ad2 (desktop tests: updater fake arity; routines disposer stub) was refused by the repo's pre-push desktop gates. Gates fail on pre-existing problems: desktop tests 608/1165/1514/1540, renderer ChatBridgePort typecheck, typecheck-e2e drift (smtp.nodemailer.ts, members/post-app.ts, PostRepoPort…). No hook bypass. Patch saved: `merge-fix-1202/tovu-run2-desktop-tests-71c76a5ad2.patch` on this branch. **The branch's desktop gates (tests + typecheck + typecheck-e2e) are red and must be fixed before any desktop push.**

### ENV-ONLY / not reached
- npm 11 skipped native install scripts (better-sqlite3, argon2, esbuild, node-pty); fixed locally with `npm rebuild`. CI setups on npm 11 need the same.
- Root shard 1/8 (step 5): 4794 tests, 79 failing, none CI-listed: vault-read-parity ×34 (cancelled under load), fly host-signals ×34 (likely needs agent-plugins compose; unverified), index-boot.characterization ×8, *.postgres ×13 (no Postgres), assorted single tests. Unverified whether they fail on main. Shards 2–8 not reached.
- Minor findings (not fixed): desktop-site-tool-sessions.ts handler complexity 16 (pre-existing eslint error); the download rewriter now relativizes root-relative data-* attribute values; tsc errors from Jini 0.7.5 type drift in credentialed-request.ts, publish-credentials/store.ts, set-active-theme-tool.ts, smtp.nodemailer.ts.
