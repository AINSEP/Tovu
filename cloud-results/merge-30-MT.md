PARTIAL run MT | merged 21/21 | quality items kept 51 reverted 0 | triage CONFIRMED 3 fixed 2 NOT-A-BUG 0 | files 100% 944/2249 (lower bound) | EXCEPTION 8 | REFACTOR 44 | BUG 4 (3 fixed) | GAP left ~1250 (mostly website rows never measured fresh)

# merge-30 — run MT (Tovu)

- Start 2026-11-28 23:18 UTC; report about 01:55 UTC (about 2 h 37 min). 14 subagent dispatches in total (never more than 4 at once): 12 coverage gap-fill waves and 1 Phase-2 red-triage agent, plus the coordinator.
- **Integ SHA: `ddac4a94`** on `integ/merge-30-2026-11-28`, pushed. Desktop gates were **6/6 PASS** on the final tree. The log was saved to the coordinator scratch and is not committed.
- Jini was built from `fix/bugs-1128` (977efd39) merged locally with `codex/quality-1128` (159b349f), with no conflicts. It was never pushed. `pnpm -r build` had type errors in **test** files of agent-runtime, core and user-management. Codex changed function signatures without updating those tests, which is MJ's job. It also had 2 **production** errors in daemon: `agent-executor/mcp-bridge.ts:207` (`McpBridgeDelivery | null` is not assignable) and `surface-exchanges/site-assistant-confirm.ts:26` (`HeadersInit` is not found). dist still emitted, using `--no-bail`.
- **Why PARTIAL:**
  - Website coverage could not be measured fresh in the time box. On 4 cores, one shard of 150 test files timed out at 20 min. Website rows come from merge-28's table (shards 0-4 of 8), so they are a lower bound.
  - The Phase-2 test run covered the chunk-0 set, direct-importer chunks 00-03 and all admin and desktop tests. Direct-importer chunks 04-06, about 270 files, were not run.

## Setup
- Node 24.22.3 from nodejs.org, checked against SHASUMS256. pnpm 10.33.2 via corepack. `chmod +x` on gyp_main.py.
- `npm ci --ignore-scripts` in root, admin, site-chat and desktop. Then the electron install, `link:jini`, and contracts + sdk tsc, all rc=0.
- gitleaks is not installed. Each diff was reviewed by eye, plus a regex scan for key/token literals. Only short fixtures turned up.

## Phase 1: merges (all `--no-ff`, one at a time)
branch | SHA | result
---|---|---
origin/integ/merge-28-2026-11-26 (base) | fa397205 | —
origin/main | (tip at fetch) | conflict in open-bugs.md (union)
codex/tv-w62-cov-adm-1 | 80110fef | clean
codex/tv-w62-cov-adm-2 | 84bb9512 | `Storage.unit.test.tsx` imports: kept both
codex/tv-w62-cov-dsk-1 | 3e80561d | open-bugs.md (union)
codex/tv-w62-cov-dsk-2 | 1dd1abe3 | `desktop-mcp-http.test.ts` and `site-retirement.test.ts`: kept both tests (added the missing `});` where they meet), plus open-bugs.md
codex/tv-w62-cov-web-1, 3–11, 14 | bf912d18, 84faa3c5, f358e8f1, 15b91f36, 6720433b, 06f1d8f2, 2b797e06, 89d14eab, af84565e, 59248f0c, c6eb5ad6 | clean
codex/tv-w62-cov-web-2 | 888fe049 | `assistant/site/__tests__/tools.test.ts`: kept both tests
codex/tv-w62-cov-web-12 | 064b58dd | `held-back-route.test.ts`: two `buildApp` signatures merged into one carrying both options (`presentationMissing`, `viaModule`)
codex/tv-w62-cov-web-13 | 64009b22 | `self-hosted-binding.test.ts`: kept both
origin/fix/bugs-1128 | a72fe1aa | 13 files (below)
codex/quality-1128 (bundle) | ec94cdfb | clean

Only 18 coverage branches exist without the `-b` / `-c4a-b` suffix, not 20: adm-1, adm-2, dsk-1, dsk-2 and web-1..14.

**fix/bugs-1128 conflicts.** Main already carried the same fixes in a different form.
- Production code:
  - `chat-cleanup-copy.ts`, `assistant-tool-access.ts` and `visitor-publication.ts`: took fix's version. The behaviour is the same, but it is the fix branch's copy.
  - `tools.ts` and `assistant-ag-ui-approval-segment.ts`: comment-only changes; took fix's comments.
  - `security-module.hooks.ts` and `code-tier-asset-normalizer.ts`: comment-only; kept HEAD's comments.
  - `assistant-routines.ts`: kept HEAD. It sends no `limit: undefined` key.
- Tests: no assertion was dropped.
  - `commerce-http.unit`: kept HEAD's two tests (bound reporter; no reporter) and added RT's composed-reporter test through the shared `storefrontGuard` helper.
  - `site-consent`: took RT's stricter version, keeping HEAD's platform-tolerant `/ENOTDIR|EEXIST|not a directory/`.
  - `theme-preview-refresh`: RT's `logs` capture; also removed a duplicate import.
  - `security-panel`: kept HEAD.
  - `serve-command-wiring`: kept HEAD's body-scoped `listenOnce` anchor, which is stricter.

