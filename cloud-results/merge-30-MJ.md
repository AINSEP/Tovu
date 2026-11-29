PARTIAL run MJ | merged 40/40 | quality items kept 315 reverted 1 | triage CONFIRMED 26 fixed 20 NOT-A-BUG 29 | files 100% 6222/6891 | EXCEPTION 11 | REFACTOR 111 | BUG 4 | GAP left 536

# merge-30 run MJ (Jini)

PARTIAL because 536 files below 100/100/100 still have unclassified gaps (the GAP loop ran until the 2 h 30 dispatch stop). Everything else in the brief is done. Coverage went from 6038/6890 files at 100/100/100 (first sweep after the merge) to 6222/6891. Triage counts: 22 lane bug tests + 4 Q-JB03 CONFIRMED (20 fixed, 6 left red with proposed fixes). NOT-A-BUG 29 = Q-JB03 candidates with no test; no lane test turned out NOT-A-BUG. BUG 4 = the coverage-found bug rows in the ledger (2 fixed, 2 open); 2 more open bugs (srcset, vault verify) are reds classified pre-existing in the test table.

- Start 2026-11-28 23:58 UTC (run-start 1795907882); end ~2026-11-29 02:50 UTC. Subagents run in total: 26 (1 Sonnet call-shape fixer, 1 Q-JB03 triage, 2 bug-test, 1 over-engineering review, 4 failure triage, 17 coverage gap-fill). Never more than 4 at once.
- Integ: Jini `integ/merge-30-2026-11-28` @ **ec2029ce6 (ec2029ce6124cea0a4c6c0b89f172a0f053e1d46)** (pushed). 612 non-merge commits on top of merge-28.
- gitleaks is not installed: every staged diff the coordinator committed was reviewed by eye; subagent commits are test files plus the small fixes listed below (short low-entropy fakes only). Nothing secret-like was seen.
- Typecheck: `pnpm -r build` was red after the merges (≈90 TS errors, all in newly merged coverage tests calling pre-quality signatures, plus 2 Q-J04 production type slips and 3 union-merge brace/import errors) and was driven to clean per package (build3 found 4 more test-only errors introduced by gap tests; fixed in 1198fc227). After that every agent ran `tsc --noEmit` in its package before each commit. A final whole-repo `pnpm -r build` was NOT re-run after the last gap commits (time); per-package tsc was clean for every package touched.

## Conflicts and how they were resolved
- 3 coverage branches conflicted with earlier coverage branches in test files only (Routines.test.tsx, y5-dock.test.tsx, host-tool-inputs.unit.test.ts) plus 4 auto-unioned test files (cms settings writes, forms tool-registrations, html-recording-revert, y5-post-bindings): kept both sides, deduped imports, no duplicate titles; two union closers had to be restored by hand (62ade9aa).
- `fix/bugs-1128`: 35 conflicts. 31 production files: the coverage branches and fix/bugs had fixed the SAME bug twice (e.g. unique-id fixed-width base36, activation-polling handled rejection) — took the fix/bugs (cloud-tested) version. 4 test files (cms forms/media publish-content, media provider-credential-vault, db database-recovery): both sides had fixed the same stale fixture; kept the coverage side (superset) and unioned imports; no assertion dropped (db: all kind assertions present on both sides).
- Doubled fixes that auto-merged silently (same bug, both versions present) were found by diffing against fix/bugs and removed: admin page-editor-workspace preflushed ref (duplicate declaration), email template editor double setPreview, db journal-repo duplicate `where site_id`, dead `hasAuthoredOgImage` (51f98599). Two coverage tests pinned the coverage branch's error text; restored those texts (de83e2302: db RESTORE_CONFIRM_MALFORMED, desktop-host "Log message could not be serialized").
- `codex/quality-1128`: 1 conflict, commit-site.mjs — quality had moved readJsonBody/providerErrorMessage to module scope already carrying the fix; took the quality shape.
- Merge clash (no textual conflict): user-management newsletter delivery tests `vi.mock`ed the package specifier (dist) after fix/bugs made the unit import relative — mock paths restored (4cb3476a3).

