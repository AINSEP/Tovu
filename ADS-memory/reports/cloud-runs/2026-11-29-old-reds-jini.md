# Run log — old reds, TARGET=jini

## 2026-11-30T07:01:14Z — STARTED

Jini checkout: OK, branch fix/old-reds-jini from origin/main @ 8730901cddf6a312c4409385fddefdbe220de236.
Tovu checkout: OK, fix/old-reds-tovu @ 55815342e1bba1901294c91dd5f7fff05b9001d5 (log worktree /home/user/tovu-log; main Tovu checkout detached so the worktree can hold the branch).
Next: install Node 24 + pnpm, build Jini, run script tests + pnpm -r test to re-derive the failing list.

## 2026-11-30T07:15:18Z — PROGRESS

Setup OK: Node v24.22.3, pnpm install OK, pnpm --no-bail -r build exit 0. Script vitest (scripts/__tests__): 11 failed files / 59 passed — matches CI log count. 4 of them are 5s/10s timeouts (likely load-only; will re-run with longer timeout). pnpm -r test running in background.

## 2026-11-30T07:17:23Z — PROGRESS

Dispatched 2 subagents on scripts/__tests__ (disjoint files):
- Group A: check-package-layers.injection, extract-s3-source-contracts, optional-peer-contract, plugin-release-consistency, check-why-comments (vitest "No test suite found" — node:test file), connection-card.packed.
- Group B: 4 real-tree-scan timeouts (check-env-access, check-error-disclosure-callers, fetch-query-isolation, leaf-import-closures — all pass with 120s timeout) + coupling-isolation (hook timeout masking 5 real reachability-set assertion failures).
Workspace run (pnpm -r --no-bail test) still in progress; failures so far: agent-runtime loads-without-integrations (6), core provider-neutral (3), db loads-without-driver (2), http-kit http-error-log-redaction (1), integrations vault-adapter (1), plugin-fixture-provider package.test (1).

## 2026-11-30T07:20:57Z — PROGRESS

