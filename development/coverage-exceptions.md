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
apps/website/src/assistant/__tests__/tool-registrations.external-mcp.test.ts:36 | REFACTOR | functions: the derived-registry key callback has no entries; this suite installs only a direct contributor | provide a typed empty-registry fixture without an unused key callback
apps/website/src/assistant/__tests__/tool-registrations.external-mcp.test.ts:257-258,278-281 | REFACTOR | lines/functions: OAuth and surface spies in denied-call tests must remain uncalled for the authorization assertions to pass | retain the negative spies; do not invoke them solely for coverage
apps/website/src/assistant/__tests__/tool-registrations.external-mcp.test.ts:562,578,921,938 | REFACTOR | functions: probe execution and refused-run surface callbacks are forbidden effects, rather than missing successful operations | retain these negative sentinels; map test scaffolding separately in the next coverage report
apps/website/src/assistant/__tests__/tool-registrations.forms.test.ts:37 | REFACTOR | functions: no derived contributor is installed, so the empty registry never calls its key callback | provide a typed empty-registry fixture without an unused key callback
apps/website/src/assistant/__tests__/tool-registrations.forms.test.ts:81 | REFACTOR | lines/functions: the submission-create wrapper has no tool caller; visitor submissions are seeded through the underlying real repo | narrow the local read-tool fixture after checking the package port requirement
apps/website/src/assistant/__tests__/tool-registrations.forms.test.ts:700,719-720 | REFACTOR | functions: denied pull and delivery-status tests assert that these host-port spies are never called | retain the refusal sentinels instead of testing the spies themselves
apps/website/src/assistant/__tests__/tool-registrations.identity-authorization.test.ts:31 | REFACTOR | functions: this suite registers no derived contributor, leaving the empty registry key callback unused | provide a typed empty-registry fixture without an unused key callback
apps/website/src/assistant/__tests__/tool-registrations.identity-authorization.test.ts:361 | REFACTOR | lines/branches: the success-check switch default deliberately fails for a missing test fixture; every current fixture has a case | preserve the completeness failure; do not add a passing test that reaches assert.fail
apps/website/src/assistant/__tests__/tool-registrations.identity-contracts.test.ts:34 | REFACTOR | functions: the derived-registry key callback has no entries in this direct-contributor suite | provide a typed empty-registry fixture without an unused key callback
apps/website/src/assistant/__tests__/tool-registrations.media-import-egress-refusal.integration.test.ts:71 | REFACTOR | functions: every import is refused before media creation, so the required id-generator stub has no successful call | retain refusal-only coverage here; use successful-import tests for ID allocation
apps/website/src/assistant/__tests__/tool-registrations.media.test.ts:50 | REFACTOR | functions: the derived-registry key callback has no entries in this direct-contributor suite | provide a typed empty-registry fixture without an unused key callback
apps/website/src/assistant/__tests__/tool-registrations.members.test.ts:38 | REFACTOR | functions: no derived contributor is registered, so its empty registry never calls the key callback | provide a typed empty-registry fixture without an unused key callback
apps/website/src/assistant/__tests__/tool-registrations.menus.test.ts:35 | REFACTOR | functions: this suite installs only a direct contributor and leaves the derived registry empty | provide a typed empty-registry fixture without an unused key callback
apps/website/src/assistant/__tests__/tool-registrations.newsletter.test.ts:46 | REFACTOR | functions: no derived contributor is installed, leaving the empty registry key callback unused | provide a typed empty-registry fixture without an unused key callback
apps/website/src/assistant/__tests__/tool-registrations.newsletter.test.ts:201,403 | REFACTOR | functions: ordinary resend must not emit a confirmation and denied calls must not save a token; both callbacks are negative sentinels | retain these forbidden-effect assertions rather than invoking their callbacks
apps/website/src/assistant/__tests__/tool-registrations.plugins-set-enabled-busy.test.ts:124-125,127,132-135 | REFACTOR | functions: lock refusal precedes timestamping, IDs, command outbox, runtime-plugin discovery/hooks and uninstall in this agent-plugin-only fixture | narrow the busy-path dependency fixture when the shared builder accepts a smaller port
apps/website/src/assistant/__tests__/tool-registrations.plugins-set-enabled-busy.test.ts:186,237 | REFACTOR | functions: busy-lock and permission-failure tests require their confirmation emitters to remain uncalled | retain the forbidden-dialog spies rather than invoking them
apps/website/src/assistant/__tests__/tool-registrations.plugins-set-enabled-families.test.ts:52,695 | REFACTOR | functions: both test assemblers leave their derived registries empty, so neither key callback is called | provide a typed empty-registry fixture without an unused key callback
apps/website/src/assistant/__tests__/tool-registrations.plugins-set-enabled-families.test.ts:227,396 | REFACTOR | functions: Promise constructors synchronously replace the initial no-op resolvers before any caller can use them | FIXED removed unreachable initializers with definite-assignment declarations
apps/website/src/assistant/__tests__/tool-registrations.plugins-set-enabled-families.test.ts:235,400-411 | REFACTOR | lines/branches/functions: rejection before the expected dialog and a dialog for corrupt activations deliberately fail this fixture | preserve the early-failure race and diagnostic cleanup; do not manufacture a passing failure path
apps/website/src/assistant/__tests__/tool-registrations.plugins-set-enabled-families.test.ts:608,626,659,664,724 | REFACTOR | functions: authorization refusals, disable and linked-provider refusals must not call these confirmation emitters | retain the negative surface sentinels
apps/website/src/assistant/__tests__/tool-registrations.plugins-uninstall.test.ts:103,108,111-112 | REFACTOR | functions: uninstall allocates no command ID, dispatches no outbox work and never calls enable/disable hooks in this typed whole-host fixture | narrow the uninstall dependency port before removing required fixture members
apps/website/src/assistant/__tests__/tool-registrations.plugins-uninstall.test.ts:268 | REFACTOR | functions: the denied-uninstall test requires this surface spy to remain uncalled | retain the forbidden-dialog assertion
apps/website/src/assistant/__tests__/tool-registrations.plugins-uninstall.test.ts:423 | REFACTOR | functions: the Promise constructor synchronously replaces the initial no-op resolver before use | FIXED removed the unreachable initializer with a definite-assignment declaration
