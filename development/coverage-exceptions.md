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
apps/website/src/assistant/__tests__/batch-tool-inputs.test.ts:127,140 | REFACTOR | functions: descriptor-only probes supply handlers that descriptor construction never executes | use descriptor fixtures directly where the API takes a descriptor
apps/website/src/assistant/__tests__/batch-tool-inputs.test.ts:196,199,206,214 | REFACTOR | functions: offender-formatting callbacks receive empty arrays whenever the catalog assertions pass | retain the catalog guards; separate diagnostic formatting from their passing-path coverage
apps/website/src/assistant/__tests__/batch-tool-inputs.test.ts:340 | REFACTOR | functions: the local-import HTTP tripwire must remain uncalled when local files are read correctly | retain the tripwire; account for negative-test fixture callbacks separately
apps/website/src/assistant/__tests__/byok-credential.test.ts:22 | REFACTOR | functions: the stored-credential fixture supplies nowMs although credential timestamps use nowIso | narrow the fixture clock contract without adding a test of a constant callback
apps/website/src/assistant/__tests__/byok-google-catalog.test.ts:62-79 | REFACTOR | functions: schema-only catalog construction does not execute the fixture clock, write ports or SEO tripwire | narrow catalog construction dependencies so schema tests do not require handler-only stubs
apps/website/src/assistant/__tests__/byok-image-tool-results.test.ts:50-55 | REFACTOR | functions: image-result tests do not use the fixture millisecond clock, outbox or SEO tripwire | narrow fixture dependencies without invoking unrelated handlers for coverage
apps/website/src/assistant/__tests__/byok-provider-turn.test.ts:25,446-448,637-639,845 | REFACTOR | lines/functions: provider refusal and descriptor-exposure probes deliberately never dispatch these fixture handlers | retain refusal controls; separate non-dispatch fixture callbacks from runtime coverage
apps/website/src/assistant/__tests__/byok-provider-turn.test.ts:855,905 | REFACTOR | branches: absent adapter options immediately assert failure and cannot be covered by a passing mapper contract test | retain the failure guard; consider a test helper with required options after asserting the port contract
apps/website/src/assistant/__tests__/byok-provider-turn.test.ts:931,937 | REFACTOR | functions: the strict-schema request cannot report fallback and a pre-aborted request cannot reach the server callback | keep the negative controls; do not manufacture fallback or network traffic to cover them
apps/website/src/assistant/__tests__/byok-tool-surface.site-capabilities.test.ts:44-61 | REFACTOR | functions: capability discovery never executes handler-only clock, content-write, index, outbox or SEO fixture ports | narrow discovery fixture dependencies without executing unrelated product actions
apps/website/src/assistant/__tests__/byok-tool-surface.site-capabilities.test.ts:77,87-89 | REFACTOR | lines/branches: non-text results and missing capability data are assertion diagnostics rather than successful discovery outcomes | retain the assertions; use explicit result narrowing if this fixture is refactored
apps/website/src/assistant/__tests__/byok-tool-surface.site-capabilities.test.ts:102,153 | REFACTOR | functions: the caller reader override and launch-snapshot tripwire must remain uncalled by the discovery contracts | retain the controls; do not call them directly to inflate function coverage
apps/website/src/assistant/__tests__/byok-tool-surface.test.ts:78-95 | REFACTOR | functions: meta-tool fixtures provide content-write, index and SEO ports that these scenarios never dispatch | narrow meta-tool fixture dependencies instead of adding unrelated content-write tests
apps/website/src/assistant/__tests__/byok-tool-surface.test.ts:115 | REFACTOR | lines/branches: textOf calls assert.fail for a non-text result, which cannot occur in a passing text-result scenario | retain the failure diagnostic without a test whose only action is to trigger that assertion
apps/website/src/assistant/__tests__/byok-tool-surface.test.ts:654,723-724,1310,1353,1575,1585 | REFACTOR | lines/functions: no-recovery, declined-remedy, unavailable-OAuth and cancelled-confirmation probes deliberately forbid these callback effects | retain negative controls; do not execute forbidden effects merely to cover test fixtures
apps/website/src/assistant/__tests__/component-catalog-query.test.ts:56,58,60,65-66,112 | REFACTOR | branches: missing-hit and missing-description fallbacks fail the literal assertions for the known catalog entries | retain assertions; narrow known entries explicitly if assertion scaffolding is refactored
apps/website/src/assistant/__tests__/content-read-get-by-id.test.ts:164,175-176,340 | REFACTOR | branches: wrong error type or absent canonical schema fields cannot satisfy the following literal assertions | retain contract assertions; narrow values before reading their fields if refactoring
apps/website/src/assistant/__tests__/content-read-get-by-id.test.ts:226,449 | REFACTOR | functions: fulfillment callbacks cannot run when the real theme reader correctly denies access | retain the refusal assertions; prefer an explicit typed rejection helper if refactoring
apps/website/src/assistant/__tests__/content-read-get-by-id.test.ts:268,394,438 | REFACTOR | functions: denied media reads and conflicting-selector fulfillment callbacks must never run in these negative cases | retain no-read controls and normalization-before-handler assertions
apps/website/src/assistant/__tests__/content-read-retired-id-rewrite.test.ts:27,67 | REFACTOR | functions: description rewriting consumes descriptors and never executes the supplied tool-handler fixtures | retain descriptor-only checks; use narrowly typed transformation fixtures if refactoring
apps/website/src/assistant/__tests__/content-read-retired-id-rewrite.test.ts:90 | REFACTOR | branches: collecting an offender would immediately fail the final empty-offender assertion | retain the sink audit; do not corrupt the real catalog merely to execute its failure diagnostics
apps/website/src/assistant/__tests__/content-read-tool.test.ts:136-137,149-150,187,246 | REFACTOR | branches: absent descriptions and missing canonical-id help cannot pass the catalog text assertions | retain the text contracts; narrow expected catalog entries explicitly if refactoring
