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

## Serial-T9 test-harness dispositions (2026-11-30)

These rows describe test scaffolding, not product behavior. Locations below refer to the current
files; the historical coverage coordinates and function IDs are retained in `CODEX-REPORT.md`.
No coverage exclusion, threshold change, or production exception is introduced. REFACTOR rows
retain failure sentinels and diagnostics that cannot execute in the named passing scenario.
Unmapped historical coverage coordinates still require the cloud runner's current branch map;
these rows do not certify unmeasured coverage or classify source-map artifacts by guesswork.

path:line | kind | reason | proposed change (REFACTOR)
---|---|---|---
apps/website/src/features/agent-plugins/__tests__/unit/a10c-connect-lazy-mcp.unit.test.ts:21 | REFACTOR | lines/functions: the throwing MCP getter is a denial tripwire; executing it would contradict the assertion that permission denial never reads MCP | retain the tripwire; do not call it just for function coverage
apps/website/src/features/agent-plugins/__tests__/unit/a10d-remaining-seams.unit.test.ts:40,124,137,151,193 | REFACTOR | functions/branches: the declined-row callback must stay uncalled; false arms of error-identity predicates represent failing assertions, not additional product outcomes | retain the decline sentinel and exact error assertions
apps/website/src/features/agent-plugins/__tests__/unit/access-token-tool.unit.test.ts:204-230,348,492 | REFACTOR | functions/branches: emitters on refused calls must stay uncalled; the transport guard's early return is behind an assertion requiring streamable_http | retain refusal probes and remove the redundant post-assertion transport guard with explicit type narrowing
apps/website/src/features/agent-plugins/__tests__/unit/activation-corrupt-file-writes.unit.test.ts:392,510 | REFACTOR | functions: the rejection diagnostic maps an asserted-empty failure list, and the cleanup rejection handler cannot fire after the writer was successfully awaited | retain failure diagnostics and cleanup; do not introduce a failing writer to execute them
apps/website/src/features/agent-plugins/__tests__/unit/activation-durable-write.unit.test.ts:73,92 | EXCEPTION | branches: Windows-only skip arms for directory fsync cannot run on the Linux cloud runner (other-OS path); the unsupported-fsync behavior already has its own test | —
apps/website/src/features/agent-plugins/__tests__/unit/activation-lock-busy.unit.test.ts:66 | REFACTOR | branches: timeout injection throws on the first activation-lock open, so its native-open fallback cannot execute in B1-B4/B6 | keep the targeted failure injection; replace the dead fallback with an explicit expected-path assertion in a fixture refactor
apps/website/src/features/agent-plugins/__tests__/unit/apply-connect-defaults.unit.test.ts:132,189,222,262 | REFACTOR | branches: the non-redirect arm follows an assertion requiring redirect_required, and the env-path fallbacks immediately follow assignment of that same variable to a string | use explicit type narrowing and immutable local fixture paths; preserve every OAuth and stored-grant assertion
apps/website/src/features/agent-plugins/__tests__/unit/apply-tool-renames.unit.test.ts:104,116,124,188-190,257,280-282,293-294 | REFACTOR | branches/functions: null-list assertion diagnostics and no-notify/no-log callbacks cannot execute in their named successful or listing-refused scenarios without violating the test's assertions | retain negative probes and replace null-list diagnostics with explicit preconditions in a test-harness refactor
apps/website/src/features/agent-plugins/__tests__/unit/automatic-agent-plugins.errors.unit.test.ts:14,17,22-24 | REFACTOR | branches/functions: the guidance-failure scenario must not ask, emit a surface, or publish; missing-warning optional-chain arms would fail the exact warning assertion | retain no-prompt probes and exact redaction assertions
apps/website/src/features/agent-plugins/__tests__/unit/bundled-automatic-relevance.unit.test.ts:52-53 | REFACTOR | functions: automatic mode must not ask for consent or save an opt-in preference; these callback bodies have no passing execution in this auto-only matrix | retain auto-mode sentinels; exercise consent through the existing ask-mode owner suites
apps/admin/src/features/sites/SiteImportTab.tsx:371 | REFACTOR | `if (!item) return null` — both callers pass a non-null current | type `item` as SiteImport, pass `current` into OwnerStep
