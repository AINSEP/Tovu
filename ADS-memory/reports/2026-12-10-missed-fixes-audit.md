# Fixes the owner ordered (2026-11-26 to 2026-12-10) that didn't land: audit

Read-only audit, 2026-12-10 (Pacific). No code was changed and no tests were run.
- Baselines: Tovu `origin/main` = 2e38c2fb2c (12-10 18:24). Jini `origin/main` = ba32d69e8 (12-10 21:44, version 0.7.14).
- Tovu pins `@jini-ai/*` at ^0.7.13 or ^0.7.12.
- DONE needs a commit on origin/main as proof. NOT DONE cites the file:line where the old behaviour still lives. UNVERIFIED means I could not prove it either way within the audit budget.

Status counts: NOT DONE 27 · PARTIAL 5 · LOCAL-ONLY 1 · DONE 27 · UNVERIFIED 8

## 1. NOT DONE / PARTIAL / LOCAL-ONLY

| # | Owner order (plain words) | Date | Where recorded | Status | Evidence | Owner repo |
|---|---|---|---|---|---|---|
| 1 | Desktop sign-ins and OAuth open in the user's default browser, not an app window | 12-07 | memory desktop_external_pages_use_default_browser.md (links to a missing plan) | LOCAL-ONLY (main still NOT DONE) | origin/main `apps/desktop/src/main/index.ts:887` still has `new BrowserWindow({ webPreferences: { session: contents.session …`. The fix is local commit 7e140342ed on unpushed branch `fix/desktop-signin-default-browser`, which another agent is working on. Jini has docs only (b91135dda). | Tovu |
| 2 | 0.7.13 gate relaxations: stop matching bare `token`/`routing` in guards | 12-09 | memory jini_0713_gate_relaxations_1209.md; Jini shared-lessons/jini-release-queue.md | NOT DONE | Jini guards.ts:33 (`token`), :34 (`routing`) | Jini |
| 3 | Approval wait about 30 min, not 2 min | 12-09 | same | NOT DONE | Jini `packages/core/src/…/approval.ts:15` has `APPROVAL_WAIT_TIMEOUT_MS = 120_000` | Jini |
| 4 | Tool-turn cap of 100 plus a Continue button | 12-09 | same | NOT DONE | Jini `DEFAULT_MAX_TOOL_TURNS = 8` at anthropic-messages.ts:230, google-messages.ts:246 and ollama-chat.ts:223. Tovu `apps/website/src/server/runtime/composition/modules/assistant-byok-turn.ts:32` has `BYOK_MAX_TOOL_TURNS = 24`. No Continue UI. | Jini + Tovu |
| 5 | `navigate` allowed to any admin route; gates 4–7 go | 12-09 | same | NOT DONE (UNVERIFIED in detail) | No commit found on either main | Jini |
| 6 | Command search defaults to SQLite FTS5 (node:sqlite), memory fallback, engine port wired by the host | 12-09 | memory jini_command_surface_no_sqlite_default.md; queue J4 | NOT DONE | No engine port in `packages/mcp`. The weighted memory fallback (dfe58054a) and ranking (38eb9f371) landed, but the FTS5 default did not. | Jini |
| 7 | Kysely node:sqlite dialect (J5) | 12-09 | queue J5 | NOT DONE | No commit or file found | Jini |
| 8 | Long-chat notice: "Continue in new chat", repeated every 50k | 12-09/10 | jini-release-queue.md | NOT DONE | Only the old 200k warning exists: `packages/chat/src/core/transcript.ts:24` `DEFAULT_HIGH_INPUT_TOKEN_WARNING_THRESHOLD=200_000` | Jini |
| 9 | Queue item 8: core frontend-control metadata for page.scroll/press_key/go_back/wait_for/upload_file | 12-09 | jini-release-queue.md item 8 | NOT DONE | `packages/core/src/tool-metadata/frontend-control.ts` lacks those verbs. Agentic added them in facb65320; Tovu works around the gap in 64b363f4d6. | Jini |
| 10 | Queue item 9: plugin lock must expire, not hang forever (Composio 0-byte lock) | 12-09 | jini-release-queue.md item 9; Tovu open-bugs | NOT DONE | `packages/agent-plugins/src/lifecycle/persistent-state.ts:18` has `staleMs: Infinity` | Jini |
| 11 | Queue item 5: redactValue must not mask PII numbers / ordinary words | 12-09/10 | jini-release-queue.md; shared-lessons/inbox.md (DIFM "I [REDACTED]ded", zod key names) | NOT DONE | No commit. Inbox entries are still OPEN. | Jini |
| 12 | Queue item 6: dependency audit upgrades (99 vulns) | 12-09 | jini-release-queue.md item 6 | NOT DONE | No commit found | Jini |
| 13 | Merge the Jenzi software-engineering / design-taste agent plugins into Jini | 12-09 | queue; inbox [Jenzi] "seven split agent plugins … unmerged branch" | NOT DONE | `origin/software-engineering-plugin-0.3.0` is 4 commits ahead of main (tip 2f25bd811, 12-09) and is not merged | Jini |
| 14 | Expo onboarding skill | 12-09 | queue | NOT DONE | Queue says "Not started" | Jini |
| 15 | Calendar as an agentic plugin plus a regular plugin (not a Jini package) | 12-09/10 | memory calendar_agentic_plugin_not_jini_pkg_1209.md | NOT DONE | No commit. OM inbox entry: plugins can't own durable data (OPEN). | Jini/OM |
| 16 | Cookie consent auto-arms and holds known trackers by default; never block publish | 12-09 | memory cookie_consent_auto_arm_approved_1209.md; development/plans/2026-12-09-cookie-consent-protection.md | NOT DONE | Jini `packages/cookie-consent/src/site/config.ts:24` has `enabled: false`. service.ts still returns deploymentRefusal `CONSENT_UNAVAILABLE`. No consent commits after 7030ced10. Raw tracker hold (J8) is missing. | Jini |
| 17 | Fix consent preview-switcher bug | 12-09 | Tovu open-bugs ~1123/1147 | NOT DONE | `apps/website/src/…/site-consent-http.ts:44` has `get preview() { return hasRequestRenderTheme(...) }` | Tovu |
| 18 | All apps move to Electron 45.7.0 | 12-09 | memory all_apps_node_sqlite_electron_45.md | NOT DONE | `apps/desktop/package.json:82` has `"electron": "43.8.6"` | Tovu |
| 19 | All apps move to node:sqlite (better-sqlite3 only as fallback) | 12-09 | same | NOT DONE in Tovu | Root `package.json:185` has `"better-sqlite3": "^13.0.0"`. The Jini side (c11163aae) is DONE. | Tovu |
| 20 | Architecture docs in docs/architecture/ that answer "how does X work" | 12-02 | memory architecture_docs_answer_how_questions.md; todos | NOT DONE | No `docs/architecture/` in either repo's main | Tovu + Jini |
| 21 | Iron rule audit: every UI control has a command/tool, plus a gate | 12-02 | memory iron_ai_can_do_anything_user_can.md | NOT DONE | No audit report and no gate script found | Tovu |
| 22 | kUInetic in Tovu admin (owner GO) | 12-06 | Jini lane queue item 8 | NOT DONE | No commit found | Tovu |
| 23 | 99% coverage (HIGH) | 11-28 | todos / memory coverage_runs_last | NOT DONE | No commit raising the gate | Tovu + Jini |
| 24 | Test-speed items 2–4 (affected-only runs, fix slowest tests, cache) | 12-10 | memory test_speed_plan_1210.md | NOT DONE | No commits in either repo | Tovu + Jini |
| 25 | B199: Test-connection live probe; owner decides which side moves | 11-29 | owner_decisions_2026_11_29 (TB15) | NOT DONE | `apps/website/src/features/external-mcp/__tests__/probe-card-binding.unit.test.ts:69` is still `{ todo: 'B199 …' }` (433ffdccad) | Tovu |
| 26 | Publisher signing | 12-0x | queue backlog | NOT DONE | Backlog only | Jini |
| 27 | Tool-routing hints in Jini tool descriptions plus `alwaysLoaded` | 12-10 | shared-lessons/inbox.md [Tovu] request | NOT DONE | `git grep alwaysLoaded` on Jini main finds nothing | Jini |
| 28 | Delete Tovu's temporary hostInputExamples map after 0.7.12 | 12-09 | 0712 queue item 9 | PARTIAL | Jini side landed (5e9e916b4). Tovu `apps/website/src/assistant/tool-registrations.ts:470` still has the map, with the comment "…then this temporary map is deleted". | Tovu |
| 29 | Drop Tovu's own "Never invent a tool" line now that Jini ships it | 12-09 | 0712 queue item 8 | PARTIAL | Jini `command-meta.ts:8` has it. Tovu `assistant-byok-preflight.ts:22` still adds its own copy. | Tovu |
| 30 | Local-owner chat gets full Mac access | 12-10 | memory local_owner_chat_full_mac_access_1210.md | PARTIAL | Jini ab3aead7f (0.7.14) landed. Tovu pins 0.7.13 and doesn't wire it: `git grep 'filesystemAccess\|local-full' apps` finds nothing. | Tovu |
| 31 | Test steps over 10 min split into parallel shards (all apps) | 12-09 | memory ci_shard_slow_tests_1209.md | PARTIAL / UNVERIFIED | Jini 1c29a2727 is DONE. Tovu `ci.yml` build-and-test is not sharded; only coverage-report.yml is. | Tovu |
| 32 | Mark fixed bugs fixed in the trackers | 12-10 | memory owner_fix_orders_need_durable_tracking.md | PARTIAL | Tovu `development/open-bugs.md` line ~6 still says OPEN for the personal-MCP-off fix (shipped as Jini 1a5965e6e). Jini `todo.md` ~233/240 says the 0.7.9 tools are "NOT scheduled" though they shipped. | Tovu + Jini |

