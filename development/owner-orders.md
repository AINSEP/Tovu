# Owner orders not done (tracker)

Started 2026-12-10 from the missed-fixes audit (ADS-memory/reports/2026-12-10-missed-fixes-audit.md).
Rule (owner, 12-10): every owner-ordered fix lives here or in open-bugs.md until a commit closes it. Close an item only with the commit id. Handoffs list what's still open here.

Status: OPEN · IN PROGRESS · FIXED-PENDING-CI (commit) · DONE (commit)
Size: EASY = overnight batch 1 · HARD = later

## Easy (overnight batch 1)
| # | Order | Repo | Status |
|---|---|---|---|
| 1 | Desktop sign-ins open in the default browser, not Tovu's own window (12-07) | Tovu | FIXED-PENDING-CI (442a370b46, c44c516399); own-server windows need Jini 0.7.15 isExternalSignInUrl; manual check: session.fetch sends the login cookie |
| 2 | Guards stop matching bare "token" / "routing" (guards.ts:33-34) (12-09) | Jini | DONE in Jini 0.7.15; Tovu on it (bbf55aba0d) |
| 3 | Approval wait ~30 min, not 2 (core approval.ts:15) (12-09) | Jini | DONE in Jini 0.7.15; Tovu on it (bbf55aba0d) |
| 4 | Tool-turn cap 100 + Continue button (Jini 8, Tovu BYOK 24) (12-09) | Jini+Tovu | Tovu cap 100 FIXED-PENDING-CI (b7273d23ed); Jini turn counting + Continue button OPEN |
| 8 | "Continue in new chat" notice every 50k after 200k, with tooltip (12-10) | Jini | DONE in Jini 0.7.15; Tovu on it (bbf55aba0d) |
| 9 | Frontend-control metadata: scroll/press_key/go_back/wait_for/upload_file (0.7.12 queue 8) | Jini | DONE in Jini 0.7.15; Tovu on it (bbf55aba0d) |
| 10 | Plugin lock expires (persistent-state.ts:18 staleMs Infinity) (queue 9) | Jini | DONE in Jini 0.7.15; Tovu on it (bbf55aba0d) |
| 11 | redactValue stops masking numbers / parts of words (queue 5) | Jini | DONE in Jini 0.7.15; Tovu on it (bbf55aba0d) |
| 17 | Consent preview-switcher bug (site-consent-http.ts:44) | Tovu | FIXED-PENDING-CI (4c110049ab) |
| 25 | B199 Test-connection live probe (probe-card-binding.unit.test.ts:69 todo) | Tovu | FIXED-PENDING-CI (3d2692ccfb) |
| 28 | Remove Tovu's hostInputExamples map (tool-registrations.ts:470), Jini 0.7.12 replaced it | Tovu | PARTIAL: FIXED-PENDING-CI (ff0d4ea525) for the 13 Jini-covered entries; 22 still need Jini-authored examples |
| 29 | Remove Tovu's own "Never invent a tool" line (assistant-byok-preflight.ts:22) | Tovu | FIXED-PENDING-CI (aa0efa4ea1) |
| 30 | Local owner chats get full Mac access (Jini 0.7.14 `filesystemAccess:'local-full'`) | Tovu | FIXED-PENDING-CI (5aa465874e, 93a7736e0c) |
| 31 | Shard Tovu ci.yml build-and-test (steps >10 min) | Tovu | ci.yml has no slow test step left (moved to nightly.yml in 5cd9b7be07); nightly timings unchecked |
| 32 | Fix stale trackers (Tovu open-bugs personal-MCP-off; Jini todo.md 0.7.9 tools) | both | Tovu FIXED-PENDING-CI (08bf7676b4); Jini todo.md done (Jini d22c993de) |
| 33 | Site transfer copies agent_pause_holds, skips blob_gc_journal (11-30, unverified) | Tovu/Jini | FIXED-PENDING-CI (76848b73c5) |