**Typecheck after the merges.** Root, tests, admin and desktop are all 0 errors after these fixes (`d0af16d6`):
- `features/database/tool-registrations.ts:51`: syntax error from Codex, a missing `}` in the destructured default.
- 31 test call sites still passed a string to `openContentDb`, which Q-T02 changed to `openContentDb({ filePath })`.
- The 5 kept-both test merges above.
- `identity-settings.unit`: `delete` on a now-required port became `Reflect.deleteProperty`.
- `typecheck:scripts` has 9 errors from before this run (`SqliteDbOpsAdapter` now requires `copies`, and others). That check is not in the brief's list, so it was not fixed.

## Phase 2: Codex's quality work (Tovu: Q-T01 27 items, Q-T02 24 items, Q-TB01)
**Tests.** No red test was caused by the quality refactor, and **no quality item was reverted**.
- Chunk 0 (150 test files): 66 failed.
  - 14 failures are on merge-28's red list.
  - Each of the rest was compared with the tree just before the quality merge (`84f8f0cc`), run against the same Jini build. None came from quality:
    - Postgres tests: no server in the sandbox.
    - Fail the same way at 84f8f0cc: `deploy-public-url`, `publish-run`, identity/newsletter/media repo contracts, `tool-registrations.media`, `automatic-agent-plugins`.
    - `import-media-entity`: Jini now requires `blobFence`.
    - `domain-no-direct-tool-registration`: the `external-mcp-host-copy.ts` import was already there before the merge, and the "found 70 plugin files" count was 70 before it too.
    - `mcp-ui-allowlist-completeness`: `external_mcp_save` and `identity_user_create` now open their exchange inside Jini, since merge-27.
    - `adopt-command`: flaky under load.
    - `mcp-ui-tool-calls-route.visitor-isolation`: a stale anchor, fixed in one line (`2780b51c`).
- Direct-importer chunks:
  - 00: 1326 pass, 66 fail.
  - 01: 897 pass, 5 fail. 3 are trash `member-adapter`: the purge date is now 30 days, not 60 (not caused by quality).
  - 02: 1265 pass, 10 fail. 8 are on merge-28's list; `share-database` gets a new Jini diagnostic; the rest need Postgres.
  - 03: 780 pass, 5 fail. 3 are on merge-28's list; 2 in `hydrate-blob-store-boot` also fail at 84f8f0cc.
  - **04-06 not run** (time).
- Admin, all 54 quality-affected test files: 1300 pass, 43 fail. **All 43 are on merge-28's admin red list.**
- Desktop: the gates `tests` gate passed, 2363 + 812 tests.

**Over-engineering review.** `Production LOC` for the Tovu quality diff `71aed388db..ec94cdfb` was **+1282 / −920 before the review**. The review commit `2b5d2ada` is +191 / −124, almost all import lines re-pointed across 68 files. That makes the quality diff **about +1473 / −1044 after the review**.
- **Removed re-export shells** (an owner rule). The Q-T01 cycle cut left re-export blocks in 4 files:
  - `admin-json-route-ports.ts`: 20 names, from `admin-request-ports.ts`, `shared/route-mount-support.ts` and `shared/admin-route-mount-support.ts`;
  - `admin-request-facts.ts`: `routeRequestFactsFor`;
  - `dev-auth.ts`: `getAuthedPrincipal`, `getAuthedCredentialKind`;
  - `admin-route-mount-support.ts`: `requireRouteErrors`, `routeAdapterFor`.

  All 99 importers now import from the module that owns the name.
- **Complexity:** two listed items were still at 11:
  - `copy-coordinator.ts pruneMigrationCopies`: the unlink loop moved to `removeMigrationCopies`;
  - `storage-routes.ts parseCleanupBody`: `parsePreviewGrant` added.

  Both are now ≤ 10. Order and messages are unchanged, and their 74 tests pass.
- Size: the repo's size eslint config, with `max-lines-per-function` 50 (blank lines and comments skipped), finds no function over 50 lines in the quality-touched files.
- Forwarding helpers: every new small helper builds or validates a value. None only passes arguments through, so none was removed.
- `isApiError` (Q-T02) was skipped by Codex (protected React callers) and is left as is.

## Phase 3: bug-triage tests (Tovu)
test | verdict | action
---|---|---
`commerce-attention.unit.bug-1128b` (Q-TB01-13) | CONFIRMED | **Fixed** `0546ef3f`, +14/−3. `needsAttention` read 10 workspace rows, then filtered by site. It now pages past other sites' rows until it has 10 of its own. Green, 64/64 commerce tests.
`domain-dns-adapters.bug-1128b` (Q-TB01-14) | CONFIRMED | **Fixed** `321fd02b`, +4/−1. `listSavedHostingHosts` also takes the reachable rows from `listDestinationHistory` (full ledger, latest per destination). The neighbour fakes now supply that port, with assertions unchanged. 70/70.
`repo.contract.bug-1128b` (Q-TB01-21) | CONFIRMED, **left red** | The race is in Jini cms `updateMediaMetadata`: it does read → apply → `save()` with no version check. Proposed fix (Jini, MJ): save with `saveIfVersion`, and on a miss re-read and re-apply the edit, about 10 lines. This cannot be fixed in Tovu.