### Open Tovu open-bugs.md entries (12-09/12-10, owner standing order "fix eventually"): all still OPEN
- R2-BUG-2: consent card shown as `settings_set_value`.
- Composer ignores the saved model; duplicate model labels.
- The all-28 MCP toggle.
- Starter template comments ship in public pages.
- Admin API gaps: members create/re-enable, empty bodyHtml, menu expectedVersion, settings 404 copy, backdating.
- Parked daemon 503s logged as incidents.
- BUG-2: 503 jargon card (`assistant-daemon-client.ts:124-125`).
- No test-stack start command or `.env`.
- Stale capability inventory.
- site-chat transport tests: 5 red. site-chat test typecheck: 38 red.
- Dev-script crashes: fixed, but no regression tests yet.
- platform email-template catalog type cast.
- recharts approval pin stale.
- Incident reference double-report.
- Pre-existing reds: automatic-plugins-50-ids-spin, byok-routes two reds, set-token-rotation-order-spins, route-deps tests read the dev site.
- Error gate: 65 new.
- Agent process holds the site DB.
- SI packaged inlined Jini.
- MERGE-26/27 opens (typecheck:tests 1089, and others).
- Cookie consent plan review items.

### Open Jini shared-lessons/inbox.md items from 12-10 (all Status OPEN)
- Page verbs have no approval class (six tools, including page.batch).
- Jenzi: native CLI runs can't get the four-tool mount.
- DIFM: 0.7.12 dropped `transaction` without a breaking note.
- Canvas board can't be used as an editable host board; layout-sync treats any revision bump as a conflict.
- DIFM goals: four missing primitives.
- Expo UI skills are out of date for SDK 56.
- OM: chat progress line shows raw tool ids.
- OM: unreleased feature shipped under a published version.
- Tovu: a partial bump crashes on mcp 0.7.11.
- platform `createEmailTemplatesAgentToolCatalog` return type is inferred.
- `describe_tool` on an unknown id gives the wrong message.
- In-app Claude Code can't receive peer replies.
- OM: catalog rebuilt on every meta-tool call.
- DIFM stress re-run: two failures.

