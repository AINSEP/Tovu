# Tovu coverage exceptions, refactors and bugs — merge-30 (2026-11-28, run MT)

Rows found by this run's gap-fill subagents (each classified with the file's own tests; see `cloud-results/merge-30-MT.md`). Allowed EXCEPTION kinds only: barrel/type-only files, other-OS paths, deterministic sort tie-breakers. "ARTIFACT" = a doc-comment/import/signature line that V8+tsx source maps report as uncovered while every function and branch on it is hit; not a gap, listed for transparency.

path:line | kind | reason | proposed change (REFACTOR)
---|---|---|---
apps/desktop/src/desktop-resources.ts:160-161 | EXCEPTION | default macOS memory sampler (other-OS path) | —
apps/website/src/features/deployments/publish-tool-deps.ts | EXCEPTION | type-only file | —
apps/website/src/features/external-mcp/contracts.ts | EXCEPTION | type-only file | —
apps/website/src/features/custom-credentials/extract-s8-c2p1-ports.type-pin.ts | EXCEPTION | type-only file | —
apps/website/src/features/plugin-runtime/service-ports.ts | EXCEPTION | type-only file | —
apps/website/src/features/publish-content/tool-deps.ts | EXCEPTION | type-only file | —
apps/desktop/src/coverage-floors.ts:310,314,365,366 | REFACTOR | `?? ""`/`?? 0` on regex groups and map counts that are always present | named groups or a typed destructure
apps/desktop/src/desktop-agent-service.ts:84 | REFACTOR | nothing under handleSiteControl throws a non-Error | drop the `instanceof` arm
apps/desktop/src/desktop-i18n.ts:174-179 | REFACTOR | `?? X.en` fallbacks never run; every table has the same keys | type tables as `Record<keyof typeof COPY, …>`
apps/desktop/src/desktop-partition-lock.ts:206 | REFACTOR | internal interlock only throws PartitionNotHeldError; rethrow dead | drop the rethrow
apps/desktop/src/desktop-resources.ts:168,231 | REFACTOR | `!samplePrivateMemory` guard and `!snapshot` throw are dead (shouldSample guarantees a sample) | drop both guards
apps/desktop/src/product-telemetry-ipc.ts:20 | REFACTOR | static catalog always has the event | drop the miss branch
apps/desktop/src/project-ipc.catalog.ts:116; project-ipc.import.ts:47 | REFACTOR | repointTrackedSite / recordCreatedSite always return the row | type the return as non-null
apps/desktop/src/project-ipc.rename.ts:41 | REFACTOR | siteNameError already rejects non-strings | make it a type guard
apps/desktop/src/project-ipc.delete.ts:279 | REFACTOR | `siteId === undefined` unreachable (mayEraseDirectory refuses a missing identity) | type `siteId` as string, drop the guard
apps/desktop/src/site-theme-preview.ts:101 | REFACTOR | `!listeners` throw guards an invariant every caller keeps | drop or assert
apps/desktop/src/smoke-bridge.ts:220 | REFACTOR | `!initialize` impossible once id is 2 | fold into one state variable
apps/desktop/src/shared-sites.ts:206 | REFACTOR | `stopped || reported` set only together with clearInterval | drop the check
apps/desktop/src/owner-store-cli.ts:67 | ARTIFACT | V8 marker after a try/finally where every path returns | —
apps/desktop/src/renderer/SharedKeys.tsx:38 | REFACTOR | ref always set before effects run | drop the guard
apps/desktop/src/renderer/SharedKeys.hooks.ts:65,67 | REFACTOR | `read`'s `!bridge` (only `run` calls it, after the same check); unmounted guard unobservable | drop / fold into run
apps/desktop/src/renderer/storage-sheet-slot.ts:57 | REFACTOR | Confirm shows only while something is pending | drop the empty-confirm branch
apps/desktop/src/desktop-agent-service.ts:160,180 | REFACTOR | supervisor race guards; `child.once` cannot fire twice | drop, or inject a clock to prove
apps/desktop/src/desktop-agent.ts:514 | REFACTOR | no-op tracker reached only on a mounted-route fault, not injectable | accept `optional.reporter`
apps/website/src/features/executable-tools/host-bindings.ts:70 | REFACTOR | `!context.principalId` unreachable; Jini action-tools rejects an empty principal first | drop or document as defense in depth
apps/website/src/features/deployments/publish-agent-tools.ts:167; static-publish/domain-publish-tool.ts:6 | REFACTOR | `get env()` never read by the Jini handlers | drop the getters
apps/website/src/features/database-transfer/destination-store-host.ts:26; external-mcp/external-mcp-vault.ts:20 | REFACTOR | `legacyPublishCredential`/`tokenField` stubs never called for these vault kinds (not confirmed in Jini) | drop the stubs after confirming
apps/website/src/features/media-generation/provider-card-host.ts:19,20 | REFACTOR | `sha256Hex` never called (no `expectedRevision`); non-CredentialInputError branch unreachable | drop both
apps/website/src/features/media-generation/tool-registrations.ts:90 | REFACTOR | `findModel ?? undefined` null side unreachable (ids come from the same registry) | drop the fallback
apps/website/src/features/media/tool-registrations.ts:64 | REFACTOR | `createdBy == null` throw unreachable (Jini fills it) | drop the throw
apps/website/src/features/members/repo.sqlite.ts:45-52 | REFACTOR | `SqliteMemberExternalIdentityRepo` has no importers | delete the class
apps/website/src/server/runtime/composition/commerce.ts:1 | REFACTOR | `import { type X }` line erased at transform, never hit | `import type { X }`
apps/website/src/server/runtime/composition/modules/public-members.ts:102 | REFACTOR | "outside request scope" throw cannot fire | pass the request into the hooks
apps/website/src/server/runtime/composition/modules/assistant.ts:161-163 | REFACTOR | parseAdminRunEnvelope already throws on non-objects | drop `isPlainObject(parsed)`
apps/website/src/server/runtime/composition/modules/assistant.ts:268,286 | REFACTOR | the returned run proves the durable store exists | pass the store down
apps/website/src/server/runtime/composition/modules/assistant-chats.ts:241,362,393,436 | REFACTOR | `{}` fallback never reached (admin JSON port always hands an object); `id === undefined` on routes that always match `:id` | drop the fallbacks
apps/website/src/server/runtime/composition/http-app/mount-admin-features.ts:68 | REFACTOR | inline `console.warn` closure reads ambient process.env; not injectable | take a `warn` port / `videoImport` in the input
apps/website/src/server/runtime/composition/http-app/mount-admin-system.ts:319 | REFACTOR | non-503/507 status branch for import-history failures: `ImportHistoryUnavailable`'s type allows only 503/507 | confirm whether other failure types reach it; else drop
apps/website/src/platform/db/repos/media-grid-query.ts:119 | REFACTOR | `place.get(id) ?? 0` never falls back | map `ids` through a by-id Map
apps/website/src/platform/server-logs/log-buffer.ts:81 | REFACTOR | `if (!oldest) throw` cannot fire | drop the guard
apps/website/src/platform/db/chat-orphan-check.ts:108 | REFACTOR | count(*) always returns a row | drop `!row`
apps/website/src/platform/site-dir/local-site-supervisor.ts:123,325 | REFACTOR | option defaults dead (sole caller passes all); reserved-port guard unobservable | make the parameter required; drop or prove the guard
apps/website/src/platform/site-dir/site-root.ts:90-92 | REFACTOR | `noDirectoryScan` never called | delete
apps/website/src/platform/http/jini-routes.ts:74 | REFACTOR | `split("#")[0] ?? ""` never falls back | drop the fallback
apps/website/src/platform/db/migration/manifest.ts:530,648-653 | REFACTOR | `?? col.name` never fires; FK-to-unexported-table throw unreachable (collectCoreTables hard-wired) | inject the table set
apps/website/src/platform/site-dir/site-key-dependent-data.ts:54-57 | REFACTOR | exhaustive `never` default | keep as a compile-time check, no runtime arm
apps/admin/src/lib/agent-navigation-entities.ts:39 | REFACTOR | `if (!lookup) throw` cannot run after `Object.hasOwn` on a private literal | return null in one expression
apps/website/src/platform/site-dir/duplicate-pglite-store.ts:82 | BUG (fixed) | a driver refusal on purge (e.g. FK into ai_chat) escaped raw instead of the documented InternalError | fixed: catch wraps every error (+3/-3)
apps/website/src/server/runtime/composition/commerce.ts:376 | BUG (fixed) | Q-TB01-13: other sites' unknown payments crowded this site out of needsAttention | fixed: page past other sites' rows
apps/website/src/server/runtime/composition/domain-dns-adapters.ts:142 | BUG (fixed) | Q-TB01-14: a 100-row history window hid another target's last confirmed host | fixed: add reachable latest-per-destination rows
apps/website/src/platform/db/repos/media-repo.ts:286 (+ Jini cms `updateMediaMetadata`) | BUG (open) | Q-TB01-21: a pending slug edit restores a concurrent caption edit | Jini cms: save with `saveIfVersion` and re-read/re-apply on a version miss
apps/website/src/platform/db/sqlite/copy-coordinator.ts:80 | EXCEPTION | deterministic sort tie-breaker (timestamp determines filename) | —
apps/website/src/platform/db/sqlite/copy-coordinator.ts:32,45 | REFACTOR | `.catch(() => undefined)` on a lane tail that never rejects; `?? 1` after the hold is always set | drop both
apps/website/src/platform/db/sqlite/fresh-content-db.ts:95 | REFACTOR | `if (!operation) throw` — :82-85 already guarantees an operation per step | delete the guard
apps/website/src/platform/site-dir/duplicate-site.ts:276 | REFACTOR | conditional timezone spread is unobservable (JSON.stringify drops undefined) | `timezone: sourceConfig.timezone`
apps/admin/src/features/media/hooks/media-dependencies.hooks.ts:66 | EXCEPTION | deterministic sort tie-breaker (id) in the fakeGridPage fake | —
apps/admin/src/features/sites/SiteImportTab.tsx:371 | REFACTOR | `if (!item) return null` — both callers pass a non-null current | type `item` as SiteImport, pass `current` into OwnerStep
apps/website/src/assistant/__tests__/tool-registrations.themes.test.ts:26 | REFACTOR | functions: the fixture's derived-contributor registry is empty, so its key selector has no input | use a shared empty contribution fixture; do not register a fake domain just to call the selector
apps/website/src/assistant/__tests__/tool-registrations.themes.test.ts:287,290,345,366 | REFACTOR | branches: missing authorization calls, wrong error text or non-string model output fail the surrounding assertions | retain the failure guards; reconcile test-diagnostic branches separately from runtime behavior
apps/website/src/assistant/__tests__/tool-registrations.trash-item.test.ts:184 | REFACTOR | functions: this fixture supplies both clock methods; the reported unused nowMs method is a compatibility port, not another trash outcome | share the existing fake clock rather than directly invoking a fixture method for coverage
apps/website/src/assistant/__tests__/tool-registrations.trash-item.test.ts:574-577,630-633 | REFACTOR | lines/functions: both purgeSelected sentinels deliberately stay uncalled; their tests require zero purge calls and successful restore | retain the sentinels; executing them would invalidate the purge-ban tests
apps/website/src/assistant/__tests__/tool-registrations.trash-item.test.ts:460,473,604,616 | REFACTOR | functions: refusal-path surface emitters deliberately stay uncalled; each test asserts no confirmation was emitted | retain the zero-emission guards rather than manufacture an approval during a refused removal
apps/website/src/assistant/__tests__/tool-registrations.trash-item.test.ts:716,744 | REFACTOR | functions: the declined delegate never emits a surface, and the stale-version test explicitly requires zero calls to its wrapped trash write | retain these observation ports; calling them would contradict the protected outcomes
apps/website/src/assistant/__tests__/tool-registrations.trash-item.test.ts:586,641 | REFACTOR | branches: a PurgeWasReachedError makes these safety assertions fail; that arm cannot run in a passing purge-ban test | retain the guards; do not exercise a destructive regression to make test-code branches green
apps/website/src/assistant/__tests__/tool-registrations.webhooks.test.ts:42 | REFACTOR | functions: no derived contributor is installed in this fixture, so its registry key selector is unused | reuse a shared empty contribution fixture instead of adding a fake contributor
apps/website/src/assistant/__tests__/tool-registrations.webhooks.test.ts:64 | REFACTOR | functions: the reported unused nowMs method only completes the fixture clock interface | reuse the existing fake clock; do not call a test double as the subject of a test
apps/website/src/assistant/__tests__/tool-registrations.webhooks.test.ts:393-394,404 | REFACTOR | lines/functions: peer resolution, peer teardown and confirmation are not performed for rejected foreign writes; the tests require zero confirmations and zero preparation | retain the refusal sentinels; exercising them in this scenario would break the isolation contract
apps/website/src/assistant/__tests__/tool-registrations.webhooks.test.ts:310,418,460 | REFACTOR | branches: absent listed subscriptions or absent validation error text contradict the adjacent result assertions | retain assertion diagnostics; do not replace valid results with missing payloads to cover test code
apps/website/src/assistant/__tests__/tool-registrations.widgets-authorization.test.ts:41 | REFACTOR | functions: the fixture installs no derived contributions, leaving this registry key selector unused | use a shared empty contribution fixture
apps/website/src/assistant/__tests__/tool-registrations.widgets-authorization.test.ts:64 | REFACTOR | functions: the compatibility clock callback is fixture support, not a widget authorization outcome | reuse the existing fake clock rather than add a test of the test double
apps/website/src/assistant/__tests__/tool-registrations.widgets-authorization.test.ts:151 | REFACTOR | branches: host-entry setup failure aborts the test; a passing fixture cannot take its error arm | retain the setup failure check; entry validation belongs in the entry owner's tests
apps/website/src/assistant/__tests__/tool-registrations.widgets-contracts.test.ts:46,70,142 | REFACTOR | functions: the empty derived registry and compatibility clock callbacks supply fixture interfaces rather than additional widget behavior | reuse shared contribution and clock fixtures
apps/website/src/assistant/__tests__/tool-registrations.widgets-contracts.test.ts:165 | REFACTOR | branches: creating a valid host fixture must succeed; taking the setup error arm aborts its workflow test | retain the setup guard; do not intentionally corrupt a fixture to exercise its error accessor
apps/website/src/assistant/__tests__/tool-registrations.workspace.test.ts:19 | REFACTOR | functions: this fixture has no derived contributor whose key could be selected | reuse a shared empty contribution fixture
apps/website/src/assistant/__tests__/tool-registrations.workspace.test.ts:49-52 | REFACTOR | functions: clock, id generator, outbox and bus callbacks are unused compatibility ports for the wired workspace read/update surface | narrow the fixture deps or reuse shared port fixtures; do not invoke unused fakes to raise coverage
apps/website/src/assistant/__tests__/tool-search-keywords.admin-navigation.test.ts:10 | REFACTOR | functions: catalog discovery does not execute frontend actions, so timer, cancellation and bind-token callbacks have no work | reuse a descriptor fixture if available; actual frontend execution belongs in frontend-control tests
apps/website/src/assistant/__tests__/tool-search-keywords.admin-navigation.test.ts:18,23 | REFACTOR | branches: a negative primary rank or wrong ordering fails the ranking assertions; the missing-link alternative depends on the fixed catalog | retain the ranking checks rather than remove catalog tools just to flip a test-only branch
apps/website/src/assistant/__tests__/tool-search-keywords.backfill-ranking.test.ts:103-106 | REFACTOR | branches: MISS, empty top-hit and assertion-failure text in the after-catalog cases are diagnostics for a failed ranking contract | retain the causal before/after tests; do not intentionally break after-catalog rankings
apps/website/src/assistant/__tests__/tool-search-keywords.fs-files-ranking.test.ts:38-41 | REFACTOR | lines/branches: a missing or low-ranked filesystem tool emits a diagnostic and makes the final empty-misses assertion fail | retain the diagnostic; no passing discovery test can take its miss arm
apps/website/src/assistant/__tests__/tool-search-keywords.operator-requests.test.ts:49,60-63 | REFACTOR | lines/branches/functions: unknown-tool formatting and bad-rank formatting only run when the following fixture/ranking assertion fails | retain these diagnostics; do not inject an unknown tool or bad search result into the regression fixture
apps/website/src/assistant/__tests__/tool-search-keywords.publish-pending-ranking.test.ts:35,45-48 | REFACTOR | lines/branches/functions: search does not call frontend timer/token ports, and missing or low-ranked publish results fail the final assertion | retain the ranking contract; test frontend execution through its own public seam
apps/website/src/assistant/__tests__/ui-locales-search-discoverability.test.ts:51,66 | REFACTOR | branches: a missing locale tool or displaced operator result populates the diagnostic arrays and fails the following assertion | retain both non-regression checks; do not create a locale-discovery regression to cover their failure messages
