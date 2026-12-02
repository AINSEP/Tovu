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

## 2026-12-02T23:55Z — DONE

**Tovu `integ/all-1202-tovu` head: `a22e5d8570`** (11 commits on top of 18cc0753d9, all pushed through the normal pre-push hook; no `--no-verify`). **Jini `codex/fix-run4` head: `0ff34eef0`** (from Jini main e2c011756; not published, no version bump).

### The 14 CI-listed tests (fail on BRANCH, pass on main)
| Test | Cause | Fix |
|---|---|---|
| publish-credentials.tw4 ×2 (B231 heal logging) | Jini next.3 heals the account label inside `verifyPublishCredentialById` and reports failures only via the new `onHealError` option; Tovu never passed it (and ran a second, now-racing heal) | 415974029e: Tovu passes its class-only warn as `onHealError`, drops its duplicate heal |
| product-contracts "admin failure operations…" | run2's fed1d41826 added the `GET …/oauth/sign-in` failure copy without updating the approved list | 415974029e |
| assistant-runtime-guidance "…Chrome off (OD-4)" | owner flipped the Claude-in-Chrome default ON in c5acd23f65 | 415974029e (test renamed, expects Chrome on) |
| bundled-chart-boot | Recharts approval still pinned to 0.7.5-next.2; next.3 payload differs only in package-license.json's version string (all 62 files hash-verified) | da0a7ec70d (+ product-telemetry / sdk-public-api version pins → next.3) |
| members-oidc-deps "admits nothing without the site's bundled pin" | composed test bundle now ships `jini/google-login`, accepted as the pin since 926420b693; the "no pin" premise no longer held | da0a7ec70d: premise set explicitly with an empty bundled root |
| worker-import-graph handlebars/liquid | +1 module each: Jini next.3 (0dc9dac04) swapped cms/posts/slug's primitives barrel (+25 on next.2) for the import-free leaf `@jini-ai/core/primitives/trim-chars` | 15210fecdb: budgets 186/143 with a why-comment (ASSUMPTION: trim-chars is the +1 — it is the only new leaf on that edge) |
| extract-s8-c1 "sets/ re-export shells are gone…" | Jini next.3 replaced the vendor-adapter import (run2 NEEDS JINI #6) with an import-free package leaf `../../core/credential-vault-identity.js` | 0e4af37245: scan admits exactly that leaf and checks it stays import-free and product-neutral (test renamed) |
| import-plugin-state ×2 | CI's non-root runner: `rmSync` EACCES on the installed plugin tree that Jini's installer freezes at 0o555/0o444 (root ignores modes) | fca46a3f07: cleanup makes the tree writable first (same as archive-v2); verified as user `nobody` |
| admin untranslated-copy "lib/i18n-common.ts tPlugins" | Jini's Arabic plugins dict kept the dead "Install plugin" key (popup retired 2026-10-06) → reported missing in 20 locales | **Jini** 0ff34eef0 (see JINI CHANGES); stays red in Tovu until a Jini publish |
| collections-entries-real-composition (file) | ENV-ONLY: CI log shows every subtest passing, then V8 `Fatal error … Check failed: jit_page.has_value()` in Node 24.22.3 (pglite case); passes locally on 24.23.0 | — |

### JINI CHANGES (branch codex/fix-run4; needs coordinator publish + Tovu bump to take effect)
- 0ff34eef0 `fix(admin)`: removed the Arabic-only "Install plugin" entry (packages/admin/src/screens/plugins/i18n/plugins-dict-9.ts); corrected 0dc9dac04's pin test to the intended behaviour (retired key falls back; the live "Install (stays off)" keeps Arabic copy). Unblocks Tovu apps/admin `untranslated-copy … lib/i18n-common.ts tPlugins` (verified by overlaying the edited dict into Tovu's node_modules, then restored). Jini admin plugins-i18n test 10/10.

### Desktop pre-push gates: **8/8 pass** (subagent; commits 167a97d02b b6a9c93f7e 17381c13cb 4f89ceabba 579b337b1a a22e5d8570)
- tests 608/1165/1514/1540 were already green on 18cc0753d9; run2 patch 71c76a5ad2 already applied (skipped) → the 608 owner-decision question is moot.
- renderer typecheck: bridge gains Jini 0.7.5 `ChatBridgePort.recentWorkingDirectories` returning the same empty list (the IPC channel stays removed per eb36002ba4).
- main/e2e typecheck drift vs 0.7.5: derived unexported types (PrebuildBuilt, SMTP config, request-operations), restored lost `PostRepoPort` import, `AssistantHost.capabilities` on fakes, required `sealer` for write/resolve deps, theme contributor build arity, Express|Router `.use`, optional `next`.
- **Real bug fixed:** `agent-daemon-core-rpc.ts` CoreDeps lacked `authorize`/`settingsReady` — allowing CLI tools through core RPC would have called an undefined `deps.authorize`.
- complexity: 6 merged violations split (no new debt; SitesFoldersDialog debt entry retired, complexity-debt.json now empty); coverage: new `apps/desktop/src/renderer/jini-surfaces.test.ts`.
- Nice-to-have Jini exports (not blocking): `@jini-ai/devops/packaging/electron` PrebuildBuilt, `@jini-ai/platform/mail/smtp` CreateNodemailerSmtpTransportConfig, `@jini-ai/integrations/custom-credentials/credentialed-request` CustomCredentialRequestOperations.

### Regression sweep (step 5)
- Full root `npm run test:ci` (concurrency 4) ran ~30 min before the background limit stopped it (11,715 ok in the TAP). Its 137 distinct failures vs CI 46981825899's 406 (all 8 shards): every local-only failure is a `*.postgres` file (no Postgres here → ENV-ONLY), apps/site-chat (setup: its separate install was missing — after `npm ci --prefix apps/site-chat` all 252 pass), or the known B199 TODO. **No new failure from run4's or the subagent's commits found.** Not reached: the tail of the suite after the stop.
- Pre-existing (fail in CI on main too, not touched): source-control-credentials ×2, untranslated-copy app-i18n/routines/storage, etc.

### ENV-ONLY
- collections-entries-real-composition (V8 JIT crash on the CI runner), *.postgres (no server), npm 11 `allowScripts` skipped native builds (npm rebuild better-sqlite3 argon2 esbuild node-pty), site-chat needs its own `npm ci`.

### REAL BUG left red / OWNER DECISION
- None from the run4 list. B199 (probe-card-binding live probe) remains a documented owner decision (pre-existing).