## 2. DONE (proof on origin/main)

| # | Order | Proof |
|---|---|---|
| D1 | 0.7.12 queue items 1–5, 7–12 (MCP HTTP handler, never-invent guidance, paging, structural redaction) | Jini 5e9e916b4, e39611916, 466783411; `packages/mcp/src/index.ts:22`; `command-meta.ts:8` |
| D2 | node:sqlite `openSqliteConnection` (J1) | Jini c11163aae |
| D3 | Driver-neutral SQLite ranking (J2) | Jini 38eb9f371 |
| D4 | Weighted memory fallback search | Jini dfe58054a |
| D5 | Jini CI shards | Jini 1c29a2727 |
| D6 | Oxlint + tsrs base checkers, Jini | Jini e1b3d8a00 |
| D7 | Oxlint + tsrs, Tovu; pre-push runs only cheap gates | Tovu ff5f25b7ed, 2e38c2fb2c |
| D8 | Claude Code personal MCP off | Jini 1a5965e6e (0.7.13) |
| D9 | 0.7.9 generic tools + AdminShell gaps | Jini 6edcfab9c, 07de3939f, ad9dbbe99, 7c9a17abd, 1b06530bd, 4eae1a628, c5ac2e8cd, df01cf7a9 |
| D10 | Open-bugs audit committed | Tovu 0f6fd6c143, 105063a3a0 |
| D11 | Desktop chat resume notice styling | Jini `dock.css:199` (`jini-chat-pane__notice`) |
| D12 | Fork chat from a message | Jini c8ea813db |
| D13 | local-full filesystem access (Jini side) | Jini ab3aead7f |
| D14 | Frontend verbs in agentic | Jini facb65320 |
| D15 | P26: empty stream shows a plain message | Jini `packages/chat/src/core/assistant-client/ag-ui-transport.ts:304` |
| D16 | TB30: private backup with credential warnings after owner confirm | Jini `packages/devops/src/backup/site/tool-registrations.ts:69` (`acknowledgeCredentialWarnings`) |
| D17 | JB17: invalid-plan error first | Jini cf0507de7 / eb559656e |
| D18 | Access-token refresh keeps the last good lists | Jini ef5a5670b |
| D19 | Queued message "Send now" | Jini chat i18n "Send now" + "Try Send now again" strings |
| D20 | Restore cut Jini UI features (asset grid/tree, connectors, memory) | Jini `packages/ui/src/features/{asset-grid,asset-tree-browser,connectors,memory}` |
| D21 | Key reuse via `credential_copy_from_project` | Tovu `apps/website/src/features/custom-credentials/credential-copy-tool.ts` |
| D22 | Assistant toggles default ON (Claude in Chrome) | Tovu `apps/website/src/assistant/runtime-preferences.ts:26` |
| D23 | Bash on, with tool-gap logging | Tovu 4a59ce34ad, b2946d2b0d |
| D24 | Visitor retries dedupe by stable turn id | Tovu `apps/site-chat/src/site-assistant-transport.ts:94,113` (`DUPLICATE_TURN`, turnId) |
| D25 | Theme default selectable in the template picker | Jini `packages/admin/src/pages/PageEditorChrome.tsx:174-187` |
| D26 | Local-only Jini commit 5cd757ef8 | Same lines pushed as 68da26613 |
| D27 | Tovu b765405343 | On origin/main |

