PARTIAL run CT | desktop steps green 10/10 (reverted 0) | AG-UI steps green 5/5 | old reds fixed 12 left 5 | desktop gates PASS (6/6 only with a 1-line Jini fix not yet on CJ's tip; 4/6 without) | 0.1.33 NOT READY (blocked only on that Jini fix landing in the published @jini-ai/daemon)

# check-1128 — run CT (Tovu)

- **Integ SHA: `1b6240f6`** on Tovu `integ/check-1128`, pushed. It is merge-30 `ddac4a94` plus Codex's `codex/host-agui-1128` (bundle tip `4ade0b89`; the merge was clean), plus 35 commits.
- **Jini used for the final verification:** CJ's pushed `integ/check-1128` at **`fc0b3d9f8`** (0.7.3-next.3), built locally in a separate worktree, **plus one local, unpushed patch** (below). Phases 1–2 first ran against a local merge of Jini merge-30 `ec2029ce6` and Codex `0fd43b1e7`. CT never pushed Jini.
- **Subagents:** 4 (desktop Tovu 7-9 + gates, AG-UI, admin reds, website reds). The coordinator did the reviewer cuts, the version bump, part of the admin reds, the Jini adoption fixes and the final verification.
- **Secrets:** gitleaks is not installed. I reviewed the diff by eye and ran a regex scan for key/token/private-key literals over `merge-30..integ/check-1128`: no hits.
- **Wall clock:** the sandbox clock jumped during setup. From container uptime, the run took about 1 h 40 min.

## THE ONE BLOCKER for 0.1.33 — a Jini fix CJ / the owner must land before publishing
`packages/daemon/src/core/tool-gaps.ts:248` audits **every** `tool_use` event, including the ones the delegated bridge emits with `toolOrigin: 'bridge'` (`delegated-tool-bridge.ts:275`). So every registered catalog tool the embedded host runs lands in the operator audit as a "Native tool used" row.
- The collector's own comment (`:233`) says bridge calls are audited by the catalog.
- Tovu's `desktop-agent.test.ts` "the bound desktop host executes a scoped tool through real Express, then retires its bearer" pins an empty audit, so the desktop **tests** and **coverage** gates fail (4/6).
- **Fix (1 line + a regression test):** `cloud-results/check-1128-CT-jini-tool-gaps.patch` on this branch: `if (payload.type === 'tool_use' && payload.toolOrigin !== 'bridge') recordToolUse(...)`. The test failed first; after the fix, `tool-gaps.test.ts` and the host suites pass 104/104. With it, **desktop gates are 6/6 on the final tree** (verified twice, the second time after the last Tovu commit).

## Phase 1: merge + typecheck
- `git merge --no-ff codex/host-agui-1128`: no conflicts.
- Typechecks, final tree (Jini fc0b3d9f8 + patch):
  - root `typecheck` (+ e2e): 0 errors
  - `typecheck:tests`: 0
  - admin: 0
  - site-chat: 0
  - desktop `typecheck`: 0 (inside gates)
- CJ's newer Jini tightened two cms ports. Tovu adopts them in `1b6240f6` (+4/−2):
  - `AssetToolDeps.mediaRepo` also carries `saveIfVersion` (the Q-TB01-21 compare-and-set);
  - the rename-term route passes the full `termRepo` (`findByIdFull`, Q-JB04-6).

## Phase 2.1: desktop-host extraction
| Step | Result |
|---|---|
| 0–6 (Jini) | CJ's run owns them. CT ran them read-only on CJ's tip: the daemon host + run-bearer suites pass **59/59**, and the section-E Jini regressions are green. Two reds on the early local build are fixed on CJ's tip: `bridge.test.ts:88` (086c754eb) and the delegated-tools type error (cut 1, 0e4c3cb0d). |
| 7 | Changeset and API baselines are CJ's (a19a2fb18, b67bf31e8). Tovu consumes them through `link:jini`, with no `file:` links in release inputs. |
| 8 (Tovu cutover) | Suites pass 111/112, and **112/112 with the Jini patch**. Fixed: 2 stale test mechanics (15110151: lease double-close after cut 8; Jini's `getAgentDef` returns a fresh bound object per call), 2 test type errors (cba47c8f), `planTurn` complexity 10→≤9 (e032de7e), and the smoke fixture `.mjs`→`.ts` for js-backslide (c5baff63). |
| 9 (opt-in) | Suites pass 39/39. New test `00ffa834`: sites-home stays on the runner stubs unless `TOVU_DESKTOP_EMBEDDED_CHAT` is exactly `1` (checked unset, `"0"` and `"true"`; mutation-checked with `"1"`). Attach and own-server never enter the selection. **The opt-in is OFF by default.** |

- **Existing JSON history:** `workspace-conversation-store.test` "the desktop adapter reopens legacy transcript and audit JSON at the same path" passes against the real Jini JSON store at `desktop-chat-conversations.json`. It checks byte-identical bytes on open, legacy fields, the manual title, audit rows, and that keys are kept after writes.
- **The 7 section-E bugs, all with a green regression test:**
  1. route spellings → Jini `delegated-tools-run-bearer.test`
  2. per-provider `agentId` → Tovu `desktop-agent-turn-policy.test` and `desktop-agent-runtime.test`
  3. audit-subscription / boot-leak / close → Jini `host.test` and `shutdown.test`
  4. unreadable file never overwritten → Jini `json-conversation-store.test` (5 cases) and Tovu `workspace-conversation-store.test`
  5. IPC sender admission, ownership and paths → Tovu `workspace-chat-ipc.test` (7 cases)
  6. redacted boot failure and offline readiness → Tovu `desktop-chat-main.test` and `workspace-chat-ipc.test`
  7. kernel-base handle leak → Jini `kernel-base.test`
- **Reverts:** none.

## Phase 2.2: AG-UI adapter (plan §4 order)
| Step | Result |
|---|---|
| 1 P26 contract (Jini) | Green |
| 2 server adapter (Jini) | Green |
| 3 client + package surface (Jini) | Green on CJ's tip, **438/438**. The early local build had 1 red test (approvals `:287`); CJ fixed it. |
| 4 website routes | 17 files, **151/152**. Fixed `1531acaf`: Codex's `site-assistant-ag-ui-resume` test registered `mock.module` after a static import had already loaded the real module (+3/−1, test only). The one red is pre-existing and not AG-UI (see reds). |
| 5 web clients | admin `assistant-transport.ag-ui` **79/79**; site-chat **239/239** |

- **Goldens are byte-for-byte unchanged:** `git diff origin/integ/merge-30-2026-11-28 -- apps/website/src/server/__tests__/goldens apps/admin/src/lib/__tests__/fixtures/admin-ag-ui-approval-wire.golden.json` is empty.
- **Behaviour kept:**
  - P26 still rejects with "The assistant stopped before replying. Send your message again."
  - The legacy visitor wire is kept: named SSE, `/confirm`, and the explicit `agui=1` opt-in.
  - The admin canary is still off by default.

## Phase 2.5: over-engineering + required cuts
- **Tovu required cuts (59e9a833):**
  - Cut 7: `DesktopBridgeAddressError` and the address branch are gone; `(server.address() as AddressInfo).port` is used instead.
  - Cut 8: the `closing ??=` memo is dropped.
  - Cut 9: the local `WorkspaceConversationSummary` interface is restored, with no Node-only Jini import in the renderer contract.
- **Also done:**
  - `env-read-debt.json`: removed exactly the 3 stale `JINI_*::desktop-agent.ts` entries (49e8a1ae). `check-env-schema` reported them as paid down.
  - Rewrote the stale comment at `renderer/workspace-chat-transport.ts:301`.
  - `turn.ts` double audit flush: CJ pinned single-write (33af7a660).
  - Jini cuts 1–6 are on CJ's tip.
- The desktop and AG-UI agents each read their whole diff and found no further clear padding.
- **Production LOC, Tovu (excluding tests, fixtures, goldens, json, md), against merge-30:**
  - Codex merge `9f2f2621`: **+1106 / −1724 (net −618)**
  - final: **+1120 / −1725 (net −605)**

  The +14 comes from the adoption fix (+4/−2), the external-mcp boundary fix (+18/−8, below), the `planTurn` split (+10/−2) and the cuts (−12 net).

## Phase 3: old reds (merge-30 MT list + owner decisions)
**Owner decisions applied:**
1. **`describeApiError` redaction:** about 40 admin test files now expect the exact fallback copy. Assertions were upgraded from `toContain` to `toBe`, never loosened. Where several fallbacks would hide which source wins, the inputs became distinct server `ApiError`s.
   - Dashboard (8aef18ae) also pins a network failure to its fallback, never the raw text. Its `is-error` negative assertions had become vacuous after Jini's `jini-dash-*` rename; they are fixed.
   - Also seo/security ports and media.
2. Q-JB03-1/2 CAS: Jini (CJ 8cf6e58c1 / 44b65f8d6).
3. Deferred: Q-JB03-3/4, Q-JB02-8. Not touched (Jini).
4. create-media-dictionary derived count: Jini (CJ 174439433).
5. P26 / chat stale tests: Jini, green (see AG-UI).
6. **Q-TB01-21:** CJ's cms fix a91e3c006 plus the Tovu adoption `1b6240f6`. Tovu `repo.contract.bug-1128b.test.ts` is **GREEN**.

**Fixed (12):**
- describeApiError admin tests
- `publish-agent-tools` 503: the test built its tool before swapping the status
- member sign-in redaction ×2
- `create-app-route-table.pin` ×7: the new real routes were reviewed, and order is unchanged
- `replacement.dialects`: `captions: null`
- identity/newsletter repo contracts
- `delivery-tools` ×9: the fixture now builds from live deps
- trash `member-adapter` (30-day `TRASH_RETENTION_DAYS`)
- `import-media-entity`: Jini's blob-write bindings
- `mcp-ui-allowlist-completeness`
- `domain-no-direct-tool-registration`: **a real boundary bug**. `external-mcp-host-copy.ts` imported `src/assistant` from feature code; it now gets the probe from composition (48094033, +18/−8).
- Q-TB01-21

Also fixed, outside the list: admin `Select` (Jini `jini-ui-select-*` names), AccessTokensTab notice order, the site-key preview method.

**Left (with reasons):**
1. **`set-token-agent-tool.unit:234`, Jini:** `integrations/src/credentialed-http/tools/tool-registrations.ts:302-338` `saveSetToken` never calls `operations.publish.prepareInvalidation` (create does, at :522/:535). Fix: prepare before `sets.replace` at :326, then `invalidate({ after: saved })`. **It is not on CJ's tip.**
2. **`checksums.test` ×2: a baseline edit, which the run rules forbid.** Five migrations differ from their pinned digests only by behaviour-preserving refactors, each proven by reversing it:
   - `tableExists(kernel, t)` → `tableExists({ kernel, table })` in 0002, 0011×2 and 0012;
   - `rebuildSubmissionTable` extracted in 0006.

   The owner can approve new digests:
   - 0002 `1a62d1ef839c589368fc00632c05128fe610df4f749e80c74d08a3e0d06e1a80`
   - 0006 `9e5c71a9683f2dfc3cb842328fb61cf3ad27d662db73763563c181d1b266dfc4`
   - 0011_archive `ffee7247aad7d1e10fdb7947df47a7a58cc815a7341988962f00417e6c829ca0`
   - 0011_drop `92286a106c8054387846d629f898e97b2cb45d4ddfc7d8cec91953de1dbb1d02`
   - 0012 `1728aa8596c23610df0afb18f4e25376d02bb4e1e8fc95aca204f386053872d7`
3. **`migration-manifest` GATE A: needs a schema step, deferred like decision 3.** `blob_gc_journal.attempts` was hand-edited to `integer` in `schema.postgres.ts`, and migration 0048 created it as `integer`. A widening migration plus a regenerated schema are needed.
4. **Admin `Posts.unit` ×30, `AgentPlugins.unit` ×39, `AccessTokensTab` ×1, `posts-i18n` ×6, probably the AgentPlugin* screens: Jini packaging bug.** About 22 `@jini-ai/admin` `exports` point at `./src/*.tsx` (e.g. `./posts/Posts`, `./screens/plugins/AgentPlugins`, `./security/host/AccessTokensTab`, `./pages/PageEditor`). They load a second `AdminKitContext` (`src/react/kit.tsx`) beside the host's `dist/react/kit.js`, so `useAdminKit()` throws.
   - The production Vite build would split the same way.
   - Fix: point those entries at `dist`; all 22 dist files exist.
5. **Admin, not diagnosed in the time box** (nothing weakened):
   - `use-access-tokens` background reload: Jini 643621126 now drops rows on a rejected reload; owner/Jini to confirm.
   - `media-i18n` null read-failure ×2: Jini `useMedia` sends the local, localized read error through `describeApiError`, so it collapses to "upload failed". Fix in Jini: don't redact a locally created error.
   - `admin-route-lazy-loading` ×9, PostEditor.dom ×16, use-page-editor ×3, PageEditor, WidgetPickerDialog ×1, and singles: StaticSiteTab, AssistantDock.hooks, Roles, Plugins, Sites, SourceControl, widget-embed-extension, create-site-admin-password, use-skills, ExternalMcpSettingsPanel ×2.
   - About 120 failures from rows the timed-out full run never reached.
   - The full admin suite does not finish inside 20 min on 4 cores.

**New pre-existing red found:** `site-chat-stream.golden.test.ts` "page.navigate to a published page…" also fails on unmodified merge-30.
- The test calls navigate with `{ page: "p-live" }`, but `visitor-page-tools.ts` now addresses pages by `{ slug }` (squash c0f1068a).
- The golden pins `"page": "p-live"`, and goldens are frozen, so this needs an **owner decision**.

**Possible styling regression to check:** Jini's Select renders `jini-ui-select-option` / `-list` / `-empty`, but Tovu `apps/admin/src/styles/select.css` still targets `.select-option`, `.select-list` and `.select-empty` (Jini `admin.css` covers only the trigger, as far as checked). Not changed in this run.

## Phase 4: desktop 0.1.33
- `apps/desktop/package.json` and `package-lock.json` (both entries) went from 0.1.32 to **0.1.33** (37903e80), with `RELEASE-NOTES-0.1.33.md`. **No tag.**
- **Desktop gates on the final tree `1b6240f6`, linked to Jini fc0b3d9f8 + the tool-gaps patch:**
  ```
  PASS tree-quiet | PASS tests | PASS typecheck | PASS coverage | PASS complexity | PASS js-backslide
  6 gates: 6 pass, 0 fail, 0 DISABLED — check-gates: OK
  ```
  Without the patch: 4/6 (tests and coverage fail on the one audit assertion).
- **Packaged build smoke:** not possible. The sandbox is Linux, and packaging, signing and the ASAR/staged-closure checks target macOS. `smoke:packaged-embedded-chat` and `smoke:packaged-chat` were **not run**.
- `check-no-linked-jini.mjs` fails, as expected, while Jini is linked.

## What the owner's session must do to release
1. **Land the Jini tool-gaps fix** (`cloud-results/check-1128-CT-jini-tool-gaps.patch`) on Jini `integ/check-1128`. Ideally also land the `saveSetToken` invalidation and the `@jini-ai/admin` src→dist exports fixes above. Then publish `@jini-ai/*` (0.7.3-next.3 or the next bump).
2. In Tovu, `npm run unlink:jini`, refresh the root and desktop lockfiles to the published Jini version, then rerun `cd apps/desktop && npm run gates` (expect 6/6) and `node development/scripts/check-no-linked-jini.mjs`.
3. On a Mac, build the packaged app, run `npm run smoke:packaged-chat` and `npm run smoke:packaged-embedded-chat -- --platform-dir release` with the opt-in env, and run the ASAR/staged-closure checks.
4. Merge Tovu `integ/check-1128` into `main`, then tag **`desktop-v0.1.33`**.
5. Owner decisions pending:
   - checksum digests (Phase 3, item 2)
   - GATE A widening migration
   - the page.navigate golden
   - use-access-tokens reload semantics
   - the Select CSS check
