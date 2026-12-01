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

<!-- serial-T5, 2026-11-30: test-fixture failure arms; raw coverage remains for the external runner. -->
apps/website/src/features/agent-plugins/__tests__/unit/bundled-deploy-package.unit.test.ts:120,122,134,147,148,159,167,172,173,177,191,192,193,221 | REFACTOR | branches: missing activation records or deploy targets make these required-value assertions fail; they are test failure arms | Assert the required record before direct access; retain every expected value
apps/website/src/features/agent-plugins/__tests__/unit/bundled-github-activation.unit.test.ts:55,58,69,84,95 | REFACTOR | branches: absent GitHub activation/provider values fail the following required-value assertions | Assert the required record before direct access
apps/website/src/features/agent-plugins/__tests__/unit/bundled-github-backup-push.unit.test.ts:29 | REFACTOR | branches: the private fixture closes over a successfully loaded bundled GitHub registry; a missing provider aborts the suite | Assert the fixture registry at setup; do not simulate a broken bundled dependency to cover a fixture guard
apps/website/src/features/agent-plugins/__tests__/unit/bundled-github-write-files.unit.test.ts:22 | REFACTOR | branches: the private fixture closes over a successfully loaded bundled GitHub registry; a missing provider aborts the suite | Assert the fixture registry at setup; do not simulate a broken bundled dependency to cover a fixture guard
apps/website/src/features/agent-plugins/__tests__/unit/bundled-github-commit-site.unit.test.ts:21 | REFACTOR | branches: the private fixture closes over a successfully loaded bundled GitHub registry; a missing provider aborts the suite | Assert the fixture registry at setup; do not simulate a broken bundled dependency to cover a fixture guard
apps/website/src/features/agent-plugins/__tests__/unit/bundled-github-backup-push.unit.test.ts:285 | REFACTOR | branches: every POST body in this commit case was already decoded and asserted; the empty-body fallback cannot then run | Read the already-required write body directly; keep the GET-body fallback in the separate inspection case
apps/website/src/features/agent-plugins/__tests__/unit/bundled-github-commit-site.unit.test.ts:70,71 | REFACTOR | branches: a hung fake without an abort signal never settles, so this arm cannot complete in a passing test | Make the hanging fixture reject a missing signal immediately, with a dedicated fixture-contract test
apps/website/src/features/agent-plugins/__tests__/unit/bundled-github-commit-site.unit.test.ts:438,696,710,750,765,800,814,856,864,870,921,929,994,1000,1042 | REFACTOR | branches: these private per-scenario fetch handlers are called only by the provider kit with request options; absent options violate their request contract | Require the options object in each private handler or extract an independently exercised strict fixture
apps/website/src/features/agent-plugins/__tests__/unit/bundled-github-commit-site.unit.test.ts:711,766,815,933,1001 | REFACTOR | branches: a missing base_tree in preservation fixtures is a deliberately modelled data-loss mutation that fails the existing read-back assertions | Retain the faithful fake merge semantics; do not erase the data-loss sentinel for coverage
apps/website/src/features/agent-plugins/__tests__/unit/bundled-github-commit-site.unit.test.ts:713,768,817,935 | REFACTOR | branches: deleting a legacy, edited, unverifiable or unrelated file is a forbidden mutation; each fixture asserts that its file survives | Retain these deletion sentinels; the separate managed-page fixture exercises legitimate deletion
apps/website/src/features/agent-plugins/__tests__/unit/bundled-github-commit-site.unit.test.ts:708,709,719,720,763,764,774,775,812,813,823,824,861,862,863,869,927,928,941,942,1010,1011,1046,1051 | REFACTOR | branches: a matching endpoint with a wrong method falls through these private strict handlers and fails the scenario | Retain wrong-method refusal, or extract shared strict endpoint fixtures with independent conformance tests
apps/website/src/features/agent-plugins/__tests__/unit/bundled-github-commit-site.unit.test.ts:721,776,825,880,943,1057 | REFACTOR | lines/branches: private fake refusal statements run only when the provider sends an unexpected request and the scenario fails | Keep each refusal sentinel; do not manufacture forbidden provider requests in success scenarios
apps/website/src/features/agent-plugins/__tests__/unit/bundled-github-commit-site.unit.test.ts:568,569,1625,1629 | REFACTOR | branches: forbidden writes or malformed ref URLs make these negative/request-shape assertions fail | Keep independent no-write and URL-shape assertions; these arms are mutation detectors
apps/website/src/features/agent-plugins/__tests__/unit/bundled-github-commit-site.unit.test.ts:893 | REFACTOR | branches: a losing racer with a failure code other than diverged fails the required one-winner/one-divergence assertions | Retain the exact divergence-code assertion
apps/website/src/features/agent-plugins/__tests__/unit/bundled-mail-credential-cards.unit.test.ts:76,90,93,94,95 | REFACTOR | branches: missing required copy, help labels, OAuth permissions, or an absent baseUrl field list fails the card invariants; these are required values in the bundled-card checks | Assert each required field before direct access; preserve baseUrl-versus-field support
apps/website/src/features/agent-plugins/__tests__/unit/bundled-search-meilisearch-provider.unit.test.ts:195,206,207,212,213,247,248,265,266,268,281,355,396,398,438,472 | REFACTOR | branches: absent captured requests, expected hits or emulator index values fail the surrounding exact request/result assertions | Assert the required request, hit or index before direct access; keep every exact expected value