## Quality reverts
- `packages/cookie-consent/src/client/runtime.ts` (Q-J03 `createCookieConsent` split): the browser bundle went to 4833 B gzip, over its 4672 B budget (build-client.mjs). Reverted to pre-quality (4637 B). No budget edit. createCookieConsent stays 133 lines (listed item not done).
- No other item reverted. Red tests traced to quality: none (all reds were pre-existing, merge clashes, or this run's own fixes — see table).
- Not split, by reason: `agent-runtime/src/skills/web-clone/scripts/recon-site.mjs` collectSignals (260 lines) is a Playwright `page.evaluate` callback that is serialized and must stay self-contained.

## Over-engineering review (Phase 2.2)
- Quality diff production LOC before review: **+5127 / -3594** (286 files, commerce excluded, tests/md excluded).
- Review: **+45 / -31** (10 commits 58082ed7..02734165), plus the runtime.ts revert. Forwarding helpers removed: none — an AST scan found 4 one-statement wrappers, all adapting positional callbacks/ports to the owner's object-arg convention (inlining them = reverting the convention). No do-nothing factories.
- eslint (repo rules: complexity 10, sonarjs cognitive 10, max-lines-per-function 50) on the 286 changed files: fixed complexity 11 in cms `sealNewProviderKeys` and `resolveWidgetInstances`, diagnostics `sampleDom` (helper kept inside the serialized fn), agent-runtime visual-diff cognitive 13; removed unused imports/vars left by the lanes (6 files). Kept on purpose: rest-destructure key strips (`_prior*`, `_basis`). Remaining over-limit: recon-site collectSignals (above), cookie-consent createCookieConsent (reverted, budget).
- Production LOC after review ≈ +5172 / -3625 for the quality diff (arithmetic: before + review; the runtime.ts revert removes another ~+130/-77 of it).

## Bug table (Phase 3 + Q-JB03)
id | file | verdict | reason | prod LOC
---|---|---|---|---
| Q-JB01-1 | admin TermPicker.unit | CONFIRMED-fixed | termListView left no room for search matches once 100 pinned terms filled the list | +3/-1 |
| Q-JB02-2 | cms content-types sql.repo.dialects | CONFIRMED-fixed | updateContentTypeFields checked version on an unlocked read; re-checked inside tx | +16/-6 |
| Q-JB04-4 | cms forms delivery-status-limits | CONFIRMED-fixed | scrubPurged wrote failed from stale read; UPDATE re-checks status | +9/-5 |
| Q-JB02-6 | cms posts search-index.postgres | CONFIRMED-fixed | backfill read unindexed posts without lock; FOR UPDATE on Postgres | +3/-0 |
| Q-JB02-5 | cms posts y5-post-repo | CONFIRMED-fixed | unversioned updatePost upsert resurrected a post trashed during before-save hook; re-read in tx, throw not-found | +6/-0 |
| Q-JB02-8 | cms publish sql-baseline-repo | CONFIRMED-red | delayed import's baseline upsert replaces newer run's baseline; no ordering key. Proposed: landed-version column + conditional upsert, or same-tx destination hash check | 0 |
| Q-JB02-9 | cms transfer sql-backstop-audit-repo | CONFIRMED-fixed | duplicate send's pending/failure save overwrote success receipt; DO UPDATE skips settled rows | +3/-0 |
| Q-JB04-15 | cms seo settings.unit | CONFIRMED-fixed | setSeoSettings committed keys separately; one repo tx with skipTransaction | +26/-22 |
| Q-JB04-6 | cms taxonomy rename-atomicity | CONFIRMED-red | renameTerm builds new row from narrow findById, resetting parent/status. Proposed: ImportableTermRepoPort findByIdFull in RenameTermRequired.deps.terms (breaks ~10 fakes) | 0 |
| Q-JB01-9 | cms trash marker-adapters | CONFIRMED-fixed | trash restore re-enabled a 501st wildcard redirect past cap; unhide throws RedirectValidationError | +15/-0 |
| Q-JB01-13 | daemon read-only-tools | CONFIRMED-fixed | search fetched only as many hits as live tools; retired ids pushed live tools past limit; keeps fetching | +13/-5 |
| Q-JB01-29 | devops share-retention | CONFIRMED-fixed | EBUSY zip stayed first, every bounded sweep retried it; resume after last tried | +8/-2 |
| Q-JB04-20 | devops deploy/tool | CONFIRMED-fixed | handler dropped ctx.signal; DeployPublishOptions.signal forwarded (tool.test.ts exact options now include signal) | +8/-9 |
| Q-JB01-16 | diagnostics tool-gaps.repo | CONFIRMED-fixed | SQL limit before decoding; undecodable rows consumed it; pages with offset | +21/-13 |
| Q-JB04-12 | integrations webhook-repo | CONFIRMED-fixed | claimPending update matched id only, could reopen settled delivery; matches status/attempts/due | +13/-4 |
| Q-JB04-21 | mcp external tool-registrations | CONFIRMED-fixed | test_connection no abort check before probe | +2/-0 |
| Q-JB05-17 | platform site-keyring-errors | CONFIRMED-fixed | String.replace expanded $& in siteRefusal; replacer fn | +1/-1 |
| Q-JB04-25 | plugins host install | CONFIRMED-fixed | install published after cancel; signal via PluginInstallOptions | +10/-2 |
| Q-JB01-34 | search indexer-reconcile | CONFIRMED-fixed | pending task kept old timestamp, filled every oldest-first pass; re-stamped with CAS | +7/-1 |
| Q-JB01-21 | user-mgmt newsletter repo.memory | CONFIRMED-fixed | localeCompare sort vs > cursor skipped send-Z; code-unit order; also TS2741 fixture getContact | +11/-3 |
| Q-JB01-35 | user-mgmt send-pipeline | CONFIRMED-fixed | freezeAudience stopped at 100000 rows; pages by id | (above) |
| Q-JB04-23 | user-mgmt grant-service | CONFIRMED-fixed | createUser checks optional signal after hashing before write | +6/-3 |
| Q-JB03-1 | user-management/src/members/repo.ts:380 SqlMemberSubscriptionRepo.save | CONFIRMED-red | setSubscriptionStatus saves existing.version+1 from an unlocked read; upsert lacks version=record.version-1 | members/__tests__/repo.subscriptions-consents.bug-1128b.test.ts | fix ~20 lines (copy SqlMemberRepo.save where+MemberConflictError, repo.memory too) BUT repo.tiers-consents.sqlite.test.ts:62 re-saves at same version expecting overwrite -> owner decision |
| Q-JB03-2 | members/repo.ts:424 SqlMemberConsentRepo.save | CONFIRMED-red | confirm/revoke read outside txn, blind write: stale granted overwrites revoke | same | same as -1 |
| Q-JB03-3 | newsletter/repo-subscribers.ts:86 saveList | CONFIRMED-red | writes {...existing} back: rename after concurrent archive un-archives | newsletter/__tests__/lists-subscriptions.bug-1128b.test.ts | needs version column or lockKey txn (port/schema change) |
| Q-JB03-4 | newsletter/repo-subscribers.ts:181 subscription save | CONFIRMED-red | consumeConfirmationToken read->await consent->whole-row write overwrites concurrent unsubscribe | same | same as -3 |

- Commits: admin+cms 071afe55 b08dfb9b 8b77259e 615c2521 1f96756f 1eee1bf6 0fc5a071 8bfedec1; others 2e8bbd58 b2c3a483 d910ac12 25e5d88f 39f159d4 7f275b93 dae8970f 7ecea457 7f9ef2cc 1e97912d 4be3ab7b; Q-JB03 tests 104ec4cd 8a43742d.
- Q-JB03 NOT-A-BUG (29 candidates, no test written): gated-mutations:58 unique token + tryRedeem lock; settings 123/171/185/201 boot-time defs, values CAS under lockKey (core/settings/ports.ts:58); import-index/store.ts:37 immediate txn + assertTransition; webhook-repo:174 every caller passes expectedVersion, blind only on create; external-mcp-repo:191 no production caller, edits use updateIfVersion; plugins host repo:49 full desired state (version = plugin version); search index-state 108/239 single rebuild job, promote CAS; identity repo / authorization / assignments / mfa (10) run inside createIdentityTransactions under the per-workspace lock; repo.authentication 101/215 + members sessions 78/154 revocation never cleared, atomic consume; members/repo 133/313 guarded update / CAS with expectedVersion; newsletter/repo:112 txn + lock, repo-sends:168 leased rows.
- 8bfedec1c (trash redirect cap) caused a subpath-isolation regression; fixed in e322339eb by moving DYNAMIC_SET_LIMIT + RedirectValidationError to `cms/src/core/redirect-wildcard-cap.ts` (redirects modules re-export them; API and class identity unchanged).
- Neighbour tests changed by fixes (exact inputs, not weakened): devops deploy tool.test.ts (publish options now carry `signal`), cms seo tool-registrations.unit (`skipTransaction: true`), cms trash marker-adapters fixture (real `match_type` column). The plugins bug test's literal 'tovu' key was replaced by `manifestHost.identityNamespace` (no 'tovu' text).
- Commerce: the 2 lane tests (`catalog/repo.vitest.bug-1128b`, `payments/ops/intent-recovery.vitest.bug-1128b`) were NOT run or triaged (commerce deferred / do-not-touch; neither commerce vitest config picks them up).
- Bugs found during coverage: FIXED cms publish-trust handshake origin "://host" (404625777); FIXED mcp hosted store-input refusal always said "8192-character limit" (3c917b09d); OPEN devops static-site-download srcset rewrite leaves "... 1x, " (cov test red, pre-existing behaviour); OPEN integrations vault-adapter put path never verifies the sealed value (cov test red, pre-existing); OPEN admin unsaved-changes prompt never localized (`translate: key => key` in 3 editors); OPEN cms widgets site publish-content.test.ts fake lacks findByKey (test bug, 93a34bfd4).

## Test results after the merge (Phase 2.1) — every red, classified
pkg test | verdict | cause / commit
---|---|---
http-kit http-error-log-redaction (2) | PRE-EXISTING | 7 violations on base (daemon routines/scheduler.ts, server shutdown/*.ts, mcp federation/runtime.ts) 
provider-plugins core-boundary; devops hardwiring-node.pins; plugins host-entry-purity | load flake | pass alone 
provider-plugins observability-opentelemetry (3), -sentry (1) | PRE-EXISTING | 5s timeouts on base too 
provider-plugins distribution-pack x3, distribution-package x2 | PRE-EXISTING | package.json peerDeps on core/protocol, test requires none 
agent-runtime loads-without-integrations (11) | PRE-EXISTING | packed fixture lacks smol-toml (defs/codex/isolation.ts) 
db loads-without-driver (2) | PRE-EXISTING | extra ./site/tool-registrations export; destination-store probe fails 
db recovery tool-registrations malformed confirm | REGRESSION-fixed de83e2302 | my doubled-fix resolution kept fix/bugs text; cov test pins RESTORE_CONFIRM_MALFORMED text 
desktop-host logging unserializable | REGRESSION-fixed de83e2302 | same; text restored 
devops no-hosting-vendor | PRE-EXISTING | vendor names in deploy/react/*.tsx comments 
devops static-site-download srcset | PRE-EXISTING (new cov test, real BUG) | srcset rewrite leaves "... 1x, " — BUG open 
devops checks hardwiring-node.test HW5 | unexamined | seen in g-devops full run 
integrations vault-adapter sealed fixture | PRE-EXISTING (real BUG?) | put path never verifies sealed value (seal,put vs seal,verify,put) 
infra merge-surface.dbpkg-infra | PRE-EXISTING | outbox-trace-parent export (2e5984c6) 
user-management public-args | PRE-EXISTING, fixed 30e9f0df2 | 23 exports broke named-object rule; types only, no runtime change 
user-management tool-registrations.flows (6) | merge clash fixed 4cb3476a3 | cov branch vi.mock'd package path (dist) after fix/bugs made imports relative 
user-management write.diagnostic-failure | REGRESSION-fixed 5322996d0 | fix/bugs dead-code cut 4796d539c (J-R19) removed "[diagnostic unavailable]" guard; restored 2 lines 
chat durable-run-subscription P26; chat ag-ui interrupts | PRE-EXISTING, open (owner) | contradict ag-ui-transport.test.ts:340,359,580 (empty stream rejects "The assistant stopped before replying") 
cms subpath-isolation.contract | REGRESSION (this run's fix 8bfedec1c) fixed e322339eb | trash adapter imported redirects modules (SI-domain); DYNAMIC_SET_LIMIT + RedirectValidationError moved to src/core/redirect-wildcard-cap.ts, redirects modules re-export (API/identity unchanged) +15/-5 
cms posts content-duplicate.post-page | PRE-EXISTING fixed in test 089da02ca | objectContaining({bodyJson: undefined}) needs key; now not.toHaveProperty (stricter) 
cms integration-package.contract | PRE-EXISTING | ./publish/content/tool-registrations and ./posts/tool-registrations exports lack default condition (manifest edit: owner) 
cms forms/package-boundary | PRE-EXISTING | forms package.json 0.7.3-next.2 vs CHANGELOG 0.7.2 
cms universal-entries.boundary | PRE-EXISTING | universal entry reaches media/document-ingress.ts (lazy jsdom) 
cms PGlite tests (comments, forms, navigation), core settings-subpath-isolation, devops HW5 | load-flake | pass alone 
core provider-neutral (3) | PRE-EXISTING | "openai" in custom-credentials.ts/media-generation.ts; site-guide probe TypeError 
admin y5-admin-surfaces plugin Add; y5-live-secrets | PRE-EXISTING fixed bd7b4633e | rendered without admin kit provider; wrapped, assertions unchanged 
admin theme-boundaries | PRE-EXISTING fixed 99212caef | email.css:72 literal #fff -> var(--jini-theme-light-bg) (+1/-1) 
admin create-media-dictionary (2) | PRE-EXISTING fixed 0f5dcf5da | 643621126 added 2 Trash-retention keys; hard-coded count 100->102 (ASSERTION CHANGED: owner check) + new case pins both es translations 
admin Redirects wildcard notice | load-flake | 501 rows, 1s findByText under load 
cms stored-credential-probe tsc | fixed ee4262eff | missing useStoredCredential:false input 
| infra merge-surface.dbpkg-infra | PRE-EXISTING | package.json exports ./events/outbox-trace-parent (2e5984c6 x4-restj); test pins 3 entries
| user-management BUG Q-JB03-1..4 | expected red | left for the owner (see bug table)

## Merged (40/40), each --no-ff, in order

branch | SHA | conflicts
---|---|---
origin/codex/w62-cov-admin-1 | 17beebe2 | 
origin/codex/w62-cov-admin-2 | 69ad75ae | 
origin/codex/w62-cov-admin-3 | fb256878 | 
origin/codex/w62-cov-admin-4 | 11650a1e | 
origin/codex/w62-cov-admin-5 | dc3c7956 | 
origin/codex/w62-cov-admin-6 | c6babf30 | 
origin/codex/w62-cov-admin-7 | 7bf818ce | conflict:Routines.test.tsx union
origin/codex/w62-cov-admin-8 | 1bb1bec2 | 
origin/codex/w62-cov-admin-9 | 20297c64 | conflict:y5-dock.test.tsx union
origin/codex/w62-cov-agent-plugins-1 | 07142889 | 
origin/codex/w62-cov-agent-plugins-2 | e0a82365 | conflict:host-tool-inputs.unit.test.ts union
origin/codex/w62-cov-cms-1 | b9f97dde | 
origin/codex/w62-cov-cms-2 | b3e3b732 | union:packages/cms/src/admin-http/routes/settings/__tests__/writes.test.ts
origin/codex/w62-cov-cms-3 | 2b5f5cbc | union:packages/cms/src/forms/__tests__/tool-registrations.test.ts
origin/codex/w62-cov-cms-4 | 8cc63949 | union:packages/cms/src/pages/__tests__/html-recording-revert.test.ts
origin/codex/w62-cov-cms-5 | b7d086be | union:packages/cms/src/posts/__tests__/y5-post-bindings.test.ts
origin/codex/w62-cov-cms-6 | 29abc397 | 
origin/codex/w62-cov-cms-7 | 3dfb454c | 
origin/codex/w62-cov-cms-8 | 6f075747 | 
origin/codex/w62-cov-db-1 | a1c5ebcd | 
origin/codex/w62-cov-devops-1 | cfa84e77 | 
origin/codex/w62-cov-devops-2 | 4ae44324 | 
origin/codex/w62-cov-devops-3 | 966da68d | 
origin/codex/w62-cov-devops-4 | ea55c8d0 | 
origin/codex/w62-cov-int-1 | 741da559 | 
origin/codex/w62-cov-int-2 | c3becffd | 
origin/codex/w62-cov-mcp-1 | 5af4d4b0 | 
origin/codex/w62-cov-misc-1 | 0d1e9458 | 
origin/codex/w62-cov-misc-2 | 86675058 | 
origin/codex/w62-cov-misc-3 | 7859b2ff | 
origin/codex/w62-cov-misc-4 | e8850cc0 | 
origin/codex/w62-cov-misc-5 | 59ac58b5 | 
origin/codex/w62-cov-platform-1 | 6e266794 | 
origin/codex/w62-cov-plugins-1 | 180a1871 | 
origin/codex/w62-cov-ui-1 | 56604dec | 
origin/codex/w62-cov-um-1 | 8ddaa7c0 | 
origin/codex/w62-cov-um-2 | 8706e539 | 
origin/codex/w62-cov-um-3 | ab740b38 | 
origin/fix/bugs-1128 | 977efd39 | conflicts: 31 prod files -> fix/bugs side (same bugs fixed twice); 4 tests -> hand-resolved
origin/codex/quality-1128 | 159b349f | conflict: commit-site.mjs -> quality shape, already carries the fix

## Coverage tables

- Full per-file table: Jini `development/coverage-full-2026-11-28.md` (`path | L% | B% | F% | uncovered lines / branch lines / fns`); ledger: `development/coverage-exceptions.md` (11 EXCEPTION, 111 REFACTOR, 4 BUG rows). packages/commerce not measured (deferred).
- Second-sweep test reds were the same set as in the table above, plus devops hardwiring-node (12) and cms PGlite tests, which all pass when run alone (load flakes).

package | files below 100 / files (final) | first sweep
---|---|---
admin | 123/1360 | 150
agent-plugins | 39/170 | 54
agent-runtime | 5/233 | 5
agentic | 5/55 | 5
analytics | 1/24 | 1
artifacts | 0/10 | 0
capability-providers | 0/27 | 0
chat | 32/287 | 34
cli | 1/20 | 1
cms | 172/1291 | 221
cookie-consent | 11/48 | 14
core | 23/500 | 30
daemon | 29/207 | 40
db | 20/142 | 22
desktop-host | 14/126 | 15
devops | 83/283 | 112
diagnostics | 8/78 | 11
http-kit | 7/33 | 7
infra | 1/15 | 3
integrations | 8/186 | 8
mcp | 23/137 | 37
memory | 0/11 | 0
node-adapters | 0/3 | 0
oauth | 0/36 | 1
platform | 26/178 | 38
plugins | 7/100 | 7
protocol | 1/24 | 1
provider-plugins | 7/61 | 7
registry | 1/20 | 1
sandbox | 0/11 | 0
search | 0/26 | 2
server | 0/20 | 1
sidecar | 4/26 | 4
ui | 4/784 | 4
ui-kit | 0/29 | 1
user-management | 10/303 | 11
vibecoding | 4/27 | 4

## Jini configs that measure subsets (not edited; owner item)
The CLI `--coverage.include='src/**'` overrides each config's include, but config `exclude` lists still apply. Configs whose own measurement is a subset:
- chat: `include: ['src/core/**']` (React + store measured only via the CLI override).
- devops: `include: ['src/deploy/**']`.
- provider-plugins: `include: ['src/payments-stripe/**']`.
- agent-runtime: excludes `src/craft/*` and `src/skills/*` (vendored docs / skill packages) — these stay unmeasured even with the CLI include.
- agent-plugins: also includes `core/**` and `persistent-state.js` outside src.
- cms: also includes `scripts/**/*.mjs`.
- cookie-consent excludes `src/client/entry.ts`; core excludes `src/compose.typecheck.ts`; server excludes `create-local-node-daemon.typecheck.ts`; db excludes `src/testing/**`; ui, infra, integrations, sandbox exclude hand-listed type-only files.
- Configs that exclude only `*.test.ts` (not `*.test.tsx` / `__tests__`) let test helpers into their own totals; the table below filters `__tests__/`, `.test.`, `.d.ts` itself.
- Several configs set global 100% / 99% thresholds, so `vitest --coverage` exits 1 on any gap (cli, registry, …); this run used `--coverage.reportOnFailure` only.

## Owner decisions
1. Q-JB03-1/2 (members subscription/consent lost update): the ~20-line CAS fix breaks `members/__tests__/repo.tiers-consents.sqlite.test.ts:62`, which pins a same-version re-save overwriting. Which spec wins?
2. Q-JB03-3/4, Q-JB02-8: need a version column / ordering key (schema change). Q-JB04-6: `ImportableTermRepoPort.findByIdFull` in renameTerm deps breaks ~10 fakes.
3. chat P26 + ag-ui interrupts: still contradict ag-ui-transport.test.ts (empty stream rejects). Unchanged since merge-26.
4. admin create-media-dictionary: an agent raised the hard-coded per-locale key count 100 -> 102 after 643621126 added two Trash-retention keys (and pinned both es strings). Confirm, or revert to a structure-derived count.
5. Manifest/package items left red (pre-existing): cms integration-package.contract (2 exports lack `default`), forms package-boundary (version vs CHANGELOG), provider-plugins distribution-pack (peerDeps), db loads-without-driver, agent-runtime loads-without-integrations (smol-toml not in the packed fixture), infra outbox-trace-parent export, http-kit redaction scan (7 sites in daemon/server/mcp), devops no-hosting-vendor (doc comments), core provider-neutral ("openai" keywords), cms universal-entries jsdom reach.
6. user-management public-args: 23 exports got `Record<string, never>` types / defaulted `_optional` (30e9f0df2, types only) — the rule was red on fix/bugs too.
7. The fix/bugs dead-code cut 4796d539c (J-R19) removed newsletter's "[diagnostic unavailable]" guard although a test pins it; restored (5322996d0). Its message said to rewrite the test instead — confirm.
8. 111 REFACTOR rows in `development/coverage-exceptions.md` for bug-fix run 2 (mostly `?? x` on always-defined values, defaults of exhaustive switches, code after `never` calls).
