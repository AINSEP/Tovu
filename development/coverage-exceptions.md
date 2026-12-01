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
apps/website/src/assistant/__tests__/content-target-inputs.test.ts:77,79,86-87,90 | REFACTOR | functions: denial fixtures must never call the post lookup, renderer, media lookups or write handler; reaching them breaks the authorization-order test | retain the failure traps; account for test fixtures separately from runtime coverage
apps/website/src/assistant/__tests__/content-target-inputs.test.ts:126 | REFACTOR | functions: the injected inverse-reference callback belongs to undo, while this scenario only writes HTML and checks kind/version guards | share the page-store fixture with its undo tests
apps/website/src/assistant/__tests__/content-target-inputs.test.ts:230 | REFACTOR | functions: the uncatalogued-tool lookup trap cannot run after the missing-permission refusal | retain the trap; account for test fixtures separately from runtime coverage
apps/website/src/assistant/__tests__/content-target-inputs.test.ts:232 | REFACTOR | functions: an uncatalogued tool is refused before this authorization recorder; the test asserts that its log stays empty | retain the recorder; account for test fixtures separately from runtime coverage
apps/website/src/assistant/__tests__/content-target-inputs.test.ts:321 | REFACTOR | functions: an ordinary metadata update must never invoke the permanent-delete admission hook | retain the negative-control hook; account for test fixtures separately from runtime coverage
apps/website/src/assistant/__tests__/credential-setup-search.test.ts:30 | REFACTOR | branches: the nonempty misses arm means a required production tool failed its top-three ranking assertion | keep the ranking assertion and its failure diagnostic
apps/website/src/assistant/__tests__/cross-site-read-catalog.test.ts:28-37 | REFACTOR | lines/branches/functions: generic schema-synthesis arms and recursive callbacks have no matching schema in this fixed catalog scenario; testing the synthesizer itself would not exercise peer reads | extract a separately contracted schema-fixture helper before testing those schema shapes
apps/website/src/assistant/__tests__/cross-site-read-catalog.test.ts:24,57-58,62,64,71 | REFACTOR | branches/functions: missing-schema/domain fallbacks and the unclassified-reader formatter describe catalog drift; the complete-catalog assertions reject that state | retain the drift diagnostics; account for test fixtures separately from runtime coverage
apps/website/src/assistant/__tests__/cross-site-read-catalog.test.ts:91-92 | REFACTOR | lines/branches: detecting an unavailable peer port adds poison and necessarily fails the final empty-poison assertion | retain the peer-port failure diagnostic
apps/website/src/assistant/__tests__/cross-site-read-catalog.test.ts:135 | REFACTOR | functions: collapsed cards use their own registration policy and the source handler, so this source-policy fixture is never consulted | share a handler-only card fixture instead of adding a test of a discarded policy
apps/website/src/assistant/__tests__/custom-credential-tools-search-discoverability.test.ts:93,100,109,117,125,134 | REFACTOR | branches: the empty-hit diagnostic is selected only when the required credential tool is absent and the enclosing assertion fails | keep the ranking assertions and their failure diagnostics
apps/website/src/assistant/__tests__/custom-credential-tools-search-discoverability.test.ts:152,156 | REFACTOR | branches: missing top hit fails the preceding assertion; optional distractor-score checks depend on the fixed FTS ranking rather than another product operation | retain the literal ranking expectations; move ranking-result inspection to a shared assertion helper if needed
apps/website/src/assistant/__tests__/daemon-access.unit.test.ts:97,100,143 | REFACTOR | lines/functions: origin policy is unused by these header-only requests, the later middleware must stay untouched, and the full-token-only lookup never resolves the rejected run token's principal | retain the lookup isolation sentinels; account for test fixtures separately from runtime coverage
apps/website/src/assistant/__tests__/daemon-access.unit.test.ts:238 | REFACTOR | branches: this strict principal fixture resolves only the sole minted run-1 credential; its undefined arm detects an unexpected resolver request | retain the strict fixture instead of invoking an unrelated run to cover its fallback
apps/website/src/assistant/__tests__/daemon-access.unit.test.ts:280 | REFACTOR | branches: ownership of run-1 is already known from the registry, so the existence-lookup fixture only needs to answer unowned and absent runs | simplify the redundant known-run arm in a dedicated fixture cleanup
apps/website/src/assistant/__tests__/daemon-auth.test.ts:262-263 | REFACTOR | branches: cleanup restores exactly one initial process-env state per invocation; the alternate cleanup arm requires a different process startup environment | centralize environment restoration in a shared test fixture
apps/website/src/assistant/__tests__/declared-tool-keywords.contract.test.ts:15 | REFACTOR | lines/functions: without a product-owned selector the readText failure trap must never execute | retain the authority-boundary trap; account for test fixtures separately from runtime coverage
apps/website/src/assistant/__tests__/delegated-tool-error-disclosure.test.ts:44,188 | REFACTOR | branches: absent reporter metadata is a failed correlation assertion, not another successful disclosure outcome | retain the correlation assertions; move metadata extraction to a shared assertion helper if needed
apps/website/src/assistant/__tests__/demo-a2ui-tool.test.ts:174 | REFACTOR | branches: cleanup restores a preexisting demo flag only when that flag existed at process startup | centralize environment restoration in a shared test fixture
