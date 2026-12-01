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
apps/website/src/assistant/__tests__/tool-approval-catalog.test.ts:14,48 | REFACTOR | functions: metadata construction never calls the injected repo ports or the rejected unclassified tool's authorize/handler callbacks | narrow the construction fixture; retain classification rejection, never execute a fake merely for coverage
apps/website/src/assistant/__tests__/tool-approval-policy.test.ts:273 | REFACTOR | branch: cleanup on an unexpectedly emitted card is reachable only when the preceding no-card assertion fails | move failure-only cleanup into a shared fixture lifecycle
apps/website/src/assistant/__tests__/tool-approval-policy.test.ts:359 | REFACTOR | functions: identity-only wrapper checks construct authorize/handler callbacks without executing them | use a shared typed registration fixture for wrapper-identity assertions
apps/website/src/assistant/__tests__/tool-catalog-audit.test.ts:177 | REFACTOR | functions: daemon catalog discovery transports descriptors and never invokes this registration's authorize/handler callbacks | share the descriptor-transport fixture; preserve the real mounted-route audit assertions
apps/website/src/assistant/__tests__/tool-catalog-live-query.test.ts:17,41 | REFACTOR | functions: discovery-only registrations' authorize/handler callbacks have no execution path in these tests | share descriptor fixtures; do not add fake handler execution to a discovery test
apps/website/src/assistant/__tests__/tool-catalog-principal-conformance.test.ts:59 | REFACTOR | branch: the route substitution's empty-string fallback requires an omitted id, but every describe request supplies it | require an id for describe requests in the harness
apps/website/src/assistant/__tests__/tool-catalog-principal-scope.test.ts:23 | REFACTOR | functions: catalog filtering reads descriptors without executing the fixture registrations' authorize/handler callbacks | narrow the discovery fixture to its descriptor contract
apps/website/src/assistant/__tests__/tool-catalog-principal-scope.test.ts:37 | REFACTOR | branch: the empty route-param fallback requires a malformed harness call; all describe cases supply id | require id in the describe harness input
apps/website/src/assistant/__tests__/tool-catalog-query.entries.test.ts:74,81 | REFACTOR | branches: optional lookup arms precede assertions requiring the real registered card and route authenticator; absence can only fail the test | assert the required card and ports before reading their fields
apps/website/src/assistant/__tests__/tool-catalog-query.test.ts:126 | REFACTOR | branch: the '(none)' diagnostic fallback requires the vocabulary assertion's expected hit to be missing | report the hit array directly in assertion diagnostics
apps/website/src/assistant/__tests__/tool-contribution-registry.test.ts:44-45 | REFACTOR | functions: construction and duplicate-id rejection never call fakeRegistration's handler/authorize callbacks | use a shared construction fixture instead of executing fake tools for coverage
apps/website/src/assistant/__tests__/tool-contribution-registry.test.ts:453 | REFACTOR | function: the allow-list filter callback cannot run because SUPABASE_TOOLS_STILL_IN_CORE is deliberately empty | assert no supabase-prefixed ids directly; preserve the prohibition
apps/website/src/assistant/__tests__/tool-executor-audit.test.ts:40-42,53,61,98-100,272 | REFACTOR | functions: execute-only fakes contain unused control methods, a healthy-sink error hook and an identity-only emitter; the control-delegation fake never executes | share narrow executor fixtures and keep the separate exact-argument delegation test
apps/website/src/assistant/__tests__/tool-executor-audit.test.ts:150,190 | REFACTOR | functions: fulfillment callbacks cannot run when the tested executor rejects; rejection identity is asserted afterward | express the same error-identity contract with assert.rejects
apps/website/src/assistant/__tests__/tool-executor-stack.failure-redaction.test.ts:120,154,306-307,319 | REFACTOR | functions: console spies, forbidden remedy callbacks and the no-surface emitter must remain uncalled for these refusal/no-duplicate-log tests to pass | share negative-observation fixtures; retain zero-write, zero-surface and zero-console assertions
apps/website/src/assistant/__tests__/tool-executor-stack.failure-redaction.test.ts:126,130,136,160,187,191 | REFACTOR | branches: asserted failure/replay states make opposite narrowing arms and missing-request-id fallbacks fail-only harness paths | use assertion narrowing before reading failure/replay payloads
apps/website/src/assistant/__tests__/tool-executor-stack.failure-redaction.test.ts:347-362 | REFACTOR | functions: fakeByokRouteDeps supplies clock/id/auth/content-type/index/outbox methods that discovery plus the injected throwing tool never invokes | replace the overbroad fixture with a shared typed BYOK fixture; preserve reporter-id correlation
apps/website/src/assistant/__tests__/tool-failure-recovery.test.ts:49-51,282,397,462,526,547 | REFACTOR | functions: unused fake control methods, execute closures immediately overwritten by stateful scenarios, and an execute callback in a control-only delegation test | accept stateful behavior in the executor fixture instead of replacing execute after construction
apps/website/src/assistant/__tests__/tool-failure-recovery.test.ts:300,328-330,347-349,404,408,472,499-501 | REFACTOR | lines/branches/functions: unexpected-tool, repeated-call and forbidden-remedy sentinels execute only after the tested no-write/one-cycle contract breaks | preserve the negative assertions and move strict fake rejection behavior to a shared fixture
