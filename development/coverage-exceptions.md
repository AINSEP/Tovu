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

apps/website/src/cli/__tests__/integration/init-agent-plugin-tokens.integration.test.ts:69,87-88 | REFACTOR | lines/functions: negative-case spies must remain uncalled or the no-check/no-seal assertions fail | Keep the negative assertions; share a call recorder with positive cases in a future fixture refactor
apps/website/src/cli/__tests__/integration/init-storage.integration.test.ts:40-41 | REFACTOR | branches: the after hook can restore only the one socket-env state captured when this file loaded | Extract an environment restoration helper and verify both saved states
apps/website/src/cli/__tests__/integration/init-storage.integration.test.ts:112 | REFACTOR | branches: every actual sites catalog entry supplies inputSchema, so the empty-schema fallback cannot run | Remove the fallback after asserting the catalog schema invariant explicitly
apps/website/src/cli/__tests__/integration/init-storage.postgres.test.ts:46-47 | REFACTOR | branches: the after hook restores boot-captured env values whose presence cannot vary within one file load | Reuse a restoration helper with tests for present and absent initial values
apps/website/src/cli/__tests__/integration/init-storage.postgres.test.ts:112 | REFACTOR | branches: keyFiles is first called after successful init has already created HOME/.tovu | Remove the missing-directory fallback; keep the before/after key-file comparison
apps/website/src/cli/__tests__/integration/owner-store.integration.test.ts:74,108 | REFACTOR | functions: these vendor/custom-key fixtures do not invoke legacy credential readers, provider usage or reapply hooks | Retain the no-provider-usage sentinel; reuse strict fixture ports across scenarios that actually need each hook
apps/website/src/cli/__tests__/integration/owner-store.integration.test.ts:44,98,369,375,383 | REFACTOR | branches: missing output fails the next assertion, and each failure-return guard follows an assertion that success is true | Use assertion-based narrowing and an explicit output-presence assertion without weakening the existing checks
apps/website/src/cli/__tests__/integration/serve-command-boot-lifecycle.integration.test.ts:235-236 | REFACTOR | lines/functions: the corrupted-boot stdout observer need not fire when the refused boot emits no stdout | Reuse the output observer from the healthy boot while retaining the no-boot-line assertion
apps/website/src/cli/__tests__/integration/serve-command-boot-lifecycle.integration.test.ts:245 | REFACTOR | functions: this test-local deadline callback rejects the corrupted-boot test itself | Extract the process-exit deadline into a helper and test its failure with a controlled clock
apps/website/src/cli/__tests__/integration/serve-command-boot-lifecycle.integration.test.ts:263 | REFACTOR | functions: a port-probe error rejects the owning no-bound-port test | Extract the probe adapter and fault-inject its bind failure separately
apps/website/src/cli/__tests__/integration/serve-command-boot-lifecycle.integration.test.ts:268-269 | REFACTOR | lines/branches/functions: cleanup after a corrupted server that unexpectedly stayed alive follows a failed assertion or deadline | Extract failed-fixture cleanup into a helper with explicit child state
apps/website/src/cli/__tests__/integration/serve-command-boot-lifecycle.integration.test.ts:197,386 | REFACTOR | branches: skipping healthy-fixture cleanup requires the supposedly live server to have exited before cleanup | Share the independently tested shutdown helper instead of repeating test-local lifecycle guards
apps/website/src/cli/__tests__/integration/serve-command-boot-lifecycle.integration.test.ts:383 | REFACTOR | functions: the listener-probe timeout destroys the request and fails the owning healthy-listener test | Extract a bounded HTTP probe with an injected timer and test its timeout independently
apps/website/src/cli/__tests__/integration/serve-command-plugin-sdk-resolver.integration.test.ts:294 | REFACTOR | branches: marker-deadline exhaustion leaves no marker and necessarily fails the following marker assertion | Extract marker waiting with a clock and existence port; retain the security assertion
apps/website/src/cli/__tests__/integration/serve-command-plugin-sdk-resolver.integration.test.ts:308 | REFACTOR | branches: skipping cleanup requires the plugin-test server to have died without the expected shutdown | Use the independently tested shutdown helper for failed-fixture cleanup too
apps/website/src/cli/__tests__/integration/serve-command-site-key.integration.test.ts:216,239,272 | REFACTOR | branches: each skipped-cleanup arm requires an unexpected early exit of a healthy serving fixture | Extract lifecycle cleanup so failed and already-exited states can be tested independently
apps/website/src/cli/__tests__/integration/serve-command.integration.test.ts:213,220-235 | REFACTOR | lines/branches/functions: boundary-port refusal arms depend on host port ownership and privilege policy | Extract the bind-outcome assertions and exercise EADDRINUSE and EACCES without changing the real port-boundary cases
apps/website/src/cli/__tests__/integration/serve-command.integration.test.ts:325,346,372,416,419,453,485,512,599,657,743,790 | REFACTOR | branches: these test-local cleanup decisions include failed-fixture states that the owning success assertions reject | Consolidate cleanup around the shutdown helper whose live, exited, signalled and failed-spawn states are tested
apps/website/src/cli/__tests__/integration/serve-command.integration.test.ts:781-783 | REFACTOR | lines/branches: exhaustion without a daemon response throws out of the owning daemon-auth test before its success assertions | Extract daemon readiness waiting with a request and clock port; retain the 401/code assertion
apps/website/src/cli/__tests__/integration/serve-export-teardown.integration.test.ts:86-87 | REFACTOR | branches: the final after hook can restore only the socket/site-dir values captured at file load | Reuse the withEnv restoration path whose present and absent cases are tested
apps/website/src/cli/__tests__/unit/content-export.unit.test.ts:61,98,118 | REFACTOR | lines/functions: these stdin failure sentinels must remain uncalled when preflight rejects first | Preserve the sentinels and no-network assertions; reuse an injected read recorder exercised by accepted inputs
apps/website/src/cli/__tests__/unit/content-export.unit.test.ts:37,186 | REFACTOR | branches: splitting a string on slash always leaves a final string, even when it is empty | Remove the impossible nullish fallback with a documented non-null final segment
apps/website/src/cli/__tests__/unit/content-export.unit.test.ts:142,145,160 | REFACTOR | branches: real Node HTTP server requests have a URL, so the missing-URL fixture arms cannot run | Use an asserted request URL in these real-socket handlers
apps/website/src/cli/__tests__/unit/content-export.unit.test.ts:149,166 | REFACTOR | branches: each close callback belongs to a server that was listened on and is closed exactly once | Share a server-lifetime fixture and test any supported close failure at that boundary
apps/website/src/cli/__tests__/unit/content-import-plan.unit.test.ts:115,156,238,248 | REFACTOR | lines/functions: invalid-folder/origin/flag cases assert that these stdin sentinels are never called | Keep the rejection and no-network assertions; share a strict read recorder with positive cases
apps/website/src/cli/__tests__/unit/content-import-plan.unit.test.ts:49,261 | REFACTOR | branches: string split always has a final string, so the final-segment nullish fallback cannot run | Remove only the impossible final-segment fallback
apps/website/src/cli/__tests__/unit/content-import-plan.unit.test.ts:258,261,279 | REFACTOR | branches: real Node HTTP server requests always supply a URL; these missing-URL fixture arms cannot run | Assert the real request URL before matching it
apps/website/src/cli/__tests__/unit/content-import-plan.unit.test.ts:268,285 | REFACTOR | branches: each server has successfully listened and is closed once, so the not-running close error cannot occur | Share a server-lifetime fixture with independently tested error behavior