Q-JB03 is Jini platform and identity code, so it is MJ's.

## Phase 4: coverage
- `development/coverage-full-2026-11-28.md` on integ: 2249 files, commerce excluded.
  - **944 at 100/100/100**: website 375/1519, admin 427/504, desktop 142/226.
  - **162 files were raised to 100, or re-measured at 100, in this run** (website 73, admin 42, desktop 47).
  - Rows tagged `m28` still show merge-28's numbers. The website figure is a lower bound: shards 5-7 were never measured, so those files show 0.
- `development/coverage-exceptions.md` on integ: **8 EXCEPTION** (1 other-OS, 5 type-only, 2 sort tie-breakers), **44 REFACTOR** with proposed changes, **4 BUG** (3 fixed, 1 open), and ARTIFACT notes. ARTIFACT means a source-map comment or header line that shows as uncovered while every function and branch is hit.
- **Tests:** 73 gap-fill commits, all test-only except one bug fix. Every new test was mutation-checked by its subagent.
- **Production fix found by gap-fill:** `platform/site-dir/duplicate-pglite-store.ts:82`. A driver refusal on purge escaped raw instead of the documented `InternalError`. Failing test first, then fixed, +3/−3.
- Type errors that subagents' tests introduced (tsx strips types at runtime) were fixed by the coordinator: desktop `tovu-server.output` and `SharedKeys.render`, admin `Library`, `use-copy-keys` and `security-panel`, website `create-sqlite-route-deps`, `migration-backup-policy`.
  - One gap-fill case was dropped: it built an `ImportHistoryUnavailable` with status 409, which the type forbids. It is recorded as REFACTOR `mount-admin-system.ts:319`.
- **GAP left (main ones):**
  - Composition: `deps.ts` (branches; lazy getters at 102-160), `app.ts:323-324` plus getters, `modules/assistant.ts` (branches 151/219/223/294/496-522/692), `assistant-chats.ts:145-148`, `assistant-byok.ts:191`, `assistant-byok-turn.ts:293-294`, `assembly-phases.ts` b312 and fns 213/221, `trash-and-content.ts:63,125,175,220-225`, `assistant-and-site.ts` fns 59/60/106/118, `publish-export.ts` fns 82/244, composition `commerce.ts` (deferred).
  - Features: `custom-credentials/tool-registrations.copy.ts:130,133`, `tovu-credential-sets.ts:58`, newsletter delivery (its fixture needs overrides applied before build).
  - Platform: `media-repo.ts` branches, `site-root.ts:79`.
  - Admin: `AgentPlugins.tsx:41`, which is blocked because its whole unit file is red from a missing AdminKitProvider; the branch-only rows 1-52.
  - Desktop: `main/index.ts`, `App.tsx onDeleteProject`.
  - Every website row tagged m28 below 100.
- Jini configs that measure subsets: MJ's part. merge-28 listed 8.

## Reds found that are not caused by this run (owner / bug-fix run)
- **Admin `describeApiError` redaction vs older tests.** `f4b1a253` (tv-bug-sec) made `apps/admin/src/lib/admin-http/request.ts:262` return the fallback for a plain `Error`. About 30 admin tests still expect the raw message: PublishContentDialog ×8, use-access-tokens ×15, Library, use-library ×4, T4-03 ×2, and others. All are on merge-28's list. Owner decision: either the tests are stale or the redaction is too broad.
- Website:
  - `publish-agent-tools.unit` "publish-host replacement HTTP 503" says "refused", not "couldn't be reached". This matches the unreached branch at `tool-registrations.copy.ts:133`.
  - `set-token-agent-tool.unit:234`: invalidate does not happen after seal.

  Both come from untested 11-26 WIP commits.
- `member-password-auth.test.ts:449` and `members-public-complete-sign-in.test.ts:260` expect `'internal error'`, but the redacted sign-in copy now appears.
- `create-app-route-table.pin` ×7: `passkeys/enroll` and `passkeys/confirm` are missing from the pin.
- `replacement.dialects` ×21: expected rows lack the new `captions: null`.
- identity/newsletter repo contracts: Jini now leaves out keys the tests expect as `undefined`.
- `delivery-tools.test` ×9: the fixture reassigns deps after the tools are built (`3ba1492e`).
- `checksums.test` ×2; `migration-manifest` GATE A (bigint).
- Admin `AgentPlugins.unit` ×39 and `Posts.unit` ×33: the tests render without an AdminKitProvider.

## Owner decisions
1. `describeApiError` redaction vs the admin tests above.
2. Q-TB01-21: the Jini cms fix (MJ, or the next bug-fix run).
3. Whether to delete or rework the 44 REFACTOR rows. Bug-fix run 2 could take them.
4. A fresh full website coverage run needs more cores or a longer box: about 16-20 min per shard × 8 even when the machine is idle.
5. `typecheck:scripts`: 9 errors from before this run.