FAILURE (env/runner): `timeout 900 pnpm -r --no-bail test` hit the 900s timeout: only 32 of the packages started; chat and cms were cut off (cms showed many [pglite] tests at 5–9s => load timeouts while 2 subagents also ran tests). NOT RUN: admin, agent-plugins, commerce, daemon, devops, mcp, node-adapters, provider-plugins, search, server, user-management + examples/*. Re-running those + chat + cms serially per package in background (900s each).
Completed packages with failures: agent-runtime, core, db, http-kit, integrations, plugin-fixture-provider (1 file each) -> dispatched Group C subagent (also asked to check CI-known: '0.7.2' pin, newsletter lists-subscriptions.bug-1128b, contribution-contracts).

## 2026-11-30T07:24:40Z — PROGRESS

Group B DONE (subagent report; SHAs 14787d5794 timeouts, 6c29384919 coupling-isolation on fix/old-reds-jini).
FIXED (test-side, no prod code): 4 real-tree-scan timeouts -> per-test 120s timeout with why-comment (same convention as check-runtime-cycles/optional-peer-contract); coupling-isolation: beforeAll + 2 scans 120s, and 5 reachability-set expectations updated — each growth traced to a deliberate commit (5f12a2970, 9a2bcb954, 1ff48eb52, de09c6ed1, 8fb8073b5, 1945f053c, af2389793); plus 1 extra test retitled/re-asserted after 980ccb89b moved ui-kit to devDeps. 44/44 pass. REAL BUG 0, ENV-ONLY 0.
Concern for owner review: coupling-isolation expected lists grew substantially (command 12->33, process 21->61, proxy-env 8->25, model-discovery 4->23 files). Subagent says all core-internal, no new external deps; worth a human glance.
Counts so far: fixed 10 / env-only 0 / real-bug 0.

## 2026-11-30T07:27:52Z — PROGRESS

Group A DONE (subagent; SHAs a6f5a044b, fcafa7ad6, 78631b5db8, a067117c14, 099cb7c73f, d9cebb8b30). 6/6 files green (121/121).
- check-package-layers.injection: FIXED (code) — admin email.css now reads new --jini-admin-site-preview-bg token declared in admin theme.
- extract-s3-source-contracts F3/F5: FIXED (test) — changeset consumed by 0.7.0 release (assert CHANGELOG instead); lexical peers removed deliberately in 0bf610e759.
- optional-peer-contract (3 tests): FIXED (test+manifests) — smol-toml moved daemon->agent-runtime (688e593bb9); 8 manifests' jini.optionalPeers subpath texts updated to subpaths that actually reach the peer; cms self-name imports ignored.
- plugin-release-consistency: FIXED (test) — update-plan moved lifecycle/ -> core/.
- check-why-comments.test.mjs: FIXED (config) — added to root vitest.config.ts exclude beside sibling node:test files (passes 22/22 under node --test).
- connection-card.packed: FIXED (test) — consumer script updated to deliverSurfaceCallback's new Response/scheduler/signal API (4125c09280). Not env-only.
Concern: optional-peer audit does not count `react` for JSX-only .tsx components, so some new optionalPeers texts name .hooks subpaths rather than the component subpaths consumers import. Possible audit gap — owner review. No changesets added for manifest text edits.
Counts: fixed 21 (all scripts/__tests__ files now green) / env-only 0 / real-bug 0.

## 2026-11-30T07:29:13Z — PROGRESS

test:scripts:node (local, Tovu sibling present): 51 tests, 3 fail — all in scripts/__tests__/integration/infra-retirement.integration.test.ts. In CI the whole file failed in 545ms (no Tovu sibling checkout there; file-level crash).
REAL BUG (owner decision, left red): infra-retirement.integration.test.ts :: "Tovu consumers have no imports…", "Tovu consumer manifests have no dependency…", "j05 final state removes the infra workspace…" — file header says it is "deliberately RED by design" until the infra shim release + outbox ownership handoff are resolved; Tovu still imports @jini-ai/infra/events/memory-bus in apps/website tests. Not touching it. Secondary note: in CI it reads ../Tovu which does not exist, so it errors at file level rather than giving the readable assertion.
packages/chat passes when run alone (its failure in the parallel run was the 900s cut-off).

## 2026-11-30T07:29:51Z — PROGRESS

Group C DONE (subagent; SHAs cc47f27934, fd96e8a3c4, 1d04710230, 7ff98c9e9d, 822bc7c1c7, 2f6265ba4c, f9c734caae, 149970174b).
- agent-runtime loads-without-integrations: FIXED (test) — fixture hard-coded 4 deps; smol-toml dependency missing; now copies all declared deps except integrations. 17/17.
- core provider-neutral (3): FIXED (code+test) — WIP d1508b36a0 re-added openai/dall-e/gpt keywords to core metadata (undoing 48d76b8660); removed. site-guide probe now passes productName.
- db loads-without-driver (2): FIXED (code+test) — restored export authorizeDestinationVaultContext (dropped by untested WIP 37eabd5cd0, still in api-baseline => breaking removal); added missing typesVersions for ./site/tool-registrations.
- http-kit http-error-log-redaction: FIXED (test guard) — accept core Logger shape logger.error({message},{error}) as check-log-safety already does; 4 new must-fail cases added.
- integrations vault-adapter: FIXED (test) — re-open-before-put deliberately limited to rotate/copy-overwrite (f8964b7067).
- plugin-fixture-provider package.test: FIXED (test) — stale version pin 0.6.19 -> 0.7.2.
- cms forms package-boundary ('0.7.2' vs '0.7.3-next.3'): FIXED (test) — prerelease -next.N bumps write no CHANGELOG heading; prerelease now requires newest heading < base version, stable still exact.
- examples/neutral-host contribution-contracts (0 >= 27): FIXED (test) — plugin files renamed tovu-*.json -> jini-*.json in d9c625e6d7.
- REAL BUG: packages/user-management/src/newsletter/__tests__/lists-subscriptions.bug-1128b.test.ts :: Q-JB03-3, Q-JB03-4 — newsletter list/subscription SQL saves have no compare-and-set; stale read overwrites newer write. Needs owner concurrency-port decision.
Counts: fixed 34 test-cases-ish across 22 files / env-only 0 / real-bug 2 files (infra-retirement 3 tests, newsletter 2 tests).
Remaining: serial per-package run (cms in progress; then admin, agent-plugins, commerce, daemon, devops, mcp, node-adapters, provider-plugins, search, server, user-management, examples/*); CI-known neutral-host EACCES, minimal-host health-boot, 2 e2e layout tests.

## 2026-11-30T07:42:13Z — PROGRESS

Group D (cms) DONE (subagent; SHAs 8a2c08663f, b4400bb98e).
- universal-entries.boundary "no CMS universal entry reaches a Node builtin": FIXED (code) — real leak: universal entries reached media/document-ingress -> jsdom (via 6b20136635 + untested wip 11-25). Pure naming rules split into media/document-types.ts; two site entries import specific files not the media barrel; 3 entries that genuinely sanitize SVG via jsdom relabelled universal -> node in cms package.json. Test walk cached (35s -> ~3s), 30s timeout like subpath-isolation.contract. tsc clean.
- forms create-tables.reference (pglite): FIXED (test) — 2 PGlite boots, 20s timeout like sibling pglite tests.
- REAL BUG: packages/cms/src/publish/content/__tests__/sql-baseline-repo.bug-1128b.test.ts :: Q-JB02-8 — baseline write is unconditional, table has no version column; CAS needs port-contract/version-column decision (Tovu has its own sqlite adapter of the same port).
- cms forms package-boundary: already green after f9c734caae.
Concern: relabelling 3 cms subpaths universal->node is a consumer-visible manifest metadata change; owner should glance.

## 2026-11-30T07:43:15Z — PROGRESS

Serial per-package run so far: exit 0 for chat, admin, agent-plugins, commerce, daemon, devops, mcp, node-adapters, search, server. exit 1: cms (handled, Group D), user-management (only the known newsletter REAL BUG), provider-plugins (9 tests / 7 files). examples/* still running.
Dispatched Group E: provider-plugins — 4 observability OTel/Sentry 5s timeouts + 5 distribution tests now seeing runtime deps {@jini-ai/core, @jini-ai/protocol ^0.7.3-next.3}.
Dispatched Group F: CI-only reds that do not reproduce as root here — EACCES unlink in sealed package-store temp cleanup (examples/neutral-host 8 tests, agent-plugins y5m-plugin-memory + memory.integration; CI runs non-root), health-boot `pnpm pack --json` stdout polluted by prepack output (JSON.parse at scripts/lib/pack-jini-packages.ts:165), reference-web e2e "Cannot find package 'playwright'".
ASSUMPTION: agent-plugins tests passing locally as root does not clear them; treated as real non-root failures.

## 2026-11-30T07:45:25Z — PROGRESS

Serial run finished. examples: neutral-host/nlweb-demo/notes-app/reference-desktop pass (as root); minimal-host health-boot fails locally too (same pack JSON parse); reference-web: 3 node:test e2e tests fail on missing 'playwright' package (chat-layout, composer-hit-targets, settings stylesheet). All already in Group F scope. Work list is now complete: everything outstanding is in Groups E and F.

## 2026-11-30T07:48:08Z — PROGRESS

Group E (provider-plugins) DONE (SHAs c36d572bd3, 31dae5673f). 9/9 FIXED, test-only, no timeouts raised.
- observability-opentelemetry (3) + observability-sentry (1): cause = tests injecting in-memory spanProcessors still got a real OTLP metric reader aimed at fake endpoints; dispose flush + retry backoff cost 5–9s/test. Test wrappers now default metricReaders: [] (adapter's own no-metrics switch). 71/71 in ~7s, 25/25 in 0.6s.
- 5 distribution tests: stale — @jini-ai/core + protocol are deliberate peerDependencies (8cff6fb196, dcfe6d0184, 73ab131069; same as HOST_SUPPLIED_PEERS in artifact.integration). Tests now require dependencies/optional/bundled empty AND peerDependencies exactly {core,protocol: ^version}.

## 2026-11-30T07:51:10Z — PROGRESS

Group F DONE (SHAs 632266cb9b, a69ec00ca8, ff45f64bf1).
- EACCES teardown (neutral-host 8 tests, agent-plugins y5m-plugin-memory + memory.integration): FIXED (test) — reproduced as `nobody`; sealed plugin store is read-only by design, product removal already restores write bits; tests now use removeDirectoryTree / existing forceRemove fixture. Pass as nobody.
- health-boot: FIXED (code) — scripts/lib/pack-jini-packages.ts parsePnpmPackJson tolerates prepack stdout before the JSON; new unit test 3/3; health-boot 2/2 (164s).
- reference-web e2e chat-layout (2) + composer-hit-targets (1): ENV-ONLY in workspace CI (no Playwright/browser there) — new e2e/browser-host.mjs skips with a named reason; JINI_REQUIRE_BROWSER_TESTS=1 makes absence a failure. With a real browser here, 3/3 pass after fixing stale composer-hit-targets fixture (UiKitProvider root since 11-16; Send button now shown while running).
Concern: packing @jini-ai/plugin-catalog regenerates tracked packages/plugin-catalog/catalog.json with a diff (left unchanged by us) — prepack output drifts from the committed catalog; owner should look.
Next: full verification pass (scripts vitest + node, all touched packages serially, pnpm guard, pnpm typecheck).

## 2026-11-30T07:56:58Z — PROGRESS

Verification pass: rebuild exit 0. FAILURE pnpm guard exit 1 — 1 violation: R6-internal-leak packages/plugins/src/host/__tests__/unit/capability-tools.extract-s6.unit.test.ts value-imports @jini-ai/core/composition outside packages/daemon. Pre-existing on origin/main (file from ad0ea4298a, untouched by this branch); not a failing test in scope, left for owner. Typecheck/tests running.

## 2026-11-30T08:02:15Z — PROGRESS

Verification: typecheck exit 0; scripts vitest exit 0 (all 70 files green); test:scripts:node 48/51 — only the 3 infra-retirement REAL BUG tests (deliberately red). Per-package re-runs in progress.

## 2026-11-30T08:21:47Z — DONE

Verification pass on fix/old-reds-jini @ ff45f64bf1 (after full rebuild): typecheck 0; scripts vitest 0 (70/70 files); test:scripts:node 48/51 (3 = infra-retirement REAL BUG); packages agent-runtime, core, db, http-kit, integrations, plugin-fixture-provider, provider-plugins, agent-plugins, admin: exit 0; cms 1 failed / 10988 passed (Q-JB02-8 REAL BUG); user-management only newsletter REAL BUG; examples neutral-host, minimal-host (health-boot), reference-web (e2e 3/3 with browser): exit 0. Working tree clean. Nothing pushed to main.

Branch: fix/old-reds-jini (Jini), 23 commits on origin/main, head ff45f64bf1: a6f5a044b2 fcafa7ad67 78631b5db8 a067117c14 2f6265ba4c 822bc7c1c7 7ff98c9e9d 14787d5794 6c29384919 fd96e8a3c4 099cb7c73f 1d04710230 d9cebb8b30 cc47f27934 149970174b f9c734caae 8a2c08663f b4400bb98e c36d572bd3 632266cb9b 31dae5673f a69ec00ca8 ff45f64bf1.

FIXED (by file): scripts/__tests__: check-env-access, check-error-disclosure-callers, fetch-query-isolation, leaf-import-closures, coupling-isolation (+1 extra test), check-package-layers.injection (code: admin css token), extract-s3-source-contracts (2), optional-peer-contract (3; manifests), plugin-release-consistency, check-why-comments (vitest exclude), connection-card.packed. Packages: agent-runtime loads-without-integrations (11), core provider-neutral (3; code), db loads-without-driver (2; code: restored export), http-kit http-error-log-redaction, integrations vault-adapter, plugin-fixture-provider package.test, cms-forms package-boundary ('0.7.2' pin), cms universal-entries.boundary (code: jsdom leak), cms create-tables.reference, provider-plugins observability-opentelemetry (3) + observability-sentry (1) + 5 distribution tests, agent-plugins y5m-plugin-memory + memory.integration (non-root EACCES), examples/neutral-host neutral-host (8) + contribution-contracts, examples/minimal-host health-boot (code: pack JSON parse), reference-web composer-hit-targets fixture.

ENV-ONLY: examples/reference-web e2e chat-layout (2) + composer-hit-targets (1) — skip with named reason when Playwright/browser absent (CI workspace job); pass 3/3 with a browser; JINI_REQUIRE_BROWSER_TESTS=1 forces them.

REAL BUG (left red, need owner decision):
- scripts/__tests__/integration/infra-retirement.integration.test.ts :: 3 tests — deliberately red until infra shim release + outbox handoff; Tovu still imports @jini-ai/infra/events/memory-bus. In CI also crashes at file level (no ../Tovu checkout).
- packages/user-management/src/newsletter/__tests__/lists-subscriptions.bug-1128b.test.ts :: Q-JB03-3, Q-JB03-4 — newsletter list/subscription saves have no compare-and-set.
- packages/cms/src/publish/content/__tests__/sql-baseline-repo.bug-1128b.test.ts :: Q-JB02-8 — baseline upsert unconditional, no version column; port-contract decision (Tovu has a sibling sqlite adapter).

NOT REACHED: none.

Concerns for owner:
1. pnpm guard fails (pre-existing on main): R6-internal-leak packages/plugins/src/host/__tests__/unit/capability-tools.extract-s6.unit.test.ts (from ad0ea4298a).
2. coupling-isolation expected owner sets grew a lot (command 12->33, process 21->61, proxy-env 8->25, model-discovery 4->23); traced to deliberate commits but worth a glance.
3. 3 cms subpaths relabelled universal->node in cms package.json (they really use jsdom) — consumer-visible metadata.
4. optional-peer audit ignores react for JSX-only .tsx; some new optionalPeers texts name .hooks subpaths.
5. Packing @jini-ai/plugin-catalog regenerates tracked catalog.json with a diff.
6. No changesets added for manifest text edits.
Two untested WIP commits (d1508b36a0, 37eabd5cd0) were the cause of real regressions (vendor names in core; dropped public db export).
