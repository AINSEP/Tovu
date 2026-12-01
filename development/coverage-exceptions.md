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
apps/site-chat/src/__tests__/session-store.test.ts:33-38,43-44 | REFACTOR | Functions/branches: FakeStorage length, clear and key are required by Storage but never used by the transcript API | use a shared Storage fixture contract rather than testing unused fixture members for coverage
apps/site-chat/src/__tests__/session-store.test.ts:134-135,139-140,212-215,236-238,242 | REFACTOR | Functions: unused Storage stubs in fault fixtures cannot run through the operation each fixture tests | narrow the production storage port to Pick<Storage, the methods actually used> in a separate API refactor
apps/site-chat/src/__tests__/session-store.test.ts:278,280 | REFACTOR | Functions: the initial disposer is replaced before cleanup; the storage-write observer runs only if the no-storage-write assertion fails | retain the negative assertion; do not manufacture forbidden writes to execute its observer
apps/site-chat/src/__tests__/session-store.test.ts:340-341,417-418 | REFACTOR | Branches: alternate ambient-document restoration depends on runner globals; the forbidden-reference finding executes only when this repository violates its own storage guard | separate the repository scanner from its passing-tree assertion before testing failure reporting
apps/site-chat/src/__tests__/vanilla-host.confirmation.test.ts:13-14,20-25 | REFACTOR | Branches: fixture calls always supply string bodies with correlators, end frames omit reason, and no fixture requests CUSTOM frames | narrow the test frame and capture helpers to the wire shapes these scenarios use
apps/site-chat/src/__tests__/vanilla-host.confirmation.test.ts:43,49 | REFACTOR | Functions/branches: abort handling is attached to an already closed fake stream; the injected assign observer runs only if the no-navigation contract is broken | remove the closed-stream listener; retain the negative navigation assertion
apps/site-chat/src/__tests__/SiteAssistantWidget.confirmation.test.ts:17-18,24-29 | REFACTOR | Lines/branches: malformed capture inputs, explicit terminal reasons and CUSTOM frames are unused test-fixture modes | narrow these helpers to the three frame kinds the tests actually send
apps/site-chat/src/__tests__/SiteAssistantWidget.confirmation.test.ts:43,89,95-96,101 | REFACTOR | Functions/branches: the closed-stream abort listener, failure-only unmount cleanup and fake request guards are outside the successful scenario's inputs | remove the closed-stream listener and extract reusable transport fixtures before testing their failure contracts
development/scripts/backfill-slug-collision-defaults.ts:94 | REFACTOR | Branch: omitting --db anchors the script to this checkout's infra/content.db; there is no isolated root/path port for this default | extract argument parsing with an injected repository root; keep the public CLI default unchanged
development/eslint-rules/failure-text-from-catalog.mjs:30 | REFACTOR | Branch: cooked is null only for an invalid escape in a tagged template; hasText never descends into TaggedTemplateExpression | drop the unreachable cooked fallback or intentionally add tagged-template traversal in Jini
development/eslint-rules/failure-text-from-catalog.mjs:38,72 | REFACTOR | Branches: ESLint supplies parented callee/key AST nodes, so memberName's null-node and a function's missing-parent fallbacks cannot run | make these private AST helper preconditions explicit in Jini
development/eslint-rules/failure-text-from-catalog.mjs:64 | BUG (open) | Quoted "cause" keys are valid Error options but memberName only accepts Identifier/MemberExpression, so the new quoted-cause regression is expected to fail | accept a Literal key whose value is cause in Jini, then copy the owned rule here; production unchanged by this job
apps/desktop/src/desktop-agent-express.ts:72 | REFACTOR | Branch: Express dispatches error middleware only for truthy errors, so the optional status access cannot receive null or undefined through this adapter | replace the nullish access after documenting Express's error-handler precondition
apps/site-chat/src/visitor-page-control.ts:51 | REFACTOR | Branch: the real driver selects pages[input.page], whose entry was stored under that same page.id; the unequal-id arm cannot run for typed string page ids | remove the redundant unequal-id guard while retaining the reachable missing-path refusal
apps/site-chat/src/visitor-page-control.ts:74 | REFACTOR | Branches: the real navigation driver returns the plan.path that preparePageInput already accepted; non-string or forbidden output cannot reach this post-response guard | retain validation at the input boundary and remove the duplicate output defense in a separate refactor
apps/site-chat/src/visitor-page-control.ts:95 | REFACTOR | Branch: after the accepted-action guard, absence of a path proves acceptedSubmission exists, so submit optional chaining cannot skip the call | make the accepted navigation/submission state a discriminated union
apps/site-chat/src/visitor-page-control.ts:125,142,169 | REFACTOR | Branches: turn binding awaits rebind before begin, HTMLElement.textContent is a string, and runInvocations config installs acceptRunInvocation | encode those internal invariants and remove only the proven redundant optional guards
apps/site-chat/src/visitor-page-control.ts:208 | REFACTOR | Branches: flush invokes its close/current-page callbacks only while a binding owns an accepted action; their missing-binding arms cannot run | pass the active binding into the terminal-navigation flush
