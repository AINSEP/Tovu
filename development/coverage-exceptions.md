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

apps/website/src/assistant/__tests__/external-mcp-connection-source.test.ts:26-28 | REFACTOR | lines/functions: the allow sentinel is compared by identity in dependency-wiring tests; those tests never execute a federated call | Retain the identity assertion; share a contract-tested authorizer fixture
apps/website/src/assistant/__tests__/external-mcp-federation-runtime.test.ts:104-107,214-216 | REFACTOR | lines/functions: roster reads before start and admission callbacks on an empty reload are forbidden effects; executing these sentinels would fail their own tests | Retain both negative-effect assertions
apps/website/src/assistant/__tests__/external-mcp-federation-runtime.test.ts:297,362-363,450 | REFACTOR | functions: the warning-only log sink, bookkeeping-only registration handler/policy and resolver behind a rejected after gate are unused in these scenarios | Use shared typed fixtures when splitting the test ports
apps/website/src/assistant/__tests__/external-mcp-federation-runtime.test.ts:46,48,316 | REFACTOR | branches: absent federation and mismatched warning operands are failure-only assertion arms; the checked fixture always has a federation and emits the exact warning | Narrow fixture values before assertions; retain exact warning checks
apps/website/src/assistant/__tests__/external-mcp-reauth-tool.test.ts:62,120,132,287,335-336,438,498 | REFACTOR | lines/functions: unused fixture nowMs methods and denied/duplicate/invalid-input lookup, emission and authorization sentinels cannot run while their negative-effect tests pass | Keep zero-lookup/zero-emission checks; split fixture ports
apps/website/src/assistant/__tests__/external-mcp-reauth-tool.test.ts:112,150,152-153,236-237,310,321-322,442,503 | REFACTOR | branches: missing emitted HTML/error text and a wrong rejection type are failure-only assertion arms after required surface or validation outcomes | Narrow required payloads and errors before inspecting them
apps/website/src/assistant/__tests__/external-mcp-setup-search.test.ts:38 | REFACTOR | branches: misses.push is a test diagnostic; any execution makes the final misses-equals-empty assertion fail | Retain the complete production-catalog ranking assertion
apps/website/src/assistant/__tests__/federated-approval-policy.test.ts:16,92,114,119,150,170 | REFACTOR | functions: pre-enumerated sessions never list/close; metadata-only dependencies and remote-call sentinels on refused actions have no execution path in their scenarios | Reuse InMemoryMcpSession for fixture bookkeeping; retain no-send assertions
apps/website/src/assistant/__tests__/federated-approval-policy.test.ts:130,133,173,192 | REFACTOR | branches: protected cards never offer remembered scopes; the fixed connection entity type and required warning leave alternate assertion/fake arms unreachable | Use exact card expectations and narrow the fixed permission fake
apps/website/src/assistant/__tests__/federated-refusal-diagnosis.test.ts:50-52,168-170,290 | REFACTOR | functions: execute-only fakes never resume/cancel/read audit, and the delegation-only fake never executes; the separate pass-through test covers the real operations | Share typed executor fixtures without adding tests that only call no-ops
apps/website/src/assistant/__tests__/federated-refusal-diagnosis.test.ts:139,149,173,299 | REFACTOR | functions: successful/native/unrelated-error/delegation-only scenarios must not read an admission snapshot | Retain short-circuit behavior; use a shared unused-port sentinel
apps/website/src/assistant/__tests__/federated-refusal-diagnosis.test.ts:26,36,75,108-113,128-129,220 | REFACTOR | branches: private fixture defaults are always supplied by callers; diagnosed failures always carry error text, so empty assertion fallbacks cannot pass | Remove redundant private fixture defaults and narrow asserted errors
apps/website/src/assistant/__tests__/frontend-control-capabilities.test.ts:29,138,159,173,185,201 | REFACTOR | functions: empty confirming-capability arrays never invoke projection callbacks; catalog-only construction never schedules timers, cancels them or resolves bind tokens | Retain empty-confirmation assertions; share catalog-only frontend fixture ports
apps/website/src/assistant/__tests__/frontend-control-capabilities.test.ts:62,66-68,105-107,113-117,203-204 | REFACTOR | branches: earlier membership assertions and required capability schemas/descriptions rule out missing-value arms during a passing test | Narrow required catalog entries before inspecting their fields
apps/website/src/assistant/__tests__/image-viewer-batching.test.ts:19-20 | REFACTOR | functions: discovery must not execute or authorize a viewer; the handler is an assert.fail sentinel | Retain discovery purity; use shared unused execution ports
apps/website/src/assistant/__tests__/image-viewer-batching.test.ts:30 | REFACTOR | branches: the four real viewer catalog schemas all declare properties, so the test-only empty-properties fallback is unused | Narrow the catalog schema before checking its items field
apps/website/src/assistant/__tests__/installed-extension-tools.order.test.ts:42,53,89,96,123-124,139-140,156-157,161 | REFACTOR | functions: empty/rejected/cold federation rosters and injected registrars never consume these authorizers/discovery ports; the cold reload must not read its roster | Share unused dependency sentinels; keep order and cold-start assertions
apps/website/src/assistant/__tests__/live-model-cache.test.ts:33,91-94 | REFACTOR | functions: the credential fixture reads nowIso rather than nowMs; the fetch sentinel must never execute on no-credential/wrong-protocol paths | Keep zero-network assertions; split the credential clock fixture
apps/website/src/assistant/__tests__/live-model-cache.test.ts:47,125,183-184,456 | REFACTOR | branches: unused private helper options and missing URL/header/model assertion arms are not reachable under the required successful fixtures | Remove unused fixture options and narrow required observations
apps/website/src/assistant/__tests__/mcp-bridge-launch.smoke.test.ts:131,152 | REFACTOR | functions: both entry-builder calls provide an explicit credential; that API does not consume the injection mint callback | Keep explicit per-run credentials; share an unused mint sentinel
apps/website/src/assistant/__tests__/mcp-bridge-launch.smoke.test.ts:149-150 | REFACTOR | lines/branches: the pre-existing missing-Electron skip arm cannot execute on the installed-Electron integration runner | Keep real Electron verification; coordinator to review optional dependency policy
