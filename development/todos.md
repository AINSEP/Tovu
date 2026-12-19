# Todos — Tovu (website product)

> **Scope.** This is the **Tovu website-product** backlog (CMS runtime: kernel,
> data layer, content model, theme/plugin systems, admin UI, SEO/AEO/GEO plugins,
> WordPress/Payload/Directus/Ghost parity). It moved here in the 2026-07-06 repo
> split. Cross-references to `apps/website/src/…` and `apps/admin/src/…` refer to code in **this
> repository**; they are no longer merely Tovu-Runner port candidates. (Bare `src/…` paths in older
> entries predate the apps/website restructure — read them as `apps/website/src/…`.)
> Operator-shell / media-generation / agent-detection / the operator chat profile
> remain tracked in **Tovu-Runner**.
>
> `START-HERE.md` remains the architecture orientation document, but its greenfield
> status language is historical. Verify every backlog claim against current source
> before treating it as open.

> **REMIND OWNER — parked to-dos:** ~105 owner-deferred items live in [development/parked/todos.md](parked/todos.md) (moved 2026-12-09). Review monthly; next review 2027-01-09.

**Reference (added 2026-07-14):** competitive positioning vs. WordPress/Strapi/Directus/Payload/Ghost
(where Tovu is ahead vs. genuinely behind) + an agentic-control-plane/MCP-WebMCP-A2UI-MCP-UI readiness
gap analysis, written right after ADR-041/043/044/045 (Storage/Collections/Categories&Tags/Backups-Recovery)
were accepted. Informal, not debated/audited — a reference to revisit during future parity work and
before building the eventual agent tool catalog. See
`ADS-memory/reports/strategy/20260714-competitive-positioning-and-agentic-mcp-readiness.md`.

---

## Open now

1. **AI control parity.** Start with the current gap rows in [the control audit](audits/2026-12-11-ai-parity.md), then pick the highest-priority remaining app-owned action and verify the task from the UI through its command.
2. **Cookie consent acceptance.** On a disposable site, record outgoing requests before a choice and after Reject, then run the remaining banner and persistence cases in the checklist below.
3. **Coverage.** Read the latest per-file CI artifacts and identify one app-owned gap with missing behavior coverage. Follow the staffing and rollout recorded in [owner orders](owner-orders.md).
4. **Desktop conversation storage.** Capture a legacy JSON fixture with resumed and in-flight conversations, then define the retry-safe migration into desktop-only SQLite.
5. **Deployed site updates.** Trace the configured self-hosted restart and health callbacks from the admin notice and write down which deployment setup can complete the approved handoff.
6. **QuickTime and visitor chat acceptance.** First verify a small HEVC upload and a video above the conversion threshold. Then check the configured model label, reply truncation, retry and composer layout in a headed visitor session.
7. **Remaining CMS and release work.** Start the database review with one real query-parity fixture, and check the publish registry for missing plugin and skill contributions. Check the detailed sections for remaining headed acceptance, research and small app-owned work.

## Ready for Codex

**Remove the unusable approval payload from the held-back theme check.** In `apps/website/src/features/theme/tool-registrations.ts`, return the check result from `theme_check_held_back`. Verify that the separate restore action still requires human approval of the checked digest and that a plain check creates no approval plan.

**Correct the held-back theme route comment.** Compare the comment in `apps/website/src/server/inbound/admin-http/routes/themes/held-back.ts` with the current route and its test. Document the actual check and restore contract so callers can tell which operation needs approval.

**Make the plugin uninstall diagnostic actionable.** Inspect `captureEnableFailure` in `apps/website/src/server/inbound/admin-http/routes/plugins/__tests__/integration/uninstall.integration.test.ts`. Expose the captured exception message when the fixture fails, and preserve the existing assertions that establish the uninstall behavior.

**Document desktop resume subscription order.** Trace `observeAttempt` in `apps/desktop/src/workspace-chat-runs.ts` and the stream watcher in `apps/desktop/src/workspace-chat-ipc.ts`. Document why the attempt observer must attach before the watcher follows a native resume or its replacement.

### Reading the status notes

Reviewed against `origin/main` at `c1d88104d6`. **OPEN** includes remaining implementation, research or verification. **BLOCKED-ON-JINI** identifies a shared-package deliverable. **OWNER-DECISION** includes deferred work, product choices and owner-only operations. **DONE** identifies a landed change with its commit. The original entries retain their dated observations and intermediate branch notes. For live environments and owner-local artifacts, the status records the outstanding verification.

## ⭐ REMIND OWNER — NOT NOW, only when credits are plentiful (owner 2026-12-09 ~8:45 AM; credits reset in about 6 days): big refactor analysis for the OTHER apps, not Tovu

**OWNER-DECISION** — The listed apps are outside Tovu. Owner confirmation and credit availability are the next checkpoint.

- **Definitely:** DoItForMe and Open Marketing. **Maybe:** Sanaa Studio and Jenzi.
- **What:** find code that isn't needed, then go through the logs and git history to see why each piece is there. Where there's a cleaner way that fits our CI/CD rules and dependency injection, propose it.
- Never auto-start. Raise it with the owner only when credits are high (after the weekly reset).

---

## TODO (owner 2026-12-02 ~5:40 PM): architecture skills — one for Jini, one for Tovu — so other agents/apps self-serve instead of asking

**OPEN** — START-HERE.md and ADS-memory/docs/architecture exist. The requested vendor-neutral docs/architecture/SKILL.md is absent in Tovu. Jini's index is Jini-owned and the private template location needs the owner.

Owner: "rather than having all the other agents ask you how things are done… other apps that we build can just automatically build it."
- **Location (owner 12-02): NOT in `.claude/` — vendor-neutral so Claude, Codex and Antigravity all read it.** Plain markdown at `docs/architecture/` in each repo, with `SKILL.md` (Agent Skills frontmatter: name + description) as the index. Each repo's root `AGENTS.md` gets an Always-Consult line pointing at it (CLAUDE.md already defers to AGENTS.md).
- **AI template (owner 12-02 ~8 PM: renamed from "Jini playbook"; PRIVATE, NOT in Jini — market edge): `Jini/ADS-memory/shared-lessons/ai-app-template.md` (moved 12-10; private, excluded from Jini git). OPEN: pick a private home (private AINSEP repo).** Original ask: what a new AI-native app is handed on day one — how to wire agentic chat, tools + injection, SQLite/storage, agent plugins/skills, desktop + web shells, feature slicing, UI/UX design plugins; each line links into `docs/architecture/` for depth. Inputs: Tovu (this repo), Open Marketing and DoItForMe (asked open-marketing-2c and doitforme-9d for their blueprints 12-02; answers in their development/ folders).
  - v3 done (Tovu + OM + DIFM inputs and both reviews).
  - **Extraction candidates — all three apps built these themselves:** command/tool registry (risk levels, undo, approval previews), UI↔tool parity gate, migration runner, chat transport adapter, approval exchange. Also OM's zod 3/4 split (`.pnpmfile.cjs` hook) → move Jini ui/agentic/chat to zod 4.
- **Jini** (`Jini/docs/architecture/`, generic for ANY host app): short `SKILL.md` index (description lists what it answers so agents auto-load it) + `references/`: architecture (package map, domains, layers, injection gate), rules (house rules), chat, agent-plugins (auto-loading — seed from `ADS-memory/reports/2026-12-02-agent-plugin-auto-retrieval.md`), page-control (AI drives the UI), storage (StorageKernel, repo ports, sql/ adapters), tools (registration, metadata, search, approvals), new-host (step-by-step, Tovu + DIFM as examples), release (versions, next/latest, gates).
- **Tovu** (`Tovu/docs/architecture/`, Tovu-specific): apps (website, admin, desktop, site-chat) and the composition root, how Tovu wires each Jini piece, product features (sites, themes, plugins, publish/deploy, BYOK, desktop packaging), where tests/gates/CI live, open-bugs/todos/decision files. Seed from START-HERE.md, ADRs, AGENTS.md, memory hubs.
- Both: every reference cites real paths/exports; add a CI check that fails when a cited path or export disappears (keeps them from rotting). Other apps (DIFM, future) point their AGENTS.md at Jini's `docs/architecture/SKILL.md` (from the Jini clone / published package) — no per-agent copies.
- Build: Codex writes from existing reports/docs; Claude reviews for accuracy + over-engineering. ~0.5 day each, 0% Claude credit.

## ⭐⭐ IRON RULE AUDIT (owner via DIFM 2026-12-02 ~9 PM): can Tovu's AI do everything a user can — and what they'd struggle with?

**OPEN** — ab4a709c28 and 9b772e774d landed the inventory and CI ratchet. Use development/audits/2026-12-11-ai-parity.md and current parity rows for remaining gaps and live task evals.