## 3. UNVERIFIED (not proven either way)

| # | Order | Date | Note |
|---|---|---|---|
| U1 | Each theme copy keeps its own light/dark mode | 11-30 | No clear commit found |
| U2 | Site transfer copies `agent_pause_holds`, excludes `blob_gc_journal` | 11-30 | Neither table name appears in transfer code on either main. Likely NOT DONE. |
| U3 | bigint widening migration | 11-30 | Only commerce money bigint (f72a63342d), not a general widening |
| U4 | Desktop general chat gets site tools | 11-30 | No commit found |
| U5 | Old trash rows keep their purge date | 11-30 | Trash shows retentionDays; old-row behaviour not checked |
| U6 | `house-rules.md` always-on | 11-30 | No `house-rules` file. Rules may have been folded into how-tovu-works SKILL.md:8,44. |
| U7 | Queued "Send now" also stops the reply, plus the × icon | 12-01 | Strings exist; stop behaviour not checked |
| U8 | No local model downloads; whisper.cpp only as a later add-on | 12-08 | voice uses macOS speech (`native-mac-transcriber.ts:8`); looks DONE, not traced |

## 4. Lost tracking

- **Dangling plan link:** `desktop_external_pages_use_default_browser.md` ends with "Tracked as Jini ask B ([[jini-asks-plan-1207]])", but that plan never existed. This is why order #1 sat for 3 days. Older dangling links (chat_composer_draft_persistence, tovu-ci-off-reenable-checklist) predate the window.
- **Queues kept only in scratch (harness-tmp, cleared on reboot):**
  - `…/s/861600736510/scratchpad/jini-0712-queue.md`
  - `…/s/536825052594/scratchpad/j0712/GATES-AUDIT.md` and `R.diff`
  - `…/audit/` and `tovu-0711-voice.txt`
- **Uncommitted copies:** a copy is at `ADS-memory/reports/2026-12-09-tovu-8f-scratch/`, but it is **untracked** (`git ls-files` finds nothing).
- **Bug inbox likely lost:** `docs/bug-inbox.md` is **untracked** and has 5 lines. The 8f handoff said entries were added there "tonight", and the R13 antigravity fallbackModels drift entry was "still to add". Those entries are probably lost.
- **Deleted file:** Jini `ADS-memory/.local-artifacts/jini-0710-generic-tool-asks.md` is gone; a Tovu copy remains.
- **Stale trackers:** Jini `todo.md` ~233/240 (0.7.9 tools "NOT scheduled", though shipped); Tovu `development/open-bugs.md` ~6 (personal MCP off still "OPEN").
- **Unpushed or orphaned commits:**
  - Tovu 7e140342ed (default-browser sign-in, on local branch `fix/desktop-signin-default-browser`; the shared checkout is on that branch).
  - Jini 5cd757ef8 (orphaned, superseded by 68da26613).
  - Jini otherwise has no local-only commits.
- **Unmerged remote branch:** Jini `origin/software-engineering-plugin-0.3.0` (4 commits) holds the Jenzi plugins that other apps already depend on.
- **Pointer-only queue:** Tovu `ADS-memory/jini-0713-queue.md` only points to Jini `ADS-memory/shared-lessons/jini-release-queue.md`, a private, uncommitted-status file. Check it is committed before relying on it.
