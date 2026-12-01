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
apps/website/src/assistant/__tests__/admin-parity-search-discoverability.test.ts:22 | REFACTOR | branches: recording a missing search result necessarily fails the following empty-misses assertion | retain the failure diagnostic; do not manufacture a passing test with a broken catalog
apps/website/src/assistant/__tests__/admin-screen-link-tool.test.ts:31,82,115-116,130 | REFACTOR | branches: a wrong registration ID or false error-validator result fails these tests | retain the registration and error assertions; ambient-environment cleanup branches were replaced with object restoration
apps/website/src/assistant/__tests__/agents-owned-runtime.test.ts:31-34,81-82,106,121,152-156 | REFACTOR | branches: missing fixture agents, models or diagnostics contradict the adjacent presence, identity or literal-value assertions | retain the assertions; no test of a malformed test fixture
apps/website/src/assistant/__tests__/agents-owned-runtime.test.ts:14 | REFACTOR | branches: the injected detector always receives its options object from the production cache probe | remove the unused default parameter in a fixture cleanup
apps/website/src/assistant/__tests__/agents.test.ts:303 | REFACTOR | functions: the discovery fixture's sealing port deliberately throws because discovery must never write credentials | retain the forbidden-write sentinel
apps/website/src/assistant/__tests__/agents.test.ts:66,143-146,181,186-188,233,273,288,290,441,450-453,457-458 | REFACTOR | branches: nullish assertion operands would mean the fixture agent, models or discovery result is missing | retain the literal-value and presence assertions; PATH cleanup now restores the original environment object
apps/website/src/assistant/__tests__/agents.test.ts:282 | REFACTOR | branches: the production model-prober call always supplies its force/state/env options object | remove the unused fixture default; Claude and Codex now have explicit executable fixtures
apps/website/src/assistant/__tests__/approval-schema-labels-i18n.test.ts:22 | REFACTOR | branches: recording an untranslated production title necessarily fails the final empty-missing assertion | retain the completeness guard; do not corrupt translations to cover its failure branch
apps/website/src/assistant/__tests__/ask-choice-custom-answer.test.ts:42 | REFACTOR | branches: the missing fallback-resource arms produce empty HTML and fail the existing Blue-option assertion | retain the fallback resource assertion; no test of an invalid test result
apps/website/src/assistant/__tests__/ask-choice-tool.test.ts:65 | REFACTOR | branches: missing fallback HTML makes answerTicketFromResult fail its ticket assertion | retain the ticket assertion; do not feed malformed tool results to a test helper
apps/website/src/assistant/__tests__/ask-choice-tool.test.ts:595 | REFACTOR | functions: the malformed-description scenario must fail validation before invoking its surface emitter | retain the empty-emissions assertion; executing this callback would disclose an invalid card
apps/website/src/assistant/__tests__/ask-choice-tool.test.ts:235-236,598,612 | REFACTOR | branches: absent resource blocks or validation error text fail the immediately adjacent value assertions | retain the output assertions; the reachable omitted-input default now has a real rejection test
apps/website/src/assistant/__tests__/ask-choice-typed-input.integration.test.ts:18-21,40 | REFACTOR | functions: exchange opening, delivery, typed-answer lookup, size and network ports are unused by this ticket-only fixture | retain the forbidden exchange/network sentinels; do not call fixture ports directly for coverage
apps/website/src/assistant/__tests__/ask-choice-typed-input.integration.test.ts:31 | REFACTOR | branches: the missing-error fallback cannot occur for this fixture's explicit validation failures and non-aborted calls | retain the error propagation; no synthetic executor result
apps/website/src/assistant/__tests__/ask-choice-typed-input.integration.test.ts:49,90,94,116,132,148 | REFACTOR | branches: missing cards, legends or answer tickets contradict the fixture's following presence and value assertions | retain the real MCP and DOM checks
apps/website/src/assistant/__tests__/assistant-vault.unit.test.ts:16 | REFACTOR | functions: the required Clock.nowMs fixture method is unused by the vault's ISO-timestamp lifecycle | retain the complete clock port; do not invoke an unrelated fixture method
apps/website/src/assistant/__tests__/assistant-vault.unit.test.ts:33 | REFACTOR | functions: credential envelope sealing/opening never requests the webhook-only signing-secret method | retain the complete throwing keyring port; derive now runs through a real failed read and recovery
apps/website/src/assistant/__tests__/automatic-agent-plugins.integration.test.ts:59,72 | REFACTOR | functions: the settings clock's millisecond method is unused and Auto's surface emitter is a forbidden-ask sentinel | retain the required port and Auto refusal sentinel
apps/website/src/assistant/__tests__/automatic-agent-plugins.integration.test.ts:112,152 | REFACTOR | branches/functions: publishing on a terminal attempt would fail the recovery assertion; the dead-child probe never takes the attach port | retain the terminal-attempt guard and dead-child recovery fixture
apps/website/src/assistant/__tests__/automatic-agent-plugins.integration.test.ts:260,263-265,292-294,826-828,884-886 | REFACTOR | functions: startup-capture fixtures supply unused terminal, cancel-disposer, session-write and stopping-wait callbacks without emitting those events | replace unused interface stubs with a shared lifecycle fixture in a separate harness refactor
apps/website/src/assistant/__tests__/automatic-agent-plugins.integration.test.ts:285 | REFACTOR | functions: the receipt-only fake controller's forget method is not called by its successful preflight | retain the narrow receipt fixture; do not test the fake controller itself
apps/website/src/assistant/__tests__/automatic-agent-plugins.integration.test.ts:409,782 | REFACTOR | functions: Auto's ask/save ports and replacement preflight's ask port deliberately fail if invoked | retain the no-prompt and no-policy-write sentinels
apps/website/src/assistant/__tests__/automatic-agent-plugins.integration.test.ts:85,123,167,182,240,245,341,467,477,487,554,691,697,716,722,742,796,819-821,853,867,899-902 | REFACTOR | branches: missing fixture publications, exchange IDs, preferences or prepared prompts contradict the surrounding assertions | retain the literal outputs, publication checks and correlation guards
apps/website/src/assistant/__tests__/automatic-agent-plugins.integration.test.ts:375,595 | REFACTOR | branches: the successful-result arm is impossible after assert.equal(result.ok, false) has passed | remove redundant test-only guards in a separate assertion-preserving cleanup
apps/website/src/assistant/__tests__/automatic-agent-plugins.integration.test.ts:713 | REFACTOR | branches: the revoked-person scenario throws before a receipt can reach its emitter | retain the scenario-specific emitter; do not inject unrelated channel events
apps/website/src/assistant/__tests__/automatic-plugin-access.test.ts:49,68,70 | REFACTOR | lines/functions: absent verification and oversized disclosure must reject before their emitter or later verification callbacks run | retain the pre-disclosure refusal scenarios; do not call their fakes directly
apps/website/src/assistant/__tests__/automatic-plugin-access.test.ts:15,60 | REFACTOR | branches: a missing exchange ID fails the fixture assertion and revocation throws before any receipt can reach the emitter | retain correlation and revoked-person assertions