## Hard (later)
| # | Order | Repo | Status |
|---|---|---|---|
| 5 | Navigate to any admin route + gates 4-7 (12-09) | Jini | OPEN |
| 6 | FTS5 default command search, host-wired engine port (J4) (12-09) | Jini | OPEN |
| 7 | Kysely node:sqlite dialect (J5) (12-09) | Jini | OPEN |
| 12 | Dependency upgrades for the 99 vulns | Jini | OPEN |
| 13 | Merge Jenzi software-engineering/design-taste plugins (branch 4 ahead) | Jenzi | OPEN |
| 14 | Expo onboarding skill | Jini | OPEN |
| 15 | Calendar agentic plugin + regular plugin (12-09). Owner 12-11: NOT a @jini-ai/calendar package — an agentic plugin | Jini+Tovu | IN PROGRESS: built on Jini branch codex/calendar-plugin (unmerged); Savant gap review 12-11 = adopt after fixes (no public/static export, no list view, app-specific manifest key, no workspace scoping, 3 real bugs) — Jini steward fixing on that branch; Tovu wires host binding, routes, persistence, consent, static publish after |
| 16 | Cookie consent auto-arm + tracker hold; publish no longer refused (12-09) | Jini+Tovu | FIXED-PENDING-CI (ad50ea5d31) |
| 18 | Desktop on Electron 45.7.0 (12-09) | Tovu | FIXED-PENDING-CI (1c75548476) |
| 19 | Tovu on node:sqlite, better-sqlite3 fallback only (12-09) | Tovu | FIXED-PENDING-CI (3b8330097c, desktop typecheck fix 667ad26b68); delete Tovu sqlite-driver.ts once Jini ships openNodeSqliteClient |
| 20 | docs/architecture/ in Jini and Tovu (12-02) | both | Tovu DONE (806c733585, docs/architecture/); Jini side open |
| 21 | Every UI control has an AI command: audit + gate (12-02) | both | Tovu audit + gate DONE (ab4a709c28, 9b772e774d; development/audits/2026-12-11-ai-parity.md): 418 gaps logged in open-bugs, gate blocks new ones; closing gaps in batches: parity-p1 merged (b01ff26493); parity-p2b (A15 A56 A58 A128, e2877bad4f) and parity-p3 (A130 A14 A137, 5b59b09b12) merged 12-11 ~19:45 PT, typecheck green, CI pending; Jini side open |
| 22 | kUInetic in Tovu admin (12-06) | Tovu | FIXED-PENDING-CI (a36bfc5d7a) |
| 23 | 99% coverage (11-28) | both | IN PROGRESS 12-11: cloud coverage run 48901657685, then Savant/Codex rounds (Jini brief coverage-drive-2026-12-11) |
| 24 | Test speed 2-4: affected-only, slowest tests, cache (12-10) | Tovu+Jini | FIXED-PENDING-CI (7d9c242551) |
| 26 | Publisher signing | Jini | OPEN |
| 27 | Tool-routing hints + `alwaysLoaded` (12-10) | Jini | OPEN |

## Next (waiting on Jini 0.7.15)
| # | Order | Repo | Status |
|---|---|---|---|
| 34 | Move Tovu to Jini 0.7.15; Continue button on `max_tool_turns`; pass `isExternalSignInUrl` to the app-window policy | Tovu | FIXED-PENDING-CI (bbf55aba0d + next 2); CLI daemon runs have no turn cap/end reason; "Continue in new chat" needs a Tovu fork-from-message action (none exists) |
| 35 | Jini examples for the 22 tools still in Tovu hostInputExamples (#28 rest) | Jini | OPEN |
| 36 | "Continue in new chat" notice: Tovu has no fork-from-message action and admin-shell does not forward onForkFromMessage | Tovu+Jini | Tovu side FIXED-PENDING-CI (1833535014); live with @jini-ai/admin 0.7.17 (onForkFromMessage forward) |
| 37 | Tovu cloud tests red: ~565 tests need migrating to Jini 0.7.5→0.7.15 contract changes (schemas, UI, persistence, CSS, i18n); ~420 more wait on the Jini safe-failure fix, shipping in Jini 0.7.16 (steward confirmed 12-11; bump Tovu then rerun). 17 fixed in fc7414a580. 12-11 triage of run 48914943026 (850 fails/400 files): A Tovu 169 files, B typed-error-text 191 (Jini 0.7.18), C other Jini 25, D infra 15; Jini evidence sent to jini-5e (ADS-memory/reports/2026-12-11-row37-jini-evidence/) | Tovu+Jini | OPEN (HARD): design done, Gemini review running |
| 38 | Owner 12-11 ~2:25 PM PT: finish the whole backlog tonight. Savant plans and architects each hard item and supplies the files; Codex judges and applies them; tovu-88 reviews before commit. Order: #16, #36, #18, #19, #24, #22 (+ #37 by Codex directly); #15 waits for a one-line owner definition of the Tovu calendar | Tovu | IN PROGRESS |
| 39 | Owner 12-11 (relayed by jini-5e; Jini ai-app-template.md §7): local access OPEN BY DEFAULT, user can lock it. One setting localAccess open\|locked (default open, shown in UI); both modes: loopback, exact Host, reject foreign/null Origin and cross-site Sec-Fetch-Site, JSON content type, no permissive CORS/PNA, same check on WS upgrade; locked adds per-launch cookie + MCP bearer; tools settings.local_access.get/.set (unlock needs approval card); "How Tovu works" Local access section. Scope: desktop-mcp-handoff, site-daemon-listener, MCP bearer, admin boot-session token. NOT the public website or member auth. Behind a Tovu port until @jini-ai/http-kit ships. Own PR after the #37 triage | Tovu | APPROVED by owner 12-11 ~8:30 PM PT (default open, lockable). design committed 945d31af5c (development/plans/2026-12-11-row39-local-access-design.md); Jini half accepted by jini-5e for 0.7.19 (they send the branch before publish so Tovu wire tests can run against it); Cloud build codex/39-build after #37 lands |
