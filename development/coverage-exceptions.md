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
apps/website/src/assistant/__tests__/pages-read-html-batch.test.ts:27 | REFACTOR | functions: restoredEntryRefs is a write/restore port; this fixture only seeds and reads HTML without entry references | narrow the read fixture's store dependency surface; retain the restore contract in write tests
apps/website/src/assistant/__tests__/pages-read-html-batch.test.ts:38 | REFACTOR | functions: the derived-contributor key callback cannot run because this fixture registers only a primary pages contributor | use a typed empty derived-contributor registry for this isolated reader
apps/website/src/assistant/__tests__/permanent-delete-tool-gate.test.ts:8 | REFACTOR | branches: the fake search's default options cannot run because filterChatDeleteCatalog always supplies an explicit limit | narrow the fake's search signature at the adapter boundary
apps/website/src/assistant/__tests__/plugin-guidance-reload.integration.test.ts:26 | REFACTOR | functions: capability authorization cannot run when discoverPlugins always returns an empty list; installed guidance does not use this port | split guidance dependencies from capability-execution dependencies
apps/website/src/assistant/__tests__/plugin-guidance-reload.integration.test.ts:28 | REFACTOR | functions: federation authorization cannot run when resolveConnections always returns an empty roster | allow an explicitly empty federation fixture without executable-tool dependencies
apps/website/src/assistant/__tests__/read-only-tool-constraint.composition.test.ts:115 | REFACTOR | functions: the empty source-control registry's get callback cannot run because provider selection iterates its empty list | use a typed empty source-control registry instead of placeholder lookup callbacks
apps/website/src/assistant/__tests__/real-tool-catalog.fixture.ts:38 | REFACTOR | functions: installId cannot run because no search provider is registered in this discovery fixture | separate catalog construction from executable search-runtime fixtures
apps/website/src/assistant/__tests__/real-tool-catalog.fixture.ts:39 | REFACTOR | functions: resolveCredential cannot run because the fixture loads no providers or credential declarations | separate catalog construction from executable search-runtime fixtures
apps/website/src/assistant/__tests__/real-tool-catalog.fixture.ts:39 | REFACTOR | lines/functions: the outbound send refusal cannot run because this catalog has no search provider to send requests | retain the no-network guard in an executable search fixture with a provider
apps/website/src/assistant/__tests__/real-tool-catalog.fixture.ts:40 | REFACTOR | functions: isPluginActive cannot run because loadPluginProviders returns no plugins | separate catalog construction from executable search-runtime fixtures
apps/website/src/assistant/__tests__/real-tool-catalog.fixture.ts:41 | REFACTOR | functions: audiencesForSession is not connected to the returned catalog or assistant search registrations | keep public-viewer audience ports in public-search fixtures
apps/website/src/assistant/__tests__/real-tool-catalog.fixture.ts:41 | REFACTOR | functions: readProviderSetting is consumed by maintenance, which this catalog fixture never starts or exposes | keep maintenance ports in search-maintenance fixtures
apps/website/src/assistant/__tests__/real-tool-catalog.fixture.ts:42 | REFACTOR | lines/functions: writeProviderSetting refusal cannot run because this discovery fixture supplies no human-confirmation surface | retain the refusal in an executable provider-switch fixture
apps/website/src/assistant/__tests__/real-tool-catalog.fixture.ts:43 | REFACTOR | functions: now is an indexer port; this fixture has no sources and no confirmation channel for starting indexing | keep indexing ports in executable search-indexer fixtures
apps/website/src/assistant/__tests__/resource-list-read-conformance.test.ts:96 | REFACTOR | functions: the injected isRecord reader is unused by the restore-point list handler exposed by this fixture | narrow restore-point list ports rather than testing unused fake decoders
apps/website/src/assistant/__tests__/resource-list-read-conformance.test.ts:98 | REFACTOR | functions: optionalString and optionalBoolean belong to other database readers, which the fixture never exposes | narrow restore-point list ports rather than testing unused fake decoders
apps/website/src/assistant/__tests__/resource-list-read-conformance.test.ts:100 | REFACTOR | lines/functions: three introspection traps cannot run through the exposed restore-point list card | split database tool port groups; retain traps until the list-only contract can be expressed
apps/website/src/assistant/__tests__/resource-list-read-conformance.test.ts:101 | REFACTOR | lines/functions: the ledger query trap cannot run through the exposed restore-point list card | split database tool port groups; retain the unexpected-effect trap
apps/website/src/assistant/__tests__/resource-list-read-conformance.test.ts:102 | REFACTOR | lines/functions: capability and capture traps cannot run through the exposed restore-point list card | split read-list ports from database-operation ports; retain both traps
apps/website/src/assistant/__tests__/resource-list-read-conformance.test.ts:103 | REFACTOR | lines/functions: clock and id allocation are unused by restore-point listing; id allocation intentionally fails | remove clock/id requirements from the list-only port contract
apps/website/src/assistant/__tests__/resource-list-read-conformance.test.ts:218 | REFACTOR | functions: the synthetic source policy is not called because the derived read card delegates to its handler under its own policy | accept a handler-only source seam for synthetic result-shape fixtures
