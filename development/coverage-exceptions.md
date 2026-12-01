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
apps/website/src/cli/__tests__/unit/owner-store-input.unit.test.ts:31 | REFACTOR | branches: the stdout interceptor's non-string forwarding arm is outside the owner-store protocol, which always writes a JSON string | retain runner forwarding; distinguish test interception from command behavior in coverage triage
apps/website/src/cli/__tests__/unit/plugin-command.unit.test.ts:26,54 | REFACTOR | branches: missing command/output optional-chain arms require the preceding command-tree or trust-warning assertions to fail | retain regression assertions; do not remove a command or warning to exercise their failure arms
apps/website/src/cli/__tests__/unit/plugin-command.unit.test.ts:151 | REFACTOR | branches: the existing TTY skip arm cannot execute in the non-interactive CI scenario without abandoning the refusal assertion | replace the ambient-stdin test with an explicit stdin seam in a separate harness change; no skip added here
apps/website/src/cli/__tests__/unit/plugin-command.unit.test.ts:90,110,119 | REFACTOR | functions: integrity failure cases cannot invoke their output callbacks before malformed, missing or unreadable manifests are rejected | retain failure scenarios and the no-output assertion; do not print a successful digest on failure
apps/website/src/cli/__tests__/unit/plugin-command.unit.test.ts:144 | REFACTOR | functions: the non-interactive terminal refusal cannot emit data to the captured output stream while its empty-output assertion passes | retain the refusal assertion; the same real readline output mechanism runs in the interactive answer cases
apps/website/src/cli/__tests__/unit/plugin-command.unit.test.ts:44,163 | REFACTOR | functions: conflict-port callbacks are test configuration for workspace activation checks; these install and consent scenarios leave every plugin disabled | retain installation and consent assertions; do not call a fake directly to cover its body
apps/website/src/cli/__tests__/unit/program-actions.unit.test.ts:130 | REFACTOR | functions: Commander's stderr recorder executes only when the command violates the asserted no-output contract | retain the recorder and the stronger assertion that all stderr is empty
apps/website/src/cli/__tests__/unit/remove-fixture-tree.unit.test.ts:50-54 | REFACTOR | lines and branches: emergency chmod cleanup requires the preceding assertion that the fixture was removed to fail | retain cleanup on test failure; the new occupied-directory test exercises the helper's real deadline warning separately
apps/website/src/cli/__tests__/unit/reset-owner.unit.test.ts:22 | REFACTOR | lines and functions: reset and print fakes cannot run after mismatched password confirmation while the zero-reset assertion passes | retain the negative-case sentinels; never bypass password confirmation to call them
apps/website/src/cli/__tests__/unit/reset-owner.unit.test.ts:48 | REFACTOR | functions: this prompt deliberately fails if called because the supplied environment password must bypass prompting | retain the forbidden-call sentinel; the hidden-input success case already exercises real command prompting
apps/website/src/cli/__tests__/unit/serve-command-wiring.unit.test.ts:300-301 | REFACTOR | branches: forwarding a non-signal process.once event is outside this harness's SIGINT and SIGTERM shutdown registrations | retain delegation for Node internals; do not manufacture a process event solely to cover the interceptor
apps/website/src/cli/__tests__/unit/serve-command-wiring.unit.test.ts:309 | REFACTOR | lines and functions: the error recorder must remain uncalled in scenarios asserting an empty boot-error list; readiness refusal is asserted through beforeStart instead | retain the negative log assertion and the real rejection checks
apps/website/src/cli/__tests__/unit/serve-command-wiring.unit.test.ts:424 | REFACTOR | branches: the idle-stop app double's empty-options default cannot run because startServing always passes servingOptions | keep the callback's optional type compatible with createServingApp; avoid calling the double directly
apps/website/src/cli/__tests__/unit/serve-command-wiring.unit.test.ts:432-433 | REFACTOR | functions: retention runOnce and lastReport deliberately fail if called because the serve command only owns listenerReady and stop | retain the forbidden-call sentinels and the ready/stop/release sequence assertions
apps/website/src/cli/__tests__/unit/serve-site-dir-pin.unit.test.ts:137-138 | REFACTOR | lines and functions: resolveSitesDeps is a pure binding resolver and never invokes the required createSite or authorize test ports | retain required dependency shapes; exercise site creation and authorization in their own behavior tests
apps/website/src/cli/__tests__/unit/site-rename-command.unit.test.ts:20 | REFACTOR | functions: the success-output recorder cannot run after the injected rename rejects while the empty-output assertion passes | retain the refusal assertion; successful renames already exercise their output ports
apps/website/src/cli/__tests__/unit/site-rename-command.unit.test.ts:29 | REFACTOR | branches: the stdout interceptor's non-string forwarding arm is outside the rename command's JSON-string output contract | retain runner forwarding; do not write synthetic buffer output to cover a test interceptor
apps/website/src/cli/__tests__/unit/storage-move-command.unit.test.ts:55 | REFACTOR | functions: readConnectionString deliberately fails if called because a storage-env move must use its supplied environment value | retain the forbidden-prompt sentinel and exact mover arguments
apps/website/src/cli/__tests__/unit/theme-validate-normalize-output.unit.test.ts:49 | REFACTOR | functions: the validation port must remain uncalled when the profile is rejected before validation | retain the exact profile error and empty-call assertion
apps/website/src/cli/__tests__/unit/theme-validate-normalize-output.unit.test.ts:83 | REFACTOR | functions: the normalization port must remain uncalled for missing stylesheet or empty pages | retain both exact input errors and the empty-call assertion
