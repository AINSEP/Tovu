# Parked to-dos (Tovu)

> Owner-deferred items moved out of [development/todos.md](../todos.md) on 2026-12-09 (PARKED, LATER, NOT NOW, tabled, "build later").
> Review monthly (next review 2027-01-09). Move anything that becomes active back to `development/todos.md`.
> Where a section was only partly parked, its original heading is repeated here above the parked lines.

## ⭐⭐ HIGH PRIORITY, LATER — NOT NOW (owner 2026-12-02 ~4:45 PM), Jini: make the SQL library swappable — "everything modular and injectable so we can switch off of it"
Flow (owner): Codex in the cloud does the work; Claude reviews and approves (no over-engineering, no mistakes) before merge. Estimate: ~1 day elapsed, 0% Claude credit for Codex (+ ~1.2% if one Opus cloud test/fix run is added). Pattern to copy: `packages/cms/src/redirects` (`ports.ts` RedirectRepoPort → `sql/repo.ts` SqlRedirectRepo on `StorageKernel<Kysely>` → `repo.memory.ts`; `./redirects/sql` subpath; kysely optional peer).
Already done: core's storage contract is neutral (`packages/core/src/contracts/storage/kernel.ts` `StorageKernel<Handle>`, no Kysely types); domain code talks to repository ports and Kysely lives in `*/sql/` adapter folders (cms 54/56, user-management, platform, chat). Do NOT wrap Kysely's query builder in our own interface (that is re-writing a query builder); the seam is the repository port. Gaps to close:
2. Hard dependencies: only `@jini-ai/chat` and `@jini-ai/daemon` list `kysely` + `@jini-ai/db` as hard `dependencies` (cms, commerce, user-management, platform, search, diagnostics, mcp, plugins, integrations, cookie-consent already use an optional peer; `@jini-ai/server` host preset has db as a dep, fine). Fix chat via the chat-store/subpath plan; decide whether daemon (a Node server package) keeps it.
3. Add a guard: `kysely` imports allowed only under `*/sql/` (and `@jini-ai/db`); fail elsewhere. Same for Tovu (96 source files import kysely — audit where).
Then switching libraries = rewriting only the `sql/` adapters (~178 Jini + Tovu's files).

## LATER (owner 2026-11-29): whole-repo over-engineering pass, Tovu + Jini
- Never done for the whole codebase; only partial reviews and the 11-29 dead-code cuts.
- **Look for:** single-use abstractions, needless layers/ports/adapters, duplicate helpers, config nobody sets, defensive code for impossible cases, over-split files.
- **Read-only first:** a reviewer produces a ranked list and the owner picks what to simplify. Not a blind rewrite. The owner hasn't decided whether Codex does it.
- **When:** after the bug lanes, before Jini 0.7.4.

## LATER (owner 2026-11-03 ~10:10 AM): one shared admin window for all desktop sites
One admin app that switches sites through the API instead of one full site view per tab. Saves ~250–450 MB (one view) at any site count once the live-view cap is in; cost = big rewrite (per-site login sessions/partitions → one multi-site admin). From the restructure debate (`ADS-memory/.local-artifacts/swarm-consensus/runs/restructure-min-footprint-2026-11-03/REPORT.md`).

## NOT NOW (owner 2026-10-30 ~12:40 PM): the agent reads MULTIPLE attached folders
Today the composer's picked folder is ONE server-side `custom` fs root (`usePickedFolder` → `api.getFsFilesCustomRoot`), so the agent can read only one folder. Make it a list: attach several folders, the agent may read all of them, and remove each one separately. The one-line composer (folder button with count + hover list) is being built for a list already, so this is server + tools work (Codex).

## NOT NOW (owner 2026-10-29 ~10:15 PM): plugin structure review — agent plugins AND regular plugins
- After the 10-29 DI pass lands and is verified: check whether the DI is good enough (agent-plugins/plugin-runtime get every host service as a composition-root port; plan `ADS-memory/reports/2026-10-29-di-plan/out/p1-di-plan.md`). If not, revisit the design.
- Then look for overall weaknesses in the plugin structure. Known one: every new extension kind (login, deploy, consent…) is its own `tovu-*.json` side file plus custom host code, and none is a published, versioned contract. Candidate fix: one registry of extension kinds, each with a published schema + host contract. Covers the queued login-provider contract/docs/test-kit item.
- Also in scope: two plugin systems side by side (bundled agent-plugins vs provider-plugin artifacts).

## ⭐ HIGH PRIORITY, NOT NOW (owner 2026-10-27 ~10:50 AM): rename sites
Owner: "we can't really rename sites. So we should be able to rename them." Today a site can't be renamed (display name, and check whether the slug/folder can change too). Add a Rename action for sites in both the admin site switcher and the desktop site grid, through one generic rename operation (desktop project-ipc already has a `handleRename` to reuse or fix). Keep the existing Windows reserved-name checks (d3226c55e). Failing test first. Not started.
- Owner idea (10-27): maybe an **"Edit site" modal** (open the site, edit its name and possibly other site details not decided yet) instead of a bare Rename action. Minor; decide the shape when this starts.

## Assistant prompt tests: MORE prompts + two suites (owner 2026-10-25)
- LATER (owner 10-25): run the suite with **Codex** as the assistant's CLI too (admin → AI Assistant → Your CLIs), not just Claude Code — 10-25 run was Claude Code / Opus 5.5.

## UNDECIDED, NOT NOW (owner 2026-10-28 ~1:30 PM): merge Media + Library into one "Assets" page
- Owner idea: one "Asset library" page instead of Media (public site images/video) + Library (private documents the assistant reads; already `media` rows of kind "document", same `media.read`). Owner: "put that on the to-do… not sure if I want to do that yet."
- Proposal (tovu-45): nav "Assets", title "Asset library"; per-item visibility badge "On site" / "Private (assistant only)" + filter; upload defaults by type (images/video public, documents private, switchable); private→public needs one confirm; /admin/media and /admin/library redirect with the matching filter. Build it as the parked Jini media page (parity since 10-03) so two Tovu screens go away instead of adding a third. UI job → Chrome look at the end.

## MEDIUM, NOT NOW — NEVER AUTO-START (owner 2026-10-26 ~11:50 PM): over-engineering audit of Codex AND Opus code, Tovu + Jini
Owner: "do not ever ever ever start that automatically. it will destroy my credits." Start ONLY when the owner explicitly says so, with a cost estimate and hard caps. Scope when started: Tovu + Jini code from ~10-12 onward, written by Codex and Opus alike, today's release line `fix/release-tests-1026` first, never code that's still changing. How: measure first with `development/scripts/code-metrics.py` + knip/ts-prune (unused exports/files, single-caller abstractions, near-duplicate mechanisms, LOC vs what it does). Watch for the patterns we've already seen: patch-on-patch designs (P2 owner-store = 780 lines over 5 rounds), second copies of an existing mechanism, test bloat. Raw numbers aren't findings, so verify each one. Report → owner picks → cut in small waves with tests green. Builds on the older audit `ADS-memory/.local-artifacts/overengineering-audit-2026-10-07/REPORT.md` and the 10-11 cleanup item below. KEEP deferred/parked work; unsure → ask.

## MEDIUM, NOT NOW (owner 2026-10-25): Renovate for dependency updates — set up, turn on when we ramp up
Owner picked Renovate (free, best-rated for monorepo grouping/scheduling) over Dependabot updates. Don't enable yet. When we turn it on: group updates (one batch per week, `@jini-ai/*` separate), no auto-merge, and respect the no-PR-spam rule (owner dislikes PR floods — batch hard). Pair with OSV-Scanner in CI (report-only, no PRs) and Dependabot *alerts* (no update PRs). Gitleaks already added for Tovu (b07d968c8, 10-25).

## ⭐ HIGH PRIORITY, NOT NOW (owner 2026-10-24): Software factory on GitHub
Owner: "a software factory on GitHub… when somebody creates an issue, there's a loop to solve it… people log bugs and that helps us fix it much faster." "We're not gonna do it for a while." Unbiased research (no tools named in the brief) is done: `ADS-memory/.local-artifacts/codex/2026-10-24-software-factory-research/out/software-factory-research.md`. It recommends a bounded issue → draft-PR pipeline where humans approve scope, merge and release. Start with GitHub controls (issue forms, rulesets, required CI and reviews, actionlint/zizmor), then triage in suggestion mode, then reproduce before fixing, then one sandboxed worker (mini-swe-agent) on maintainer-approved issues only. Also required: the 8 must-have safety controls for public issue text, and hard cost caps plus a kill switch. Next step when the owner restarts it: an Opus grade, or the owner picks parts. Also queued: an in-app "Report a bug" path that files a GitHub issue with secrets stripped.

## Jini fetch cache → TanStack Query as Jini's default (owner 2026-10-18; LATER, not now)
Owner: "have Jini use TanStack later… blast radius is pretty high." Today `@jini-ai/ui/fetch-query` has two adapters behind one contract: Jini's built-in ~430-line cache (packages/core/src/fetch/cache.ts, the default) and an optional TanStack adapter (packages/ui/src/features/panel-kit/fetch-query/adapter.tanstack.tsx). Tovu's admin ALREADY uses the TanStack adapter (apps/admin/src/lib/fetch-query/provider.tsx, adapter="tanstack") → zero change for Tovu admin. The work = make TanStack the default for other Jini hosts (desktop renderer, Open-Marketing, Zana…) or retire the built-in cache. Risks: key matching (built-in ===, TanStack deep), retry/refetch/gc defaults, any host relying on built-in quirks. Plan first (Codex), per-host test runs, then switch.

## Glassmorphic admin theme — PARKED (owner 2026-10-18 ~08:55: "this is just not good. i think it's the color… come back to it, not now")
State: uncommitted in the working tree (apps/admin/src/admin-themes/glass/**, glass wiring in admin CSS + Jini ui variables.css, frosted rail/dock via ::before layers, per-theme accent, pins follow scheme under Glass). Sidebar + dock frosted and checked in Chrome; Classic computes like HEAD. NOT done: mountain background photo, clear frosted cards everywhere, floating rail, colour direction (owner thinks the colour is the problem). Look target: ADS-memory/reports/2026-10-17-admin-themes/GLASS-REFERENCE.md + glass-reference-2-background.jpg. Next time: start with the colour/palette + photo, Opus+Chrome edits and checks (owner rule 10-18).

## LATER: offer shipped-theme updates to sites (owner 2026-10-11, "we're going to need it, but not now")
Each site keeps its own copy of its theme (e.g. Documents/Tovu/tovu-dev/themes/static/tovu-theme), so fixes to Tovu's shipped themes never reach existing sites (10-11: tovu-dev's toggle/form styling was broken until an agent synced theme.css by hand; other sites still have the old copy). Build: when the shipped version of a site's theme changes, offer an update in admin → Themes as a reviewable diff the owner approves (never silent overwrite; keep the site's own edits; backup before apply).

## HIGH, PARKED for a design talk (owner 2026-10-13): in-app agents get full CLI ability, but TOOLS FIRST (IRON RULE)
Audit: `ADS-memory/.local-artifacts/assistant-restrictions-audit/audit.md`, listing 16 active restrictions plus a KEEP list. The restrictions were added on purpose, to expose tool-call gaps. Owner: Claude, Codex and Gemini agents "should be able to do whatever but prefer tools first". Bash and file editing are a LAST RESORT. Agents, workflows, the user's MCPs (Claude in Chrome), settings and skills come back.
- Open owner calls: K3 (site keys vs Bash: accept / best-effort hook / Keychain) and K4 (cross-site writes through Bash).
- Log every Bash/edit fallback, so the gaps stay visible.

## LATER — VERIFY + VALIDATE FIRST (owner 2026-10-13): decouple Jini packages from @jini-ai/ui
Owner question: should packages that use UI take components through a getter (`getUIComponent()`) plus dependency injection, so nothing is hard-coupled to `@jini-ai/ui`? Not decided. Verify the facts and validate the approach before any code.
- Facts on 2026-10-13: the published packages that depend on `@jini-ai/ui` are admin, chat, commerce and user-management. Layers (Jini scripts/check-package-layers.ts): ui = L5 and admin = L5 (with the allowed same-layer edge `admin→ui`). chat = L4 depends UP on ui and needs a special exception (`owner === 'chat' && target === 'ui'`). user-management depends on ui only as an optional peer.
- Coordinator's suggestion (to validate): avoid a plain global string getter, because it hides dependencies, loses types, and fails only at runtime. Prefer TYPED injection with defaults: a package declares the components it needs as a typed interface, the host provides them once at the app root (context/registry), and ui's components are the fallback. Do this ONLY at real swap points (DataTable, dialogs, chart and icon providers, chat UI); plain dependencies on stable lower layers are fine elsewhere. Precedents already in Jini: the chart provider registry with a table fallback, and the A2UI component catalog.
- First candidate: chat takes ui components through injection, which removes the L4→L5 exception.
- Next step when picked up: an architect writes a short ADR (exact component list per package, the injection shape, migration order), the owner reviews it, and only then is it built.

## LATER: plannie pages that plannie.com has and we lack (owner 2026-10-11 night — "we don't have the information", log it so we know what to build)
Not built: owner has no content/data for them yet. Full inventory: `ADS-memory/.local-artifacts/plannie-nav-mirror-2026-10-11/INVENTORY.md`.
- Needs planner data / accounts: `/planners`, `/join-plannie` (JOIN AS A PLANNER), `/login` (LOG IN).
- +PLANNIE: `/plus-partner-directory`, `/join-plus`.
- Plan and Tell: `/share-your-story`, `/pro-newsletter`, `/submissions`, `/industry-newsletter` (home CTA).
- Blog categories `/planning-101`, `/real-events`, `/local-planner`, `/lessons-learned`: category terms exist locally, but there is no category archive route and menu termRef targets resolve to null — needs a category archive page first.

## LOW PRIORITY (later, owner 2026-10-11)
- **Interactive editor re-serializes untouched sections on structural saves** (found by qafinal 10-11): after a move/delete, every section is re-emitted — attribute order changes (class last), `&rsaquo;` → `›`, multi-line attributes collapsed, `a:b; c:d` → `a:b;c:d;`. DOM is identical (no visible change) but stored HTML diffs are noisy. Fix idea: splice only the moved/deleted ranges into the original source (extend source-splice.ts) instead of a full wrapper export. Jini html-editor editor-serialization.ts / source-splice.ts.
- **Run page scripts in the Interactive editor so animations are live AND editable.** Today the editor canvas runs no page scripts, so script-driven sections (Kuinetic animations etc.) can't be seen working while editing; 10l covers it with locked blocks. The hard part: scripts mutate the DOM (move/clone nodes, stamp runtime attributes like `data-kui-state`, inline styles), and the editor saves the canvas DOM, so a live runtime would write its runtime state back into the page and slowly corrupt it. Needs: run scripts in a separate live layer (or snapshot/restore the authored DOM), strip runtime-only attributes/nodes on save, pause/reset controls, and edits that map back to the authored HTML, not the animated DOM.

## AFTER desktop 0.1.13 ships: parked so it doesn't delay a downloadable app (owner, 2026-10-06 night)
Owner: "if it's not relevant or needed as far as the blocker for the desktop app, let's save it, and then we're gonna do it another time." All of these are Codex 6.1-sol high jobs unless noted.
3. **Jini CI publishing:** add the npm trusted publisher for `@jini-ai/protocol` and `@jini-ai/agent-runtime` (CI publish 404'd 10-06; the owner published by hand).
17. **Full MCP server, built as a generic Jini package that Tovu, Zana, open marketing and future apps plug into** (owner, 2026-10-07: "Jini should be able to do all this stuff, and then we just inject it"). Not for 0.1.13. Inputs: the Codex design `ADS-memory/.local-artifacts/codex/2026-10-07-tovu-mcp-design/out/mcp-design.md` and the leaner Opus critique `.../OPUS-CRITIQUE.md` (host it in the app server, plus a ~100-line stdio launcher; an explicit tool allowlist; v1 keys hold plain read permissions only, so no migration). Full scope beyond tools: resources + subscriptions (fed by the hooks/events system), prompts, elicitation (approvals for delete/publish), sampling, completions, progress/cancel, logging, list_changed, MCP Apps/MCP-UI, structured output, OAuth for ChatGPT/Claude.ai, a Claude Desktop `.mcpb` one-click bundle + registry listing, multi-site. Approval policy: only trash/delete/permanent delete/publish ask (owner 10-07). Libraries to build on rather than hand-write (check current versions/feature support first): `@modelcontextprotocol/sdk` (already in Jini `packages/mcp`; protocol, transports, every capability), optionally FastMCP, `@mcp-ui/server`, an OAuth provider for the remote sign-in (the SDK auth helpers, Better Auth MCP plugin, or oidc-provider), `@anthropic-ai/mcpb` for the Desktop bundle, the SDK Client + MCP Inspector for tests. FIRST STEP (owner 10-07): a full Jini/MCP write-up that surveys which open-source libraries cover each capability and designs the thin per-app adapters, before any build. Our code = registry→MCP mapping + allowlist/approval policy, per-app resource/prompt adapters, keys→principals, events→resource notifications, desktop launcher/installer.

20. **[IN PROGRESS 10-07 22:20: waves 1-2 coded, waves 3-4 mostly coded, all pending tests. COMMITTED so far: p2-3 Users/Members 247feb6fa (+ Jini a319c44f), p4 MCP federation 5095dcbc9 (+ Jini 2f572a0c), dead-code deletes 1785718ef + 618f9a5d7, Jini daemon-executor facade 4165156f. Wave 1 still UNCOMMITTED: p1 agent-plugin lifecycle, p5 secret-card engine, p12 commerce to Jini]** **Over-engineering clean-up program (owner 2026-10-07 ~17:55: BEFORE 0.1.13, option B: "clean up the excess code and useless tests right away"; E2E re-runs at the end; Opus architect plans and reviews each phase, Codex implements, the test queue proves each phase green).** Audit: `ADS-memory/.local-artifacts/overengineering-audit-2026-10-07/REPORT.md` (~30–40k lines). Owner decisions:
   - Routes onto Jini defineJsonRoute; one defineTool per tool instead of 6–7 hand-synced tables; one defineSettingsGroup; one manifest loader; drop the duplicate MCP port.
   - KEEP AG-UI (owner).
   - Also from the Ponytail-ladder audit (`ADS-memory/.local-artifacts/cleanup-program/ponytail-ladder-audit-tovu.md`): ~15 hand-built modals → the Jini dialogs; admin api.ts helper; Jini shims (~2k); unused deps and fields; pub/sub buses → EventTarget; 39 isPlainObject copies.

## Open owner decisions + leftovers from the 2026-10-05 review/fix pass (NOT now — owner, 2026-10-05)

Source: Codex 6.1-sol review of the 10-04 night commits, fixed by Opus 5.5 lanes A–F. Reports:
`ADS-memory/.local-artifacts/codex-review-2026-10-05/out/`, follow-ups: `.../FOLLOW-UPS.md`, lane handoffs:
`ADS-memory/.local-artifacts/handoffs/2026-10-05-fix-*.md`.

**Decisions owed by the owner**
2. **Real sandbox for Tier-2 plugin workers.** Fixed: site-folder Tier-2 packages are refused; workers no longer get
   the server env (only NODE_ENV, TZ, TSX_TSCONFIG_PATH, NODE_V8_COVERAGE) (3528cbf85). Still open: a built-in Tier-2
   worker can import `node:fs` and network modules — a Node worker is not a sandbox. Needs a real one (separate
   process with Node's permission model, or an isolate) before third-party Tier-2 plugins are allowed.
3. **Form styling.** (a) DECIDED 2026-10-05 night: submit uses the theme's "Get started" button style on every
   embedded form (Tovu 621216c22). (b) Keep an author's own `<form class="…">` in HTML mode? Today
   `deriveHtmlForm` strips the outer `<form>` and its attributes at save; render already supports a `className`.

**Leftovers (none block a release)**
- **Tombstone event (Jini cms, `packages/cms/src/content-types/lifecycle.ts:239`).** Deleting a content type
  "tombstones" it (a permanent marker that the type is gone, so its key can't be reused). The tombstone row commits
  first, then the type's indexes are torn down, then the "content type deleted" event is queued. If teardown throws,
  the event is never queued, and a retry is refused because the type is already tombstoned — so listeners never hear
  about the delete. Harmless in Tovu today (its index provisioner does nothing); matters for Jini hosts whose
  provisioner can fail. Fix: queue the event in the same transaction as the tombstone, or make teardown retryable.
- **Memory-DB images:** `createRouteDeps` (apps/website/src/server/runtime/composition/app.ts:1258) never calls
  `ensureCoreMediaTransform`, so under `TOVU_DB=memory` no image gets a `publicUrl` and `/m/` 404s. Blocks the
  public-media E2E journey.
- **Theme page preview CSP:** `middleware/theme-page-preview.ts` likely needs the same
  `Content-Security-Policy: sandbox …` header template-preview got (e188fc56e).
- **Preview sandbox not yet looked at in a browser** (f65fb186a, dev server was down). Side effects: previews lose
  per-tab scroll memory and Esc-to-collapse inside the frame; theme scripts using storage/site APIs fail in previews.
- **DR-001 doc** still says `role.manage` is owner-only; the owner gave built-in admin full Roles access on 10-05
  (Jini fe16e8a1, Tovu 52e366148).
- **Admin RTL** (queued by the owner 10-04/10-05): convert the 78 left/right rules in admin `styles.css` to logical
  properties, then turn on `dir` sync (`syncDocumentAttributes` in 8 providers).
- Tier-2 import seam's `resolveWorkerEntry` option has no production caller (kept, tested).

## Chat run footer: per-message cost + session total (owner idea, 2026-10-05 night; LATER, not now)

**Also found 2026-10-05 night (demo videos + landing carousel), not started:**
- Post page `fade-up 600ms … distance:18px` on the `<article>` (tovu-theme `render/pages/posts-default.html:42`)
  makes detailed featured images shimmer while it settles. Option: opacity-only fade.
- Chat shows no thumbnails for images it generates or imports (Higgsfield → media import).

## Moved from owner-worklist (2026-10-04)

### Parked by owner
- **Global desktop chat bar + SPEC-051 prerequisites** (L103–112/L3244): "NEXT VERSION". Direction: one global conversation with active-site tools.
- **Separate persistent admin/site guests with shared history** (09-14, L1191): owner stopped it; not restarted.
- **Public collection-entry pages G1–G4** (09-23, L2819/L2953): owner disabled the wave; collection displays already shipped.
- **Unified searchable plugin/webhook event list** (L83/L1910/L3178): build later.
- **Microsoft Store** (09-23, L2983): paused until LLC + DUNS + domain email; Store prep is done.
- **Jev model routing in the assistant** (09-21, L2570/L2591): "Later / back of mind".
- **Compound Deploy + Publish tool** (L2279/L3236): parked; separate Deploy and Publish ship.
- **Secrets sync channel for publish** (09-24, L3228): parked; publish excludes credentials by design.
- **Exhaustive "everything under sites/" publish gap audit** (09-24, L3234): parked.
- **Sandbox non-Claude local CLIs from reading the key** (09-24, L2117/L3242): "just do the MVP"; historical CLI sandbox plan (2026-09-24).
- **Purge/reseed the removed sample users** (09-24, L3155): jordan/alex stay in Trash; seed regeneration parked.
- **Newsletter backlog (wm S6/S7, jl C4a)** (09-24, L3312): no newsletter work at all.
- **Public MCP member sign-in `/auth/magic`** (09-28, L3585): HOLD.
- **Move the outbox to its own Jini package** (10-02, L3721): ON HOLD; stays in `@jini-ai/infra` until more event code exists.
- **Test gaps for the later combined batch** (09-30, L500–507): D-03 listener `[resetKey]` dependency mutant; real overflow measurement/ResizeObserver in a browser; SiteGrid delete-confirmation (`isCardOpenable(project, true)` never tested).
- Already tracked elsewhere in this file, not repeated: admin motifs, admin buffet, EmDash gaps, workerd, public site search bar, Observability instrumentation (monitoring Later), raw-HTML forms/menus/widgets.

## Raw-HTML embed mode for forms, menus and categories/tags (owner idea, 2026-10-03; NOT now, after the admin media swap is committed)

**PARTLY DONE 10-04** (`5e9f338f6`, `c6d54038e`, `7ab1eadef`): `form` type + `mode:"html"`, menu and taxonomy HTML mode, Copy HTML embed. Left: renderers still in Tovu (`features/forms/html-render.ts`, `features/navigation/html-render.ts`), not Jini; optional client inline-validation script not built.

**Goal.** Site builders get plain, semantic, unstyled HTML that they style however they want.

**Build it on the existing `data-embed-config` marker spine** (`apps/website/src/contracts/core/embeds/marker.ts`, resolved by `features/widgets/html-embeds.ts`). Add a render mode instead of a new mechanism, e.g.
`<div data-embed-config='{"type":"form","id":"contact","mode":"html"}'></div>`.

- **Verified at HEAD, 2026-10-03:** today it IS widget-only.
  - `type:"form"` was removed on 2026-08-10.
  - The theme validator (`features/theme/validation/markup.ts` `KNOWN_EMBED_TYPES`) rejects it with "embed a contact-form widget instead".
  - No resolver handles `"form"`.

**Output requirements:** stable `data-*` hooks only, with no theme classes or inline styles. Forms work as plain POST without JavaScript; an optional small script adds inline validation and messages. Spam protection: honeypot plus rate limit.

**Generic in Jini:** the HTML renderers belong in Jini's domain packages (framework-free), so any product gets them.

## Assistant permissions: maybe gate the AI agent separately LATER (owner call, 2026-10-03; NOT now)

**Today, and kept deliberately:** the assistant acts with the full authority of the logged-in person. Every native mutating tool calls `authorize()` against that person. API-key runs also run fully. The owner said limiting anyone now is "unnecessary and just preemptive".

**Possible later work** (option 3, spec 006 OQ-01): the assistant becomes its own `kind='agent'` principal delegated from the human, with effective permissions = agent grants ∩ the human's live grants, enforced in one branch of `authorize()`, plus an optional default-limits profile. The full design and a 12-job plan are in `ADS-memory/.local-artifacts/handoffs/2026-10-03-agent-permissions-audit.md`.

**Audit findings parked with it** (decide when this is picked up):
- local CLI agents in daemon mode run with auto-approve flags, so their own shell/file tools bypass `authorize()` (non-production)
- `/api/runs` needs only an admin session, not `admin.assistant.use`
- the federated MCP "may write" list is computed but not enforced
- AI browser clicks are indistinguishable from the human's

## ⭐ HIGH PRIORITY (not critical) — add assistant-ui ALONGSIDE Jini chat and run them side by side (owner call, 2026-09-11)

**Decision:** defer. Prototype and migrate the chat UI to
[assistant-ui](https://www.assistant-ui.com) at a later date. High priority, deliberately **not**
critical — nothing is blocked on it, and the defects that prompted the question are being fixed in
Tovu code instead (see the lifecycle-repair work below/adjacent).

**Do NOT adopt the Vercel AI SDK for the model/transport layer.** Two independent recon passes
(Sonnet 5, and GPT-5.6-Terra via codex, both with repo + web access) converged on this. AI SDK's
core abstraction is a single model-endpoint generate/stream call; Tovu's agent-runtime spawns a
**local CLI that owns its own tool loop, skills and sub-agents** across 24 adapters
(`Jini/packages/agent-runtime/src/registry.ts:48-71`). Adopting it means either black-boxing each
CLI run as one opaque turn or hand-writing a proxy provider per CLI — rewriting what already exists.
AI SDK is worth revisiting only as a *separate* direct-provider (BYOK/hosted) mode, never as a
replacement for the daemon.

**Owner directive (explicit, 2026-09-11): ADD assistant-ui, do NOT delete the Jini chat we have
now. Run both side by side and compare.** This is an additive experiment, not a migration. Nothing
under `@jini-ai/chat` or `apps/admin/src/components/AssistantDock` gets removed until a side-by-side
comparison on real usage says the replacement is actually better. Treat any plan that opens with
"retire the old chat" as out of scope.

**assistant-ui is separable and low-risk**, because it does not require AI SDK: its
`ExternalStoreRuntime` / custom `ChatModelAdapter` can wire onto Tovu's existing SSE stream — which
is also exactly what makes running both at once cheap. Both surfaces read the same daemon, the same
SSE stream and the same `chat.db`; only the React tree differs. Put the new one behind a flag or a
second route so either can be opened against the same conversation, and keep the Jini daemon, agent
runtime and agentic bridge untouched under both.

For scale, the surface being compared against is roughly 19k lines (`@jini-ai/chat` +
`apps/admin/src/components/AssistantDock`). That number is what a *future* retirement would remove —
it is not a goal of this task.

**Known cost when we pick this up:** ~3–6 engineer-weeks for the UI swap retaining Jini execution,
attachments, conversation history, MCP forms and A2UI. Licensing is clear (assistant-ui MIT,
AI SDK Apache-2.0). Dependency weight is non-trivial (Radix, Zustand, Zod, its runtime/store/tap);
exact bundle impact is **unverified** without a locked proof-of-concept build.

**The one gotcha, and the recon passes disagreed about it** — trust the more specific reading:
assistant-ui ships a native MCP Apps renderer for `ui://` resources, but it expects MCP metadata on
a **tool-call part** and fetches the resource through a host route, whereas Jini emits an inline
`mcp-ui` event (`apps/admin/src/components/AssistantDock/AssistantDock.tsx:63`). Our `ui://` HTML and
the authenticated redemption endpoint survive; the transport between them does not. Budget a
translation/resource-host layer — it is not a drop-in.

**Reports (read both before starting):**
`ADS-memory/reports/2026-09-11-chat-stack-recon-sonnet.md`,
`ADS-memory/reports/2026-09-11-chat-stack-recon-codex-terra.md`.

**2026-09-22: parked for a while — don't pick up.**

## Raw-HTML authoring for forms, menus, widgets — way + admin UI (owner call, 2026-09-21)

**PARTLY 10-04** — forms authoring + one config shape (`5e9f338f6`). Menus get an HTML output mode only (`c6d54038e`); widgets have no raw kind; authored inner children still dropped (`contracts/core/embeds/marker.ts` `withInnerContentFinal`).

Owner: *"do we have in the todo to have a way and the ui to build raw html forms, menus, widgets, etc? i dont wanna
do it now so having a todo for it is best."* Verified 2026-09-21 by a read-only recon, file:line spot-checked. This is
about authoring your OWN markup for these three block types — the "Third-party embeds" section above (Calendly-class)
is about embedding someone else's vendor snippet; related but a different gap.

- **Works today:** raw HTML authoring exists for exactly one type — html-format Pages, via the admin HTML editor
  (`server/inbound/admin-http/routes/pages/update-html.ts:127-133`, `pages.edit_html`, admin/owner only, stored
  unsanitized by design).
- **Same trust question as Pages:** any raw-HTML surface here would be admin/owner-only and unsanitized by design,
  same posture as `update-html.ts` today — not a new security decision, just inheriting the existing one.
- **Not now — owner deferred 2026-09-21.**

**Follow-up asks, same day, still deferred:**
- **Preserve authored inner children** (`<div data-embed-config='...'><p>text</p></div>` — owner expected the `<p>`
  inside the rendered output). Today it doesn't: `withInnerContentFinal` (`marker.ts:344-347`) rebuilds
  `<tag attrs-minus-marker>{resolved}</tag>`, discarding the authored inner; it currently survives only as the
  fallback when resolution returns `undefined` (`substituteMarkers`, `marker.ts:358-361`). Wrapper handling varies
  per type: `post`/`content` keep their wrapper (`WRAPPER_PRESERVING_EMBED_TYPES`, `html-embeds.ts:338`), `media`
  has its own branch, `widget` only when the author attributed it (`withElementKeptIfAttributed`, `marker.ts:496`),
  menus via `static-render.ts`'s `withInnerContent`; a bare widget marker still whole-element replaces. Open:
  where authored children go relative to resolved output; how that interacts with the fallback-on-missing reuse
  of the same children; the `<form>`-in-`<form>` / bare-`<li>`-needs-`<ul>` nesting hazards (`html-embeds.ts:322-336`).

**2026-09-22: owner confirms this is definitely wanted, scheduled for later.** Verified no migration
is needed — forms/menus/widgets are app-code unions, not DB schema, and their data is stored as
JSON-in-text columns.

## Active Working Items (merged from `TODO.md`, 2026-07-09)

### AW-3. Theme trust model + theme bundles — **DECIDED** (pointer)

- **AW-5b. Tier-3 JS-in-theme — LATER.** Framework-agnostic (Astro or Next); client-side islands
  under strict CSP, build-time compiled to static HTML + hydrated islands. **Blocked on the Tier-3
  isolation design (its own future ADR):** separate cookie-less origin + CSP `connect-src 'none'`
  (ADR-020 §6 amendment — same-origin theme JS can steal the admin session). Trust-based tier with
  an explicit "this runs JS on your site" consent step.

## LATER — Local Postgres in the desktop app via PGlite (owner, 2026-09-27; NOT now)

## LATER — Integrate workerd (Cloudflare's open-source isolate runtime) (owner, 2026-09-28)
One sandbox runtime that runs anywhere (Node, desktop, any server); Cloudflare's hosted "Dynamic Workers" are the same idea but Cloudflare-only. Cost: a native `workerd` binary in the desktop bundle. EmDash runs it as a sidecar on Node (`/Users/la/Programming/OSS-Repos/emdash/packages/workerd/src/sandbox/`). Uses, most valuable first:
1. **Site server functions** — small owner/assistant-written functions (form handler, webhook, chat proxy) run next to the site. Fixes the dead chat widget on static exports.
2. **Sandboxed site plugins** — see "Close the gaps where EmDash is ahead" #1.
3. **Assistant "code mode"** — the model writes one script that calls several tools, run in a sandbox: fewer round trips (see `@cloudflare/codemode`).
4. **Untrusted theme/embed code** — render custom template code or raw HTML/embeds server-side safely.
5. **Cloudflare deploy target** — local preview identical to production if Tovu adds deploy-to-Cloudflare.
6. **Multi-site hosting** — many sites as isolates in one process if Tovu is ever hosted for customers.
7. **Agent plugins with code** — sandbox them if agent plugins ever ship executable code.

## LATER — Public site search bar (owner, 2026-09-28; parked)
Plain keyword search for visitors (not AI). Verified choice: `minisearch` (no dependencies, runs in the browser, works on static exports). Rejected: `pagefind` (~115 MB native binaries in the desktop app). Open: where the box goes (header, /search page, or both). Details: `ADS-memory/reports/2026-09-28-build-vs-borrow-verified.md`.

## LATER — Per-domain general tools (owner, 2026-10-05; parked — "save the chat tool stuff for another time")
- Proposals: `development/assistant-prompts/general-tools-proposal.md` (Claude Opus 5.5, 48361d8a7) and `general-tools-proposal-codex.md` (Codex gpt-6.1-sol). Both: define each action once (Jini), generate the admin route + chat tool from it; per-domain action tables; vendors as category adapters.
- Owner decisions: approved per-domain tables; prototype on **comments**; publish (CMS) and deploy (DevOps) are **two** domains; resetting another user's password stays **out of chat**.
- Needs first (Jini): per-action read-only/risk, action name in audit log, per-action describe. Measure action-pick accuracy (≥95%) before collapsing to one id per domain.
- Also: secrets copy when the vendor token can't read values — read the value from the target app itself (as done by hand for TOVU_SITE_KEY on 2026-10-05), never fall back to the local site key.
- Testing the tools in chat: owner wants it, NOT now.

## MUCH LATER (owner 10-08: "not now at all"; needs design + S3/AWS testing) — Media in object storage, any host (owner, 2026-10-08: storage costs; deploy on Fly/Render/Railway, media elsewhere)
- EXISTS: S3-compatible BlobStorePort adapter `apps/website/src/features/media/blob-store.s3.ts` (aws4fetch SigV4; AWS S3, Cloudflare R2, Backblaze B2, Wasabi, MinIO), env-selected `TOVU_MEDIA_BLOB_STORE=s3`; private bucket, bytes proxied via `/m/...`; site backup notes media are excluded when s3.
- Owner 10-08: storage vendors should be PLUGINS (future: GCS, Azure Blob, NAS, …). Shape like deploy/resend: core keeps the BlobStorePort + local disk default; each vendor adapter ships in a first-party plugin via a "media storage" extension point. Guard: the ACTIVE storage plugin can't be disabled/removed until media is migrated off it.
- Gaps: (1) env-only config → admin + chat credential card (sealed), "media storage" as a category with vendor adapters; (2) no migration of existing local media (copy → verify sha → switch); (3) all bytes proxy through the app host (egress cost) → optional direct delivery (R2 zero egress, signed URLs, CDN/public bucket for public renditions); (4) generic adapter lives in Tovu → move into Jini next to the port; (5) optional first-party agent plugin with the know-how (which provider, bucket/key setup, failure meanings), like deploy.

## MUCH LATER (owner 10-08: "way too much to do now"; design, scheduling, S3/AWS testing) — Automatic database backups (owner, 2026-10-08)
- Today: site backup = consistent SQLite snapshot (online backup API via DbOpsPort.captureRestorePoint) + uploads/themes/plugins/settings + tovu-backup.json manifest, pushed to GitHub via the github plugin (features/site-backup); restore points before gated mutations. Appears on-demand only.
- Add: (1) automatic schedule; (2) object-storage target (S3/R2/B2, reuse the storage adapters/credential flow); (3) continuous replication option (Litestream-style WAL streaming, point-in-time restore); (4) retention (e.g. 24 hourly / 30 daily / 12 monthly); (5) encryption at rest; (6) one-click restore + periodic automated restore test; (7) media backup = bucket versioning/replication or include uploads when on local disk. 3-2-1 rule. DB is small (MB–hundreds of MB); media is the bulk.

## LATER — Second real site: rebuild plannie.com on Tovu (multi-site dogfood) (owner, 2026-10-08; parked, "not doing anything now")
- Recon + gap table: `ADS-memory/.local-artifacts/plannie-recon/REPORT.md` (Softr + Airtable marketplace for event planners; Tovu covers ~60%).
- Owner rule: build only ABSTRACT pieces that work for most sites (into Jini/Tovu core); anything Plannie-only lives under `sites/` with a paradigm for highly site-specific code. Calendly = a plugin (+ maybe a page / agent plugin).
- Generic gaps found: per-entry public pages for collection/custom-type entries; a visitor-facing filterable list widget (filters/search/paging); member sign-in/sign-up widget for themes; richer form fields (select, phone, URL, multi-select, file upload, multi-step); wiring plugin-contributed widgets + routes (declared in @jini-ai/plugins manifest, unwired).
- 8 open owner questions at the end of the report (profiles public?, ledger in Tovu?, Stripe outside?, Fillout vs forms, Google sign-in, Airtable migrate vs sync, member tiers vs operator roles, Jini-first?).
- Codex design draft 1 (widgets model, member sign-in w/ injectable providers+buttons+sealed credentials, filterable list, entry pages, forms v2, sites/ paradigm, build order): `ADS-memory/.local-artifacts/plannie-recon/WIDGETS-DESIGN-draft1.md` — awaiting owner critique.

## Later (far off, owner 2026-10-09): Maps plugin (Google first)
- Generic "maps" capability, Google Maps as the first provider adapter (same pattern as the chart-provider plugin; Mapbox/OSM can slot in later).
- Agent-plugin half: captures the Maps key via a chat credential card (per site), tools for geocode/places/"make a map of these places" (server-side keys stay server-side).
- Site half: a map block/widget rendered in the browser; the browser key is public by design, so the setup card tells the owner to restrict it to the site's domain in Google Cloud.
- Must be themeable (jini- classes + host CSS, block options like height/zoom/style) and installable by chat: "install the Google Maps plugin and put a map here" → install + insert the block in one approval.

## Priority 3.5-4 of 5 (owner 2026-11-07): generic admin builder, `@jini-ai/admin`. DO NOT BUILD YET
Extract what's generic in Tovu's admin (`apps/admin/src`, about 178,500 lines) so another app gets an admin by wiring. Contracts only: no imports of domains, no specific server, Tovu looks the same. Codex's read-only survey: ADS-memory/.local-artifacts/codex/2026-11-05-day/jobs-1106/admin-survey.md (results to be added here).
Survey result (Codex read-only, code not run; nothing built): Jini already has most of the builder. `@jini-ai/admin` 0.6.22, 26,587 lines: shell, panel registry, routes, transport, entity CRUD, with no fixed server or router. Tovu wires six of its modules; the media swap stays parked.
1. Notes app admin proof: 600-1,300 new lines. Needs an injectable field renderer (`EntityField` shows `text` as a single line). No CMS, assistant or desktop extraction needed.
2. Move 17,496 lines of domain screens out of `@jini-ai/admin` into their domains' opt-in `react` subfolders. Today they break the no-cross-domain rule (`admin/src/forms/field-settings.ts` imports CMS, `agent-plugins/models.ts` imports lifecycle types).
3. Tovu adopts the shell: 2-4k touched lines. Add `anyOfPermissions` for Tovu's any-of rule, more sidebar and layout options.
4. Posts, pages, entries, themes, media screens: 38,251 lines. Contracts first; split `lib/api.ts` (4,487 lines) by owner rather than moving it whole.
5. Remaining screens, then assistant (16,200) and native.
Scope: 182,453 TS/TSX lines, of which 65,887 are i18n/dictionary files, plus 16,788 CSS. Full job is comparable to or bigger than the server plan (22.8M tokens). Budgets: zero added requests per existing Tovu action; `AdminShell` rebuilds nav each render, so memoize. No second configuration language or workflow engine.
Details: ADS-memory/.local-artifacts/codex/2026-11-05-day/jobs-1106/admin-survey.md

## LOW, PARKED (owner 2026-11-13: "requires a lot more infrastructure"): Sign in with Google for admin + visitors
Default = a Tovu-run shared sign-in service (one Tovu Google client, Lovable-style); site-owned Google client = optional override. Report + 5 open owner decisions: `ADS-memory/.local-artifacts/reports/2026-11-13-google-signin-report.md` (local only). Check Google's API Services User Data Policy on shared clients before building.

## Tabled by owner: MCP steady connection for outside agents (2026-11-08)

- Goal: outside agents (Claude Code and others) connect to the open desktop app with zero user setup; no token for the user to find or wire up. On by default on desktop. Hosted sites undecided.
- Problem today: `Jini/packages/mcp/src/bin/serve.ts` is bound to one chat run, and the daemon refuses unknown runs.
- Design check: a standing run per site won't work. Use an app-owned connection: a launcher that re-reads connection details on every call, each app instance publishes its own record, and tools needing a person are refused immediately. See `ADS-memory/.local-artifacts/codex/2026-11-08/mcp-design-check.md`.
- Estimated size: 700-1,120 production lines and 1,040-1,700 test lines. Needs a check in the packaged app before it counts as working. No plan or code exists yet.

## LATER: Semgrep first run + triage (owner 2026-10-20: "leave it for later")
Config + custom rules are already in both integration branches (Jini 9fb71257, Tovu 4e0e764ff: `.semgrep/`, `quality:semgrep`, `quality:semgrep:test`, diff-aware report-only CI). Not yet run locally: `brew install semgrep` compiles from source on this macOS (OCaml → LLVM → Rust, hours) — killed 2026-10-20. When resumed: install via `pipx install semgrep` (prebuilt wheel), run `quality:semgrep:test` then `quality:semgrep` in both repos, triage like SonarJS. gitleaks: use the pinned, checksum-verified binary the Jini CI script downloads (no brew).

## Commerce — later (owner 2026-10-21: not now)
- [ ] PayPal provider plugin (L6b) — build after the Stripe plugin (L6a) is merged; use Stripe's conformance suite; needs PayPal sandbox keys.
- [ ] Donations consumer plugin (L9) — example consumer of PaymentsPort + outbox events; tax receipts live here (sequential, deductible).

## New-site password — proper fix LATER (owner 2026-10-22)
- [ ] For now (owner, ~10:15 AM PT): when "different admin password" is left blank, onboarding SHOWS the starter password so people messing around can sign in. Later: decide the real flow (require the field, or force a change-password step on first sign-in) — showing a shared default password is not OK for real/deployed sites. Context: bug-analysis A-3 (CreateSiteOnboarding.tsx ~313-320, DEFAULT_OWNER_PASSWORD).

## Commerce risk / geo / fraud-graph design pass — LATER (owner 2026-10-22: "I don't want to do that now")
- [ ] Design pass for commerce risk scoring, geo rules and the fraud graph (from the 10-21 commerce decisions: multi-DB + geo + fraud graph). Not started. Ask the owner before starting.

## Move remaining vendor code out of core into its plugins — BIG, later (owner 2026-10-22: "let's wait")
- [ ] Codex plugin audit (2026-10-22, `.cloud-coord/plugin-audit.md` on branch codex/nonui-2026-10-22, commit 46a03a47d) lists vendor code still in core: GitHub deploy provider (`features/deployments/providers/github.ts`, JWT/API/status mapping), closed GitHub/GitLab/Bitbucket list + credential union (`features/source-control/store.ts`, `types.ts`), hard-coded `github` staging dir (`commit-site.ts`), GitHub-only source selection (`composition/app.ts`), Cloudflare DNS-over-HTTPS resolver (`composition/domain-dns-adapters.ts`), plus earlier leftovers (FLY_* env reads, vendor search keywords, LiPay in core, Supabase options in admin/desktop). Owner rule: ALL vendor code/tests/workflow steps live in the plugin; core consumes generic declarations. Keep deploy-split-activation.ts / bundled-catalog.ts for the owner's own review.

## Email — PARKED (owner 2026-10-22 night: "let's not focus on email right now")
- The admin "Email is not set up" banner is unmounted while email is parked (2026-10-23). Re-mount MailStatusBanner in apps/admin/src/App.tsx when email resumes.
Email nav stays SOON until these land.
- [ ] Email senders phases 2–5 (plan: ADS-memory/.local-artifacts/codex/2026-10-22-email-sources-plan/PLAN.md + REVIEW.md): forms send their own emails (delivery binding + plan/freeze send), Email automations page, sign-in secret fields ({{code}}/{{sign_in_link}}/{{reset_link}}, no temp passwords), durable outbox (production sends no background mail until then — durableOutboxReady=false).
- [ ] Template {{fields}} have no data source until senders phase 2 (preview samples only).
- [ ] Senders phase 1 (Jini, jini-int codex/email-senders-p1 57fbd0d2): committed, untested, unreleased → Jini cloud test + release.
- [ ] Guided "Connect email" flow (SMTP under advanced) — Q18/25 suggestion.
- [ ] tovu.dev: save the Resend key ON tovu.dev itself (no localhost→prod key transfer), set a sender address, check Resend domain verification (needs full-access Resend connect or the Resend dashboard).
- [ ] LATER idea: encrypted key transfer localhost → production (owner: "not right now").

## Cookie Consent — THOROUGH TEST before it loses its SOON tag (owner 2026-10-22 night)

- [ ] LATER: browser-side banner for static sites.

## LOW PRIORITY / LATER: look at OpenUI (owner 2026-10-23: "I don't want to do it now")
- https://github.com/thesysdev/openui. Evaluate later, nothing scheduled.

## Added 2026-11-05 by tovu-23 (owner: keep as to-dos, not for today)
- Commerce geo + fraud checks: advisory only, location off by default, no raw IP. Job file cloud/jobs/geo-fraud.md on branch cloud-plans-1105, plan stages 6-7 of C-commerce-plan-result.md. Needs commerce merged first.
- Vibe-coded apps use Tovu as admin and backend: debate done (ADS-memory/.local-artifacts/swarm-consensus/runs/2026-11-05-vibe-apps-admin/). Next: Codex plan here, trim, build in cloud. Needs owner answers: admin at a separate address or /admin in the app; which real app first, Vite or Next.

## LATER — rest of the Tovu → Jini extraction (owner 2026-11-10: "save this list, we are gonna do this later")

Plan: ADS-memory/.local-artifacts/codex/2026-11-05-day/jobs-1106/portable-plugins-PLAN-v6.md (§9 lanes, §12 costs). Surveys: same folder, more-to-jini-recon.md and left-out-survey.md. Whole plan ≈ 19 cloud sessions, ~104 agents, ~22.8M tokens ≈ 30% of a week (16–46%). Each session needs the owner's OK with caps.
Done 11-05…11-10 (plugin lanes): F foundation, A plugin connect/key cards, H hosted MCP, L plugin runtime/tools/worker, C custom credentials/deploy ops/commerce cleanup.
Still to do:
- S — database code (~7k lines): taxonomy, navigation, entries, content types, identity (MFA, passkeys, recovery codes), trash, settings/tokens/origin, change sets/outbox/webhooks/form delivery, media, entry refs, memory bus.
- K — CMS tools (~7.3k): redirects, widgets, comments, SEO, taxonomy, trash, leftover CMS logic, webhook + form tools.
- U — users (~5.5k): members (domain + tools), API keys.
- T — theme engine (~8.5k), posts (~8.4k), newsletter (~5k; generic but no second user yet).
- Not in any lane yet (left-out survey): page rendering + routes (server/inbound ~55k, part movable), publishing engine (~11.8k), rest of theme feature (tools/previews/publish/assets ~5–6k), backups (~6.7k), per-domain table setup/migrations (~1.5–3k), source control, deploy config, site inspection, mail activity, publish trust (~2.5k).
- The 78 Jini package-to-package imports (owner rule: only @jini-ai/core). Codex plan: ADS-memory/.local-artifacts/codex/2026-11-10/xpkg-plan-result.md.
- Coverage: code moved into Jini kept its tests in Tovu (EXTRACT-COV, Tovu cloud/extract-cov cloud/reports/extract-cov.md): 81 Jini files under 100%, 34 at 0% in Jini's own suite.
- **[PRIORITY: MEDIUM-HIGH] [owner 2026-11-10] Assistant document reading — more formats (not now).** Today `library_read` reads md/txt/csv/json + PDF (unpdf) + .docx (mammoth) only. Add: .pptx, .xlsx, legacy .doc/.xls, .rtf, Apple Pages/Keynote/Numbers; suggested extras: OpenDocument (.odt/.ods/.odp), .epub, .html/.xml/.yaml/.tsv, emails (.eml/.msg); later/bigger: .ics/.vcf, .srt/.vtt, .zip contents, OCR (scanned PDFs, photos), audio/video transcription. Slice: Jini `packages/cms/src/media/plugins/document-text/` (one adapter file per format, like mammoth.ts/unpdf.ts) + `media/document-ingress.ts` content types + the tool description in `media/agent-tools.ts`; Tovu only declares the new dependencies (desktop packaging must ship them — DECLARE, never lazy-import). Effort: OOXML/ODF/epub/html/eml small (zip+XML); legacy .doc/.xls and Pages/Keynote/Numbers medium (binary/IWA; Apple files often carry a preview PDF to reuse); OCR/transcription large.
- ADMIN UI extraction (survey: ADS-memory/.local-artifacts/codex/2026-11-05-day/jobs-1106/admin-survey.md, not started): apps/admin is ~182k TS/TSX lines (~66k of it i18n dictionaries) + ~17k CSS. Jini already has @jini-ai/admin (shell, registry, routing, entity CRUD) — move domain screens to their owners' /react subpaths: posts 9.4k, pages 9.1k, themes 9.5k, plugins 11.6k (split the two plugin families), settings 8.5k, deploy 7.4k, media 5.9k, entries/collections 4.4k, forms 1.9k, SEO 1.6k, comments 1k, members 0.8k; shell/nav/auth/permissions/API client/theming; assistant dock ~16k → chat/react + ui. Jini admin itself holds ~17.5k lines of domain code that should move out of it. Notes app first needs only ~200–500 shared lines (injectable field renderer).
- DESKTOP extraction (survey: ADS-memory/.local-artifacts/codex/2026-11-10/desktop-survey.md): ~1/3 of the generic desktop layer is already in Jini (desktop-host 4.8k lines; Tovu reaches it via 818 lines of shims). apps/desktop is 36k src lines, mostly Tovu's multi-site product (stays); ~8–11k generic lines can move into EXISTING homes (desktop-host subpaths, sidecar, platform/fs, ui, chat) — no new desktop-* package. Rows: supervision 5.9k (move ~2.5–3.2k → sidecar; merge 3 overlapping launchers), registry 6.6k (move ~1.8–2.6k → platform/fs; split project-ipc.ts 1.9k first), renderer 6.2k + 2.3k CSS (move ~3–3.8k → ui; desktop doesn't use Jini's tab-strip yet), agent/chat 4.1k (move ~1.5–1.9k; blocked by Express-typed daemon/http). A second desktop app (Notes) needs ~600–1,100 lines: desktop-host/ipc, ./bridge subpath, packaging recipe, example. Order: (0) cut 16 relative imports into website/src (0.5 run) → (1) ipc + lifecycle (1) → (2) notes-desktop proof (1) → (3) supervision → (4) registry → (5) daemon Server contract + chat → (6) renderer (Opus + Chrome). ~7–9 Opus runs; steps 0–2 already make the kit reusable.
- ADMIN CORE / SITE-CHAT / SDK (survey: ADS-memory/.local-artifacts/codex/2026-11-10/admin-core-sdk-survey.md): mostly delete Tovu copies next to unused/half-used Jini versions.
  - @tovu/sdk FIRST (1 Opus session, ~600 lines): generic ABI (~240) → new `@jini-ai/plugins/sdk` subpath; resolver (124) → `@jini-ai/plugins/host/node`; Tovu keeps ~40-line host module (re-export + content.entry.beforeSave catalog). Traps: saved plugins declare sdkRange "^0.1.0" (keep ABI const "0.1.0"); resolver must point at the host module; keep both old specifiers as aliases; Dockerfile + desktop staging + dependency-cruiser change; packaged-desktop proof needed.
  - site-chat (public visitor widget): ~770 of 1,434 lines duplicate Jini chat embed (fetch-sse, session-store, react/embed); remixicon.css identical to @jini-ai/ui's. Jini needs a 90 s idle timeout + tool-confirmation directive UI (144 lines); ~520 lines of host config stay.
  - Admin shell: Jini AdminShell has no consumer; move ~800–1,000 lines of generic hooks then Tovu adopts it. Dedupe api.ts transport (~500, = Jini admin/core/transport), theme mechanics (372), permission gate (add `anyOfPermissions`; Jini is all-of). Roles screen (~2k + 1.5k i18n) → new `user-management/react/roles`. Assistant dock 8.6k: ~2.1k + ~0.7k i18n generic → chat/react|core; rest stays. features/ai-assistant (7.6k) stays.
  - OWNER DECIDED 2026-11-10: (1) INJECT the UI kit — Jini `*/react` packages must not import `@jini-ai/ui` directly (another host might bring Angular/another kit); (2) Tovu must use Jini's `admin/security` — retire Tovu's 8k security feature after porting any Tovu-only behavior into Jini.
- EXTRACTION INVENTORY METHOD (decided 11-10 after two canaries; reports ADS-memory/.local-artifacts/codex/2026-11-10/extract-canary.md + extract-canary-control.md): NO CBM (owner). Local script dossier per feature (rg imports/importers incl. inline import() both quote styles, Jini same-name exports, pass-through detection, comment-stripped literals) → Tier 0 script (~40%) / Tier 1 Sonnet (~30%) / Tier 2 Opus (~30%), one feature per cloud batch, leaf-first, hard caps. Hard rule: every DEDUPE claim diffs behaviour and checks one real implementer/caller. ~2,800 non-test files, ~6–7M tokens (≈8–10% week). NEXT: canary on features/vendor-credentials (source-control store.ts is blocked on it), then the full run, then a CI gate listing what may stay in Tovu.
- Restructure plan for the 78 cross-package pairs (do WITH the big refactor, not before; owner 2026-11-10): ADS-memory/.local-artifacts/codex/2026-11-10/xpkg-plan-result.md (28 batches; breaking Jini 0.7.x; Tovu wiring 430–770 lines). Opus second opinion: xpkg-plan-review.md (same folder). Start with the cheap, low-risk part (Codex batches 1–5):
  - Types to core: shared run/event/error/registry types (e.g. `RunAgentPayload`, `RelayedUserMessage` that daemon imports type-only from protocol) move to `@jini-ai/core/contracts/run|events|api-errors|registry`; protocol re-exports them (no consumer change), daemon imports from core. Same pattern as existing `core/contracts/oauth|mail`. Then small wire helpers, agent-markup builders, literal endpoint policy to core value subpaths.
  - Opus review (xpkg-plan-review.md): inventory exact (78 pairs / 689 sites); plan too big (~24–39k lines, ~40% for 16 non-tangle edges; no cycles today). Do phases 0–3: gate, delete forwarders + server preset (17 pairs), types + pure helpers to core (25 pairs), small ports → ~60 of 78 pairs gone, ~10–16k lines, 11–14 Opus runs. Then owner decides last ~16: strict injection (+10–17k, high risk) vs checker-enforced "leaf foundation" allow-list (ui-kit + platform fs/lock/process, ~2–4k). Do NOT move vendor adapters (Stripe/PostHog/Sentry/OTel/Langfuse) into domains (vendor rule) — only their contracts to core; no `<domain>/express` homes (no-specific-server rule). Owner must OK pure helpers living in core (plan-v6 R5.1 forbids runtime code there). One coordinated Jini 0.7.0; desktop staged-closure check per breaking batch.
  - OWNER DECISIONS 2026-11-10: (a) pure helpers MAY live in `@jini-ai/core` (overrides plan-v6 R5.1 for pure, side-effect-free code); (b) abstract Express out of core and most Jini packages — packages take a generic server interface by dependency injection (`{app: Server}` contract), never `express` types (matches 11-07 no-specific-server rule); (c) last ~16 pairs: Codex long-term answer (codex/2026-11-10/xpkg-longterm-result.md) = option C: domain→domain imports forbidden; filesystem/lock/process injected as small capability ports with ready-made opt-in runtime adapter packages (`@jini-ai/node`, `@jini-ai/workers`; capabilities only, never assembling services — not an umbrella); ONE exception: React entry points may import `@jini-ai/ui-kit/react` (ui-kit is itself the injected kit facade via KitProvider); checker enforces runtime closure (browser/Worker entries reach no Node built-ins), whole shipped surface, acyclic graph, declared deps, no optional-peer lazy loading. Cost after phases 0–3: ~5–9k more lines. Owner's goal: Jini for all sorts of software, max modular, no cheating. Awaiting owner pick. COORDINATOR RECOMMENDATION (11-10, for thousands of projects/engineers): STRICT, zero exceptions — no Jini package imports another except @jini-ai/core; every capability (fs, locks, process, server, storage, UI kit) injected; ergonomics come from opt-in runtime/framework ADAPTER packages (`@jini-ai/node`, `@jini-ai/workers`, kit/server adapters) that only implement capabilities and never assemble services. This is option C minus its ui-kit exception, consistent with the owner's 11-10 'UI kit is injected' decision. Cost ~10–17k lines after phases 0–3 (vs 5–9k for C). OWNER PICKED OPTION C (11-10, ~9:45 PM): "let's do the option C then, but we're not doing anything with it now" — i.e. Codex's C including the single React→`@jini-ai/ui-kit/react` exception (coordinator had recommended strict/no exception; owner chose C). Not started.
  - Coordinator's concern to decide first: whether type-only imports between genuinely layered packages (e.g. daemon→agent-runtime) may be an allowed exception instead of converting all 78 pairs to host-wired ports.
- **[LATER — owner 2026-11-10] SOFTWARE FACTORY agent plugin (iterate on it; not now).** A generic `software-factory` agent plugin: intake/triage → walkthrough (agent explains each issue in plain words, clusters duplicates, ranks by reach × severity) → reproduce locally (failing test first) → fix on a branch → PR → cloud CI + cross-model review → owner merges → update/close the issue. It takes an **issue-tracker contract** (list/get/search issues + PRs, comment, label, link PR, close), declared in `@jini-ai/core/contracts`, and the `github` agent plugin PROVIDES it (later GitLab/Linear/Jira) — the host wires them; plugins never import each other (same pattern as the source-control provider contract). v1 = skill + GitHub's MCP server for issue tools, run from the desktop/localhost chat; no Port-style platform. Guards: issue text is untrusted data (ask before running repro commands from it); security bugs never in public issues; agents open PRs, owner merges; caps on every run. Placeholder plugin made 11-10: Jini 92b616b10 on branch feat/software-factory-plugin (clone tovu-integration-clones/sf-jini, NOT pushed): 15 requirements + sources, maturity soon. Codex design answer: ADS-memory/.local-artifacts/codex/2026-11-10/sf-design/out/software-factory-design.md (agrees: v1 = skill + GitHub MCP; later `@jini-ai/core/contracts/issue-tracker` via existing createProviderRegistry; `extensions.jini.requires` already exists but is advisory only; reject cross-plugin tools/ folders). Research summary (factory minimums): intake/triage, spec + failing test, sandboxed build, independent verification, human merge, budget caps, traceable evidence, prod monitoring → issues, improvement loop.

## LATER (owner 2026-10-26 ~9:25 PM): export options pop-up
Export button opens a pop-up with choices: include raw media originals, include original themes, etc. Default export stays one media copy + original themes. Not now.

## ⭐ HIGH PRIORITY, NOT NOW (owner 2026-10-26 ~7:30 PM): monitoring build
Plans ready: ADS-memory/.local-artifacts/handoffs/2026-10-26-monitoring-plan-trimmed.md + Codex restorations ADS-memory/reports/2026-10-26-9e-trim-check/trim-check.md.
- /readyz health checks: db + disk (operational threshold, advisory) + frozen-daemon probe; keep Fly health semantics (503 only for critical).
- Symptom alerts: neutral alert-rule contract (rule data outside adapters) + failure counters at real write owners (posts incl. autosave, forms, publish), daemon unexpected restarts/stalls.
- Uptime: neutral uptime-probe contract; vendor plugin (Better Stack / Grafana Synthetic / UptimeRobot) later.
- Logs off-machine: log-export contract with a fixed safe-template allowlist; Loki plugin later; Sentry recent lines.
- Source maps (incl. browser relay carrying bundle identity) + deploy markers in CI.
- Vendor integrations (Better Stack, Loki, Grafana alert rules) = plugins AFTER the contracts. Owner: build so they can be added later.

## HIGH PRIORITY, LATER (owner 2026-11-06: "high priority to-dos for later", not now)
- Commerce: finish review of unread money files (job cloud/jobs/commerce-rest.md on cloud-plans-1105, save before cleanup), Stripe test-account pass, payment-return fallback page, PostgreSQL settlement worker proof, geo + fraud.
- Vibe-coded apps: Tovu's admin does everything. Owner decisions 11-06: Vite and Next both; capability names are permanent IDs with changeable labels. Open: which real app first; admin at its own address or /admin in the app. Debate: ADS-memory/.local-artifacts/swarm-consensus/runs/2026-11-05-vibe-apps-admin/.
- Vibe-coded apps, owner idea 11-06 (recommended, not yet confirmed): all Tovu settings live in one prop, `<TovuElement data-embed-config={{ capability: "forms", slug: "contact" }} className style />`; everything else is regular HTML on the rendered div. Same attribute name as the plain div. Goal: no naming conflicts, no naming confusion. Open: `form` vs `forms` naming across elements and capability IDs.
- Vibe-coded apps, client names, owner 11-06: drop generic `call`. Decided: getTovu(id, args) reads, sendTovu(id, args) writes, useTovu stays as the React hook because React requires the `use` prefix. Proposed: rename other generic client names the same way (invalidate to refreshTovu, mount to mountTovu). Each capability is declared read or write; getTovu refuses a write capability.

## LATER (owner 2026-10-29): relicense Tovu so nobody can resell it as paid hosting
Today Tovu + all 36 @jini-ai packages are Apache-2.0, which lets anyone run Tovu as a paid hosting service. Pick one for the Tovu app (apps/, desktop): **FSL-1.1-Apache-2.0** (Sentry model: no competing hosted service; each version turns Apache after 2 yrs) or **AGPL-3.0** (hosted forks must publish their changes; doesn't stop resale). Keep @jini-ai npm packages Apache so other devs adopt the engine. Owner is sole author (no outside contributors), so relicensing is allowed; already-published versions stay Apache forever. Keep Jini NOTICE (Open Design, Apache-2.0) attribution. Update LICENSE, package.json "license", README badge. Ship before any public launch.

## LATER (owner 10-31): media descriptions for semantic search
- [ ] Whenever an agent creates, imports or sees an image, it also writes a plain-language **description** of what the image shows, so search (incl. semantic search) can find it. Media has `alt` + `caption` today but no description field — add one (ADR-066 TS migration) or decide caption is enough; agent tools (media import/generate/view_image) fill it; search indexes it; owner can edit it in Media. **combine-20:** `description` field + Library search haystack DONE (J `120139942`, T `78b0be2af`); agent-written descriptions still open. **b-g5b 11-25:** P10-M5: `media.description` stored (migration 0046), editable (blank clears), accepted by import/generate tools and PATCH, view-image names the write tool and never writes, public images indexed by description in site search. Left: automatic description on create/import.
- [ ] Videos: same idea, harder — describe from stills/key frames (and transcript if any). Later.

- 11-01 owner: REDO the demo reel later — the reel itself is good, but the sites/website UI shown in it looks awful; re-record once the site UI is better. (Blur of client names: owner says not needed.)

## P10 G7 owner decisions — bt-dec-b (2026-11-24, owner 11-23 "approve all recs")

- [ ] **(LOW PRIORITY, owner 2026-11-24 — do not plan yet) Page editor: send a selected block to the AI.** Highlight text or select a block, then right-click (or a toolbar "Ask AI" button) → "Send to AI chat" or a small prompt box right there ("make the font twice as big", "cut to 2 sentences"). The selected block (exact element ref + HTML + styles, maybe a small screenshot) goes to the existing assistant; one agent tool edits ONLY that block through the GrapesJS API (editor.getSelected / toHTML / setStyle), with before/after preview + undo, then normal Save. Off-the-shelf looked at: GrapesJS Studio SDK AI Chat (commercial, own AI calls), @silexlabs/grapesjs-ai-copilot (OSS, prompt can include the selection — read for prompt ideas), Onlook (separate React editor). Rec: thin glue on our own agent, not a vendor plugin. Est. ~1–2 days.

- [ ] **(LOW PRIORITY, owner 2026-11-24 — not now; maybe its own package later with adapters for AG-UI / future protocols; maintenance cost noted) Standalone chat UI package `@jini-ai/chat-ui`** — our own AG-UI-native package, borrowing assistant-ui ideas, not its code (assistant-ui hard-depends on assistant-cloud → breaks vendor-neutral). Start with the low-risk split of `@jini-ai/chat` UI from server/store (option C, ~4–6 agent-days, one change, no re-export shells), then go headless in stages. Prereq for any option: upgrade `@ag-ui/*` from 0.0.58 to ^1.0.3 (AG-UI is 1.0). After P6-T4: 1-day throwaway check of assistant-ui `react-ag-ui` against `/api/admin/v1/assistant/ag-ui-run` (answers the parked "side by side" question). Report: `ADS-memory/reports/2026-11-24-assistant-ui-standalone-chat.md`.

## LATER (owner 2026-11-26: "skip commerce right now, put it on todos for much later"): commerce coverage
- merge-28 full coverage: Jini commerce 17.89% lines / 91.18% branches / 69.43% functions (96 files, 65 at 0%; biggest: payments/ledger repo.memory.ts + repo.sql.ts, payments/accounting/apply-evidence.ts). Report: Tovu `integ/merge-28-2026-11-26` cloud-results/merge-28-coverage.md + coverage-28/jini.tsv.
- Excluded from the current gap-closing rounds on purpose. Still planned code: never excluded from coverage, never cut (10-28 rule stands).