Rule: every user-facing control (admin + site-chat + desktop) maps to a registry command for the same outcome PLUS the read/context tools needed to use it (positions, IDs, current page/selection); "chatless" only for human-only acts (signing, passwords/OTPs, OS grants) with a reviewed reason. Tovu has only `check:route-tool-parity` (routes → tools). Do: (1) read-only audit of every admin page/control/dialog incl. "struggle" gaps (tool exists but AI lacks context) — Codex 6.2 Sol High read-only on the integ clone AFTER the 0.7.5 release frees it; (2) extend the gate to controls with reason categories; (3) eval tier: ask the AI to do each page's main jobs. Jini could offer a control→command mapping helper (DIFM asked). **Approach (owner 12-02: efficient, no tags on everything):** buttons call the same `invoke(command)` the AI uses (parity becomes a lint rule: no state-changing handler outside a command); commands declared once → auto-projected to MCP + AG-UI frontend tools + WebMCP (Jini agentic `core/dom/model-context.ts` already; Tovu admin registers in `App.hooks.ts`); kit components emit handles automatically; ONE `get_page_context` tool per app + a few domain locators; accessibility-tree fallback for the long tail. DIFM's version: their AGENTS.md rule + audit + gate. **Reuse DIFM's format (done 12-02):** main audit `/Users/la/Programming/DoItForMe-research/ai-tooling-gaps-codex-2026-12-02.md` (per-page control table covered/gap/human-only, ranked gaps with command proposals, top-15 struggle points, cheap gate, batches), fix plan `…/ai-gaps-fix-plan-2026-12-02.md`. Reason categories: transport · human-signature · human-secret · os-permission · human-decision · gap (stable issue key, shrink-only baseline); `assistedBy` = command that prepares the human's consent/review. Gate counts ACTIONS not channels (counting channels is how DIFM's PDF gap slipped through) and fails when a listed tool is hidden from the AI; descriptions carry a minimal example; typed `invoke()` + lint for state changes outside commands (baseline pilot); one `get_page_context`.

## TO THINK THROUGH (owner 2026-12-02 ~10 PM): open source vs closed, repo hosting, CI minutes, desktop downloads

**OWNER-DECISION** — The AINSEP/Tovu origin and public-release workflows are current evidence. Hosting, visibility, billing and distribution require the owner.

Owner leans "stealth": keep the product private but keep using GitHub. Points to decide together:
- **Today Tovu (AINSEP/Tovu) and Jini are PUBLIC**, so every push is readable. A public mirror for "free CI" = effectively open source. Private repo name doesn't matter (private is private); a second personal account to get more free minutes conflicts with GitHub's one-free-account-per-person terms — check before doing it.
- **CI minutes (GitHub billing usage API):** public repos are free and unmetered — Nov: Tovu 37,415 Linux + 1,025 macOS + 184 Windows min (gross ≈ $290, billed $0); Dec 1–2: Jini 18,517 Linux min (gross ≈ $111, billed $0). A private free org gets ~2,000 Linux min/month (macOS ×10) → Tovu would need paid minutes or a **self-hosted Linux runner** (best value; not the owner's Mac).
- **Open core option:** Jini stays open; Tovu, DoItForMe, Open Marketing, the AI template stay private.
- **Desktop downloads + auto-update** can't come from a private repo's Releases: publish installers to a public binaries-only repo or object storage (R2/S3) and point electron-updater there.
- Also: the AI template must never land in a public repo (`docs/playbook/` is git-excluded locally).

## ⭐⭐ HIGH PRIORITY (owner 2026-11-28): finish testing to 99%+ per file, refactor where needed

**OPEN** — development/owner-orders.md row 23 supersedes the November snapshot. Use .github/workflows/coverage-report.yml to get current per-file gaps before assigning work under the owner's staffing constraint.

Owner: "we have a disastrously low number of tests... not high enough... put this as a high priority to-do." Waiting on credits (Opus writes them; owner said not Codex for now).
- **Target:** every file ≥ 99% lines/branches/functions (100% is the standing rule), except the allowed EXCEPTION kinds (barrels/type-only, other-OS paths, deterministic sort tie-breakers). Code that can never run → REFACTOR/delete, not tested.
- **Where it stands (merge-30, 2026-11-28):** Jini 6,222/6,891 files at 100% (536 with gaps, 111 REFACTOR rows). Tovu desktop 142/226, admin 427/504, website ≥375/1,519 (lower bound: website shards 5–7 never measured fresh; a full website measure needs ~8 × 16–20 min, so give it more cores or a longer run). Thousands more are below 99% once measured fresh.
- **Lists:** `development/coverage-full-2026-11-28.md` + `development/coverage-exceptions.md` on `integ/merge-30-2026-11-28` in BOTH repos; Tovu reports `cloud/merge-30-{MJ,MT}:cloud-results/merge-30-*.md` (GAP-left sections).
- **Also:** ~150 older red tests (admin describeApiError redaction ~30, AdminKitProvider ×72, route-table passkey pins, Jini manifest checks); 155 REFACTOR rows (Jini 111 + Tovu 44) to delete/rework; Jini coverage configs that measure only subsets → widen to all shipped source.
- **How:** Opus cloud rounds with the keep-dispatching loop (gap-fill-1127 round-3 brief + merge-30 brief are the templates). Measure fresh first, then fill.

---

## TODO (owner 2026-11-29, after item 9 single install): desktop chat vs site chat storage

**OPEN** — desktop-chat-main.ts still uses desktop-chat-conversations.json. site-databases.ts resolves each site's own chat.db. Characterize the existing JSON before designing an idempotent migration.

- **Desktop app, two SQLite databases in the app's data folder:**
  - `chats.db` holds desktop chats only.
  - A general app database holds config and later the marketplace, installed plugins, and other app-wide state.
- **Site chats stay in each site's own `chat.db`**, next to its `content.db`. This already works.
- **Desktop chats today:** they live in `desktop-chat-conversations.json` (`apps/desktop/src/desktop-chat-main.ts:156`, `createJsonConversationStore`), which is open-bugs line ~2072. Move them to `chats.db` and carry over the existing chats.
- **Routing:** a new chat opened inside a site (including a brand-new site) is a site chat. A new chat from the desktop app is a desktop chat.

## TODO (owner 2026-11-22 ~9:40 PM): visitor assistant chat — show the model + UI pass (Sonnet)

**OPEN** — 05a4a62096 and 758461edf2 shipped the model label, retry and rendering fixes. The remaining acceptance is a headed visitor session using the configured model, including mobile and failure states.

- Show which model answers the visitor chat (small label in the "Ask this site" panel header or under the composer, e.g. "Gemini 3.8 Flash"). Today it runs 3.8 Flash. Owner 11-23: the ask is only to SHOW the model; the owner changes the model on the backend themselves — do not switch the default. (Label built on `codex/visitor-chat-tovu` 05a4a62096, pending review/combine.)
- Bugs seen in owner screenshot (tovu.dev, 9:39 PM): (1) answer cut off mid-reply ("Here is the complete list of the 11 posts" then nothing; the model itself says an earlier reply "was cut off accidentally"); (2) the scroll-to-bottom button sits on top of the newest user message bubble ("what model are…" hidden); (3) send button looks disabled/washed out next to the composer; (4) earlier first prompt failed and a retry worked (see open-bugs VISITOR-CHAT intermittent).
- UI pass with Sonnet (owner): keep the theme's design system (no new fonts/accents), follow the ui-ux-design rules (all states, mobile first, 6-width screenshot gate), verify in the real browser (Claude in Chrome) before calling it done.

## LATER (owner 2026-11-22): leftover disk cleanup that needs apps closed

**OWNER-DECISION** — Machine-local cleanup requires live-process and owner checks. The original completed cleanup is historical.

- (11-22: Electron, electron-builder and tovu-desktop-updater caches deleted, ~1.1 GB.) Owner: do NOT touch Chrome/Firefox (own browsers) caches. Claude cache: only when no session is open.
- Browser-helper folders in `~/.npm/_npx` used by running MCP servers (playwright-mcp `9833c18b2d85bc59`, chrome-devtools-mcp `15c61037b1978c83`, `ba38acecdf97096f`) — delete when no MCP helper is running (they re-download on next use).
- (DONE 11-22: dev desktop caches cleared, 4.3 GB → 41 MB.)

## LATER (owner 2026-11-22): prune old Claude Code versions

**OWNER-DECISION** — Installed and in-use CLI versions are machine-local. Leave the cleanup for an owner-approved idle window.

- `~/.local/share/claude/versions` keeps every installed Claude Code version (~370 MB each); on 11-22 four were still in use by open sessions (2.1.323/325/327/330), so only 2.1.328 was deleted. When no old sessions are open, keep the running version + newest 2 and delete the rest.

## Leon's portfolio: deferred, remind the owner (2026-11-08)

**OWNER-DECISION** — Booking URL, contact email, portrait and demo footage need owner inputs.

- Create a Calendly booking link and choose a contact email, then wire them to "Start a project" (a dummy button until then).
- Animated 3D cartoon portrait: an original Pixar-style Black man with glasses, replacing any real photo.
- Scrolling video clips of Jared Floyd Motion, Mathey Frame and Xander Estin Runway; possibly a scrolling video with Leon saying what he can do for clients.

## ⭐ THURSDAY 2026-11-05 (owner 2026-11-02 ~10:45 PM): agreed-but-never-built debate items — do these

**OPEN** — Use development/open-bugs.md and owner-orders.md to trace surviving cases. Current server/error-mapping/respond.ts and the deployed update path supersede the older no-shared-path premise in this queue. Npm publishing and permissions remain owner calls.

From the debate follow-through audit (`ADS-memory/.local-artifacts/debate-followthrough-audit-2026-11-02.md`, evidence there). Most "done" pieces exist only on merge-1029, not main.
3. **MCP sources design v2.1 (10-27 debate):** security prerequisites shipped; waves W1–W4 (~670 lines) not built; 2 owner questions still open (M–L).
4. **Commerce (10-21 debate):** Jini kernel + Phase 1 done, but Tovu still runs legacy lipay/store code — wire it in (M); geo + fraud-graph layer not built (L).
5. **Vibe-coded apps → Tovu, "all three ways" (owner 10-24):** not started (L).
6. **Consent redesign (10-26 debate):** P4 not done — delete the old parse5 engine; Tovu still imports it. Low urgency (banner off).
8. **Restart→fallback supervisor: Codex FIX FIRST (5 P1 + 4 P2)** — review `ADS-memory/.local-artifacts/restart-fallback-2026-11-03/review/out/R-restart-fallback.md` (commits Jini 1bf885dff/a145ba55e, Tovu cc53588d8/e102bf231 on merge-1029; NOT in desktop 0.1.27). Fix, then cloud-test.
9. **No generic errors, anywhere (owner 2026-11-03 ~2:10 PM):** one shared Jini mechanism — every user-facing error says in plain words what failed + what to do, plus a "Copy details" block (error ID, failing step, redacted cause, app/Jini version, time) for GitHub/feedback; server logs it redacted + tracker. Sweep every catch-all (start: site-shares export, `site-shares.ts:31`). Build on the integration branch's `site-share-errors.ts` adminFailureResponse (logs + errorId, but message still generic).
10. **AINSEP Software Engineering agent plugin (owner 2026-11-03 ~2:50 PM):** AI-Dev-Shop's agents + skills packaged as ONE agentic plugin with a router for how an agent should program (later: specialized React/Vue/Angular web apps). Source in AI-Dev-Shop (like ui-ux-design), synced into `@jini-ai/agent-plugins/<subpath>` (never `@jini-ai/plugin-<id>`). Quality gates ON: cognitive complexity ≤10 + nesting gated; cyclomatic ≤10 (owner wants both <11 — AI-Dev-Shop today gates cognitive 12 and only REPORTS cyclomatic because exhaustive switches inflate it; decide: gate cyclomatic too, exempting exhaustive switch). Tests NOT required (vibe coders) but code written test-ready; tests added later get mutation-tested. PLAN DONE: `ADS-memory/.local-artifacts/ainsep-se-plugin-plan-2026-11-03/out/P-ainsep-se-plan.md` (v1 list + 5 owner questions).
11. **Gap audit 11-03 — claimed-done-but-not-delivered (Codex)** — full report `ADS-memory/.local-artifacts/gap-audit-2026-11-03/out/G-gap-audit.md` (ranked table + clone merge order):
    - PORT never-merged fixes: `tovu-sharehard` export file-read hardening (f405f04c8, 5b7814f64, 56c62f98f); `redact-fu-jini` redaction invariants; Jini F1 SigV4 mixed-case headers (b921a100, d951a507, 5de3d9dd); F5 malformed CIDR excludes all visitors (764b4db0); F3 large choice answers throw (88b5d0d7) + DeepSeek auth classification (5eea6ef77, 8da1554a); live-tree registry unlink hunk ce93e9634. Do NOT merge release-0126 wholesale.
    - NOT DONE: newsletter campaign body discarded (create-campaign.ts:45); static-publish consent choices hidden; Skills page English-only; Jini lcov coverage union; afterEach cleanup skip; Chrome tooling closes other tab groups.
    - Packaging: remaining `@jini-ai/plugin-*` wrappers (ui-ux-design, payments-stripe, analytics-posthog, observability-*, ai-trace-langfuse) → agent-plugins subpaths.
    - ~30 UNKNOWN open-bugs items need a real reproduction (list in the report).
15. **npm trusted publisher (OWNER, 2 min, real Terminal):** `npm login` then `~/trust-jini.sh` (updated to all 40 packages). Until then GitHub's `release-*` tag publish fails 404 and Jini must be published from the Mac (0.6.19/0.6.20 were).
16. **OpenCode chat blocked:** needs "Your MCP servers" ON (gear → More settings → Agent permissions). Owner decides on/off; then fix the block message (squeezed into the composer toolbar as a 6-line column, cuts the model label to "Bea..", names the wrong menu, offers only Claude/Codex).
17. **Admin chat bugs (11-03 real-chat check, fake-test-site):** `POST /api/frontend-sessions/activate` 503 ~9× per session, silent (may stop the assistant driving pages); Claude Code `theme_list_files {}` arrives as `{"input":"{}"}` → 2 red cards (+ "the the" in its schema text); Antigravity draws tool cards out of order, shows nothing for ~1 min, repeats the "full access" notice every reply.
18. **Admin speed + routing:** "Loading Tovu…" 8–20 s on every route change (seen at high load — measure on a quiet Mac first); `/admin/assistant` silently shows the Dashboard (real route `/admin/ai-assistant`).
19. **Export/Themes UI (UI → Opus + Chrome):** "Show files" list crammed in the narrow Status column (~8,800 px tall at 960 px); rows shift under the pointer after Revoke and after activating a theme (double-click activates a second theme); 390 px tap targets under 44 px ("Include saved keys" checkbox, "New site" link); fake-test-site theme thumbnails all the same image. Import never checked in a browser (Chrome upload cap 10 MB < 28 MB exports) — test with a real-sized file.
20. **Tests to settle (cloud, not the Mac):** `serve-command.integration` 3 boot timeouts at load 29 (other-cwd themes, OTLP span export, daemon token 401) — rerun quiet; `site-plugin-directories.test.mjs` fails at HEAD (agentPlugins resolves to `sites/explicit/…`); `measure-site-memory.mjs` default `--expect-daemon running` is stale (daemon parks at idle — idle site is now 153 MB vs 360 MB on 10-26); composio "interrupted update… exclusive file lock timed out after 15004ms" at boot in a copied site.
    - Staged rollout: desktop releases publish as PRE-RELEASE first; owner creates a site, runs two, chats in both, then it becomes Latest. Same for localhost moves.
    - Also: 3 pre-existing failing website tests (agent-daemon-server attachment-binding / durable-binding "siteTools is not defined" / federation-runtime-wiring); desktop site card "Memory unavailable" on a running site.
23. **Site server memory (owner 11-04 ~10 AM: profile NOW, not Thursday):** each running server ~530 MB while working vs ~190 MB idle (0.1.26: 3 sites + 3 chats = 4.5 GB, servers ≈1.6 GB). Profiled 11-04 (report + scripts `ADS-memory/.local-artifacts/server-memory-profile-2026-11-04/`): NOT a leak — chat checkpoints rewrite the whole events_json (up to 30 MB/message) every 1–5 s (~5× garbage each), V8 lazy old-gen GC → 240–575 MB sawtooth; inline base64 screenshots = 66% of tool-result bytes; opening a chat loads all events (+60–190 MB); per-site daemons 434–728 MB each in 0.1.26. Fixes ranked: (1) spawn servers + daemons with `--optimize-for-size` (measured −29 MB idle, ~−200 MB chatting; `apps/desktop/src/tovu-server.ts:254/257`, flag not allowed in NODE_OPTIONS; latency check) — owner deciding 0.1.28 vs 0.1.29; (2) chat images by reference (`@jini-ai/chat` run-events entry.js:408); (3) checkpoint interval scales with size (`assistant-run-finalizer.ts:438`); (4) checkpoint keeps last saved events instead of SELECT+parse (`run-ledger.js` checkpoint; long-term append-only rows); (5) lazy events for older messages (`assistant-chats.ts:207`); (6) minify server (−8–12 MB), `GET …/system/tool-gaps` native +18–90 MB jump. LATER, only if numbers justify: an opt-in shared multi-site server for simple sites with no third-party plugins (debate 11-03 rejected it as default: isolation, 277 env reads + 41 module lets, saves only ~60–90 MB/extra site once servers are slim).
25. **ONE owner-level credential store — "main DB" (owner 11-04: "so I don't keep getting tokens and oauth and copying them; I thought we fixed that"):** NOT built (owner-level OAuth parked 10-31; "one store for GitHub keys" in LATER; today = per-site vaults + desktop "copy keys from another site" card). Codex PLAN first: one encrypted per-machine store (desktop userData) for the owner's API keys + OAuth connections; sites USE them by reference with a one-click per-site grant (no copying, no re-sign-in), revoke once = everywhere, a site only sees what it was granted, exports never carry the personal store; absorb the copy-keys card and both GitHub stores (generic mechanism absorbs old paths).
26c. **AI-Dev-Shop skill: memory & performance discipline (owner 11-04 ~9 PM, do 11-05):** mine today's memory incidents — git history (27ba3c762, efe7777f1, fix-1..6, night fixes), commit "why" comments, the profile in ADS-memory/.local-artifacts/server-memory-profile-2026-11-04/, reviews (codex/2026-11-04-memory-plans/diff-review-*.md, night-review.md), open-bugs 11-04 — and extract GENERAL lessons (e.g. no whole-collection reads on polls/timers; checkpoint/poll cost = frequency × size; never parse→stringify large JSON per tick; timers always cleared + no retry without new input; bounded stores (revisions, caches); measure with a budget test before release; resident vs footprint). Write it as one skill in AI-Dev-Shop (source repo ai-dev-shop-e5, then sync) loaded by Programmer, Software Architect and Code-Inspection; add a "Cost" line to their output contracts. Keep it short and evidence-backed.
All of 13–26 also in `development/open-bugs.md` (11-03/11-04 sections) with steps.
Also found (started, then dropped): Tovu admin swap to Jini pages (no createAdmin, 4-page swap never done); admin THEMING-PLAN P3–P5; desktop global chat (paused for 0.1.9, revert 8a38596a1 still in place).

## ⭐ TOMORROW (owner 2026-10-28 ~6:30 PM): commerce testing + OpenSaaS comparison

**OWNER-DECISION** — The purchase route and commerce migration still exist. Confirm the commerce testing window with the owner before starting the OpenSaaS comparison.

- Commerce = PLANNED code: never cut, never excluded from coverage. Test to 100% per file (2nd cloud verify: Jini commerce 4.01% lines / 39.7% branches). c1–c4 tests + c5/c6 bug fixes from 10-28 are uncommitted in tovu-consent/ai-traces-jini.
- Compare our commerce package against OpenSaaS feature by feature; list anything ours is missing (owner: "make sure our commerce package is not missing anything").

## ⭐ GAP (owner 2026-10-29 ~5:50 PM): Media must accept .MOV (QuickTime) and other common movie files

**OPEN** — 9e131b3e4f and d6752f9180 landed picker support and a 500 MiB limit. import-video-conversion.test.ts covers the threshold, and media-grid-fit.unit.test.tsx pins the HEVC warning. The Media card still needs an explicit Convert for web control. Verify the complete upload in a real session.

Found on Sienna's site (zoran-new): the in-app assistant could not add "GRV Recap 1 Sienna Pitch Competition.MOV" (iPhone 4K HEVC, 200 MB).
- Media only accepts MP4/WebM.
- The admin import path hit a 10 MB limit, while Media's own limit is 50 MB. Library is `LIBRARY_MAX_BYTES` 10 MB (`apps/admin/src/features/library/rules.ts:23`); Media is 50 MB (`apps/admin/src/features/media/rules.ts:596`).
- The in-app assistant can't run ffmpeg (tools-first, no shell), so it had no way to convert.

Fix:
- **Owner 2026-10-31:** accept the .MOV as-is when it is ≤ 50 MB; transcode only when it is over 50 MB (no automatic conversion of small files). Small kept files whose codec most browsers can't play (e.g. HEVC) show a "may not play in Chrome" note on the media card with a **Convert for web** button (owner chose option A).
- [ ] Convert to a web-safe MP4 (H.264/AAC, faststart) on import, because HEVC .mov doesn't play in most browsers. **bt3 11-24 (import hook, third pass):** PARTIAL: the server hook is built and tested but dormant today. Built: `features/media/import-video-conversion.ts` `withVideoConversionOnImport` wraps `storeUpload` in `composition/modules/media.ts` (opt-in `videoImport` option; the production mount in `composition/http-app/mount-admin-features.ts` passes `createMediaConversionPorts()`). A stored video that Jini `shouldTranscodeOnImport` says is over the threshold gets a web-safe MP4 copy; the original is kept and is what the upload returns; the copy is linked by `createDerivedMediaLink`. With no ffmpeg or a failed conversion the original stays, the upload never fails, and a plain-words note is logged (`[media-import] ...`). Tests: `features/media/__tests__/import-video-conversion.test.ts`, `server/inbound/admin-http/routes/media/__tests__/upload-video-conversion.test.ts`. WHY DORMANT: Jini's threshold is strictly over 50 MiB, and every path that stores a video (admin upload, URL import, local-file import, assistant tools) is capped at `MAX_UPLOAD_BYTES` = 50 MiB, so no stored video can be over it; a test pins this. NEEDS-OWNER: if videos over 50 MB must be importable, the cap has to rise for video, or the threshold becomes 50,000,000 bytes (which would only convert files of 50,000,001 to 52,428,800 bytes). **b-g1 11-25:** owner-visible note DONE — upload and URL import return `conversionNotice: "web-copy-unavailable"` and Media shows a status (T `2a4417488`, `603f52350`). Still open: an owner-visible note (the upload response has no field for it; needs a Jini route change), the small-HEVC flag, and the admin note + Convert for web button (UI). The conversion runs inside the upload request (ffmpeg's own timeout applies). **bt3 11-24 (import hook, second pass):** earlier status, superseded by the above. Left: in the admin media upload path (`composition/modules/media.ts` `storeUpload`), when Jini `shouldTranscodeOnImport` says a .mov/.m4v is over 50 MB, call the injected `createMediaConversionPorts()` conversion, keep the original and link the converted copy through the description convention `media_convert_video` uses; if ffmpeg is missing keep the original and return a plain-words note instead of failing the upload; the small-HEVC flag and the admin note + Convert for web button (UI) also stay open. NOT DONE (budget): the Tovu import hook (`routes/media/upload.ts` + `features/media/*`: keep a .MOV <= 50 MB as-is, transcode over 50 MB via `shouldTranscodeOnImport` and keep the original, flag small HEVC files) is still open; the conversion tool it would call now exists (see the tool item). The admin 'may not play in Chrome' note + 'Convert for web' button is UI and also open. **bt2-todos 11-24:** Jini port + ffmpeg adapter + `shouldTranscodeOnImport` DONE (Jini `9881dfeef`). WAIT-M19: Tovu import hook (`routes/media/upload.ts`, `features/media/*` are merge-19 files). **W8 11-25:** the NEEDS-OWNER question above is answered (owner 11-24: video cap 500 MiB, other files 50 MiB, one source `@tovu/contracts/upload-limits`), so the "WHY DORMANT" reasoning no longer holds for admin upload, URL import, local-file import (cap now picked from the file extension), assistant tools, chat attachments, `content_duplicate` and reviewed replacement. Not re-verified in W8: whether the hook now runs for 50 MiB to 500 MiB uploads and whether the test that pins "no stored video is over the threshold" needs updating. **b-g5b 11-25:** P10-M2 bounded ffprobe codec hint persisted in source metadata; admin shows "This video may not play in Chrome." only for a confirmed small HEVC. Converter moved to `@jini-ai/agent-plugins/ffmpeg-transcode/adapter` (P10-M3).
  - Keep the original.
  - Resize/bitrate-cap large videos.

## ⭐ NEEDED (owner 2026-10-29 ~5:45 PM): update a deployed site to a new Tovu version from the production site itself

**OPEN** — The admin notice and configured self-hosted binding exist. Prove the production-host restart and health handoff using site-update/self-hosted-host.ts and the approved-handoff integration fixture.

Today a site can (re)deploy through its hosting platform with the `deployment_ops` tools (`apps/website/src/features/deployments/deploy-ops/agent-tools.ts`), using a saved credential and the repo's deploy workflow. But nothing lets the owner open the PRODUCTION admin and say "update this site to the latest Tovu".
- [ ] "Update available" check in the production admin: compare the running version with the latest Tovu release. **bt2-todos 11-24:** `site_update_check` tool DONE (`features/site-update/tools.ts`, Tovu `2be36f1f5`). Left: admin notice (UI pass) + tool wiring WAIT-M19 (`contracts/core/tool-metadata/index.ts`, `composition/tool-catalog-manifest.ts`) + NEEDS-OWNER: release feed URL per host kind. **combine-20:** apply revalidates the running version under the update lock (T `cfca1a40d`); GitHub release feed adapter + config-only runtime (`1edcdb87c`); host adapters + RouteDeps slot still open. **m21:** RouteDeps `siteUpdateRuntime` slot + self-hosted binding DONE (T `03e5d4d1a`; opt-in `TOVU_UPDATE_HOST=self-hosted` + feed key `TOVU_UPDATE_FEED_URL`, version `TOVU_VERSION`/`TOVU_IMAGE_TAG`, health `TOVU_UPDATE_HEALTH_URL`; restore-point backup; no restart port bound → apply fails closed with restart-on-tag instructions). Desktop host ports over electron-updater DONE (`6d3aeefb5`, stage only the approved version). Left: bind the desktop host into the child site (hand-off like `desktop-mcp-handoff` + desktop feed setting + site-side migrate port); self-hosted `restart` port; admin notice UI. **m21 su2:** site-side `TOVU_UPDATE_HOST=desktop` binding DONE (`site-deps/site-update-binding.ts`, injected `desktop` hand-off port {app, health}; restore point = backup/restore; no feed or no port = no runtime; tests `features/site-update/__tests__/desktop-binding.test.ts`). LEFT: the IPC piece (desktop main passes `TOVU_UPDATE_HOST=desktop` + `TOVU_UPDATE_FEED_URL` in `buildServeEnv`, serves stage/apply/health/currentVersion over an authenticated hand-off endpoint wrapping `createDesktopUpdateHost`, site builds the `desktop` port from it and passes it at `assembly-phases.ts` `bindSiteUpdateRuntime`) + `npm run gates` for apps/desktop. *

## UI/UX design agent plugin: kUInetic by default + per-theme landing pages (owner 2026-10-28 ~7:30 PM)

**OWNER-DECISION** — Theme activation and preview exist in the Themes feature. The owner still needs to choose what promotion does to the editable Home content and its current revision.

Plugin: `content/agent-plugins/ui-ux-design/` (its SKILL.md mentions neither kUInetic nor theme home pages today).
- [ ] **Each theme owns its own `/` layout.** Themes can have wildly different motifs and layouts, not just different CSS. Today every theme's `render/pages/index.html` only embeds the CMS Home page body (`{"type":"content"}`). So all themes share one `/` markup. TAYWay (`~/Documents/Tovu/thetayway/themes/static/tayway-*`) works this way. It has 4 themes and one `/` body, and each theme has its own 430–660-line `tayway.css` (grid, positioning, fonts). The look changes a lot, but the sections, their order and the content are the same in every theme.
  - The fix: a theme ships its own landing markup for `/`. A preview of that theme shows its own landing page.
  - **Promote:** one step that makes a theme's `/` the site's live Home page. It switches the theme and adopts that layout.
  - Open design questions:
    - Does promoting copy the markup into the CMS Home page so it stays editable in Pages? Or does the theme's `/` override the CMS body?
    - What happens to the old Home body? Keep it as a draft or revision so it can be undone.
  - Search for an existing mechanism first: theme preview switcher, `pages-landing.html`, theme_set_active.

## ⭐ HIGH PRIORITY (owner 2026-10-25 ~10:15 PM): public form spam protection

**OWNER-DECISION** — Forms retain host ports and the shared forms engine. Confirm whether to start the parked timing phase before adopting a third-party bot check.

- **CAPTCHA / bot protection** for public forms — owner unsure how it works yet. Plan first: options = honeypot + submit-timing (free, invisible), Cloudflare Turnstile / hCaptcha as a provider plugin behind a generic "bot check" contract (no vendor code in core), rate limit per IP. Then build. **Plan done 10-25 (owner: later):** ADS-memory/.local-artifacts/handoffs/2026-10-25-captcha-plan.md — honeypot/throttle/duplicate suppression already exist; phase 1 = 1 s submit-timing + count only persisted submissions; phase 2 = generic bot_check + Turnstile.

## 🎬 CREDIT-BURN BACKLOG — pick from here when the owner has no tasks (owner 2026-10-24 ~10 PM)

**OWNER-DECISION** — The backlog is conditional on spare credits and owner priorities.

Owner: "when I don't have anything off the top of my head to do for Claude, I want to make motion graphics, videos, stuff that I can use to market this… maybe tomorrow we just do a bunch of videos." Use spare weekly credits on these, in this order:
1. **Marketing videos + motion graphics (MAIN).** Make better Tovu demo videos, then cut them into short clips (~30 s, no dead time; voice clearly over music — measure the mix). Motion-graphics intros/explainers per feature (site chat, Pages, plugins, sign-in, deploy). Look-checks via Claude in Chrome; heavy renders in the cloud, never an unthrottled ffmpeg on the Mac.
2. **Admin themes.** More admin looks (glassmorphic is parked; see "Admin theming consistency: ONE token authority" and "Admin themes explorable + editable" below — plan first).
3. **End-to-end testing.** The scoped E2E program (deferred until after the test-rigor wave), run on fake-test-site in the cloud.
Ideas to offer the owner (not approved yet): landing-page hero animations and screenshots, one short tutorial clip per agent plugin, social-post cutdowns (vertical 9:16) of each video.
Every cloud run here still follows the iron rule: the owner approves a cost estimate and hard caps first.

## Admin theming consistency: ONE token authority (owner 2026-10-17 ~23:15; plan first)

**OWNER-DECISION** — Admin UI theming already has a dedicated section (edd0966153). A token-authority change still needs a design choice.

Root cause of tonight's symptoms (Classic dark sidebar/chat ≠ content; accent recolours Glass not Classic; 10 light-pinned screens): two token systems — Tovu legacy (--bg/--fg/--primary…) and Jini (--jini-*) — bridged partially in both directions. Fix: Jini roles = only authority; Tovu names = one-way aliases; themes + accent set only Jini inputs; one scheme attribute; then unpin Classic. Classic stays pixel-identical (parity tooling from 10-17). Codex read-only plan: <tovu-1a scratch>/out-plan-unify/. Do BEFORE more theme packages.

## Admin themes explorable + editable like site themes (owner 2026-10-17 ~22:55; plan first)

**OWNER-DECISION** — The existing Admin UI Theme and Appearance tabs are the baseline. Editable and portable admin themes still need product scope.

Owner: "I want the admin themes explorable and editable just like regular themes. I may want glassmorphic with a background pic… click into it and see the theme files and maybe add the background image to something." Proposal: admin themes become runtime-loaded folders (seeded like site themes, CSS via <link>) instead of Vite-bundled; clicking a theme card opens the existing theme Explore/editor; manifest-declared knobs (Glass: background image from Media, blur, tint) shown on Admin UI → Appearance, so no CSS editing is needed; Duplicate → editable copy. **Owner corrections (~23:00):** themes have their OWN media assets (bg images in the theme folder, uploadable); editing is first-class — small tweaks, especially via the AI assistant with the same theme tools; BACKUPS just like site themes (reuse the same backup/undo/restore). **HARD REQUIREMENT (~23:05):** switching admin themes stays LIVE (no reload, as today since 4d4f9a2c2), and edits to a theme's files (by the owner or the AI) show up immediately (reuse the site theme folder watcher; swap the <link> in place). Codex read-only plan running 10-17 night: <tovu-1a scratch>/out-plan-atx/admin-theme-explore-plan.md → owner reviews before build.

## HIGH PRIORITY (owner 2026-10-17 ~20:30): ChatGPT provider login ("Sign in with ChatGPT") — not now, but next big item

**BLOCKED-ON-JINI** — Provide a shared SIWC adapter and eligibility configuration for local and hosted clients. Hosted enablement also requires owner approval from OpenAI.

Owner: "I want to log in to ChatGPT to use my credits from my account… a third tab next to Local CLI and BYOK… a modal comes up, we log in, we're connected." Investigation (Codex, read-only): `ADS-memory/reports/2026-10-17-chatgpt-provider-login/INVESTIGATION.md`.
- **Shape: core Jini provider-login adapter, NOT an agent plugin.** Agent plugins only package skills + MCP servers; Jini host plugins have no model/auth-provider contribution point. Reuse ExecutionTab/ExecutionPort (the Local CLI | BYOK tab, Jini ui), `@jini-ai/oauth` + `createTokenRefresher`, `oauth-callback-server.ts`, the vault, `runProviderToolTurn`. MCP not involved.
- **OpenAI SIWC facts:** open-source / locally hosted apps (= the desktop app) qualify with NO application (dynamic client registration `dynamic_agent_client` → issued `oaiapp_…` client_id, PKCE, no secret, loopback `http://127.0.0.1:<port>/auth/callback`). Hosted tovu.dev needs OpenAI's commercial approval (apply) → keep SIWC off server-side on tovu.dev until approved. Inference = `POST /v1/responses`, `store:false`, `stream:true`; models via `GET /v1/models`. Access 1h, rotating refresh 30d. Docs: https://developers.openai.com/siwc/token-sharing-open-source
- **Pieces:** (1) **FIRST do item 22 below — rebase `@jini-ai/oauth` on a maintained library** (survey GitHub/vendor OAuth libs, pick the best, likely `oauth4webapi`); (2) SIWC auth adapter (issued-client registration, OIDC id_token verify, revocation) M; (3) loopback callback keeps `client_id`, SIWC path/state rules S–M; (4) sealed connection records per principal+client+account M; (5) **new OpenAI Responses API adapter** (BYOK's openai-chat.ts is chat-completions only) L; (6) third tab "Provider login" + modal + Connected/Switch/Sign out/Manage usage, "Using ChatGPT plan" near composer M; (7) two configs (desktop local flow / tovu.dev partner client) + server-side eligibility gate S.
- **Claude/Gemini:** no plan login allowed for third-party apps (Anthropic ToS; Google has none). Claude Code already works via Local CLI. Gemini CLI retired 10-06 → agy.
- **Owner 20:40: ONE login system for BOTH the desktop app and hosted Tovu (tovu.dev). NO CLI of any kind** (non-technical users won't install Codex/Claude CLIs). Same adapter, two configs: desktop = no-secret local flow (dynamic registration + loopback callback, works now); tovu.dev = OpenAI-issued partner client_id + https redirect on tovu.dev → **owner must apply** (OpenAI "Request a client ID" / commercial interest form: https://developers.openai.com/siwc/request-client-id). Until approved, the tab works on desktop and shows "coming soon" on tovu.dev.
- **Defaults:** admin assistant first (not visitor chat); per-user logins, one active account, no cross-site copying.

## In-app assistant: memory on/off as a chat setting (owner 2026-10-16)

**BLOCKED-ON-JINI** — Expose per-conversation memory policy in the shared chat/runtime, with a supported write location and next-turn application.

Memory for the in-app Claude agent is turned OFF for now (it kept trying to save notes with Write, which is blocked, wasting a step each run — chat audit 2026-10-16, `ADS-memory/.local-artifacts/codex/2026-10-16-chataudit/FINDINGS.md` G5). Later: a "Memory" on/off setting in the chat's dropdown. Works per chat: the daemon starts a fresh `claude -p --resume <id>` process for every message (Jini agent-runtime `defs/claude.ts:168,209`), so a toggle takes effect from the NEXT message (not mid-reply). When on, give it a real place to write (a memory tool or an allowed folder), otherwise it just fails again.

## Assistant can diagnose page performance itself (owner idea 2026-10-11)

**OWNER-DECISION** — Observability and diagnostics provide starting data. The owner idea has no defined output or acceptance criteria yet.

## HIGH (owner 2026-10-12, start when a real use case appears): custom site plugin code (TS) — design DECIDED, not built

**OWNER-DECISION** — The tiered plugin runtime and content analyzer are current starting points. Wait for the real authoring use case called for in the brief.

Owner: wants site-specific TypeScript code (by a developer or the in-app assistant) kept apart from marketplace plugins; "fairly high priority", build once there's a good use case. Design settled by a 2-round debate (Codex gpt-6.1-sol high + Opus 5.5 + Sonnet 5.5 subagents + coordinator, all ≥0.8): `ADS-memory/reports/swarm-consensus/runs/2026-10-12-custom-plugin-code-consensus-report.md`.
- Folders: `sites/<name>/plugins/<id>/<ver>/` (marketplace, installer-only, digest-pinned) + `sites/<name>/custom/{installed/<id>/<ver>/ (sealed JS + frozen source snapshot), source/<id>/ (editable TS; absorbs plugins/.drafts; never scanned), seals/<id>/<ver>.json}`. Origin = the root it sits in (never a manifest field); duplicate ids across roots refused. One runtime (existing discovery/installer run once per root).
- Seal: tsc (blocking by default; recorded owner/dev override, assistant can't waive) → esbuild bundle (SDK external; assistant code may not import `node:*`) → child-process load-probe → seal with source snapshot → consent if first enable / widened → activate; failed reload/quarantine → automatic rollback. Compile only on the authoring machine behind a build port; never at boot/deploy (prove esbuild in the packaged desktop app). sdkRange miss after an upgrade → quarantine, site stays up, assistant re-seals.
- v1 scope: API routes, SSR widgets, hooks, tools, declared tables, + plugin pages rendered in the theme layout. NOT in v1: npm deps for assistant-authored code; plugin client JS (theme scripts meanwhile; later developer-only hashed assets after an ADR-025 amendment). Crash-loop breaker (in-flight marker). Real isolation (worker RPC / workerd) later.
- Edge cases to honour: portability (export/deploy carry custom/, static export flags server-only plugins loudly, local = source of truth), plugin data (namespaced tables, forward-only migrations, rollback never rolls back data, uninstall keeps data), fork marketplace → custom (new `site.` id, stops updates), promote custom → marketplace, multi-site sharing later, route/slot/hook conflicts, redirects when a plugin page is removed.
- Cheapest proof (~1–2 days): flip the consent gap; `plugin_source_seal` accepts `src/server.ts`; one real plugin (API route + SSR widget); prove type error keeps live version, probe hang refused, failed reload auto-rolls-back, sealed folder boots with no compiler, seal works from the packaged desktop.

## ⭐ HIGH PRIORITY (after 0.1.14): database table-merge review + query-parity tests (owner 2026-10-11)

**OPEN** — The node:sqlite seam landed in 3b8330097c. Start with the table decisions still outstanding and characterize reads before proposing any consolidation.

Owner: "have that as a high priority on the todos" — the vault ships in 0.1.14 (only secrets); everything else waits for this.
- **Merge debate, round 1 done** (Opus 5.5, Sonnet 5.5, Codex 6.1-sol; read-only): `ADS-memory/.local-artifacts/db-debate-2026-10-11/r1/{opus,sonnet,codex}.md`, context `ADS-memory/.local-artifacts/vault-impl-2026-10-11/db-consolidation-debate-context.md` (114 tables). All three: DON'T merge the 8 revision tables or the 6 RBAC tables; settings_values ×3 split (Codex LATER/Jini-first, Opus+Sonnet DON'T). Round 2 (stopped 10-11) should settle: settings merge, small drops (`__drizzle_migrations`, `site_title_preexisting_workspaces`, entry+content_type revisions, presentation_settings, the two plugin migration journals, orphan `member_tiers_workspace_id_unique`), retention for post_revisions/outbox_events/sessions.
- **Query-parity tests BEFORE any merge** (owner: "that's the test I was talking about"): for every table a merge touches, characterization tests through the real API routes/repos on populated SQLite + PGlite (+ PG) that prove the same data comes back before and after (row/value parity, ordering, uniqueness/FK/cascade behaviour, hot-path query plans), so a merge that moves a queried column into JSON or drops a table is caught.
- Newsletter campaigns tables stay in core (not duplicates: the plugin has no campaigns table).

## AFTER the 0.1.14 release (owner 2026-10-11)

**OPEN** — Publish Content supplies reference closure and peer transfer. Verify the local copy scope and distinguish tab focus refresh from a live second-tab stream.

- **Copy between local projects** — build ON Publish Content: spec `ADS-memory/.local-artifacts/handoffs/2026-10-11-copy-between-projects-SPEC.md` (+ REVISION), Codex plan `ADS-memory/.local-artifacts/codex/2026-10-11-fix/w16-out/copyprojects-PLAN.md` (too big as planned, ~1k lines). Slice 1: pages+media from a RUNNING local project (existing scope/reference closure + loopback peer pull with selection). Slice 2: API keys via ONE generic re-seal over the existing sealed-column descriptors (`server/runtime/composition/sealed-credential-descriptors.ts`, 13 sealed tables, each with its AAD builder) — not per-store adapters. Longer term: one credential vault (Jini platform/secrets/credential-sets) instead of 13 sealed tables; fits 10h (Tovu app key + shared local store).
- **Second admin tab follows a running chat live** (full version, ~500 lines planned in `w16-out/secondtab-PLAN.md`); the small "reload the open chat when the tab regains focus" version ships now.

## Owner decisions still in force (carried from the retired owner worklist, 2026-10-04)

**OWNER-DECISION** — Standing product decisions. Check current implementation before using older examples as acceptance criteria. Open local owner bootstrap is current as of f024658169.

Product calls that govern future work. Dates are when the owner said it. Archive:
`ADS-memory/.local-artifacts/archive/owner-worklist-retired-2026-10-04.md`.

- **Errors say the real reason (09-16):** "always say the real reason so i can improve it or people can see the errors and report them later".
- **Publish actions (09-18):** Deploy, Publish Content, and a combined Deploy + Publish that is an explicit third choice, never the default, and deploys THEN publishes (the combined tool itself is parked, see below).
- **Agents may read everything (09-24):** the `.env` deny was reverted ("claude should read everything"); the non-Claude CLI key-file block is parked.
- **Public file URLs (09-23):** serve only files something published uses, plus a user-changeable setting, default protected.
- **Users (09-24):** owner/admin keep resetting others' passwords (add an info icon saying why); owner + built-in admin role may trash/restore/purge users; NO production lockout on the default password; first start with admin/tovu-dev is OK on localhost with a dismissible "change your password before deploying" banner.
- **Storage (09-28):** SQLite is the default; PGlite is an option chosen at site creation with full parity (one PGlite for content, one for chats); the choice is not permanent (PGlite → Supabase Postgres later); PGlite stays hidden until parity. Drop Drizzle after Q1; AI chats live in Postgres schema `ai_chat`; every SQLite site gets a `tovu_migrations` table plus a one-time backup on next boot.
- **Hooks (09-23):** about 20 core hooks now, plus plugin-published namespaced hooks (`acme.invoice.created`) on top of the typed core catalog, low priority.
- **Langfuse (09-23)** may receive prompts, opt-in, keys always stripped. Monitoring as a whole is still Later.
- **Zana admin (09-24)** is its own project (a copy of the Tovu admin, not a shared shell): vibecoded app → Zana admin → Jini.

---

## Moved from owner-worklist (2026-10-04)

**OPEN** — This is the historical owner-worklist index. Use current source and the child statuses before reopening an October claim.

The owner worklist (`ADS-memory/.local-artifacts/owner-worklist.md`) was retired 2026-10-04; new items go here.
Each item: what is left, date asked, `Lnnn` = line in the archived worklist. Verified against code/git on
2026-10-04 (Codex audit `ADS-memory/.local-artifacts/codex-waves/features-2026-10-04/worklist-open.md` plus spot checks).
Not repeated here because other work owns them today: test-rigor waves 11–19 + requeues, desktop 0.1.8 release.
(Plugin install from folder/zip, raw-HTML forms/menus/taxonomy and media `createdBy` landed 10-04, see Done.)
Re-audited against code/git 2026-10-04 (evening): statuses below marked **PARTLY**/**STALE** where they changed.

### Desktop

**OPEN** — Desktop now uses TS and has a TabStrip. Scope each remaining release/manual check against the current desktop shell.

- **Session/tab restore on launch, Cmd+K quick open, native notification when a long run finishes** (09-18, L2171–2175): none built (audit estimates: restore ~half a day, notifications 2–3 days + an ownership call).
- **Measure card-preview timing** (09-12, L51): `PREVIEW_PAINT_SETTLE_MS=1200` / `PREVIEW_CAPTURE_DEBOUNCE_MS=1500` are guesses.
- **First-run Agree screen** (legal, 09-24, L3042): not built.
- **Third-party notices + Electron license files in the package** (09-24, L3038/L3042): no THIRD_PARTY_NOTICES generator; `LICENSES.chromium.html` reported dropped.
- **Browser-server ZIP launchers (Mac/Win/Linux) + release assets** (09-23, L2990–2996): run-from-zip plan S3–S5 left (`ADS-memory/.local-artifacts/run-from-zip-plan-2026-09-23.md`); Download page still has a `ZIP_URL` placeholder.
- **Desktop hand checks** (09-12, L47–50): the 5 toolbar checks (arrows/URL layout, back/forward across admin↔site, Reload keeps history, Cmd+[ / Cmd+], History menu present + Help empty) and the restart click-through. Fold into the release hand-check gate below.

### Plugins

**OPEN** — Review the current admin plugin route adapters and separate the Jini-owned list/row semantics from Tovu hook and publish work.

- **Agent Plugins page redesign** (owner-decided 09-14, L696–708/L958): one list, On/Off for every plugin; Tovu-shipped = "Built in", switch-off only; user-added get Uninstall + confirm; drop the Downloaded tab. Needs an uninstall HTTP route + `origin` in the list response; Jini `AgentPluginRow` still disables Uninstall.
- **Plugin hooks S2–S6** (09-23, L2984–2987): S1 catalog landed `068402eaf`; rest in `ADS-memory/.local-artifacts/handoffs/2026-09-23-hooks-lane.md`. Before the SDK 0.2.0 bump fix plugin ranges (`^0.1.0` excludes 0.2.0).
- **Plugin-published namespaced hooks** (owner YES 09-23, L2981): runtime publication on top of the typed catalog, after hooks S2–S6.

### Publish

**OPEN** — Start at the current content publish registry and enumerate installed-plugin and skill contribution kinds.

- **Publish installed skills, site plugins and agent-plugin files** (09-24, L3093–3098): only the theme-files handler exists in the publish type registry.

### Chat & admin

**OPEN** — Compare editor and theme update behavior with the current admin parity inventory. Approval hint baselines and CLI interim-message handling need Jini work.

- **Posts editor ignores assistant edits / stale slug in address bar** (09-24, L3110, also L2099): no fix commit after the report.
- **Theme Explore: agent-added/removed files and remaining rename/URL cases** (09-16, L1361–1362/L2110): flash + dirty-buffer guard done (`4939448bb`); external file mutations not.
- **Deep admin translation sweep** (09-22, L2726–2745): many fixes landed (latest `f07a92dcb`); no whole-admin literal/call-site closure.
- **3b-handoff small follow-ups** (09-14, L1323–1327): footer GET repeats, widget-paste visuals, remaining review comments.
- **Approval card: record hints at enable time** (09-28, L3686): not built. Needs a hints baseline per site + connection + tool in content.db (new table + migration, written when the tool is enabled in Settings → External MCP) and a Jini `@jini-ai/mcp/federation` check that asks again when a first call's hints differ from it. ~~Expiry countdown~~ (L3626) DONE 10-04 (EW4, Jini `d98c0b7e`): every confirm card counts down "Expires in m:ss" and closes as "This question expired" when the deadline passes.
- **Claude reply leaks an interim line** (found 2026-10-06, conversation `fdfde658`, low priority): "Need to confirm the family via search." showed above the real answer. Evidence: `ADS-memory/.local-artifacts/uninstall-dup-investigate/notes.md`.

### Media

**OPEN** — The home promo is site content. Check its current video control in the running site before changing it.

- **Sound-on pill on the home promo video** (09-26, L3497): owner: for THIS video only, no global rule; owner killed the writer before it landed.

### DB

**OPEN** — 1f6110a91d removed Drizzle Kit. Check the remaining runtime dependency and real-Postgres acceptance independently.

- **Retire the remaining Drizzle tooling after parity** (09-28, L3625/L3693): `package.json` still depends on drizzle-orm/drizzle-kit; `build:server` copies `platform/db/drizzle`.
- **Real-Postgres concurrency tests (Q1) + post-extraction DB tests C1–C3** (09-28, L3603–3604/L3712): no aggregate lock/race acceptance.

### Testing & release (post-extraction TRACKER, 10-02, L3714–3718)

**OPEN** — Supabase and credential integration fixtures exist. Live account switching and repeatability require a dedicated test site.

- **Make the Supabase live SQL journey repeatable** (chat → card → SQL, 09-27, L3544): passed manually once.
- **Live Supabase acceptance: DCR, AC-13, ARIA (SPEC-052)** (09-14, L1322/L1344/L3526): needs a real-account run.
- **BYOK: switching providers back keeps each provider's saved key** (09-14, L1330–1333): needs a live Anthropic + OpenAI switching proof.

### Security

**OPEN** — Use the current recovery and sealed credential descriptors to establish the regeneration boundary.

- **Regenerate a leaked site key from the UI** (09-12, L88): must re-encrypt every sealed credential; an env-set key cannot change from the UI. Recovery routes exist (`82444fec4`), no regenerate flow.

### Owner-only actions and calls

**OWNER-DECISION** — Repository selection and disposal of owner artifacts require owner access or approval.

- **Codex GitHub app can see the 4 AINSEP repos?** (10-02, L3727): external app permission, check in GitHub.
- **Dispose of stale release-build clones and scratch artifacts** (09-14/09-21, L1446/L1468/L2622).

### Still unsure (could not be settled from code/git)

**OPEN** — The carousel and hover/FOUC claims depend on deployed site content. Verify them on the intended site.

- **Three more demo videos + "See it in action" carousel** (09-27, L3505): home DB has a carousel with two video slugs; a DB-only change has no commit to check.
- **Landing gold hovers / lede / FOUC changes on production** (09-28, L3698–3700): local page v74/v75 exists; needs a look at tovu.dev.

## Jini "visibility" package: SEO + AEO + GEO + visitor analytics (owner idea, 2026-10-04; after the 10-04 queue)

**BLOCKED-ON-JINI** — Provide separable SEO and analytics entry points with thin Tovu host adapters. The current website SEO and Jini analytics integration are the baseline.

- Move Tovu's generic SEO code (`apps/website/src/features/seo`, sitemap/robots/`/llms.txt` routing) into Jini as one package, e.g. `@jini-ai/visibility`, with separate entry points `/seo` (SEO, AEO, GEO) and `/analytics` (today's `@jini-ai/analytics`, ~960 lines, retired into it). Tovu keeps thin adapters.
- Separate entry points so an app can take one half without the other (analytics writes visitor data at runtime; SEO/AEO/GEO mostly renders output).
- Analytics' `rootKeySeed` argument is the separate `ANALYTICS_ROOT_KEY_SEED` secret, not the site key — rename it to `analyticsSeed` as part of this move; until then `check-site-key-names.sh` tags its 2 Tovu lines as legacy.

## 🔜 SOON — make the MCP Server real, starting with the desktop app (owner call, 2026-09-19)

**OPEN** — The desktop sites MCP server and existing tool registrations cover part of the product. Reconcile the admin setup and transport acceptance with the current tool inventory.

**Owner directive:** get MCP working. Scoped **Soon**, and **desktop app first**.

**Current state: the "MCP Server" tab is a demo stub on every install — local, desktop, and
production alike.** Found 2026-09-19 while answering the owner's question "should we hide the MCP
server on production?". Verified:

- `apps/admin/src/features/providers/Providers.tsx:311` renders
  `<IntegrationsTab serverName="tovu" agentHandle="settings-mcp-server" />` with **no `port` prop**, so
  it falls back to `createFakeMcpIntegrationsPort()` (Jini `packages/ui/src/features/integrations/dependencies.ts:11-19`).
  That fake returns the literal placeholder `{command: "node", args: ["/path/to/cli.js", "mcp"]}` —
  byte-for-byte the install command the admin shows today. The comment above the render call says so
  outright: wiring a real `McpIntegrationsPort` to Tovu's daemon "remains its own piece of work."
- Every snippet builder in the integrations `rules.ts` (`buildClaudeCliSnippet`, `buildCodexTomlSnippet`,
  `buildVsCodeSnippet`, …) emits **stdio subprocess config only** (`command`/`args`/`env` — spawn a local
  process by absolute path). There is **no HTTP/SSE MCP transport** in that package.
  (`apps/website/src/features/mcp-federation/adapter.http.ts` is the OUTBOUND External MCP client — unrelated.)

**Why desktop first is the right scope (not an arbitrary preference).** The mechanism is inherently
local-machine: an MCP client spawns `node <path> mcp` on the machine it is running on. That works when
the client and the Tovu install share a filesystem — the desktop app, or local dev. It can never work
against a Fly-hosted production instance as built. So desktop is not merely the easiest target, it is
the only one this transport can serve.

**Work, cheapest correct order:**
1. Wire a real `McpIntegrationsPort` to Tovu's daemon and thread it into `Providers.tsx` so the tab
   reports the actual server, binary path, and status instead of the fake.
2. Emit a **real** install command — the resolved CLI path for this install, not `/path/to/cli.js`.
   Until this lands, the tab hands users a copy-pasteable command that looks real and does nothing.
3. Decide production's behavior. A `runtimeMode` (`"production" | "local"`) signal already exists
   server-side (`apps/website/src/contracts/core/runtime-mode.ts:23`, from `TOVU_RUNTIME_MODE`, defaulting
   safely to `"local"`) and already reaches two admin screens:
   `apps/admin/src/features/security/SiteKeyTab.tsx:104` and
   `apps/admin/src/features/deployment/OverviewTab.tsx:213` (+ `rules.ts:641` `runtimeModeLabelKey`).
   Deployment Overview's `AdminDeploymentOverview.mode` is the natural source to reuse — it needs a
   lighter permission than managing the site key. Gate the tab on that, or replace it with an honest
   "not available on hosted production" notice.

**Do not confuse with the External MCP tab** (`ExternalMcpSettingsPanel.tsx`), which is correctly
ungated: it is about this site connecting OUT to third-party MCP servers, which behaves the same
whether Tovu is local or hosted.

**2026-09-22: verified still open.** `apps/admin/src/features/providers/Providers.tsx` ~:323 still
falls back to `createFakeMcpIntegrationsPort()`; no real `McpIntegrationsPort` exists anywhere in
Tovu source. Next step: an Opus plan (not written yet).

---

## WebMCP: let Chrome's agent operate the admin and the published site (owner call, 2026-09-17)

**OPEN** — Admin browser-agent settings and published-webmcp middleware are in source. A real Chrome check of both surfaces remains.

**PARTLY DONE 10-04** — admin `page.*` tools + Settings > Privacy opt-out (`3be477f86`); published-site script, form `tool*` attributes, theme validator (`98ccfc6e0`). Left: real-Chrome acceptance, the `data-agent-*` migration (parked). ~~A post-save tagging pass~~ — owner 11-23 (G7-13): tag only when the owner asks; the page-HTML prompt says so (bt-dec-b).

**Goal.** If a user asks a browser agent (Chrome's, or any WebMCP client), it can talk to and
operate both the admin and the front end.

**Direction: lean toward WebMCP's `tool*` paradigm, but do NOT migrate `data-agent-*` now.**
Keep `data-agent-*` as the working convention and add a WebMCP layer on top. Revisit the migration
as the spec evolves. Why not now, verified 2026-09-17:
- WebMCP's declarative attributes cover **forms only**: `toolname`, `tooldescription`,
  `toolautosubmit` on `<form>`, and `toolparamdescription` / `toolparamtitle` on its controls.
  There is also `SubmitEvent.agentInvoked` / `respondWith()`, the `toolactivated` /
  `toolcanceled` events, and `:tool-form-active` / `:tool-submit-active`. Nothing covers buttons,
  tabs, links, or status text. `data-agent-element` has ~140 admin uses and most are not form
  fields.
- Chrome ships it only as an origin trial (149–156), and Edge only behind a flag. Firefox and Safari
  have made no commitment. The API already moved once (`navigator.modelContext` →
  `document.modelContext`, 2026-07-21).
- Sources: `webmachinelearning/webmcp` `declarative-api-explainer.md`;
  developer.chrome.com/docs/ai/webmcp/declarative-api.
- An earlier agent wrongly told the owner WebMCP had no such attributes, which is why
  `data-agent-*` exists. See `ADS-memory/knowledge/mistakes/2026-09-17-told-owner-webmcp-has-no-declarative-attributes.md`.

**Pieces that already exist (Jini):**
- `packages/chat/src/react/features/chat-pane/hooks/useChatPaneAgentControl.hooks.ts` has a
  `webmcp?: boolean` switch. It registers the chat pane's own actions (send message, draft, …) with
  `document.modelContext`. Tovu's `AssistantDock.tsx` leaves it OFF on purpose. Turned on, Chrome's
  agent can ask Tovu's assistant, which then acts through the normal ToolExecutor gate.
- `packages/agentic/src/core/webmcp.ts` has `toWebMcpTool`, which turns any `CapabilityDef` into a
  WebMCP registration: `readOnlyHint` comes from `risk`, and a fail-closed confirmation gate
  refuses to run a `requiresConfirmation` capability unless a confirmation handler is supplied.
  It is **not wired** to the `page.*` capabilities (navigate / find_elements / act on
  `data-agent-element` handles).
- `packages/agentic/src/core/dom/model-context.ts` has `getAgentModelContext()` (feature
  detection).

**Tasks:**
- [x] **Admin prototype first.** (`3be477f86`; real-Chrome test still owed) Turn on the chat-pane `webmcp` switch, and register the `page.*`
      tools through `toWebMcpTool`, requiring confirmation for writes. Test in real Chrome (trial
      token or flag).
- [ ] **Later: migrate `data-agent-*` → WebMCP `tool*`** once the spec covers non-form elements
      and leaves the origin trial.

---

## Missing tool: import a remote image URL into the media library (found live, 2026-09-06)

**OPEN** — d309da0fe7 shipped URL import, and media-import/tool-registrations.ts exposes the tool. Remaining credential/provider proof is live configuration.

**Still open from this entry:** `media_provider_credentials` is empty. Credentials resolve saved-row
first, then env — and this machine has `GEMINI_API_KEY` but no `OPENAI_API_KEY`, so the default
`gpt-image-2` fails while `gemini-3.1-flash-image-preview` may already work with no purchase. One
prompt in the chat dock settles it; nobody has run that test.

---

## Admin SSE connection-pool exhaustion — C1 is ON; one anomaly still unexplained

**OPEN** — vite.config.ts and dev-tls.ts support the dev TLS path. Socket counts on the owner's earlier machine require a fresh soak measurement.

Dev HTTP/2 (ADR C1) is **enabled**: `.certs/localhost.pem` + `localhost-key.pem` exist at the repo
root and `.certs.disabled/` does not, so `apps/admin/vite.config.ts:67-73` serves admin dev over
HTTPS/2 (the API's `server/runtime/boot/dev-tls.ts` reads the same pair). **Still open:** the
2026-08-18 ADR's own unresolved anomaly — 14 established `:5173` connections against a claimed 3
tabs. See `ADS-memory/reports/2026-09-03-admin-sse-connection-exhaustion.md`.

---

## 🎯 DIRECTION, owner call 2026-08-29 — one operator chat spanning fleet + site

**OWNER-DECISION** — The desktop and per-site chat hosts exist. Cross-fleet scope and what a desktop chat may inherit need an owner decision.

Merge Runner's fleet chat and Tovu's admin assistant into one chat instead of disabling one of them.
The open questions this entry used to carry (scoping/authority, direction of trust, the fate of
Runner's own chat, per-site vs per-fleet daemon) are now settled in two ADRs:
- **ADR-060** (`runner-unified-operator-chat`) — Runner-side unified chat; every verb stays
  `runner.*`, Tovu tool definitions are never registered into Runner's allowlist.
  **PROPOSED — owner sign-off required before any implementation.**

**Caution:** size this from the **call sites**, not from file sizes — an inflated estimate on this
repo already manufactured an unnecessary redesign once.

---

## Third-party embeds (Calendly-class): capability gaps (owner call, 2026-09-21)

**OPEN** — The current theme embed code and consent middleware are the host baseline. Inventory current supported embeds before treating the historical capability list as missing.

Owner: *"we should have the ability to have widgets like Calendly."* This means the platform gap, NOT a Calendly
feature. Don't build a vendor-specific widget. Verified 2026-09-21 by a read-only recon, with file:line spot-checked:

- **Works today:** paste a vendor's embed snippet into an html-format Page in the admin HTML editor. Page HTML is stored
  unsanitized by design (`server/inbound/admin-http/routes/pages/update-html.ts:127-133`, `pages.edit_html` = admin and owner
  only), and public pages send no CSP.
- **Gap 1: no widget can hold a third-party embed.** `WidgetTypeKey` is a closed union of 5
  (`features/widgets/types.ts:63`). `text` escapes its body, and no kind emits a script or iframe. Needed: ONE generic
  embed widget type (a vendor snippet or URL, rendered through a host allowlist the way the YouTube node is at
  `features/widgets/resolver-service.ts` / `features/theme/static-render.ts`), not one type per vendor.
- **Gap 2: plugins can't add widget types or renderers.** Resolvers and renderers are closed maps
  (`features/widgets/resolvers/index.ts:56`, `render.ts:2485`, `resolver-service.ts:1074`). The only plugin-runtime hook
  is `content.entry.beforeSave`, and `features/widgets/registry.ts:5-12` defers plugin widget types to ADR-024 Tier-2/3.
- **Gap 3: the assistant won't place vendor embeds.** Its page-writing instructions ban `<script src>`
  (`features/pages/agent-tools.ts:61`), so "add my Calendly" fails in chat even though pasting works.
- **If a public CSP is ever added,** it must allowlist each embed host (for Calendly: `assets.calendly.com` in
  script-src and `calendly.com` in frame-src).
- **Vendor side, for later:** Calendly runs an official hosted MCP at `https://mcp.calendly.com` (OAuth 2.1 + PKCE +
  dynamic client registration; scopes `mcp:scheduling:read`/`write`; https://developer.calendly.com/calendly-mcp-server).
  A Calendly agent plugin would likely be just an `mcp.json` entry with `tovuAuthMode: "oauth"` plus a skill, like
  `@jini-ai/agent-plugins/supabase` (Jini `packages/agent-plugins/supabase/`; unverified; their docs don't state the transport, and Tovu supports streamable-http
  only).
- **Side findings, unfixed:**
  - ~~Page-editor preview iframes had no `sandbox`.~~ DONE 10-04: both carry `PAGE_PREVIEW_IFRAME_SANDBOX`
    (`apps/admin/src/features/pages/rules.ts`: `allow-scripts allow-same-origin allow-forms allow-popups`, no top navigation);
    `update-html.ts`'s false "opaque-origin srcdoc" claim corrected. Still open (owner decision): the template-preview branch is
    same-origin with the admin, so with `allow-same-origin` its script still runs with the admin origin. Dropping that flag isolates it
    but loses preview scroll memory and theme fonts/module scripts (CORS). ~~`PostEditor.tsx`'s preview iframes are not sandboxed either.~~
    DONE 10-04: all three `PostPreviewFrame` iframes import the same `PAGE_PREVIEW_IFRAME_SANDBOX`.

**2026-09-22: owner confirms this is definitely wanted, scheduled for later.** Verified no migration
is needed — the widget/field/menu types involved are app-code unions, not DB schema, and their data
is stored as JSON-in-text columns.

## Open remainder — SPEC-005 (plugins) + SPEC-006 (identity/authorization) gates

**OWNER-DECISION** — Start with the SPEC-006 pipeline ledger and ADR-048. Approval is an explicit owner checkpoint.

Both went through the full formal pipeline; what is left is gates and later phases, not the original
2026-07-16 overnight-run ask (there is no informal output left to audit).
- **SPEC-006 identity/authorization**: spec sits at 0.7.0 with status reverted to DRAFT — an owner
  DRAFT→APPROVED checkpoint is owed, plus a Red-Team pass over the 0.6.0+0.7.0 material.
  ADR-PIPE-006 / ADR-048 (API-key issuance) is still **PROPOSED**, so the real `api_keys` plumbing is
  not cleared to build. `ADS-memory/reports/pipeline/006-identity-and-authorization/pipeline-state.md`.

---

## ⚠️ OWED — `/code-inspection` + `/audit-work` for SPEC-003 / 005 / 006

**OPEN** — Review the per-feature pipeline ledgers for gate sign-off. The prior broad review does not record per-spec completion.

**Corrected 2026-09-06.** The original entry's premise ("all still uncommitted") is false — 318
commits landed between 2026-07-28 and 2026-08-05 — and a broad code+security review did run
(`ADS-memory/reports/audit/2026-08-02-03-sunday-monday-code-security-review.md`). What is still
genuinely missing is the **per-feature gate record**: none of the three `pipeline-state.md` ledgers
carries a Code Inspection or Security row. Green TestRunner/TDD is necessary, not sufficient.

---

## ⚠️ OWED — specs/ADRs/tests for the 2026-08-05 embeds work (built quick-and-dirty, deliberately)

**OPEN** — The generic embed renderer and post and media paths exist. Reconcile tests with ADR-047 and document the shared Post/Page contract.

Owner explicitly asked to skip spec/ADR-first process for this batch, so this is the promised
follow-up, not a surprise gap. Four pieces landed with no spec, no ADR, and only ad hoc coverage:
- **Posts can render widgets/menus/forms** (`571b11a`) — fixed `resolvePageWidgets` resolving its
  host page via the generic `entries` table when Posts live in a separate `posts` table. The product
  question was answered by building it, never formally decided: **should widget/menu/form embedding
  be in Posts at all**, or should "Pages compose, Posts stay prose" have been the answer?
- **Media per-asset width/height/cssClass** (same commit + Jini `72f3a110`) — new columns, migration
  `0027_bumpy_blockbuster.sql`, threaded into `render.ts`'s public `<img>` output. No ADR on where
  per-asset display-size metadata belongs (per-asset default vs. per-insertion override was punted).
- **Unified "Embed" control in the Post editor toolbar** (`8011bff`) — pure UI, no spec.

The generic `data-embed-type`/`data-embed-id` contract for Pages' `body_html` **is** implemented
(ADR-047 + SPEC-043 → `apps/website/src/features/widgets/` with `html-embeds.ts`; `data-widget-embed`
and `data-form-embed` return zero hits under `apps/website/src/features/post`) — do not re-derive it
as open. **But ADR-047 itself still reads "Debate cleared 2026-07-21 … owes `/audit-work` before
ACCEPTED"** (`ADR-INDEX.md:54`), so live code is running ahead of its ADR's acceptance gate.

**Still owed:** real unit + integration tests for the render-path fix and the media sizing, and one
spec covering "how do embeds work across Posts + Pages" as a single subject rather than two.

---

## Handed off from peer session `tovu-8f` — 2026-09-06 Fable review

**OPEN** — Historic review leads. Check only remaining evidence gaps against current source and fixtures.

> **Source: 2026-09-06 Fable code review, relayed by peer session `tovu-8f`. `file:line` given for
> every claim so it can be checked. NOT independently verified** by the 2026-09-06 todos
> reconciliation that filed it — treat each item as a lead with a pointer, not as established fact.
> Verify before acting.

### Review-coverage gap — the biggest item here

**OPEN** — The named 09-29 review is partial evidence. Map its covered surfaces against this list and the current branch.

Three Fable reviewers (architecture/DI, excess-and-dead-code, bugs) ran twice: **2026-09-06** over
~97 commits (reports `4e64e467`, `b81d57b1`, `ffc37e59`) and **2026-09-04 → 09-05** over 521 commits
(`ee304d5e`, `ef79b352`, `552e806d`).

- [ ] **PARTLY** (2026-09-29 whole-codebase review `reports/2026-09-29-opus-review-p1…p6`, not checked against this list). Review what the reviewed windows deliberately skipped: ~200 `agentHandle` commits; ~100
      docs/content/design/landing commits; test-and-refactor-only commits; ~15 admin
      stale-settlement hook fixes; the desktop shell beyond three `.cjs` files; voice/speech; several
      UI screens; theme CSS/WCAG; SSRF fixes; deployment trims; dead-path/coverage scripts; evals.

### Rescued from an otherwise-stale report

**OPEN** — The open acceptance is a real decoded image in the attachment preview, using the existing chat attachment UI.

- [ ] **The attachment preview modal has never been seen rendering a decoded image in a browser.**
      This is item 2 of `ADS-memory/reports/2026-09-06-tovu-f6-outstanding-worklist.md` (`013ca04e`)
      and the only item there still open — items 3, 4, 5, 7, 8, 9, 10, 11, 12, 13 and 14 are closed
      and 15 is superseded, so do not work from the rest of that report.

---

## Admin Section Spec Sweep — remaining work only (reconciled 2026-09-06)

**OPEN** — Current panel descriptors and Jini adapters are the baseline. The table is a historical sweep, including its Soon labels.

The 2026-08-10 sweep covered 17 sections. **Nothing outstanding** in: Collections (ADR-043),
User management (ADR-021/SPEC-006 — hard delete is intentionally excluded by the disable-only
identity model), Comments (ADR-031 — the `soon` badge is a **deliberate** owner call documented at
`apps/admin/src/panels.tsx:435-440`, not stale copy), SEO (ADR-032), Redirects (ADR-033).

| Section | Status | What is still not done |
|---|---|---|
| Database / Storage | 🟡 | The `PENDING_MIGRATION` boot banner and the Tier-3 browser still have no route (`apps/admin/src/features/database/Database.tsx:40`). The drift banner IS built (`SchemaStateWarningBanner`, tested). |
| Categories & Tags | 🟡 | Reparent, deprecate, and term-slug controls. |
| Media | 🟡 | `accept` widened to video — DONE `c55da3e1c`. The Images/Videos tabs are real filters now (`rules.ts`'s `filterMediaByTab`). Remaining: this screen's own file-input `accept` still lists image types only while the server accepts `video/mp4`/`video/webm` — a pending **owner decision**, not an oversight (`Media.tsx:900-907`); plus origin-isolation, where-used protection, ingress, and GC behavior now owned by Jini. |
| Menus | ✅ | Drag-and-drop deferred (no `draggable`/dnd code under `apps/admin/src/features/menus/`); reorder controls exist. |
| Members | ✅ | Pagination and billing deferred. |
| Analytics | 🟡 | Aggregation, trends, breakdowns, goals, export. (The stale "sitting in memory" copy is already fixed — `Analytics.tsx:13-15`.) |
| Integrations / API | 🟡 | API-key issuance (ADR-048), outbound credentials, and rotation surfaces. |
| Backups / Recovery | 🟡 | Import/export, the interrupted-migration unblock route, and complete write-window counts. |
| Settings | 🟡 | **PARTLY:** 2 tabs stay greyed out ON PURPOSE (owner 2026-10-04: keep them visible so people know they're coming): **Privacy** (vendor-telemetry consent; Tovu sends no telemetry yet) and **Memory** (assistant remembers facts across chats; not built — chat history does persist). Build each later; until then don't hide or delete them (`SettingsUi.tsx` `settings-ui-inert-wrap`). |

**Evidence caveat:** panel/route existence was verified against source; tests were inventoried, not
executed. Several domains re-export their core implementation from `@jini-ai/cms` — those internals
need a separate cross-repo audit before claiming complete runtime behavior.

**Process note:** 16 of these 17 areas already have Accepted ADRs. Do not repeat the full
teardown → debate → audit → ADR → spec cycle for an implemented section; route only the remaining
slice through the appropriate gates. Newsletter needs an admin-UI-only spec check, not a new
backend ADR.

> **Still separately wanted:** an Accessibility ADR, and the coverage/parity ADR + matrix. The parity
> map lives only in `tovu-v2-design.md §3.5` plus the corpus `coverage-audit.md` files and is **NOT**
> reconciled into ADRs or specs. One matrix mapping each competitor subsystem →
> {v1 / bundled-plugin / deferred / dropped} with its owning ADR would give "are we implementing
> everything the others have?" one authoritative answer instead of four scattered documents.

### 2026-08-10 Commerce, Authentication, and Agent Plugins slice — still open

**BLOCKED-ON-JINI** — Verify current shared commerce, visitor auth and marketplace contracts before scoping Tovu's adapter work. Old panel placeholders are not sufficient evidence.

- [ ] Implement Commerce write paths and provider adapters. Stripe and PayPal remain planned labels
  only; checkout, billing, subscriptions, reconciliation, and revenue data are not wired
  (`payments`/`orders`/`products`/`subscriptions`/`billing` are all `soon: true` in `panels.tsx`).
- [ ] Implement the approved Jini `@jini-ai/capability-providers/visitor-auth` boundary, provider
  adapters, callback/state/PKCE lifecycle, Tovu sealed stores, identity linking, and local session
  issuance. The admin fields are disabled previews and do not persist or enable OAuth
  (`authentication` is `soon: true`).
- [ ] Wire the Agent Plugin Marketplace backend and installation flow. The tab performs no fetch and
  shows no fake inventory (`plugins-marketplace` is `soon: true` + `Placeholder`).

---

## Active Working Items (merged from `TODO.md`, 2026-07-09)

**OPEN** — Remaining acceptance and spec work is tracked below. The three sample tiers have implementation evidence.

> These were the standalone `TODO.md` (now folded here so there is one backlog). They are near-term
> bugs + build tasks, distinct from the Admin Section Spec Sweep above and finer-grained than the
> Master Build Inventory (§8 Theme System / §9 Plugin System overlap — de-dupe later if needed).
> The ⭐ item (sample plugins) is the current **build-next**.

### AW-2. Visual regression testing — harness works; 4 baselines are stale

**OPEN** — d4c600b98c fixed the old entry paths and f36e5b6048 refreshed later baselines. Check current platform drift and add the missing non-post page case.

**Harness fixed 2026-08-30.** `development/playwright.config.ts` (and 39 sibling
`playwright.*.config.ts` files) pointed at `src/index.ts`, dead since the apps/website restructure —
the entire e2e suite was non-functional on this branch. All 40 are repointed
(`playwright.config.ts:82` now spawns `apps/website/src/index.ts`) and one was re-run end to end.
`npm run test:visual` runs `development/e2e/theme-visual.spec.ts`.

**Still open:**
- **Cross-platform baseline drift** (Mac vs CI Linux) — pinned Docker image or a hosted service
  (Chromatic/Percy/`reg-suit`). Stretch.
- **Coverage gap inherited from the AW-4 check:** a true non-post `page-shell.html` page was never
  exercised (none seeded under `TOVU_DB=memory`); wide-screen safety there is inferred from
  byte-identical CSS, not directly run.

### AW-3. Theme trust model + theme bundles — **DECIDED** (pointer)

**OPEN** — ADR-019 and ADR-020 are decision records. Compare current theme rendering and validation with the remaining standalone spec and render_block baseline work.

**ADR-019 ACCEPTED** (theme bundles / plugin deps) + **ADR-020 ACCEPTED** (theme capability tiers:
Declarative / Templated=LiquidJS / Code, via `theme.json.tier`). Themes stay pure data; behavior
lives in plugins. **Still open:** the standalone spec slices — theme bundles, and theme tiers +
LiquidJS renderer + sandbox (see AW-5a).

  **Residual:** add a VRT baseline for the `render_block` seam.

### AW-6. Plugin extensibility ceiling (plugins owning tables) — **DECIDED** (pointer)

**OPEN** — ADR-023 settles the design. Current store data-module evidence does not establish the 50k-item performance target.

**ADR-023 (Core-Mediated Plugin Data Modules) is ACCEPTED**, 2026-07-11 (`ADR-INDEX.md` line 31;
2-round swarm debate + 3-round `/audit-work` `TM-adr023-dataModule-001`, round-3 unanimous PASS).
Plugins may own real `p_{pluginId}__*` tables via schema-as-data that core executes;
snapshot-before-DDL; retain-on-uninstall. **Still open:** the owed evidence for "commerce-grade" — a
~50k-product faceted-catalog benchmark on end-user SQLite.

### ⭐ AW-7. HIGH PRIORITY — build one sample plugin at each tier (build-next)

**OPEN** — The sample manifests, worker analyzer and trusted store implementation are present. Live and visual acceptance and the production sandbox remain separate.

Approved 2026-07-08. Prove the plugin design in real running code, the way the Tier-2 LiquidJS spike
surfaced real seams. Each sample is genuinely wanted *and* stress-tests a different part of it.

| Tier | Sample | Why users want it | What it stress-tests |
|---|---|---|---|
| **2 — sandboxed code** | **SEO / content analyzer** (readability, TOC, reading-time) | SEO = biggest plugin category | running stranger code safely: pure computation, no fs/network, so the cleanest test of the frozen async/serializable ABI. Build the **ABI-boundary slice (worker/RPC), NOT the real `utilityProcess` sandbox** (deferred, ADR-024 §4) |
| **3 — trusted, full access** | **Store / commerce** (products→cart→orders→checkout→payments) | the CMS-choice driver; Tovu's thesis | everything: a plugin that **owns real tables** (ADR-023 `dataModule`), external network, heavy work |

**Status, re-verified 2026-09-06:**
- **Tier 3 — substantially built.** `apps/website/src/features/plugins/store/store-plugin.ts`
  declares its table through the core `dataModule` seam with snapshot→DDL and is covered by
  `__tests__/store-plugin.test.ts`. `lipay/`, `deploy/`, and `supabase-mcp/` are real plugin code
  too. Not yet evidenced: the "live-verified, hand the owner the commands" half of the acceptance.

- **Tier 1 — RE-SCOPED 2026-10-04 (owner): Testimonials + FAQ, zero code** (contact forms are core
  now). **BUILT 2026-10-04:** manifest `contentTypes` grammar + enable provisioner inside the runtime
  after the conflict gate, `content-type` claim kind, tier-1 install with no code, accordion/carousel/
  FAQPage JSON-LD reachable from config, the package (`plugin-runtime/samples/testimonials-faq/`),
  and the admin install dialog's code-free wording + current-workspace conflicts. Visual checks still
  owed. Missing primitives #4–11 remain: `ADS-memory/reports/2026-10-04-aw7-tier1-declarative-plugin-missing-primitives.md`.

**Remaining build order:** (1) finish Tier-3 live verification; (2) ~~Tier-1 Testimonials + FAQ as a
real plugin~~ built 2026-10-04 — visual checks only;
(3) ~~**Tier-2 content analyzer** over the ABI via worker/RPC~~ **built 2026-10-04**: built-in
`content-analyzer` (off by default) runs only in a fresh worker per call; admin post-editor card with
"Analyze now" (`PLUGIN_PREVIEW` route); the agent's `plugin_capability_content_analyzer` computes a
fresh result. Commits 7630f822e, 09615d90b, cef9e6f17, bb5d2fefa, d63e7c8bf, a64162856. DX note:
`ADS-memory/reports/2026-10-04-aw7-tier2-dx-pain.md`. **Still open:** visual checks (editor card in
all states/locales, Plugins-screen enable toggle); the real process sandbox (ADR-024 §4) before any
sideloaded tier-2; meta description in `ContentEntryDraft`; a plugin admin-UI surface (ADR-025).

## Learn (What You Need to Understand)

**OPEN** — Use START-HERE.md plus the underlying implementation and ADRs as the reading index.

### Core architecture fundamentals

**OPEN** — The composition roots, outbox code and current test layout supply concrete examples for the reading list.

- Ports/adapters and dependency inversion (how core stays swappable)
- Hybrid sync command + outbox flow (what is synchronous vs asynchronous)
- Vertical slice architecture (feature-by-feature development)
- Contract testing vs integration testing

### Platform and runtime choices

**OPEN** — The Express host and outbox worker are current examples. Alternative runtime and delivery choices remain research.

- Express vs Fastify vs Hono tradeoffs for Tovu
- Queue/event delivery options (retries, backoff, dead-letter strategy)

### Product + ecosystem

**OPEN** — Use other-repos-specs and the spec pipeline as source material for the ecosystem study.

- Directus internals (especially AI layer)
- WordPress pain clusters and how each maps to Tovu capabilities
- Spec-first workflow (Spec Kit commands and artifacts)

---

## Accomplish (What We Need to Build)

**OPEN** — The canonical error response and merged AI capability work changed this old inventory. Remaining work is in the child sections.

### Reliability and safety

**OPEN** — server/error-mapping/respond.ts now exists. Inventory inconsistent call sites before proposing additions.

- [ ] Error taxonomy + standardized API error responses. `apps/website/src/server/error-mapping/`
      exists but contains **only `INFO.md`** — it names itself "the intended home for the canonical
      error envelope, status mapping helpers, and route-safe translation", with no code. Per-feature
      `errors.ts` files exist but there is no shared envelope.

### Agent capability surface (added 2026-07-27)

**OPEN** — The H4 hold and actor provenance notes cite implementation. Confirm remaining capability-output and kill-switch cases against current host guards and Jini contracts.

Backed by a source-level survey of ten shipped products; full reports in
`/Users/la/Programming/OSS-Repos/AI-Capabilities/`. Design written up in
`development/tovu-v2-design.md` §9 and `Jini/ai-control-plane.md` §29 (both verified present).
Build in this order.

- [ ] **Kill-switch completeness test.** (**bt2-todos 11-24:** agent-created webhook deliveries held while the assistant is off, person-created still deliver, nothing deleted: Tovu `a80c5f1db`. WAIT-M19 (schema.sqlite.ts): creator kind for scheduled sends / scheduled publishes / API keys; resume-through-approval needs a small table.) (bt-dec-a 11-24, owner YES 11-23: pause only AGENT-created webhooks / scheduled sends / scheduled publishes / API keys and record the creator. Jini webhooks part done: `CreatorKind` in core, subscriptions record `createdByKind`, agent-made deliveries held while off. Tovu migration 0043, worker wiring, newsletter / scheduled-publish / API-key holds AFTER-MERGE — `cloud-results/bt-dec-a.md`.) Verify that disabling the AI feature stops artifacts the **m21 (h4, PARTIAL):** migration 0044 (registered + checksum-pinned; SQLite+PGlite step test) adds `created_by_kind` (CreatorKind `person`|`agent`, existing rows default `person`) to `newsletter_campaigns` + `posts` and the `agent_pause_holds` table; `agent-pause-gate.ts` makes switch-back-on resume agent-made webhooks ONLY via an approved card (`resume({confirm})`), wired into `RouteDeps.agentPauseGate` + the serving webhook worker. STILL OPEN: (a) write `created_by_kind='agent'` at write time for agent-tool campaign/post writes (campaign repo is Jini `@jini-ai/user-management/newsletter`); (b) hold agent-made scheduled posts on every public read path (`publish_at` is evaluated at render time) and on `listGoLiveCandidates`; (c) scheduled sends have NO automatic dispatcher yet (`newsletter_schedule_campaign` says so) — the dispatcher, when built, must ask the gate; (d) register a `resume_agent_work` approval-card tool (requireHumanConfirm) that calls `gate.resume`; (e) API keys: left open until agent-created keys have a creator-aware path. **m21 (h4b):** (b) DONE a4ee40ad1 agent-made scheduled posts held from go-live/public list while agent_pause_holds stands; (d) DONE 9ab2fbb4f `resume_agent_work` behind the approval card. LEFT: (a) record created_by_kind='agent' on agent post/campaign writes (needs CreatorKind on PostRecord + publish-content/content-hash classification, and @jini-ai/user-management newsletter create input); (c) no scheduled-newsletter sender exists yet — when one is built it MUST ask `agentPauseGate.isAgentWorkAllowed()` for agent-created campaigns; single-post-by-slug public read and the memory post repo twin are not yet hold-aware. **m21 h4c:** creator recorded at write — `PostRecord.createdByKind` + campaign `creatorKind` (Jini `bce951dab`, `0eeeb72fd`), agent tools `content_post_create`/`content_duplicate`/`newsletter_create_campaign` record `agent`, owner routes `person`, write-once (T `3d159c093`, `39a597995`; M5 always-person → 10 red). Still open: single-post/sitemap/search reads and the in-memory repo do not consult the hold; hold row written only on a gate check; scheduled newsletter sender (none yet); API keys. **m21 h4d:** PARTIAL — DONE: (1) boot with switch off records the hold via `gate.recordSwitchState()` (chained onto `assistantSettingsReady`), (2a) sitemap list (`createSeoPostPort`) + (3) `InMemoryPostRepo` honour the hold via shared `features/post/agent-hold.ts`. LEFT: (2b) public single-post-by-slug (`@jini-ai/cms/posts/post-read` `findPublishedPostBySlug`/routing `isLive`, sync `isLiveAt` over a raw `repo.findBySlug`) and (2c) search (`@jini-ai/search/site/cms-document-source` `isRowLive` sees only status/publish_at/deleted_at) still apply no hold; both need a hold-aware liveness input from the host (Jini change).
      agent already created, not just new invocations. Directus (agent-authored Flow with an `exec`
      step) and novamira (agent-written sandbox PHP) both fail this — two of ten products.
- [ ] **Actor kind in the event envelope.** Record agent-vs-human on every mutation. Directus knows **b-g5b 11-25:** P10-H2.J/T: `MutationActor {id, kind}` stamped on change set + applied event, outbox carries kind, migration 0047 `change_sets.actor_kind`, `actorForMutation` helper. Left: actor required on write shapes, system kind (Jini `CommandActor` widening), widgets/taxonomy writers. **combine-23 FIX 19:** actor now REQUIRED (typed) at the import seam (`BuildPublishContentImportHooksInput.actor` → `applyReport.actor` → run `mutationActor` → repo-handler/raw-row change sets + `taxonomy.imported`), the restore seam (`BuildRestoreHooksInput.actor` → ledger detail), and every assistant post write (`assistantPostAttribution`). Still optional/unattributed (H2 stays open): `ActorIdentityInput.actor` generally (~68 enqueue sites), presentation `setActiveTheme`, `database-migrate-forward`, taxonomy merge `gated-hooks.ts:94`, restore ledger has no `actor_kind` column (kind lives in `detailJson`), repo-handler `user` fallback outside an apply run, other publish contributors' `write` not forwarding `mutationActor` to their services' events.
      the OAuth client on every request and never writes it to the activity row, so its audit trail
      can't tell them apart. Relates to W6 (change-set primitive); retrofitting provenance is the
      same class of error as retrofitting tenancy (W7).
- [ ] **Validate capability *output*, not just input.** Every WordPress ability validates what it
      returns against a declared output schema (`class-wp-ability.php:677`); Jini validates input
      only. Cheap now, awkward once handlers exist. Relates to `ai-control-plane.md §19.4`, which
      already asks for it under output safety but has no implementation.

**Where the evidence lives.** Ten canonical per-repo reports in
`/Users/la/Programming/OSS-Repos/AI-Capabilities/` (`<repo>.md` + `<repo>.metrics.json`), merged from
22 independent analyses across three models; raw passes preserved under `passes/<repo>/`. Design
rationale with `file:line` citations is in `Jini/ai-control-plane.md` §29 and `tovu-v2-design.md` §9.
Caveat when reading a single-pass report (`ghost`, `medusa`, `open-saas`, `jini`): measured across
this corpus, **68–70% of findings came from exactly one pass**, so one pass is roughly a third of
what is findable.

---

## Backlog: Admin IA Research (Needed Before Admin Build)

**OPEN** — panels.tsx provides the current admin baseline. Compare it with other-repos-specs and document only extension and IA gaps.

**Path correction 2026-09-06:** the `tovu/apps/admin/sections/` placeholder set this entry was
written against **no longer exists**. The live admin registry is `apps/admin/src/panels.tsx` (46
panels), and the Admin Section Spec Sweep above already reconciled it against source — so the third
bullet's "confirm/adjust the placeholder set" half is obsolete. The competitor research itself is
still genuinely open.

- [ ] Capture the admin information architecture of Directus, Ghost, Payload, Strapi, and WordPress
      (WordPress specs already at `development/other-repos-specs/wordpress_specs/wp-admin/`): sidebar
      taxonomy, screen inventory per section, navigation depth, and where each puts settings vs
      content vs system surfaces. CBM indexes exist for all five repos.
- [ ] Capture each CMS's admin *extension* pattern (how plugins contribute panels/menu items/dashboard
      widgets): WP menu/meta-box registration, Directus extensions-sdk app surfaces, Payload admin
      components, Strapi admin plugin API, Ghost admin-x apps.
- [ ] Synthesize into a Tovu admin IA spec: define the surface-descriptor types each section needs
      (feeds Master Build Inventory §11 Admin UI) and mark which panels are core vs
      registry-contributed vs plugin-shipped.

## Backlog: Shopify Research (Still Needed)

**OPEN** — development/other-repos-specs/shopify_specs/TODO.md remains the source checklist.

- [ ] Review and execute `development/other-repos-specs/shopify_specs/TODO.md` before restarting
      Shopify decomposition or agent-build-packet work.

## Backlog: Medusa Research (Still Needed)

**OPEN** — development/other-repos-specs/medusa_specs/TODO.md remains the source checklist.

- [ ] Review `development/other-repos-specs/medusa_specs/TODO.md` before adding deeper Medusa
      internals, route DTO inventories, admin SDK notes, telemetry notes, or hosted-cloud caveats.

## Backlog: Commerce Platform Crosswalk (Still Needed)

**OPEN** — Both cited research TODOs are present. Use those and the purchase host route to start the crosswalk.

- [ ] Turn the Shopify + Medusa research into a Tovu capability map / V1 commerce platform
      architecture, working from
      `development/other-repos-specs/{shopify_specs,medusa_specs}/TODO.md`.
      **[UNVERIFIED 2026-09-06]** This entry's original pointer, `other-repos/TODO.md`, does not
      exist anywhere in the repo — the synthesis notes it referred to were not located.

## Master Build Inventory (Everything)

**OPEN** — Roadmap inventory. Historical path counts and implementation claims below predate the current checkout. Child notes identify the current starting evidence.

**Reconciled 2026-09-06** (earlier passes: 2026-07-15, and a §12/§13 correction 2026-09-02).
Checklist items verified DONE have been **deleted** — git history keeps them. What remains is open
work, each line carrying either the evidence that it is open or the ADR that scopes it.

Counts refreshed this pass: **64 ADR files** on disk under
`ADS-memory/reports/architecture/ADR-0*.md`, of which only **57 have an index row** (053, 055, 056,
057, 059, 063, 064 are unindexed). **156** `__tests__` directories and **7** `__specs__`
directories across `apps/website/src` + `apps/admin/src`; **15** `*.contract.test.ts`; **26**
`INFO.md`.

**§3 Data Layer, §4 Auth/Identity/Permissions, and §5 Storage/Media are complete** and their
checklists are gone. Owning ADRs, for navigation: §3 — ADR-006 (rule-of-two adapters), ADR-007
(`workspaceId` everywhere), ADR-015 (SQLite + Drizzle, Postgres deferred to a later adapter swap),
ADR-022/023/026 (schema naming + `p_{pluginId}__*` grammar), ADR-041/045 (backup/restore/rollback).
§4 — ADR-021 (one `principals` table, RBAC catalog, `authorize()`, composite `(workspace_id,id)`
FKs), ADR-008/022/041 (audit trail). §5 — ADR-027 (media object model, upload pipeline, immutable
signed URLs on a cookie-less origin, GC policy, ingress policy, `entry_refs`).

### 1) Core Runtime / Kernel

**OPEN** — Current server/runtime/composition and plugin-runtime are concrete lifecycle baselines.

- [ ] Define final kernel responsibilities (lifecycle, DI, service registry) — no dedicated kernel/DI
      module exists; ADR-046 (Proposed, pending debate) partially scopes composition-root/module-status
      concerns
- [ ] Add module loader contract (for plugins/themes/providers) — Tier-1 declarative plugin
      data-modules are built (ADR-023, `features/plugins/data-module.ts`/`snapshot.ts`); a general
      load/init/stop lifecycle contract for Tier-2/3 code plugins is scoped by ADR-024, not built

### 2) Eventing / Hybrid Sync + Async

**OPEN** — Look at the outbox and ADR-022. Naming exists in events, and replay remains deferred by design.

- [ ] Define event naming conventions and ownership — a consistent `domain.verb` convention is used
      pervasively in code (`entry.created`, `content_type.tombstoned`, …) but is not written down
- [ ] Add event replay strategy for recovery/backfill — explicitly deferred by ADR-022

### 6) Search / Indexing

**OPEN** — Post full-text search shipped in ddacc2093. Hybrid relevance and latency acceptance remain.

**STALE 10-04:** post full-text search ships (`features/post/search-index*.ts`, `ddacc2093`). Nothing built — no search module exists anywhere under `apps/website/src`. (ADR-022's
core-provisioned expression indexes, `features/content-types/index-provisioning.ts`, are DB
query-performance indexes, not a search subsystem, and do not satisfy the first item.)
- [ ] Define hybrid search strategy (keyword + semantic optional)
- [ ] Add search relevance tuning strategy
- [ ] Add search contract tests and latency budgets

### 7) Feature Modules (Initial Core Features)

**OPEN** — Workspace CRUD and core publishing exist. Inventory transition events and scheduling separately.

- [ ] Workspace **lifecycle events** — CRUD itself is built (`features/workspace/` plus
      `server/inbound/admin-http/routes/workspace/{get,create,list,update,delete}.ts`); what is
      missing is the create/rename/delete domain-event lifecycle
- [ ] Publishing workflow module — basic publish/unpublish exists (`features/entries`); no
      draft→review→scheduled multi-stage workflow

### 8) Theme System

**OPEN** — features/theme contains rendering, validation and quarantine code. Audit remaining compatibility and extension contracts.

- [ ] Define template hierarchy and route mapping — route→template-id resolution exists as a spike
      (`apps/website/src/server/inbound/public-http/http/site/render.ts`); the full
      hierarchy/fallback design is ADR-017 (Proposed, blocked on the theme system)
- [ ] Define slots/regions injection model — ADR-020's Tier-2 `render_block` / `{{ content|raw }}`
      seams are built and hardened (see AW-5a: allowlist + worker isolation, C6 done 2026-07-15); the
      general slots/regions model on top of them is not designed
- [ ] Add theme versioning and compatibility checks — ADR-019 covers theme-declared plugin
      dependencies; theme-to-engine version/compat checks are not built
- [ ] Add theme lifecycle hooks (install/enable/disable/update)
- [ ] Add theme safety checks and rollback strategy — no theme-specific safety/rollback; ADR-041 (DB
      migration rollback) and ADR-023 (plugin snapshot-before-DDL) are the closest analogs in other
      domains

### 9) Plugin System

**OPEN** — features/plugin-runtime implements installation and tiered samples. Track remaining extension and sandbox gaps against ADR-024/025.

- [ ] Define plugin lifecycle API (install/load/init/stop/uninstall) — Tier-1 `dataModule`
      install/uninstall is built (ADR-023); the full lifecycle for Tier-2/3 code plugins is deferred
- [ ] Define plugin dependency graph and conflict rules — ADR-019 covers theme→plugin declared
      dependencies only
- [ ] Define plugin sandbox/permission enforcement — the capability-gating model is Accepted
      (ADR-024 default-deny manifest); the Tier-2 isolation mechanism (per-site Electron
      `utilityProcess`) is not built
- [ ] Define plugin UI extension points — ADR-025 decided the mechanism (sandboxed cross-origin
      iframe + `postMessage` RPC); not built. Unblocks OQ-07 (admin-surface/extension-panel registry)
- [ ] Define plugin server extension points (routes/hooks/events) — ADR-024 decided the hook-priority
      model conceptually; no general hook/route extension-point registry exists beyond feature-specific
      hooks (e.g. `features/newsletter/hooks.ts`)
- [ ] Add plugin observability and fault isolation

### 10) HTTP/API Server

**OPEN** — The Express HTTP composition, openapi directory and shared error mapper exist. The framework move remains a decision.

- [ ] Decide Fastify vs Hono migration path — no decision made; Express remains
- [ ] Add request validation and response schema enforcement — ad hoc per-route validation only; no
      schema library adopted (see §24's open Zod evaluation)
- [ ] Add rate limiting and security headers — per-feature rate limiting exists
      (`features/forms/rate-limit-profile.ts`, ADR-030 magic-link limit) and per-surface CSP exists
      (ADR-025 plugin iframe, ADR-038 egress policy), but no app-wide middleware for either
- [ ] Add OpenAPI generation strategy

### 11) Admin UI (Headless Admin Client)

**OPEN** — panels.tsx and Jini admin integrations provide the registry. Plugin-contributed panels and notifications need separate scope.

Shell, workspace, collections, content editor, media, settings/roles/users screens are all built
under `apps/admin/src/features/` (**31 feature directories**, not the `apps/admin/src/sections/`
path this inventory used to name). Per-section remaining work lives in the Admin Section Spec Sweep
above, not here.
- [ ] Build extension-point rendering in admin — site-plugin and Agent Plugins management screens
      exist, but ADR-025's sandboxed plugin-contributed panel runtime is not built
- [ ] Build admin notification center

### 12) Agentic UI / AI Layer

**BLOCKED-ON-JINI** — Define reusable tool-policy, context and memory contracts against the shared chat runtime. Tovu owns CMS mappings.

The transport question is settled: **ADR-059 (Accepted 2026-08-18)** ships a real
`@ag-ui/core`/`@ag-ui/client`/`@ag-ui/encoder`-backed canary transport, proved live against 10 real
Tovu tool calls in a browser, and `AssistantDock` (`apps/admin/src/components/AssistantDock/`)
replaced the old stub FAB well before that. What remains:
- [ ] Define the AI interaction model's complete task/capability contract and its hardening
- [ ] Define tool registry contracts and tool safety policy — Jini runtime/tool registration exists,
      but fail-closed per-principal capability discovery and the control/retrieval-plane split (see
      the Agent Capability Surface backlog above) are open
- [ ] Define structured outputs and tool-call protocol — ADR-013/024's ABI (async + serializable-only,
      no live objects) sets the constraints; no concrete implementation
- [ ] Define context assembly pipeline (system/site/task/history)
- [ ] Define memory policy (session, episodic, semantic boundaries)
### 13) Protocols and Integrations

**OPEN** — Desktop MCP, published WebMCP and tool registrations are concrete implementations. Boundary and interoperability work remains.

- [ ] **PARTLY:** desktop sites MCP server (`apps/desktop/src/sites-mcp-server.ts`); admin MCP Server tab still Soon. **Expose Tovu's own tools/data as an MCP *server*.** MCP *consumption* is built
      (`assistant/mcp-federation/`, `assistant/external-mcp-store.ts`) and MCP *UI* rendering exists
      (`assistant/mcp-ui.ts`, MCP Apps/SEP-1865) — but nothing exposes Tovu outward: no
      `@modelcontextprotocol/sdk` dependency and no `McpServer`/`new Server()` construction anywhere.
      Related planning is in §22's Agentic Web / Playground MCP backlog.
- [ ] Define A2A support boundaries
- [ ] Define import/export contracts for interoperability
- [ ] Define an AI WordPress database ingestion agent: connect read-only to a WordPress
      MySQL/MariaDB database, extract posts/pages/custom post types, body content, metadata,
      taxonomies, authors, revisions, attachments and image assets, map them into Tovu
      content/media schemas, and run dry-run validation, permalink/redirect mapping, resumable
      import jobs, audit logs, and rollback/compensation planning before any write.

### 14) Testing Strategy

**OPEN** — Compare current test scripts, coverage workflow and Playwright fixtures before using the historical counts.

- [ ] Define test pyramid expectations per module — no written doc; a consistent unit+integration
      split exists in practice
- [ ] Add `__specs__` baseline in all modules — only **7** `__specs__/` directories exist against
      **156** `__tests__/` directories
- [ ] Add contract tests for every core port — **15** `*.contract.test.ts` files today;
      content-types/entries/taxonomy still have no SQLite adapter at all (in-memory only), so no
      contract test is possible for them yet
- [ ] Add regression suite for high-risk flows — no dedicated regression label; the full test run
      serves this role by default
- [ ] Add performance smoke tests

### 15) DevEx / Tooling / CI

**OPEN** — CONTRIBUTING.md, CI and the OpenAPI directory are present. CONTRIBUTING.md covers dependency age. Commit and PR conventions, the environment matrix and client generation remain separate deliverables.

**Three items deleted 2026-09-06 as false:** there IS a lint script (`"lint": "biome lint ."`,
`package.json:67`), Biome also supplies formatting (`biome.json` at the repo root,
`@biomejs/biome ^2.5.5`), so "add a formatter / no prettier config" is moot, and there IS a CI
pipeline — `.github/workflows/ci.yml` (508 lines) runs `typecheck`, `test:ci`, `check:boundaries`,
`check:architecture` and `check:inventory`, alongside `fly-deploy.yml`.
- [ ] Add commit/PR conventions — no `CONTRIBUTING.md` or commit-convention doc in the repo
- [ ] Add environment matrix docs (dev/staging/prod)
- [ ] Add codegen strategy for typed clients if needed

### 16) Reliability / Ops / Security

**OPEN** — Observability and recovery ports exist. SLOs, runbooks and vulnerability-response policy need current product scope.

- [ ] Define SLOs and operational dashboards
- [ ] Define incident response runbooks
- [ ] Add secrets management policy — explicitly deferred by ADR-028 ("secret gate: reject
      `secret:true` until a secret-store ADR")
- [ ] Add vulnerability response policy

### 17) Product Safety (From WordPress Pain Clusters)

**OPEN** — The restore flow, schema readiness and theme quarantine cover parts of this inventory. Performance and governance acceptance remain.

- [ ] Update preflight checks and safe rollout design — ADR-041's cost-gated boot migration policy
      (`evaluateBootMigrationPolicy`) is preflight-shaped for one domain (DB migrations); there is no
      general preflight/safe-rollout framework
- [ ] Incident analysis and guided remediation design — ADR-045's Recovery screen (itemized
      discarded-write-window disclosure before restore) is the closest built analog
- [ ] Conflict isolation and quarantine strategy
- [ ] Performance attribution and budgets
- [ ] Authoring safety and template recovery — ADR-016 is the closest scoped analog; no UI built
- [ ] Migration/portability strategy — ADR-041 covers DB schema migration; content import/export
      portability (the WordPress ingestion agent, §13) is open
- [ ] Governance/trust and provenance strategy

### 18) Documentation / Knowledge Retention

**OPEN** — START-HERE.md and ADRs are maintained entry points. The glossary and milestone roadmap are separate deliverables.

- [ ] Keep module `__specs__` synced with implementation — only 7 modules have one (see §14)
- [ ] Maintain a glossary of domain terms — no standalone glossary; terms are defined inline in
      individual ADRs
- [ ] Maintain a roadmap by milestone (M0, M1, M2…) — this file is the closest thing; there is no
      formal milestone doc

### 19) WordPress Parity Gap Checklist (Detailed)

**OPEN** — Compare the existing CMS surfaces with development/other-repos-specs/wordpress_specs. Child notes identify host evidence.

#### Content + publishing

**OPEN** — Post and entry routes implement publish and draft operations. Compare revision restore and future/private status individually.

- [ ] Draft/review/published/future/private status model parity — draft/published exists (`features/entries`, `features/post`); scheduled ("future") and private-visibility states not confirmed built
- [ ] Revisions + restore + compare views — append-only revisions exist (ADR-022); restore-to-a-past-revision and compare-views UI not built
- [ ] Sticky/featured content behavior

#### Taxonomy + navigation

**OPEN** — Menu and taxonomy host routes exist. Check term archive routing and breadcrumb helpers before scoping work.

- [ ] Term archives and filtering behavior — taxonomy backend/admin is built (ADR-044); public-facing term-archive/filter pages are not confirmed
- [ ] Breadcrumb/navigation helper model — ADR-039 routing (`urlFor`/`isActive`) provides the primitive; no breadcrumb helper built on top yet

#### Editor + design system

**OPEN** — The current post editor uses TipTap. Reusable patterns, theme editing, and editor/render parity need separate acceptance.

- [ ] Block editor equivalent (or strict alternative) with schema safety — a TipTap-based rich-text editor exists (`apps/admin/src/features/posts/PostEditor.tsx`, `apps/admin/src/features/collections/CollectionEntryEditor.tsx`); not a block-based, schema-safe editor per ADR-016/017's fuller vision
- [ ] Reusable blocks/patterns/templates
- [ ] Full-site editing equivalents (template parts, global styles) — ADR-017 (Proposed, blocked on theme system)
- [ ] Media embed blocks and short content primitives (quote/code/table/etc.)
- [ ] WYSIWYG parity between editor and rendered output

#### Theme system parity

**OPEN** — The theme runtime and held-back workflow exist. Check what they cover for updates and fallback beyond the existing allowlist.

- [ ] Template hierarchy and fallback rules — same gap as §8 item 2 (ADR-017 Proposed, blocked)
- [ ] Child-theme equivalent strategy
- [ ] Theme update compatibility checks and rollback

#### Plugin ecosystem parity

**OPEN** — Installed plugin management and hook infrastructure exist. Update, dependencies and UI mounting need an ADR-specific comparison.

- [ ] Plugin install/activate/deactivate/update/uninstall flows — Tier-1 install/uninstall is built (ADR-023, `features/plugins/data-module.ts`); activate/deactivate/update flows and UI not confirmed
- [ ] Plugin dependency + compatibility checks — ADR-019 covers theme→plugin declared deps only; general plugin-to-plugin checks not built
- [ ] Hook/filter-like extension model — ADR-024 decided the hook-priority model conceptually; no general-purpose registry beyond feature-specific hooks
- [ ] Plugin settings registration and UI mounting — ADR-025 decided the iframe/`postMessage` mechanism; not built yet

#### Admin + operations

**OPEN** — The site-update and recovery features cover parts of this group. Verify host diagnostics and portability at the normal entry points.

- [ ] Update center and update history
- [ ] **PARTLY:** schema-state route + admin drift banner exist (`routes/database/schema-state.ts`). Built-in site health diagnostics — ADR-041's drift banner (`features/storage/drift.ts`) is a partial analog, but no route/UI is wired for it yet (deliberately deferred in the 2026-07-15 backend session)
- [ ] Import/export tooling and migration helpers

#### Media + files

**OPEN** — Media tool registrations expose individual operations. Inventory bulk operations separately.

- [ ] Bulk media operations

#### Infrastructure + reliability

**OPEN** — Compare scheduler integrations, site-update controls and cache policies with each requirement.

- [ ] Cron/scheduler equivalent
- [ ] Caching strategy (page/data/object) with invalidation — one narrow cache exists (SEO sitemap cache, `seo/sitemap.ts`'s `regenerateSitemapCache`/`invalidateSitemapCache`); no general page/data/object caching strategy
- [ ] Safe update/rollback flows — ADR-041's migrate-forward state machine is the closest analog for DB schema changes; app/plugin/theme update rollback isn't built

### 20) Payload/Directus/Ghost Parity and Strategic Additions

**OPEN** — Use comparator specs and the current adapters for this parity group.

#### Payload-like capabilities

**OPEN** — Content-type, taxonomy and media APIs establish the baseline. Verify field ACL and focal-point controls independently.

- [ ] Relationship and nested/document modeling parity — taxonomy relations (ADR-044) + media `entry_refs` (ADR-027) exist; ADR-022's flat-typed-columns + JSON-ext-bag model is deliberately not a Payload-style deep nested/relational document model
- [ ] Access control at collection/field/doc level — collection/doc-level access control is built (ADR-021 permissions); field-level ACL is not built
- [ ] Hooks lifecycle parity (`beforeChange`, `afterRead`, etc. equivalent)
- [ ] Uploads with focal points/transforms and ACL — transforms + ACL are built (ADR-027); focal-point cropping is not confirmed

#### Directus-like capabilities

**OPEN** — Collections, SSE and plugin runtime establish partial capability. Flows and extension breadth remain roadmap items.

- [ ] Data Studio-like admin configurability — a basic registry UI exists (`Collections.tsx`); full Directus-style Data Studio configurability isn't a stated goal or built
- [ ] Flows/automation builder equivalent
- [ ] Realtime subscriptions and event streams
- [ ] Extension types parity (interface/display/layout/module/hook/endpoint/op/panel analogs)
- [ ] Marketplace/distribution model for extensions (if in scope) — ADR-024 sets the trust-tier forcing function for a future marketplace ("shipping the marketplace is shipping the sandbox") but the marketplace itself isn't built

#### Ghost-like capabilities

**OWNER-DECISION** — Set editorial and publishing performance acceptance targets with the owner before implementing a Ghost comparison.

- [ ] Writer-first editing experience quality target
- [ ] Performance-first defaults for publishing surfaces

#### Strategic additions (beyond parity)

**OPEN** — Recovery, update checks and migrations give existing mechanisms. Check what production rollback and authoring guidance actually expose.

- [ ] Guided incident remediation — ADR-045's Recovery screen is the closest built analog
- [ ] Preflight update risk checks + canary + rollback — ADR-041's migrate-forward cost-gating is a partial analog, scoped to DB migrations only
- [ ] Policy-based governance and provenance controls

### 21) Big Missing Items to Explicitly Track

**OWNER-DECISION** — The platform items include SaaS, compliance and ops commitments. Confirm product scope before treating them as implementation tasks.

- [ ] Billing/licensing domain model (if SaaS)
- [ ] Tenant provisioning lifecycle (create/suspend/delete/archive) — create/instantiate is built (ADR-012 site template instantiation); suspend/archive/delete lifecycle is not built
- [ ] Rate limits and abuse prevention — per-feature rate limits exist (forms, ADR-030 magic-link); no platform-wide abuse-prevention layer
- [ ] Legal/compliance requirements (audit, retention, privacy workflows) — consent (ADR-030 D1c) and erasure-handler patterns (ADR-031 `principal.erasure.requested`, ADR-035 erasure scope) exist per-domain; no unified compliance/retention framework
- [ ] Data portability + exit tooling guarantees
- [ ] Disaster recovery objectives (RPO/RTO targets) — ADR-041/045 build the restore mechanism itself; no stated RPO/RTO numeric targets
- [ ] Internationalization/localization strategy
- [ ] Accessibility baseline and regression checks — an `alt` field exists on media (ADR-027, `media/types.ts`); no broader accessibility baseline or regression testing
- [ ] Support/admin tooling for operations team

### 22) AEO / GEO / AI Surfaces (First-Class)

**OPEN** — SEO routing and tool registration are current starting points. Product research and shared-package boundaries are in the children.

#### AEO (Answer Engine Optimization)

**OPEN** — Existing SEO metadata and JSON-LD are a baseline. Answer freshness and measured citations are separate work.

- [ ] Define AEO content model (Q&A entities, canonical answer blocks, evidence links)
- [ ] Add structured data generation for answer engines (schema consistency + validation) — a JSON-LD serialization primitive already exists (`apps/website/src/server/inbound/public-http/http/site/page-head.ts`'s `serializeJsonLd`, ADR-032
  `apps/website/src/features/seo/page-head-contributor.ts`); full per-content-type auto-generation is not confirmed complete
- [ ] Build answer freshness workflow (staleness checks + auto-review queue)
- [ ] Add answer quality scoring (accuracy, completeness, citation confidence)
- [ ] Add AEO analytics surface (answer impressions, citation wins, decay signals)

#### GEO (Generative Engine Optimization)

**OPEN** — Sitemap and llms.txt output provide starting evidence. Inventory what data a GEO graph and monitor still require.

- [ ] Define GEO entity graph model (brand, product, docs, features, relationships)
- [ ] Add machine-readable knowledge packaging (LLM-ready endpoint/doc bundles)
- [ ] Create an AI-readable site guide/template pack for Next.js, Vite, and other frontend users covering semantic HTML, structured data, canonical metadata, sitemaps, content hierarchy, and LLM-readable source pages
  Starter links to review later (not exhaustive):
  - Search Engine Land: `https://searchengineland.com/google-publishes-guide-on-optimizing-for-generative-ai-features-477671`
  - Google Search Central: `https://developers.google.com/search/docs/fundamentals/ai-optimization-guide`
- [ ] Add citation-safe source-of-truth pages and canonical mapping
- [ ] Add GEO monitoring (model mention tracking, citation drift, hallucination risk)
- [ ] Add remediation workflows for weak/missing entity representation

#### AIO/GEO Sitemap Plugin

**OWNER-DECISION** — Current SEO output is conventional discovery. Decide whether the proposed knowledge, defense and citation product should ship.

Source video: `https://www.youtube.com/watch?v=4WyduoGpIPo` (Dead Internet / Search Heist / Zero-Click analysis)

##### Visibility (GEO-era sitemap as knowledge declaration)

**OWNER-DECISION** — Existing sitemap routes do not establish a knowledge schema. The owner needs to choose its audience and first deliverable.

- [ ] Define "knowledge sitemap" schema — entity graph, canonical answer anchors, authority claims, not just URLs
- [ ] Add structured content relationship mapping (topics → pages → evidence → citations)
- [ ] Generate machine-optimized sitemap variants for AI crawlers (beyond XML — structured data, entity bundles)
- [ ] Add per-page "citability" metadata (canonical answers, freshness date, authorship, source chain)
- [ ] Integrate with existing GEO entity graph model (section above)

##### Defense (Anti-Heist / Anti-Clone)

**OWNER-DECISION** — Current crawler and sitemap policies provide a baseline. External monitoring and selective exposure need approval and scope.

- [ ] Add sitemap topology monitoring — detect when a competing domain mirrors your URL structure
- [ ] Add selective sitemap exposure — full graph for trusted crawlers, minimal for unknowns
- [ ] Add content fingerprinting and first-publication timestamping (prove original authorship)
- [ ] Add domain lapse / zombie page alerting — warn before dormant pages expire and become cloneable
- [ ] Add lookalike domain detection (variations on site name appearing with mirrored content)
- [ ] Add crawler pattern analysis — detect mass-export behavior vs normal crawling

##### Intelligence (Citation & Displacement Tracking)

**OWNER-DECISION** — The analytics host is for visits. Citation and competitor metrics need an external data source and product scope.

- [ ] Track which pages are being cited in AI overviews / answer engines
- [ ] Track content staleness signals (pages going stale = ripe for displacement by competitors)
- [ ] Track competitor topology mirrors and content overlap drift
- [ ] Add alerting for citation loss / decay (you were cited, now you're not)
- [ ] Add dashboard: citation wins, displacement risks, heist attempts, freshness scores

#### Content Provenance & Defense (Platform-Level)

**OWNER-DECISION** — Existing SEO/crawler defaults are the baseline. Editorial provenance and crawler policy require product scope.

Source video: `https://www.youtube.com/watch?v=4WyduoGpIPo`

- [ ] [Optional-Weak] Content provenance as a first-class CMS feature — content signing, timestamping, editorial process declaration at platform level (proves human authorship + original pub date in a model-collapse world)
- [ ] Add intelligent crawler policy management beyond robots.txt — per-crawler rules, welcome citation bots, throttle scrapers, detect mass-export patterns
- [ ] Add "human-first" signal packaging — editorial process metadata, authorship chains, source citations, signals that quality-focused engines will reward
- [ ] Add content originality scoring — flag when published content looks AI-generated or duplicative before it damages site authority

#### AEO Plugin (Tovu-Native — replaces Yoast/RankMath)

**OWNER-DECISION** — This is a proposed separate plugin. Compare the current SEO module before deciding which features to package.

Source research: AI engine crawler/indexing patterns (Google AI Overviews, ChatGPT Search, Claude, Perplexity, Bing Copilot)

##### Per-page auto-generated outputs

**OPEN** — Existing head metadata is the baseline. Check typed JSON-LD, markdown output and editor controls individually.

- [ ] Auto-generate JSON-LD structured data from typed content model (Article, HowTo, Product — context-dependent)
- [ ] Auto-generate "direct-answer block" (2-3 sentence extractable answer) placed at top of page
- [ ] Auto-generate clean `.md` mirror of each page at `<url>.md` for LLM-friendly consumption
- [ ] `data-nosnippet` zone management — let editors mark sections excluded from AI extraction
- [ ] Meta description generation optimized for extraction (complete sentences, factual, 150-160 chars)

##### Site-level outputs

**OPEN** — Existing robots output is partial evidence. Verify current configurable directives and IndexNow separately.

- [ ] IndexNow integration — ping Bing instantly on publish/update (only proven instant-discovery signal)
- [ ] robots.txt builder — per-bot allow/block config (OAI-SearchBot, GPTBot, PerplexityBot, Googlebot, bingbot, ChatGPT-User) — a generic `RobotsPolicy`/`buildRobots` exists (ADR-032, `apps/website/src/features/seo/`); per-bot granularity (OAI-SearchBot/GPTBot/etc.) not confirmed

##### Engine-specific optimizations

**OWNER-DECISION** — These are research hypotheses about external engines. Choose acceptance evidence before implementation.

- [ ] Google AI Overviews: "nugget in the mine" content structure (long-form with extractable direct answers per section)
- [ ] ChatGPT Search: ensure pages indexed in Bing (OAI-SearchBot uses Bing's index); separate GPTBot (training) vs OAI-SearchBot (search) controls
- [ ] Perplexity: freshness-first strategy — auto-flag stale content, surface recency signals, original research/data emphasis
- [ ] Bing Copilot: IndexNow for real-time discovery + `data-nosnippet` for fine-grained control
- [ ] Claude: clean semantic HTML that converts well to text/markdown, minimal JS-dependent content

##### Content quality signals (agent-assisted)

**OWNER-DECISION** — Define editorial quality measures before adding automated scoring or alerts.

- [ ] Claim + evidence pair detection — AI suggests adding citations/data to unsupported claims
- [ ] "Citability score" per page — how extractable/quotable is this content for AI engines?
- [ ] Freshness monitoring — alert when pages go stale and become displacement targets

##### Forms plugin (TanStack Form-based)

**OPEN** — The Forms host and shared engine handle submissions. Compare conditional routing and payments with current provider wiring.

- [ ] Submission routing, conditional logic, payment integration — submission handling + notification is built (`forms/submit-service.ts`, `notify-subscriber.ts`); conditional logic and payment integration are not confirmed built

##### Multilingual plugin

**OWNER-DECISION** — Admin translation infrastructure exists. Public localized content and review semantics still require product scope.

- [ ] Locale model + fallback chains (per-content-type locale config)
- [ ] Agent-driven translation workflow (auto-translate on publish, human review queue)
- [ ] URL slug per locale, hreflang generation, locale switcher component
- [ ] Translation memory / glossary for consistency across content
- [ ] Parity tracking — surface which locales are out of sync

##### Membership/Paywall plugin

**OPEN** — Member routes and commerce purchase host exist. Check entitlements and paywall behavior independently.

- [ ] Subscription tier model (plans, entitlements, content access rules)
- [ ] Content restriction rules (per-page, per-section, per-content-type)
- [ ] Drip/scheduled content release
- [ ] Payment gateway integration (Stripe primary)

#### AI Surfaces (User + Employee)

**OWNER-DECISION** — Admin and public assistant surfaces exist. Employee access and the permitted task split need owner definition.

- [ ] Define employee/internal AI surface (operations console with elevated tooling)
- [ ] Define tool permission tiers (user-safe vs staff-only vs admin-only)
- [ ] Add simulation/dry-run mode before applying front-end or back-end changes
- [ ] Add dual-surface UX contracts (what users can self-serve vs what staff can perform)

#### AI Tooling for Frontend + Backend Mutation

**OPEN** — Current tool registry and recovery guards provide the baseline. Inventory preview and mutation coverage using the parity audit.

- [ ] Tooling: backend schema/config/workflow mutation tools
- [ ] Tooling: safe migration tools (preview diff, impact analysis, revert plan)
- [ ] Tooling: test-and-verify tools (run checks before apply)
- [ ] Tool orchestration policy: require tool-use-first and structured outputs
- [ ] Add guardrails to prevent unbounded or cross-tenant mutations

#### Agentic Web / Playground MCP Backlog

**OWNER-DECISION** — Current MCP and Playground surfaces are starting points. A disposable agent sandbox needs an approved boundary and scope.

Source prompts:
- Automattic: `https://automattic.com/2026/04/21/wordpress-operating-system-agentic-web/`
- WordPress Playground MCP: `https://make.wordpress.org/playground/2026/03/17/connect-ai-coding-agents-to-wordpress-playground-with-mcp/`

- [ ] Evaluate the "WordPress as operating system of the agentic web" thesis against Tovu's strategy: governed web operating layer exposing content, admin, extensions, jobs, diagnostics, and site state as safe agent capabilities.
- [ ] Track the agentic-web challenge set as explicit risks to solve later: legacy/technical-debt drag, inconsistent extension quality, abandoned/insecure extensions, performance overhead, extension-order complexity, fragmented runtimes, and missing ecosystem quality signals.
- [ ] Define a Tovu agent capability catalog for content, media, themes, plugins, settings, jobs, migrations, diagnostics, and recovery, with descriptors reusable by admin UI, AI assistant, MCP, and future protocols.
- [ ] Define a WordPress Playground-style Tovu Playground: disposable local/browser sandbox for AI coding agents to test site, content, theme, plugin, and schema changes without production writes.
- [ ] Add a local-only MCP bridge for Tovu Playground with token/origin protection, explicit user-scoped enablement, and no production credentials by default.
- [ ] Expose sandbox tools for HTTP requests, admin navigation, content mutation, theme/plugin file operations, migration dry-runs, test execution, job inspection, snapshot reset, and export/import.
- [ ] Add an AI coding agent integration contract covering sandbox creation, patch application, preview URL, diff review, human approval, audit log, and rollback checkpoint linkage.
- [ ] Add contract tests proving MCP/playground actions cannot exceed equivalent authenticated admin permissions or bypass safe-mode/recovery policy.

### 23) Platform Gaps Still Missing

**OWNER-DECISION** — These are product and operational planning items. The child notes identify current evidence and decisions.

#### Governance, data, and compliance

**OWNER-DECISION** — Existing consent, erasure and audit mechanisms support an owner scope decision for broader compliance.

- [ ] Define data classification policy (PII, sensitive business data, public data)
- [ ] Define retention and deletion policy per data class
- [ ] Implement data subject request workflows (export/delete/correction) — erasure-handler patterns exist per-domain (ADR-031 `principal.erasure.requested`, ADR-035 erasure scope); no unified data-subject-request workflow/UI
- [ ] Map controls for SOC2-style audit readiness
- [ ] Map GDPR/CCPA requirements to concrete product behaviors
- [ ] Define evidence collection workflow for audits (logs, approvals, controls)

#### Reliability and global operations

**OWNER-DECISION** — Backups, recovery and deployment already exist. Global operations and guarantees need agreed targets.

- [ ] Define multi-region strategy (active/passive or active/active)
- [ ] Define data residency controls by workspace/tenant
- [ ] Define disaster failover playbook and trigger criteria
- [ ] Define latency and availability SLOs by region
- [ ] Run recurring restore drills to validate RPO/RTO goals

#### Commercial platform capabilities

**OWNER-DECISION** — Current commerce code does not settle hosted billing and entitlement scope.

- [ ] Define billing domain model (plans, subscriptions, invoices)
- [ ] Define entitlement model (feature access by plan)
- [ ] Define quota model (API, storage, AI usage, seats)
- [ ] Define overage handling and enforcement behavior
- [ ] Define billing/audit reconciliation workflows

#### API and ecosystem lifecycle

**OWNER-DECISION** — The OpenAPI files and plugin contracts give a starting inventory. Decide compatibility and deprecation promises.

- [ ] Define SDK generation and release process

#### Marketplace and supply chain trust

**OWNER-DECISION** — Existing plugin install and verification are a baseline. Marketplace distribution policy needs owner approval.

- [ ] Define plugin/theme submission and review workflow
- [ ] Define extension trust scoring (security, maintenance, quality)
- [ ] Define malicious package response workflow (disable/quarantine/notify)

#### Release management and support operations

**OPEN** — Current GitHub workflows and desktop release notes document the existing release path. Compare with the proposed support operations.

- [ ] Define release channels (stable, beta, canary) and promotion rules
- [ ] Define rollback playbooks per release type
- [ ] Define customer-facing status page and incident communication templates
- [ ] Define support tooling (safe impersonation, diagnostics bundle export)
- [ ] Define runbooks for top recurring incidents

#### Product growth and safety operations

**OWNER-DECISION** — Consent and forms protection are baseline. Growth and trust operations need defined product policies.

- [ ] Define experimentation framework (A/B testing + guardrails)
- [ ] Define migration assistant UX with success/failure checkpoints
- [ ] Define cost telemetry by module/feature and budget alerts
- [ ] Define analytics taxonomy governance and ownership
- [ ] Define UGC moderation/safety policy if user-generated content is enabled

### 24) Architecture Tooling Evaluation (added 2026-06-30)

**OPEN** — Compare tooling candidates with current dependency-cruiser configuration and architecture checks.

Source: competitor-analysis session. **[UNVERIFIED 2026-09-06]** the three findings files this
section cites (`claude-`/`gemini-`/`codex-tovu-competitor-findings.md`) are not present anywhere in
the repo, so the reasoning behind these picks could not be re-read.
Goal: evaluate/adopt tooling that keeps the codebase modular, maintainable, and flexible (enforces the ports/adapters + spec-first constraints). Ties into existing items 1) "architecture boundary enforcement" and 15) "architecture lint".

Recommended starting five (highest ROI):
- [ ] Evaluate **Zod** at all boundaries — runtime validation + single source of truth for types (fits SQLite JSON-text ↔ jsonb strategy) — not adopted; relates to §10's still-open request-validation item
- [ ] Evaluate **ArchUnitTS / ts-arch** — architecture rules as unit tests (fits spec-first / M3 test-contract framework)
- [ ] Evaluate **Testcontainers** (+ **Pact**) — contract-test each DB/storage/payment adapter against a real backend

Adopt when splitting `src/` into `packages/`:
- [ ] Evaluate **Nx** vs **Turborepo** — workspace + module-boundary tags + affected graph + caching — still mostly moot: a `packages/` root exists but holds only `packages/sdk`, so there is no
      multi-package graph to tag or cache yet
- [ ] Evaluate **Sheriff** / **good-fences** — lighter encapsulation if not going full Nx

Understanding / codegen / docs:
- [ ] Evaluate **Madge** — fast circular-dependency detection (cheap complement to Graphify/CBM)
- [ ] Evaluate **ts-rest / tRPC** — compiler-checked contracts for the headless packet (Next/Vue shells)
- [ ] Evaluate **Structurizr DSL / C4 model** (+ PlantUML) — diagrams-as-code living architecture docs (pairs with ADR log in item 18) — the ADR log itself (`ADR-INDEX.md`) serves the living-decision-record role in prose form; no diagrams-as-code tooling adopted

**Already adopted, do not re-evaluate:** **dependency-cruiser** (`.dependency-cruiser.mjs`, wired as
`check:boundaries`), **ts-morph** (`package.json` devDependency), **Biome** (lint + format,
`biome.json`), and **OpenTelemetry** — six `@opentelemetry/*` packages are real dependencies
(`package.json:101-106`) behind `apps/website/src/platform/observability/otel.ts`. Remaining OTel
instrumentation work is tracked in Master Build Inventory §1 and §16, not here.

### 25) Reference Codebases to Study (added 2026-06-30)

**OPEN** — The checked-in other-repos-specs corpus is the starting research inventory. Check existing coverage before new studies.

Goal: study exemplary OSS repos for architecture/design patterns Tovu needs (ports/adapters, DDD, plugin systems, theme systems, provider adapters, monorepo layout). Consider cloning + graphifying the high-priority ones like the existing OSS-Repos set.

Ports/adapters + DDD references (TS):
- [ ] **Sairyss/domain-driven-hexagon** — canonical TS DDD + hexagonal + CQRS reference (closest to Tovu's intended core)
- [ ] **CodelyTV/typescript-ddd-example** — DDD/CQRS skeleton in TS

Plugin-system gold standards:
- [ ] **microsoft/vscode** — contribution points, extension host, activation events (the canonical extensible-platform design)
- [ ] **backstage/backstage** — plugin framework at scale, well-documented plugin API
- [ ] **grafana/grafana** — plugin + data-source-provider architecture

Theme + plugin + content tooling (TS, directly relevant):
- [ ] **facebook/docusaurus** — theme + plugin + preset lifecycle in TS (strong theme-system reference)
- [ ] **withastro/astro** — integrations API, content collections, deploy adapters (modern content-tool adapter pattern)

Provider/adapter + modular monorepo references (TS):
- [ ] **novuhq/novu** — NestJS modular monorepo, notification provider adapters (like Strapi providers)
- [ ] **twentyhq/twenty** — modern NestJS + React modular monorepo (CRM)
- [ ] **calcom/cal.com** — large Next.js app + packages monorepo, feature modularity
- [ ] **nestjs/nest** — DI/modules/providers = canonical TS ports/adapters + DI reference

Curated lists to mine:
- [ ] **mehdihadeli/awesome-software-architecture** and **donnemartin/system-design-primer** — patterns catalog

---

## Tailwind + shadcn/ui — owner wants both, deferred (2026-08-11)

**OWNER-DECISION** — apps/admin/package.json is the current dependency baseline. The owner deferred adding a second styling workflow.

Owner: *"Remind us to download shadcn and Tailwind later because I wanna be able to use the
components from it."* Wanted specifically for shadcn's component library, not just utilities.

Order matters: shadcn generates components built on Radix primitives **and Tailwind classes**, so
Tailwind lands first. Neither is installed today — `apps/admin/package.json` has 37 dependencies + 11 devDependencies
and **zero** matching `tailwind`/`radix`/`shadcn` (re-checked 2026-09-06); all UI comes from
`@jini-ai/ui`.

**Do not migrate the existing stylesheet** (`apps/admin/src/styles.css`, 4,444 lines as of
2026-09-06). Add Tailwind with `preflight` DISABLED
(preflight's reset would clobber the current stylesheet) and use it for NEW surfaces only.

**The binding constraint**, from the admin-skins section above: Tailwind's theme must map onto the
existing CSS variables (`backgroundColor: { surface: 'var(--surface)' }` → `bg-surface`), never onto
its default palette. Same rule applies to whatever shadcn generates — a component shipping
`bg-blue-500 shadow-md` is invisible to every skin, because there is no variable to override. Budget
time to rewrite shadcn's generated classes onto the token bridge as each component is pulled in;
that is the real cost of adopting it here, not the install.

Known cost either way: two styling systems coexisting, and nothing tells a newcomer which to reach
for. Needs a written rule — new components use Tailwind, do not convert old ones.

## First-run onboarding wizard — deferred, but load-bearing (2026-08-15)

**OWNER-DECISION** — Site creation and feature-based deployment eligibility provide starting points. The owner deferred a first-run product wizard.

**Not being built now. Recorded because the deployment work will be shaped wrong without it.**

The idea: when someone first installs Tovu, ask them what they are actually building before they
make choices they cannot see the consequences of. Roughly — what kind of site (blog / brochure /
store), what database (if any), and do you need payments, forms, members, comments.

Why this is not cosmetic: those answers **determine which deployment targets can ever work**, and the
constraints are invisible to a non-technical user. Someone who picks "store" cannot deploy to a
static host — checkout and `payments-webhook.ts` need trusted compute — but nothing in the product
tells them that until it fails. The wizard is where "you said you want payments, so Cloudflare Pages
alone will not work for you" gets said, at the one moment the user is receptive to hearing it.

**The hard requirement, and the reason this needs design rather than a form:** people will answer
wrong. They will pick "blog" and then want to sell something six months later. **Every answer must be
reversible**, and reversing must not mean a migration the user has to understand. Do not build a
wizard that writes a one-way decision into config. The likely shape is: answers set defaults and
surface warnings, but the underlying capability stays present and re-derivable from what the site
actually uses — i.e. **detect eligibility from real feature usage, and treat the wizard answers as a
hint, never as the source of truth.**

Read `development/docs/deployment/deployment-constraints.md` before designing this — §6 lists exactly
which features force a stateful host, and §9 explains why the target user never sees a provider at
all.

Related open blocker: onboarding a *customer* (as opposed to a developer) is gated on multi-workspace
hosting, which does not exist yet — one running app resolves exactly one workspace at boot
(`apps/website/src/platform/site-dir/resolve-workspace.ts`). See constraints doc §4.1.

## Observability (OpenTelemetry) — extend the existing port to the uncovered surfaces (owner priority, 2026-09-09)

**OPEN** — Observability wiring and middleware exist. Reconcile browser and background gaps with the newer refactor observability section.

**PARTLY DONE 2026-10-04:** gap 1 built — DB (storage kernel), outbound (guarded HTTP clients) and agent-run (finalizer) spans through the Jini port, nested under the request span; ops note `development/docs/deployment/observability.md`. Gaps 2 (admin client timings) and 3 (Web Vitals) **SKIPPED for now:** unclear legal requirements for recording visitors' browsers (owner 2026-10-04). **Was OPEN (re-audit 10-04):** all three gaps remain; the port moved to `@jini-ai/diagnostics` (`5ec1a964d`), so the `ports.ts`/`noop.ts`/`app.ts` paths below are stale (see `platform/observability/index.ts:49`).

Owner's words: fairly high priority, but not the highest. An Operations nav page + its own settings
system landed the same night (see the admin section immediately below) — this entry is the actual
instrumentation work behind it.

**Not greenfield — extend what already exists.** A provider-agnostic `ObservabilityPort` shipped
2026-08-28 at `apps/website/src/platform/observability/{ports,config,noop,otel,index}.ts`: one method
(`trackRequest`), a noop adapter by default, a real OTel adapter lazy-loaded only when
`OTEL_EXPORTER_OTLP_ENDPOINT` is set, wired into `createApp()` (`app.ts:898`, before the site-serving
gate and all routes). Root `package.json` already carries the real `@opentelemetry/*` dependencies. A
table-driven contract test (`platform/observability/__tests__/unit/contract.unit.test.ts`) proves both
adapters satisfy the port identically — that IS the template for adding a Datadog/Grafana adapter
later, not something to design from scratch.

**What is actually missing**, per the full recon (`ADS-memory/reports/2026-09-09-observability-otel-recon.md`,
commit `2267e98e` — read it before starting, do not re-derive):
1. `trackDbQuery`/`trackOutboundCall`/`trackAgentRun` — named in `ports.ts` as the port's natural next
   additions, zero call sites today.
2. Admin client-side timing/correlation — `apps/admin/src/lib/api.ts`'s `request<T>()`, fan-in 191 (the
   highest in the project), zero instrumentation today. Single highest-leverage seam in admin.
3. Frontend Web Vitals — zero anywhere. `renderStaticPage` bypasses `pageShell()` entirely, so a
   site-wide perf beacon needs the same two-injection-site treatment the SEO fold and the site-assistant
   widget already needed. RUM only works for live-served pages, not statically-exported/S3-published
   sites (no same-origin process to POST to) — a product decision, not a wiring gap, and worth saying
   on screen rather than pretending it works everywhere.

**Do NOT treat dropped/failed chat runs as an instrumentation gap.** The recon traced that to an
existing, separate correctness bug — a failed run gets persisted as **succeeded** — documented in
`ADS-memory/reports/2026-09-06-chat-death-investigation.md`. Telemetry would not have caught it because
the system was confidently reporting success; it needs its own fix, not a trace.

---

## Recovery vs Database's Restore Points tab — real overlap, not a true duplicate (owner, 2026-09-10)

**OWNER-DECISION** — Current recovery-panel and restore flow are the baseline. The design requires owner acceptance after previous rejections.

**Visual design of the restore-ceremony view — REJECTED TWICE, still open.** Two agents redesigned
this screen (Sonnet `c2c8b218`, then Opus `2b1f5bca`) and the owner rejected both live ("holy shit",
"you cant be serious"). The Opus pass's own report is genuinely well-reasoned (a real missing
`--danger-ink` token, measured contrast ratios, structural argument for one continuous card) but the
RESULT was the one rejected — do not treat that report as evidence the screen is fixed. Owner ended
this session and handed off to a separately-started subagent to take it from here; whoever picks this
up should start from `f9e5d870` (last state before either redesign attempt), not build on `2b1f5bca`.

---

## Deployment — the owner's 3-session-running goal is more built than it looks (verified 2026-08-30)

**OPEN** — Deployment and static publishing paths exist. Hosted multi-workspace and live host acceptance are still distinct.

**Filed as a todos-audit correction, not a fresh gap report.** The dispatch brief for this audit
described deployment as the owner's stated goal for three sessions running "with essentially no work
done" and "not appear[ing] as an actionable backlog item at all." **That premise is wrong when checked
against current source** — real, substantial, committed code exists on both sides:

- **Admin UI** (`apps/admin/src/features/deployment/`): 6,354 lines across `Deployment.tsx` (tab
  shell), `OverviewTab.tsx`, `StaticSiteTab.tsx` (1,568 lines), `DockerfileTab.tsx` (439 lines),
  `FullSiteTab.tsx`, `HistoryTab.tsx`, plus a `hooks/` directory of port/dependency/use-* pairs
  (`use-static-publish.hooks.ts`, `use-static-export.hooks.ts`, `use-dockerfile-source.hooks.ts`,
  `use-publish-credentials.hooks.ts`) and their own unit tests.
- **Backend** (`apps/website/src/`): `platform/export/site-exporter.ts` (872 lines, real static
  exporter — timeout-bounded, per-route failure isolation, fixed in commit `355ccbbb` 2026-08-28),
  `features/deployments/static-publish/` (S3-compatible publish target at 832 lines, a 693-line
  `verify.ts` post-publish check, `publish-run.ts`, `publish-history.ts`, `credentials.ts`,
  `adapter.ts`), `features/deployments/dockerfile.ts` + a real repo-root `Dockerfile`/
  `Dockerfile.dockerignore`, and admin HTTP routes `publish-site.ts`, `export-site.ts`,
  `deployment-overview.ts`, `publish-credentials.ts`. 23 test files under
  `features/deployments/`+`platform/export/`. All of this is **committed** (landed by 2026-08-28,
  `git log` on the key files, no uncommitted working-tree changes in either directory) — not
  in-progress scaffolding.
- Confirmed real, not a stub: `git status --porcelain` on both directories is clean, and
  `deployment-constraints.md` itself (see below) is dated *before* the exporter/publish work landed,
  which is why its own §3 table is now stale.

**What is genuinely still open, from `development/docs/deployment/deployment-constraints.md`** (the
2026-08-13/15 debate-sourced doc, `194` lines, last touched 2026-08-27 — **now itself partly stale**:
its §3 table row "Static exporter: Does not exist… `grep` for `StaticExporter`/`exportSite` returns
nothing" is **false** as of current source; re-verify the rest of that table before trusting it):
- **§4.1 — multi-workspace hosting does not exist.** One running process resolves exactly one
  workspace at boot (`apps/website/src/platform/site-dir/resolve-workspace.ts`). This is the doc's own
  stated gate for any *hosted-SaaS* deployment product (§9) — self-host/export/publish-to-a-bucket
  paths (what the code above actually builds) don't need it, but "click Deploy, get a URL" for a
  non-technical user does.
- **Not independently verified this pass**: whether the built pipeline actually succeeds end-to-end
  against a real host (S3-compatible bucket, a live Docker build) — code existing and tests passing is
  not the same claim as "the owner can click Deploy and get a working live site," and no live
  deploy was attempted here (would need real credentials and is outside a todos-audit's scope).

---

## Footer dead links on the live site

**OWNER-DECISION** — Tracked footer defaults changed in d309da0fe7. Current production menus require live data and the raw-URL handling choice belongs to the owner.

**Re-measured 2026-09-06 against the running dev site**, with
`curl -sk -o /dev/null -w "%{http_code}\n" https://localhost:3000/<path>` (HTTPS, self-signed cert).
**Every link the footer actually emits today returns 200** — the dead links this was filed for are
gone, and the footer no longer hardcodes page links at all. What survives is the *mechanism* (still
able to produce a guaranteed 404, but only through one narrower route than originally described)
plus a tracked-vs-live drift that would reinstate the original bug on any reinstall.

**The footer's links are menu-driven now, not hardcoded.** The live
`render/partials/footer.html` ships two menu embeds — `{"type":"menu","id":"footer-resources"}`
(Resources) and `{"type":"menu","id":"menu-footer-nav"}` (Legal) — each wrapping authored fallback
markup. Both resolve against real stored menus, not the fallback: the rendered `/about` footer
carries `aria-current="page"` on both About links, an attribute only `renderMenuLinks`
(`static-render.ts`) emits and which the authored fallback markup cannot produce. The `Account`
column (`/signin`) is still commented out, so it emits nothing.

### Status, measured 2026-09-06

**OWNER-DECISION** — This is a historical measurement. Current production status needs a live site sample.

| Path | Code | Emitted by the footer? | Served by |
| --- | --- | --- | --- |
| `/docs` | 200 | yes — `footer-resources` | content row |
| `/articles` | 200 | yes — `footer-resources` | content row |
| `/about` | 200 | yes — both menus | content row |
| `/contact` | 200 | yes — `menu-footer-nav` | content row |
| `/faq` | 200 | yes — `menu-footer-nav` | content row |
| `/terms-of-service` | 200 | yes — `menu-footer-nav` | content row |
| `/privacy-policy` | 200 | yes — `menu-footer-nav` | content row |
| `/signin` | 404 | no — column commented out | — |
| `/team` | 404 | no — no longer in `menu-footer-nav` | — |
| `/blog` | 404 | no | — |
| `/changelog` | 404 | no | — |
| `/signup` | 404 | no | — |
| `/pricing` | 404 | no | — |
| `/download` | 200 | no | content row |
| `/documentation` | 301 | no | `Location: /docs` |

"Served by content row" is load-bearing, not incidental: the live `theme.json` has
`publishedPages: []`, so **no theme page is routable at all** right now. `/about` returns 200
because a Post/Page row owns that slug, not because `about.html` is being served — live `/about` is
15,555 bytes titled `What Is Tovu?`, while the theme's own `about.html` is 4,324 bytes titled
`About — Tovu`. Same story for `/docs` and `/download`.

### Structural analysis — confirmed vs. refuted

**OPEN** — Current theme and public page routing provide the baseline for the allowlist and menu behavior.

Checked against `apps/website/src/features/theme/theme.ts`,
`apps/website/src/features/theme/static-render.ts` and
`apps/website/src/server/inbound/public-http/routes/site/pages.ts`.

- **CONFIRMED — `publishedPages` is an explicit allowlist, separate from `pages`.**
  `isStandaloneThemePage` (`theme.ts:706`): an absent array means nothing is published, a present
  array means only its entries are. `theme.json`'s `pages` is the candidate set, nothing more.
- **CONFIRMED — an unlisted page 404s outright rather than merely being unlinked.** The live route
  gates on it: `isMarketingPageSlug` (`pages.ts:981`) is
  `tier === "static" && isStandaloneThemePage(...)`. Measured proof: `changelog`, `signin` and
  `signup` are all listed under `pages` in the live `theme.json`, and all three 404.
- **REFUTED as written — "the footer partial links to pages unconditionally."** It no longer links
  to pages at all; it embeds menus. And `renderMenuLinks` (`static-render.ts:244`) filters on
  `item.available`, so a menu item whose *content target* has been deleted or unpublished is dropped
  entirely rather than rendered as a dead link.
- **CONFIRMED but narrowed — the "guaranteed 404 by construction" hazard is real, and scoped.**
  Nothing in the menu path consults `publishedPages`: `resolveStaticMenusForRender`'s
  `resolveTargetHref` (`pages.ts:410`) resolves through `urlFor` against the post repo only. So the
  availability filter protects content-ref items and nothing else — a menu item authored as a **raw
  URL**, and any hardcoded `<a href="…">` left in a partial, is still emitted unconditionally and can
  still be a guaranteed 404. That is exactly the shape `/team` had.
- **`/team`, restated.** The original diagnosis (a `menu-footer-nav` item, not a theme page) is
  consistent with the mechanism above, but it is no longer a live defect: `menu-footer-nav` now
  renders About / Contact / FAQ / Terms of Service / Privacy Policy, with no Team item. `/team`
  itself still 404s; nothing links to it.

### Measured 2026-09-06: every footer menu item is a raw URL, so none of them is protected

**OWNER-DECISION** — The cited local DB snapshot is historical. The content reference choice remains tied to owner configuration.

The open question above — whether the stored footer items are content refs (which get
`renderMenuLinks`' `item.available` filter) or raw URLs (which do not) — is settled. Read read-only
from `sites/tovu-com/content.db`, table `menus`, column `doc_json`: **all eight items in both footer
menus are `"target": {"kind": "url", "href": "…"}`.** Not one is a content ref.

Note the slug is `footer-nav`, not `menu-footer-nav` (the embed id in the partial differs from the
stored menu's slug — worth confirming which one the resolver keys on).

```
footer-nav       About /about · Contact /contact · FAQ /faq ·
                 Terms of Service /terms-of-service · Privacy Policy /privacy-policy
footer-resources Docs /docs · Articles /articles · About /about
```

**Consequence:** the availability filter protects nothing in the footer today. All eight links are
emitted unconditionally. They return 200 only because a content row currently owns each slug —
delete or unpublish any one of them and the footer emits a silent 404 with nothing to catch it. So
option 2 below is **not** already safe as live state; it is one unpublish away from the filed bug,
and adopting it means actually re-authoring these eight items as content refs, not just declaring
the current arrangement canonical.

### Fix options — owner's product decision, not implemented here

**OWNER-DECISION** — The owner must choose a raw-URL policy or conversion to content references.

`/team`'s menu-driven root cause may want a different answer from the rest: the general fix for a
raw-URL menu item pointing at nothing is either an availability check for raw URLs or a rule that
menu items must be content refs — neither of which is a `publishedPages` change.

---

## 🐛 BUG, filed 2026-08-30 — opening the assistant dock corrupts the Visitor's AI Assistant form state

**OPEN** — 275ab45717 corrected stored-provider loading. A headed test still needs to establish the dock interaction with saved visitor credentials.

**PARTLY (re-audit 10-04):** likely fixed by `852b83c1c` + `275ab4571`; needs one live browser repro to close.

**Reproduced twice in a real browser** (per this audit's dispatch brief, which this entry files
verbatim plus a source-level lead): opening the admin `AssistantDock` flips a working, saved Gemini
key's status from `Key works — 39 models available` to `API key not valid. Please pass a valid API
key.` plus `Not saved yet — press Save.` A page reload restores it, so nothing is actually persisted —
but the **Save button is left enabled over a bad value**, which is the dangerous part: an operator who
doesn't reload and just presses Save could overwrite a good stored key with garbage.

**Not fully root-caused this pass** (would need a live repro session, which this audit didn't run —
see `[[feedback_live_agent_tests_via_browser_not_cli]]`), but a concrete lead worth checking first:
`AiAssistant.tsx`'s `VisitorCredentialForm` (`apps/admin/src/features/ai-assistant/hooks/
use-visitor-credential-form.hooks.ts`) owns this exact string pair (`ai-assistant-i18n.ts`: `"Key
works — {count} models available."` / `"Not saved yet — press Save."`) and has a "discovery on load"
effect (`useEffect` keyed on `[stored?.isSet, baseUrl, protocol]`) that re-probes the provider with
`{ ...config, apiKey: "" }` whenever `stored.isSet` flips — relying on the server substituting the
already-saved key. Separately, `AssistantDock.hooks.tsx`'s `useLocalCliSelection` (line ~511) reads
and, on a change, writes+broadcasts `EXECUTION_NAMESPACE = "core.execution"` via
`publishSettingsRefresh([EXECUTION_NAMESPACE])` — the same namespace `execution-settings.ts`'s header
comment says drives a `useSettingsSlice.refresh()` that "replaces the WHOLE in-memory value with
whatever `loadExecutionConfig` returns" on **any** out-of-band settings-changed signal, including a
same-tab echo. That mechanism is documented there as specifically an ADMIN-BYOK-key problem
(`reconcileExecutionConfigRefresh`), and `execution-settings.ts`'s own header says "Settings →
Execution mode deliberately does NOT opt in [to the stored-credential probe] — different key" from the
Visitor's site credential — so it's not a proven match. Flagging it because it's the only shared
mechanism found by grep in the time available (`EXECUTION_NAMESPACE`, `publishSettingsRefresh`,
`reconcileExecutionConfigRefresh`), not because it was confirmed to fire on the Visitor form. Next
step: reproduce with the browser devtools Network tab open on the Visitor's AI Assistant screen while
opening the dock, and see whether a `listModels`/discovery call fires with an empty or stale key at
the moment the dock opens.

## MEDIUM-HIGH — Close the gaps where EmDash is ahead (owner, 2026-09-28)

**OWNER-DECISION** — Current plugin runtime and CMS coverage provide a comparison baseline. Prioritize EmDash borrows with the owner.

Source: `ADS-memory/reports/2026-09-28-emdash-vs-tovu.md` (§3, §4 ranked borrows with EmDash file paths). EmDash is MIT (© 2026 Cloudflare): copied code needs the MIT header + NOTICE entry.
1. **Sandboxed site plugins.** Tovu site plugins run in-process with full Node access (`apps/website/src/features/plugin-runtime/loader.ts`). EmDash: V8 isolate / workerd sidecar, env allowlist, capability-checked bridge, CPU/memory/subrequest/wall limits.
2. **Signed plugin installs.** Signed publisher records, checksum + provenance, minimum release age, consent hash that re-asks when a plugin's permissions grow (for agent plugins: when `mcp.json` grants grow, reuse the Confirm card).
3. **Multi-dialect storage, one migration set,** every suite run on each dialect (in progress: PGlite work).
4. **Portable plugin data:** one JSON document table + expression indexes instead of per-plugin `p_<id>__*` DDL (behaviour change; needs owner call on details).
5. **Outside-agent access:** public MCP endpoint + OAuth server + scoped tokens, per-plugin MCP scopes (needs security ruling).
6. **Logical site export/import** that works on any database, with a write fence during transfer.

## FIRST AFTER 0.1.13 — Forms v2, filterable list widget, member sign-in widget (owner, 2026-10-08)

**OPEN** — Forms host and member auth routes exist. Check each proposed widget in current theme contracts before writing a slice.

- Owner: "among the first things we do after we finish the 0.1.13 release". Not in 0.1.13 (needs its own testing).
- Order: (1) owner critiques the Codex design draft `ADS-memory/.local-artifacts/plannie-recon/WIDGETS-DESIGN-draft1.md` (+ coordinator's 4 concerns: ADR-025 plugin-script authority, simultaneous multi-site vs restart-switching, collection-owner move scope, no time estimates; + its 8 owner questions); (2) Codex turns it into specs + contract tests (read-only); (3) three parallel Codex build jobs.
- Forms v2 (most important) in @jini-ai/cms/forms: native HTML first (select, multi-select/checkbox group, radio, tel+country, url, number/range, date/time/range, file + multi-file via an injected AttachmentStorePort defaulting to the cms media blob store, multi-step, repeating groups, captcha port, hidden/UTM, prefill, conditional logic); opt-in vanilla libs only where native is weak (Tom Select, intl-tel-input; FilePond deferred).
- Filterable list widget in @jini-ai/cms/widgets: any collection, allowlisted filter/search/sort fields, URL query contract, server-rendered chips/paging (works without JS), optional "near me" (geocoder port; SQLite rtree/geopoly/math + FTS5 verified in our better-sqlite3), CollectionQueryPort with SQLite/Postgres adapters.
- Member sign-in widget: provider-agnostic MemberAuthPort; adapters (magic link, generic OAuth/OIDC for Google/Apple/LinkedIn/GitHub via @jini-ai/oauth, Supabase); injectable brand-compliant buttons; secrets sealed via credential_save + credential cards, AI only handles credential ids, decrypted server-side only.

## AFTER 0.1.13 — Consent / cookie banner (CCPA, GDPR) for every site (owner, 2026-10-08)

**BLOCKED-ON-JINI** — Provide reusable regional consent policy packs and CMP adapters. Existing Tovu consent host supplies the integration boundary.

- PLUGINS: regional text/policy packs; adapters for external CMPs (OneTrust, Cookiebot, CookieYes — Plannie uses CookieYes). Existing agent plugin `site-compliance` (evidence-based privacy/cookie/a11y screening, never asserts a verdict) audits/configures it. Tovu provides the mechanism, not legal advice.

## AFTER 0.1.13 — Bring-your-own chart library: chart providers as plugins (owner, 2026-10-08: "as flexible as possible", Recharts/ECharts/Nivo/…)

**OWNER-DECISION** — Current chart providers support the earlier registry idea. Decide trust and runtime loading before adding external providers.

- Foundation exists: Jini ui interactive-ui registry already has multiple PROVIDERS per component kind (shadcn, native, recharts) with preference order + fallback.
- Platform decisions: runtime-loading plugin React components into the built Vite admin (shared React via import maps/module federation vs sandboxed iframe per library); public-site charts without React → server-side SVG (ECharts SSR); trust = first-party plugin review/integrity rules.

## HIGH PRIORITY for 0.1.14 — Hardwiring + duplication cleanup, Jini first (audits 2026-10-08; owner: "high priority to fix next release"; not hurting anything today)

**BLOCKED-ON-JINI** — Extract generic vendor/runtime dependencies behind injected ports. Tovu keeps site-specific composition and must reconcile the older inventory with 19d80ba42c.

Audits: `ADS-memory/.local-artifacts/audits/2026-10-08-hardwiring-broad.md` (25 findings + guard list) and `ADS-memory/.local-artifacts/audits/2026-10-08-fetch-hardwiring.md`. In 0.1.13 already: broad #4 (comments IP salt), #5 (agent permission bypass outside production), #19 (handlers resolving the site from env), #21 (owner-password env read in a feature module); fetch-query MUST FIX 1–4.
- Injected ports instead of hardwiring: Jini research route hardwired to Tavily (#6); media stores self-loading better-sqlite3 (#7); legacy SQLite singleton (#8); vendor base-URL catalogs in 3 places with mismatched ids, e.g. nano-banana vs nanobanana (#13); agent-runtime process-wide caches (#14); daemon passes process.env as hostEnv (#15); ffmpeg env reads + global lock (#16); ~10 Tovu module registries (#17, safe only while one site = one process); TOVU_PUBLISH_CONTENT_DEV_HOSTS read twice (#20); devops HTTP agents built internally (#24); content/chat-db `new Database` directly; widgets lock map never pruned.
- OWNER DECISIONS needed: #9 public sites ship React when the site assistant is on.
- OWNER DECIDED 2026-10-09:
  - #23 Fly-specific deploy settings, including GitHub-for-Fly settings, live in (a copy in) fly.toml. Don't derive every host's deploy config from fly.toml; each host keeps its own file.
  - Fly: Tovu never builds host config from fly.toml; Render, Railway, AWS, Vercel etc. each keep their own native config (owner 10-09).

## AFTER 0.1.13 — Admin AI Assistant can spawn subagents, opt-in behind a danger warning (owner, 2026-10-08)

**BLOCKED-ON-JINI** — Provide a shared delegation lifecycle with inherited grants, approval rules and bounded concurrency. Tovu supplies CMS-specific integration.

- Follow-up option (2), NOT built: a vendor-neutral Tovu `delegate` tool in the assistant's own catalog that starts child runs through the shared Jini daemon/runtime with the SAME tool grant/deny list and approval rules, shows each child run in the chat, caps concurrency, and tracks cost — works for Claude CLI, Codex, Gemini and BYOK. Keep the generic delegation lifecycle in Jini; Tovu supplies its CMS permission/audit adapters.

## NEXT — Generic CRUD tool layer: close the 38 tool gaps (owner question 2026-10-08: "don't we have an abstract CRUD tooling system?")

**OPEN** — Use current tool registrations and the AI parity ledger to recalculate uncovered CRUD actions. The generic pilot was dropped.

- Today: read (`content_read.<resource>`, 28 resources), copy (`content_duplicate`) and delete/restore (`trash_item` / `trash_restore_item` + per-type Trash adapters) are generic. Create and update are NOT: each resource has hand-written tools, so gaps are tools nobody wrote. Coverage table: ADS-memory/reports/tool-crud-coverage-2026-10-08.md (38 gaps: read-one 18, restore 9, update 4, delete 4, list 2, create 1). Theme delete closed by `theme_trash` (9d56f5f3d).
- Restore/delete gaps: add Trash adapters for the remaining types.
- Start after the in-flight theme tool work lands (same registration files).
- OWNER 2026-10-09 (later): PILOT DROPPED after the Codex study (ADS-memory/.local-artifacts/codex/2026-10-09-0114/CRUD-PILOT-STUDY.md: no capability gain, ~3-5 days). Instead Codex fills the 24 gap tools directly (jobs gapa/gapb).

## REMINDER 2026-11-09: monthly disk cleanup (owner asked 2026-10-09)

**OWNER-DECISION** — The reminder concerns owner machine state. Confirm live sessions and approve destructive cleanup locally.

- Repeat: delete Claude session scratch older than 7 days (~/.claude/harness-tmp/claude-501, skip live sessions), clear Homebrew downloads / npm _cacache / uv / Xcode DerivedData, delete stray scratch copies (*-gate, *-testbed, release clones in ~/.cache), check stale git worktrees. Have an Opus medium subagent do it and report; owner approves big deletes.

## Owner bugs 2026-10-09 ~19:40 (fix LATER — owner: "don't want stuff restarting" right now)

**OWNER-DECISION** — The desktop-started owner-sign-in premise changed with f024658169. Reproduce the remaining Desktop QA items only after the owner clears restarts.

Screenshots: ADS-memory/.local-artifacts/owner-bugs-2026-10-09/
6. Desktop site-switch QA findings (ADS-memory/.local-artifacts/desk-switch-2026-10-09/REPORT.md, shots/). Switching itself is clean on all 3 sites. MUST: stale startable "tovu-dev" card from the old /Users/la/Programming/Tovu/sites path (existence-only folder check; something recreated sites/tovu-dev/themes at 15:52:57). SHOULD: desktop-started sites get no local owner sign-in (no NODE_ENV=development); folder add+remove writes a cwd default root into config.json; folders saved before discovery is validated + broad-root guard lets ~/Documents, ~/Downloads, /Users through; 2 test-pollution entries in the shared sites.json; raw IPC error text that stays on the sites home; sites:move-home leaves root -shm/-wal + 2 backup copies per DB. Plus 9 NITs. Route: Codex 6.1-sol (≤3) after the owner OKs restarts; UI parts go with #5.
8. Site-only code lives in the site folder (owner 10-09): proposal = site-local plugin in <site>/plugins/<name>/ + one-off scripts in <site>/ops/. Codex + Sonnet opinions: ADS-memory/.local-artifacts/codex/2026-10-09-8c/w4-out/sitecode.md + sitecode-sonnet report. State updates out of scope for now.
Route: Codex 6.1-sol fix + Chrome check (signed-in + 375px) after the owner OKs restarts.

## CRITICAL: email (owner 2026-10-22)

**OWNER-DECISION** — The mail provider contract shipped in e38460806e. Production provider selection, DNS, and proof of delivery require owner access.

- [ ] **CRITICAL** — tovu.dev sends NO email: no mail provider selected since the mail contract v1 deploy (sign-in links, confirmations, form notifications all silently dropped; before, they only went to the console log). Pick a provider (Resend plugin, or SMTP from a free-tier service), save its key under Access Tokens, verify the sending domain (DNS), send a test. Also local dev. The "Email is not set up" banner is now dismissible — dismissing it does not fix email.

## HIGH PRIORITY (owner 2026-11-06): update a site from someone else's copy

**OPEN** — Site identity and publish transfer code are starting points. Trace same-site import versus new-site duplication before defining reconciliation.

Every site gets a permanent UUID, generated once (owner confirmed 11-06: "Update my copy" and "make a new site" are the two choices on import). Two people work on one site; one exports it; the other imports and updates their own copy, reconciling differences, instead of getting a new site. Reuse publish-content's plan, baseline and conflict machinery. Not started.

## Admin UI consistency check (owner 2026-10-22, small)

**OPEN** — Admin routes and development/e2e provide the screen and screenshot inventory. Scope a focused consistency review on current screens.

## Cookie Consent — THOROUGH TEST before it loses its SOON tag (owner 2026-10-22 night)

**OPEN** — 4c110049ab fixed the preview-switcher bug, and owner-orders.md tracks auto-arm and tracker hold. Run the remaining headed acceptance matrix on the adopted Jini versions.

Nav shows SOON until this passes. Test end-to-end, in Chrome, on a real site, light + dark, desktop + 375px:
- [ ] Banner on first visit; optional scripts/cookies inert before a choice; privacy link opens the real published Privacy Policy page (auto-created/linked per site, 9ff4f9ee8).
- [ ] Reject / Accept / per-category Save / Do Not Sell each SAVE FROM THE BANNER UI (JS) — the save bug (form.action shadowed → POST /[object RadioNodeList]) is fixed in Jini 0ca4d2a1; verify after the Jini release lands in Tovu.
- [ ] Choice persists across reload + other pages; server receipt written (<siteDir>/consent-receipts) and server HTML respects it; GPC denies analytics/marketing.
- [ ] Reopen via "Cookie preferences" pill and change the choice; policy-version change re-asks; 180-day expiry.
- [ ] Compact banner look (one Do-Not-Sell control, equal Reject/Accept); owner Custom CSS allowlist (refuses low-contrast schemes like #767676 on white — owner OK'd); admin preview = real banner.
- [ ] Default ON for every site without an owner choice; explicit OFF wins; static export: only an EXPLICIT owner "on" blocks it (8051f4a17) — check a static deploy of a default-on site ships without a banner.
- [ ] Cached pages from before consent turned on (public max-age 60 + swr 300) — decide if that window matters.

## Cookie banner nits (Chrome check 2026-10-23)

**BLOCKED-ON-JINI** — Make the reopened consent dialog support Accept all and keep the reject control readable at narrow widths.

- Reopened preferences panel has no "Accept all" (only checkboxes + Save); "Reject non-essential" wraps to two lines there. Jini @jini-ai/cms consent UI.

## LATER — rest of the Tovu → Jini extraction (owner 2026-11-10: "save this list, we are gonna do this later")

**OWNER-DECISION** — 19d80ba42c landed extraction specs. Confirm owner sequencing and choose the first shared contract before implementation.

- **[PRIORITY HIGH] TOOL-CALL STRUCTURAL FIXES (audit ADS-memory/.local-artifacts/codex/2026-11-10/tool-failure-audit.md; 1,324/27k calls failed 10-20..11-10; awaiting owner go, ~2–3% week, 1–2 cloud jobs):** (1) one tool surface — every tool a guide names is directly callable (lint), unknown names → "unknown tool" not 403 (~90); (2) stop masking tool/input names + slugs in errors (78); (3) never a bare 500 — error id + message (~40); (4) same-file batch edits apply in order (21); (5) clamp/help on bad args (limit>8000, missing themeId, sourceId) (~35); (6) adaptive screenshot deadline (~20); (7) progress signals during long waits so approvals aren't lost at 300 s (5–13). Also: Chrome tab collisions between site agents and other sessions (192, rising).
- **[TOMORROW — owner 2026-11-10 night] FULL EXTRACTION SURVEY, Claude AND Codex SEPARATELY (blind to each other), BEFORE any extraction/refactor.** Goal: find hidden bugs, duplicate code and over-engineered code across Tovu (~2,800 non-test files) first. Order: (0) owner decides the provider-key vault adapter + store question (move to Jini after ports? — all 8 canary label disagreements hang on it); (1) dossier script (one local Opus run, ~200–300k; adds shape/fingerprint twins Tovu↔Jini + Tovu↔Tovu, port-implementation edges, private-format coupling, feature-SCC batching, re-export resolution, template literals); (2) Claude pass: labels + duplicates + over-engineering (Opus Tier 2, Sonnet Tier 1; ~6–7.5M ≈ 8–10% week), cloud, capped, leaf-first SCC batches; (3) Codex pass, blind, same slices: bugs + duplicates + over-engineering (Codex credits; canaries cost ~2–4M input per ~15 files, mostly cache); (4) Opus judge compares, verifies every disagreement in code, sets severity → open-bugs + extraction plan. Every brief asks: same owner for save/list/update/delete? does cancel reach every external write? Owner OK + caps needed before (1)–(3). Evidence: codex/2026-11-10/extract-canary*.md, codex-canary/comparison.md.

## ARGS-OBJECT RULE in the refactor (owner 11-11, "all at once")

**OWNER-DECISION** — AGENTS.md already defines object args for public APIs. Confirm approved framework exceptions before conversion.

- Survey missed the (required{}, optional{}) argument rule. Baseline via development/scripts/args-object-audit.mjs: Tovu 6,718 violating fns of 21,124 (1,383 exported); Jini 7,319 of 24,052 (1,042 exported). Lists: ADS-memory/.local-artifacts/extraction-survey/2026-11-11/args-audit-{tovu,jini}.json.
- Refactor stages convert every function they touch; script count is a gate per stage. Exceptions to confirm with owner: framework-imposed signatures (Express handlers, React event handlers/setters, sort comparators, type guards, interface overrides).

## ★ MASSIVE REFACTOR (owner 11-11: "fix damn near everything in one huge refactor") — PLAN INPUTS, NOT STARTED

**OWNER-DECISION** — The broad refactor remains a planning umbrella. Current extraction specs and the parity audit supersede some November inputs.

### A. Bugs (judged in code)

**OPEN** — Use the current agent-plugin routing and open-bugs record to reproduce the missing UI/UX plugin selection before changing dispatch.

- **HIGH (owner 2026-11-19: "major mistake") — in-app agent plugin routing.** A "redesign this site" request built a theme WITHOUT the ui-ux-design plugin (milliondollarbabyco-86 postmortem; details in open-bugs.md, 2026-11-19 ~4:55 PM entry). Fix test-first: (a) theme/page creation intents always surface ui-ux-design + tovu-theme on turn 1, with a mandatory "load X before building" line even when guidance exceeds the byte limit; (b) site_guide explain(themes) points to the design plugin; (c) render or strip the literal `<<SUBAGENT_DISPATCH>>` placeholder in the in-app prompt; (d) agents call search_agent_plugin_local before any build task. Open question: does kUInetic need its own agent plugin (asked milliondollarbabyco-86, 11-19)? **OWNER 11-19: restructure ui-ux-design** — (1) short always-injected core under the byte limit, (2) references on demand, (3) shadcn-ui split into its own plugin, (4) OWNER 11-19: kUInetic = its OWN bundled plugin `kuinetic` (seeded on, own version/changelog, updated independently; later generate it from kUInetic docs); ui-ux-design core says "load kuinetic first". DISPATCHED opus-high `uiux-split` 11-19 ~5 PM (branches claude/uiux-split in Tovu + Jini).
### B. Extraction to Jini (survey)

**BLOCKED-ON-JINI** — Review the extraction specs in 19d80ba42c and provide shared ports in dependency order.

### C. Owner-rule breaks (scripts: development/scripts/owner-rules-audit.mjs 9cfc4935f, args-object-audit.mjs 3b2302042)

**OPEN** — Rebaseline the rules scripts against current source before using historical violation counts.

- Tovu 486 rule hits: swallowed errors 123, generic error text 105, logic in .tsx components 69, lint-disables 68, 7 boot process.exit, lazy package imports 11.
- Jini 4,078: missing jini- class prefix 1,230; Jini→Jini package imports 686; Tovu IDs/text in Jini ~1,100; Express in Jini 57; hard-coded model ids 75; per-CLI code in shared files 39.
### D. Structure (cloud static)

**OPEN** — Use the current boundary config and coverage reports as the baseline. Refresh measurements before choosing modules to split.

- Import cycles: Tovu 24 website features form ONE runtime cycle (feature level) + 21 mutual feature pairs; Jini 2 runtime module cycles, 0 package cycles. Target: zero.
- Complexity >10: Tovu 45, Jini 37 (max 29). Functions >80 lines: 327 / 325. Files >500 lines: 163 / 113.
- Duplication: Tovu 13.7k lines (2.7%), Jini 8k (1.8%), Tovu↔Jini 75 clone pairs.
- Dead code (knip): unused exports Tovu 935 / Jini 124; unused exported types 2,611 / 266; unused deps 41 / 9 (re-run knip un-linked before deleting deps).
- Type safety: non-null ! 801 / 1,212; ts-ignore 8; eslint-disable 26 / 73; await import in prod 20 / 15.
- Owner floor = 99% per file on all 4 metrics. Below 99%: Tovu 1,204 of 3,367 files (145 zero), Jini 793 of 3,352 (452 zero). Totals lines/branches/functions: Tovu 96.2/88.4/83.4%, Jini 88.2/87.0/78.9%.
- Failing tests 277: Tovu ENV 147 (Postgres 112 + 19 cancelled, Chromium 15, network 1), TEST DRIFT 118 (80 assertion mismatches, 32 unmatched, 3 module resolution, 3 missing charts-recharts/0.6.24 asset), PRODUCT 2 (storage-secret "no site key" throw; AssistantDock personal-MCP opt-in checked when it should be off); Jini 10 (8 assertions, 2 timeouts). Admin: 4 failed + 1 file failed to load, of 14,470.
- Test quality (scripts only): 87,178 tests / 8,183 files; no assertion 50 (Tovu 27 / Jini 23); weak-only 1,000 (605 / 395); snapshot-only 11 (Jini); skipped 154; todo 16; .only 0. Message-less asserts: 4,722 in 1,365 Tovu test files (check:test-safety fails on 2 files).
- Mutation pilot (Jini protocol): 98.05%, 302/308 killed, 5 survived, 1 uncovered, 2 min. Scale Stryker to other packages in the refactor, one slice at a time.
- **END-OF-REFACTOR TEST-QUALITY SAMPLE (owner 2026-11-13 ~8 PM): at the END, during testing, sample ~10% of the NEW/changed code and its tests and check for test anti-patterns: tests with no assertion, weak/lazy assertions (only `toBeDefined`/truthy, snapshot-only), tests that only exercise mocks, bare `toThrow()`, skipped/todo tests, tests that can't fail (mutate the code: does the test go red?). A sample, not everything, to save credits; widen only if the sample shows a pattern.** Existing scripts help: the 11-11 test-quality scan (no-assertion / weak-only / snapshot-only counts) and Stryker mutation pilots.
  - **Use the AI-Dev-Shop testing skill as the checklist (owner 11-13):** `AI-Dev-Shop/skills/test-design/SKILL.md` — sections "Writing Good Assertions", "Mutation-Derived Input Rules", "Anti-Patterns" (tests written after code, testing internals, missing negative paths, flaky, testing the mock, overly complex tests as a design signal) and "Test Quality Heuristics". Also `AI-Dev-Shop/harness-engineering/quality/testability-antipatterns.md` (code-side anti-patterns; has a required human-reporting rule) and `AI-Dev-Shop/harness-engineering/sensors/mutation-quality.md` (running mutation checks correctly). Optional extra: `AI-Dev-Shop/harness-engineering/skills-inbox/external/2026-03-04-test-driven-development/testing-anti-patterns.md` (inbox import, not adopted into skills yet). Reviewer persona: `AI-Dev-Shop/agents/tdd/skills.md` or `agents/code-inspection/skills.md`.

### F. Review-only rules (16) → checklist in every refactor review: ADS-memory/.local-artifacts/extraction-survey/2026-11-11/owner-rules.md (why-comments moved not deleted, deps as ports, N-1 fixtures, regression test first, i18n all locales…).

**OWNER-DECISION** — Use the existing plan's review checklist when the owner schedules the refactor.

### G. Size gates (owner 11-11) — split review NOT done now (owner: save for the refactor; the refactoring agent reads these files anyway; hardest ~10 get a Fable split design in the refactor planning stage)

**OWNER-DECISION** — Current complexity and file rules are in the repo tooling. Decide split priorities and approved exemptions before sweeping.

- **TODO (owner 2026-11-13 ~7:40 PM): get plain functions over 50 lines down to under 50** (gate today: warn 50, CI error 80, files 500; debt Tovu 266 / Jini 262 at 80). **React hooks (`use*`) and React components get an exception** from the under-50 target (owner: "I kind of want to make an exception for hooks and components"). Owner clarified (~7:50 PM): hooks and components are judged FILE BY FILE by an agent, not by the raw count. ESLint counts nested callbacks inside one hook as part of that hook, so a `*.hooks.ts` with one hook and many inner functions looks long but is not really one huge function. For components: push hard to extract subcomponents into dumb (props-in, markup-out) components; some will still end up over 50 or even 80, which is normal for React. Plan when resumed: (1) gate: hooks (`use*`, `*.hooks.ts`) and PascalCase components in `.tsx` = WARN only at 50 and 80 (no CI error); plain functions keep the CI error at 80 and the under-50 target; (2) a per-file review pass over hooks/components: move inner helpers to module-level pure functions or smaller child hooks, extract dumb subcomponents; whatever stays long gets a one-line written reason in size-exceptions.json; (3) plain functions over 50 get split by responsibility (Terra, small batches, cloud gate per batch). Design in tovu-terra-d4 size-splits/ needs re-scoping to this.

- New sites fall back to a built-in owner password when none is given (new-site-owner.ts:10). Already warned about at boot; decide if creating a site should require a password.

- Theme-palette popover (Jini ui PaletteTweaks.tsx:177/199): options can't be reached or picked by keyboard. Not used by Tovu admin today.
- Resource-card "more" menu (Jini ui ResourceCardParts.tsx:28) and asset-tree row menu (AssetTreeRowMenu.tsx:53): buttons can be tabbed to, but no arrow keys / Escape inside the menu. Partial.

Overlapping names to merge or document (needs decision):
- "Stop when input closes": TOVU_STOP_ON_STDIN_EOF vs JINI_STOP_ON_STDIN_EOF
- "Site can't be switched": TOVU_SITE_SELECTION_PINNED, TOVU_DEV_SITE_PINNED, TOVU_SITE_BINDING_NOT_SWITCHABLE (+ the opposite TOVU_ENABLE_SITE_SWITCHER)
- "Parent process to watch": TOVU_PARENT_PID, TOVU_DESKTOP_OWNER_PID, TOVU_LOCAL_SITE_OWNER_PID, TOVU_DEV_SUPERVISOR_PID
- "Site address": TOVU_PUBLIC_URL, TOVU_SITE_LISTENER_ORIGIN, TOVU_SITE_CALLBACK_ORIGIN, TOVU_SHARE_PUBLIC_ORIGIN (no doc says which wins)
- TOVU_DEV_OWNER_SIGNIN (the on/off switch the owner uses) vs TOVU_DESKTOP_OWNER_SIGNIN (an internal key); the first is missing from .env.example
- TOVU_DB is a mode (`memory`) while TOVU_CONTENT_DB / TOVU_CHAT_DB are file paths
- Database settings in three styles: JINI_PG_*, PGHOST/PGPORT (Jini tests), TOVU_PG_SOCKET
- COMMENTS_IP_SALT and ANALYTICS_ROOT_KEY_SEED lack the TOVU_ prefix

**5. Stale comments** (stale-comments.md, full per-line list there). Comments pointing at files that no longer exist. Tovu 1,264 hits → 1,116 real, 148 false (history notes, example paths, other projects). Jini 952 → about 450-613 real (some name files of the project Jini's UI came from), 339 false or already changed.
Biggest dead targets: Tovu `server/app.ts` (105) and `server/deps.ts` (94) = old layout before the refactor; Jini `packages/ui/archived …ledger` (54) and `packages/ui/source-map.md` (49) = docs deleted in 070311a07 but still cited from 110 files. One search-and-replace per target clears ~300 hits.

Patterns and the one fix for each:
- Fire-and-forget analytics `tracker.capture` (website 40, Jini 2): intentional, capture never rejects. Fix: mark `void` or type capture as returning void.
- React async click/submit handlers (admin 88, Jini 32): ~25 traced, they hand errors to a controller that shows them. Fix: one shared async-handler hook; 2 real (below).
Real bugs:
- Credential, site-key, publish-credential, source-control, custom-root, folder-picker, autosave, MCP OAuth/probe, theme-reload and 2 OAuth callback routes (37): auth/rate-limit await before the try. Hang on store failure.
- Page and post editor "Discard" on the recovered-draft banner (PageEditor.tsx:822, PostEditor.tsx:1491): the banner clears first; if the server discard fails, no message, and the draft comes back next time.
DECIDED (owner 2026-11-12): AssistantDock mode/model save failures (AssistantDock.hooks.tsx:383/518, today console-only) must show a toast in the chat that flashes for 5 seconds (plain words, what failed; picker shows the real saved value). Still needs a decision: 4 website handlers whose catch block itself awaits (users/create.ts:76, commerce purchase.ts 176/190/191).
### I. Performance (owner 11-11)

**OPEN** — Start with the Media rendering and pagination paths and measure the current initial request before scheduling refactor work.

- **Media page: lazy-load the grid (owner 2026-11-11, do in the refactor, not now).** The page is slow because the site has so many assets. Load thumbnails as they scroll into view, fetch the list in pages with a cursor (media already returns one), and keep the grid usable while loading.

### J. One chat protocol: AG-UI everywhere (owner 2026-11-13: "add to the massive refactor, not now")

**BLOCKED-ON-JINI** — Provide one shared AG-UI adapter and protocol conformance across daemon and chat. Tovu still needs host acceptance for its public and admin surfaces.

- Do: (1) move the site chat onto the same AG-UI transport as admin; (2) expose browser-run page tools (navigate/click/fill/submit, see development/plans/2026-11-13-visitor-page-tools-plan.md) as AG-UI frontend tools, routed through the existing daemon FrontendSessionRegistry so ToolExecutor auth/confirm/audit stays the only door; (3) map confirmations to AG-UI's standard human-in-the-loop shape instead of CUSTOM; (4) optional: AG-UI shared state (STATE_SNAPSHOT/STATE_DELTA) for live co-editing (forms/page drafts).
- b-g3 (2026-11-25) progress: [x] `@ag-ui/*` exact-pinned to 1.0.4 in Jini and Tovu (1.0.5 blocked by the 14-day release-age policy), with one AG-UI 1.0 conformance test per surface (admin, assistant route, visitor). [~] (1) visitor `/chat` negotiates AG-UI (`text/event-stream; agui=1`) and the widget now reads it through the Jini fetch agent (P6-T1.T); legacy wire kept for the one-release window; release witness in Chrome still open. [~] approvals: visitor resume server half + browser `answerApproval` (P6-T2.T); admin redeem (step 4) implemented in this clone (registry + guarded daemon answer + route + client); runtime verification pending. Native admin clients may send `x-ag-ui-confirmations: interrupts` to omit the compatibility CUSTOM approval card; absent that header the card stays for one release. Both surfaces publish an allow/deny response schema. [ ] (2) browser page tools as AG-UI tool calls (P6-T3.T) — Jini claim/begin (P6-T3.J) landed, Tovu half not started. [~] admin parity gates (P6-T4.T): redaction + durable acceptance server-side; client binding/Stop rows in progress; Chrome/Electron rows open. See `cloud-results/b-g3.md`.
- 2026-12-01 owner: Chrome/Electron parity rows WAIT (too much load on the Mac); do them later when the machine is free.

- One AG-UI adapter, in Jini: move Tovu's apps/website/src/server/runtime/composition/modules/assistant-ag-ui.ts (669 lines) into Jini next to packages/chat/src/core/ag-ui, so an AG-UI major upgrade = bump @ag-ui/* + fix one adapter + its event round-trip tests (owner 2026-11-13).
- Also: chart pin version-independent (pin digests of the chart code, not the provider-plugins version folder) so a Jini release can't turn charts off again (2026-11-13 INTEGRITY_FAILED bug).

- MCP Apps (audit: development/plans/2026-11-13-mcp-apps-gap.md): (1) tools return the standard `_meta.ui.resourceUri` shape + resources/read + tool-input/tool-result notifications (our UIs then render in Claude/ChatGPT/VS Code); (2) announce `extensions["io.modelcontextprotocol/ui"]` both ways; (3) render third-party MCP Apps in our chat (CSP from `_meta.ui.csp`, MCP client handed to the renderer); (4) ui/update-model-context + ui/message from cards; (5) spec theming (hostContext + host-context-changed) and fullscreen/pip; also handle ui/request-teardown, drop the unused @mcp-ui/client from site-chat, plan @mcp-ui/client vs ext-apps 2.x (SDK v2 + zod 4). Same rule: generic MCP Apps host/server code goes in Jini.

### K. Agent Client Protocol for Jini's agent adapters — RAISE WITH THE OWNER when the refactor starts (owner 2026-11-13)

**OWNER-DECISION** — Current CLI adapters are the evidence for the ACP comparison. The owner asked to revisit the decision during refactor.

- Owner: "let's do the agent client protocol… we probably need to take another look at that… bring that up to me later when we're refactoring everything."
- Idea: Jini keeps per-CLI adapter code (Claude Code, Codex, Gemini/Antigravity…); if those CLIs speak ACP (Zed's Agent Client Protocol), most adapters could become one ACP client. First: research which CLIs support ACP today, what ACP covers vs Jini's run/session/tool layer, and what would be deleted.

### L. Desktop general chat — RAISE WITH THE OWNER when the refactor starts (owner 2026-11-14)

**OWNER-DECISION** — A general desktop chat host exists in desktop-chat-main.ts. The owner still needs to decide which site context it can borrow.

- Owner: per-site chats stay per site (site D's chats never show in site A). Add ONE general desktop chat, not tied to any site, for app-level work: light/dark mode, appearance, create a new site (defaults, Supabase…), later install plugins from the marketplace.
- Prior work: SPEC-051 (ADS-memory/specs/051-desktop-app-chat/feature.spec.md), recon ADS-memory/reports/2026-09-12-desktop-global-chat-recon.md, built then paused for 0.1.9: commit 6d5514f32 reverted in 8a38596a1, patch ADS-memory/.local-artifacts/desktop-global-chat-2/paused-6d5514f32.patch.
- CHANGE vs the 09-12/09-24 design: that design HID each site's admin chat when embedded (one chat only). Now both exist. To settle with the owner: does the general chat also get the on-screen site's tools (old design: yes, active site only), or desktop.* tools only and hand-offs to the site chat?
- Related: "one shared admin window for all desktop sites" (LATER, 11-03).

### M. Observability gaps (owner 2026-11-14: "absolutely")

**OPEN** — The current observability wiring and earlier O2 work provide the baseline. Inventory browser and cross-process propagation separately.

- **APPROVED: named feature steps (trackOperation)** around every tool call (`tool.call` + tool id + outcome), publish, backup, deploy, import. Today only Jini daemon tool-recovery uses it.
- **APPROVED 2026-11-14 (owner: "yes add those"):**
  - Metrics: only 1 caller (product telemetry gauges). Add counters/histograms: tool calls + failures by tool, run duration, plugin attach failures, queue depth.
  - AI usage on agent-run spans: model, provider, input/output tokens, cost (OTel gen_ai.* names). Today only operation/agent name/conversation id.
  - Trace stops at process boundaries: no traceparent passed daemon → CLI child, desktop → site server, server → daemon. One trace per user action across processes.
  - Browser side: no tracing in admin, site chat or public site (slow page loads, front-end errors, web vitals) — browser adapter behind the same port, off by default.
  - Background work (outbox worker, schedulers, trash purge): NOT CHECKED whether each run gets its own root trace; check, then wrap in trackOperation.
- **b-g5a 2026-11-25 (cloud, integ/b-g5a-2026-11-25):** [x] tool failure counter by kind (O2.J) · [x] outbox queue-depth gauge (O2.J + O2.T) · [x] BYOK run-span usage (O2.T; AG-UI/CLI usage NOT-SHEETED) · [x] request → outbox worker trace ancestry (O4.J + O4.T) · [x] deploy observation hook in Jini (O1.J) · [ ] publish/deploy/import operations in Tovu (O1.T BLOCKED on P4 reporter) · [x] BYOK early-close stop (S3.T), media Stop (S3.J/S3.T-MEDIA) · [x] identity CAS (S2.J + S2.T SQL + admin basis; Reload button left) · [x] palette focus (S6.J) · [x] site update status route + notice (U2), restart hand-off split (U4.J), owner check + readiness (U3.T) · [~] U4a.T hand-off + self-hosted check-only (restart-resume witness left for U4b) · [ ] U4b.T desktop IPC (not started).

### Open owner decisions before starting

**OWNER-DECISION** — The listed policy and signature exceptions require the owner.

- Exempt framework-dictated signatures from the args rule (Express handlers, React events, comparators, type guards)? (recommended yes)
- Publish-between-sites implies pages.edit_html for HTML menus? · Only owner may re-enable an owner-disabled admin (users/enable.ts)?

- **Codex tier trial verdict (2026-11-13):** Terra handles the mechanical refactor volume, with gates (prod + tests + admin type-check, 10-20% sample, scoped tests); Luna only for no-behavior-change edits and documentation. Gate gap to fix in the refactor: bug-class-audit replace check reports one call per line (6 unsafe calls never listed) and can count a broken `() => "$1"` as fixed; root tsconfig skips tests and admin, so gates need their own type-checks. Report: scratchpad codex-trial/GRADE.md (copy kept at ADS-memory/.local-artifacts/codex-tier-trial-2026-11-13/).

- **Owner decisions 2026-11-14 (refactor open questions):**
  - Complexity: React components judged on COGNITIVE complexity only (how hard to follow), not cyclomatic.
  - D6: chat must NOT hard-depend on @jini-ai/protocol. Chat declares the interface it needs; the host injects the implementation (dependency injection).
  - 2026-11-14 more answers: Q-M1 KEEP short aliases (opus/sonnet/gemini-flash-latest) as keywords; Q-M3 YES (omitted media model → user's saved per-credential model first); Q-M4 user picks the xAI search model once in the xAI connect card, no default in code; Q4 YES one 6 MiB JSON limit on every daemon route, both hosts; D1 stay on link:jini, one Jini publish at the end; D2 WAIT (67 @jini-ai/core runtime rows not moved); D3 commit-site → site-backup. OPEN: Q-M2 (owner asked: can the AI mark image/video/audio itself?), Q5 (owner asked whether unzipping is a hazard).

## N. Engineering-practice coverage (tovu-db, 2026-11-15 — owner: "keep going"; the earlier list could not be found)

**OWNER-DECISION** — The remaining Renovate row explicitly waits for ramp-up.

| Dependency updates (Renovate) | chosen, off until ramp-up |

### K. One folder per AI CLI / vendor (owner 2026-11-16: "best long-term thing")

**BLOCKED-ON-JINI** — Keep vendor-specific CLI adapter and session-store behavior in the matching shared adapter. Tovu's Gemini report still needs a current repro.

- [ ] **Assistant chat fails with Gemini** (owner 2026-10-26 11:3x PM, localhost:3000): switching the admin assistant chat to Gemini and sending a message fails. Repro in the real admin chat via Claude in Chrome on a test site (not tovu-dev), then failing test first → fix.

## P10 G7 owner decisions — bt-dec-b (2026-11-24, owner 11-23 "approve all recs")

**OPEN** — 9b3be2509b wired the captions resolver. Check remaining caption assignment, transfer remapping, incident bindings and desktop resume independently.

- [ ] G7-9 captions (bt2-todos: WAIT-M19, needs `schema.sqlite.ts` + `features/media/publish-content.ts`): Jini `renderVideoTag` emits a safe `<track kind="captions">` (`cms/widgets/caption-track.ts`); Tovu column + migration, `.vtt` upload/serving and renderer wiring AFTER-MERGE. **m21:** PARTIAL (branch integ/wip21-cap): migration 0045_media_captions (3 nullable cols, 0044 left to the parallel lane), MediaRecord.captions repo mapping, MEDIA_FIELDS, `.vtt` upload + `text/vtt` original serving, Jini renderer `<track>` wiring. LEFT: resolver stage filling `captionsTrack` (widget IR + MediaAssetRenderMeta) via injected media lookup; admin UI to set captions. **m21 cap2:** resolver stage DONE (branch integ/wip21-cap): Jini `resolveMediaCaptionsTrack` (media/site/public-path) injected as `host.media.resolveMediaCaptionsTrack`, fills video IR `captionsTrack` + post-body `MediaAssetRenderMeta.captionsTrack`; missing/inactive/non-`text/vtt` → no track; e2e test `features/media/__tests__/media-captions-render.test.ts`. LEFT: admin UI / agent tool to set captions; cross-site publish remap of `captions.assetId`.

- **Tovu: wire Jini incident reporters (after the Jini 0.7.6 bump).** Jini batch 6 added `AdminRecoveryProvider`, `UiFailureProvider` and `ExtEventErrorBoundary.ReporterProvider`. Tovu uses none yet, so Tovu users see no error references from the new boundaries. (Opus review 12-04)
- **Small cleanups from the Opus review of the 26-gap build (non-blocking, 12-04):** (1) `provider-card-host.ts:90` drop the duplicate revision check or the duplicate id-bounds check at :71; (2) `theme_check_held_back` returns an unredeemable planId/planHash to the model, so return only the check result; (3) fix the stale doc comment at `routes/themes/held-back.ts:60`; (4) `uninstall.integration.test.ts:69` `captureEnableFailure` guesses from stack names, so include `error.message` instead.
- **Tovu (12-04): until that Jini default ships, use an app-private Codex session store** (Jini `linkSessionStore` + `-c sqlite_home`), copying DoItForMe `plugins/agent/codex/session-store.mts`, on the site and desktop paths. Codex plan → Opus review → build, after desk-resume lands (same files).
- **Desktop chat resume, follow-ups from the Opus review (12-04):** (1) LIVE-check one real resume before calling it shipped: 2 turns (Codex, then Claude) with a tool call in the first reply. Resume fires only if main's computed reply text matches what the renderer saved, and otherwise every turn silently runs cold. Do it in the desktop dev app or 0.1.36. (2) `jini-chat-pane__notice` has no CSS (refused-resume notice unstyled), so fold it into the Jini dock.css work. (3) Add a why-comment for the observer-before-watcher subscription order.

- **Remove the temporary gotchas pointer later (owner 12-05).** The "Shared gotchas (TEMPORARY cross-product link)" section in AGENTS.md of Tovu, Jini, Jenzi (also CLAUDE.md), DoItForMe, Open-Marketing, AINSEP in Browsers and kUInetic points at the local `Tovu/docs/gotchas.md`. It links products on purpose for now; replace it with a proper shared home, then delete those sections (commits 15e01a1dcc, 830c72975, b42f710, 313bbbba, b4d1565c3, 65cf42e, df6fb89).

## Jini lane queue (owner GO 2026-12-06, serial, each reviewed for over-engineering before landing)

**BLOCKED-ON-JINI** — Provide the shared page-tooling release and document it for consuming apps. Tovu's kUInetic admin slice still needs its app plan and review.

8. [ ] kUInetic in Tovu admin — Codex plan → over-engineering review → Codex build.
After landings: publish Jini, notify DIFM/OM/Jenzi with the version; document the page tooling in Jini/ADS-memory/shared-lessons/ai-app-template.md + Jini capabilities list.

## Done

### Completed parts of open sections

- **DONE · `ab4a709c28`, `9b772e774d`** — AI control inventory and CI ratchet. Individual gap closure and live evals remain open.
- **DONE · `0fb84ae0`** — Per-site chat database split. Desktop JSON migration remains open.
- **DONE · `05a4a62096`, `758461edf2`** — Visitor model label, retry handling, truncation reporting and send/jump UI changes. Headed acceptance remains open.
- **DONE · `9e131b3e4f`, `d6752f9180`** — QuickTime picker and video upload limit. Conversion behavior still needs headed acceptance.
- **DONE · `d309da0fe7`** — Admin URL import. The historical note about image provider credentials still needs live confirmation.
- **DONE · `d4c600b98c`, `f36e5b6048`** — Playwright paths and later visual baselines. Cross-platform drift and non-post page coverage remain open.
- **DONE · `9b3be2509b`** — Caption resolver binding. Assignment controls and transfer remapping remain in the G7 entry.
- **DONE · `c1e61cb8c9`** — Shared gotchas moved to the Jini path. The temporary absolute pointer in AGENTS.md still needs a portable replacement.

### A452: "Held back on import" themes (owner YES 2026-11-23, lane `codex/bt-themes-quarantine-tovu`)

**DONE · `01805ac3c2`, `3939c588ec`** — HeldBackThemes.tsx and the held-back route provide listing, recheck and approved restore. The later tool cleanup remains in the P10 G7 section.


### Done 2026-10-04

**DONE · `9b2e198c0d`** — Historical empty index. Its adjacent worklist preserves the examples of completed items.


---

### Entries envelope owner is a per-caller parameter, not a property of the content type (found 2026-09-19)

**DONE · `91b365f8a7`** — The earlier heading was superseded by the content-type-owned envelope fix. The generic entries path uses that owner.


---

### Desktop shell: one window, project tabs — match Tovu Runner (owner directive, 2026-09-06)

**DONE · `204e01a7b5`, `8022f7d4f6`** — The desktop renderer has Websites tabs and TabStrip.tsx. Pop-out stays deferred, and the separate test-data issue belongs with desktop QA.


**Explicitly deferred:** a "pop out into its own window" button. Her words: "maybe we can have a
button to say pop out into its own window, but let's just have it all in one window first." Do not
build it; note it if the architecture makes it cheap.

Starting points: `apps/desktop/src/project-ipc.cjs` (`handleList`/`handleCreate`),
`project-registry.cjs` (the `desktop-projects.json` rows), `tovu-server.cjs` (how a site's server is
spawned), `runner-ipc-stubs.cjs` (may already anticipate this), and `apps/desktop/src/renderer/`.
Prefer `WebContentsView` over the deprecated `BrowserView` unless Runner justifies otherwise.

Traps: a green `tsc` says nothing about `.cjs`, and most of this shell is `.cjs`. Electron's
`userData` ignores a `HOME` override on macOS — isolate with `--user-data-dir`. Drive/screenshot
Electron via Playwright's `_electron` with an explicit `executablePath`.

Related, same package: the e2e suite writes into the **real** `userData`, which is what left the
Projects grid empty (see the desktop-registry notes) — being fixed separately.

---
