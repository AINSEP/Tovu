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
apps/website/src/assistant/__tests__/demo-choices-tool.test.ts:258 | REFACTOR | branches: environment restoration depends on the parent process setting TOVU_ENABLE_DEMO_TOOLS; the reported old line 188 now builds a handler | isolate the environment test so both initial states are controlled; open, not a coverage waiver
apps/website/src/assistant/__tests__/demo-image-tool.test.ts:22-29 | REFACTOR | lines/branches: the reported line 29 is an erased handler type and a blank line, not executable image behavior | reconcile the old source map with the next execution report
apps/website/src/assistant/__tests__/demo-image-tool.test.ts:50,59-63 | REFACTOR | branches: restoration depends on ambient environment; missing result blocks already fail the existing assertions | isolate the environment setup; retain all failure assertions; open, not a waiver for reachable setup
apps/website/src/assistant/__tests__/desktop-mcp-runtime.integration.test.ts:76-78 | REFACTOR | functions: the no-launch test's federationConnect sentinel must remain uncalled or attempts cannot equal zero | retain the sentinel; do not invoke a forbidden launch just to cover the fake
apps/website/src/assistant/__tests__/desktop-mcp-runtime.integration.test.ts:17 | REFACTOR | functions: the fixture's resolveBaseUrl callback is for MCP UI resources, but this fixture only serves list_sites | narrow the fixture contract if the MCP server later allows omission; anonymous_13 needs fresh mapping
apps/website/src/assistant/__tests__/desktop-mcp-runtime.pin.unit.test.ts:15,25-28,59 | REFACTOR | branches: null connection and missing read names are assertion failures; the shifting getter's second read is forbidden by reads equal to one | keep the negative assertions and single-read sentinel; no fake second read
apps/website/src/assistant/__tests__/desktop-mcp-runtime.process-env.unit.test.ts:11-16,23 | REFACTOR | branches: old positions 11 and 14 are test registration and startup await; the current optional launch fallback requires the preceding owned assertion to be false | reconcile source maps after execution; preserve startup and launch assertions
apps/website/src/assistant/__tests__/domain-dns-search-discoverability.test.ts:47 | REFACTOR | branches: pushing a missed search result makes the same test fail its empty-misses assertion | retain failure diagnostics; do not deliberately break catalog ranking to cover them
apps/website/src/assistant/__tests__/domain-no-direct-tool-registration.boundary.test.ts:109 | EXCEPTION | branches: an absolute result of path.relative requires Windows drive roots; POSIX source and temporary roots cannot produce it (other-OS path) | —
apps/website/src/assistant/__tests__/execution-credential-store.test.ts:47-52,534-539 | REFACTOR | functions: both broken keyrings throw from activeKey before either derive method can run; signing is not part of credential sealing | retain required KeyringPort methods; do not unit-test the fake's own throws
apps/website/src/assistant/__tests__/execution-credential-store.test.ts:443 | REFACTOR | functions: the settings-only edit must never call the reseal sentinel; its real envelope and resolved key are asserted unchanged | retain the reseal trap; a call here is the regression the test prevents
apps/website/src/assistant/__tests__/execution-credential-store.test.ts:32-34 | REFACTOR | lines/functions: old lines 33-34 now delimit the clock and makeDeps; the ISO clock is used for these writes, not its nowMs callback | reconcile old source coordinates; keep the pinned clock contract
apps/website/src/assistant/__tests__/execution-permissions-defaults.integration.test.ts:19 | REFACTOR | functions: boot registration and workspace setting writes never look up a user-scope principal through this required fixture port | retain the port; a user-scope write is a separate behavior, not a reason to call the fake directly
apps/website/src/assistant/__tests__/execution-provider-catalog.unit.test.ts:19 | REFACTOR | branches: missing byok.baseUrl cannot pass the endpoint equality assertion; namespace filtering already sees all three real namespaces | retain the endpoint assertion; old branch positions require fresh source mapping
apps/website/src/assistant/__tests__/execution-provider-catalog.unit.test.ts:32 | REFACTOR | functions: a one-shot live discovery need not call both clock methods; the old anonymous_10 identifier has no location | reconcile with a fresh function map before changing the pinned clock
apps/website/src/assistant/__tests__/extension-approval-classification.test.ts:19-21,29,33,41,45-46 | REFACTOR | functions: metadata classification does not execute tool handlers, gates, authorization, post reads, activation reads, discovery or federation; post reading explicitly fails | keep classification separate from execution; retain the forbidden-read sentinel and required injected ports
apps/website/src/assistant/__tests__/external-mcp-connection-source.operator-read-only.test.ts:44,46-47,75 | REFACTOR | lines/branches: invalid fixture and missing declared defaults contradict earlier fixture assertions; the injected matching resolver always sees the same declared identity | preserve fixture validation and exact matching assertions; test the real resolver's mismatches separately as already done
apps/website/src/assistant/__tests__/external-mcp-connection-source.operator-read-only.test.ts:105-106 | REFACTOR | functions: a read-only declaration must not apply grants, enable the plugin or notify; this test asserts an unchanged row and an empty effects list | retain the effect traps; do not trigger a grant merely to execute these fakes
