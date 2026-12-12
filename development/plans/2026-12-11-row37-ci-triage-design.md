# Owner orders row 37 · Tovu CI triage and fix design

## Gemini points

| Point | Decision | Why |
|---|---|---|
| CI totals and shard 3 timeout | Accepted | The completed summaries contain 850 failures in 400 files. Shard 3’s elapsed time matches the 90-minute job limit. The stalled worker remains unidentified. |
| Published package split | Accepted | The root manifest and installed packages confirm nine packages on `0.7.16`, with packages including CMS, Admin, MCP, Integrations, and DevOps still on `0.7.12`. |
| Landed chart and Trash fixes, stale telemetry pin, Short reply default | Accepted | The Recharts admission pin matches the installed manifest, the Trash changes are present, and the telemetry test still expects `0.7.15`. Installed Admin reads Short from Core. |
| Keep the repair small | Accepted | The existing runners, catalog fixtures, and app bindings cover the changes. Runtime confirmation stays limited to permanent deletes on the admin tool surface. |
| Move `every-cli-default-settings.contract` to A | Accepted | Installed `planRun` returns Claude Code `RUN` with `loadsOwn: false`. The same fixture still needs `ASK` with `userMcp` for Codex and Antigravity. |
| Move Fly `host-signals` to C | Accepted | Both installed and source Fly manifests omit `deploymentAdvice`. The row 37 log has **two** conflicting-advice failures. The **34** belong to the earlier merge-23 baseline. |
| Attribute Fly `deploy-config` to the same Jini defect | Rejected | Its two failures come from Tovu’s test capturing `{ message }` objects and asserting strings. The Tovu CLI already defines the object-shaped callback. |
| Identify landed cases and pre-existing merge-23 reds | Accepted | Six completed-shard files exercise the landed fixes. The older baseline overlaps twelve files in this run, including ten Admin files. |
| Explain the error and Postgres allocations and give C/D evidence | Accepted | The log distinguishes route-copy inventory, response ownership, and schema assertions from incident-copy failures and fixture setup errors. The inventory below preserves mixed cases and flags provisional ownership. |
| Static guard and GitHub-provider cases deserve an explanation | Accepted | The guard failures show workspace discovery, missing source input, and `ENOBUFS`. The GitHub-provider case shows a temporary-path `EACCES`. Keep these in D for those specific causes. |
| Move `publish-content/import-errors` fixture work to A | Accepted | Three cases reuse an Express response even though the outcome marker is single-use. The other two failures in the same file remain in the typed-error rerun. |
| Cover all three `withPanelVersion` tools | Accepted | Forms status, menu assignment, and menu Trash publish the host extension. Trash has different field wording and only accepts the version for menus. |
| Add a separate `content_post_delete` catalog exception | Rejected | The generic test already uses `postAgentToolCatalog` from `post-catalog-host.ts`, which incorporates Tovu’s immediate, reversible Trash wording. |
| Filter management and runtime visitor capabilities together | Accepted | Both projections enumerate the shared inventory. Installed Jini has **18 page capabilities**. Management reaches **22 rows** after adding three CMS reads and the site guide. The reviewed visitor set is seven page capabilities. |
| Fix Jini’s publication fallback | Accepted | Installed and source `pageActionPublishedForTarget` allow an unclassified action whenever it has a published element. Jini owns the explicit eligibility decision. |
| Implement connection-wide safe integers | Rejected | Tovu’s `NodeStatement.safeIntegers()` already calls `setReadBigInts`. The fixture is the only caller of the missing connection-wide API, so statement-scoped reads are sufficient. |
| Recheck typed 5xx separately from 4xx and genuine incident IDs | Accepted | Jini source emits typed 5xx copy with a code and an optional reference. Tovu’s deterministic reporter can emit a valid `ERR-7E57-…` reference for a genuine fault. |
| Trace permanent-delete cancellation through the real signal path | Accepted | Source and installed CMS already check `ctx.signal.aborted` after final authorization. The historical failure needs a current-package reproduction through the Tovu binding and daemon/core approval chain. |
| Group the Postgres companion tests | Accepted | Generation, physical schema parity, migration history, checksums, and seed behavior are related checks. The log also exposes independent failures in that group. |
| Give Cloud tasks separate branches and bounded write scopes | Accepted | The previous shared branch would make concurrent pushes race. Exact files below replace the open-ended runtime assignment. |
| Build the SDK and supply Postgres 16 | Accepted | The branch workflow builds `packages/sdk` before testing and gives the root jobs a PG16 service. Match the client tools to that major for archive diagnostics. |
| Preserve all three exchange deadline invariants | Accepted | Installed defaults are 30 minutes for approval, 31 for exchange idle, 31½ for maximum lifetime, and `null` for the delegated transport deadline. |
| Protect approvals and refusal copy in the moved-tools golden | Accepted | The generator serializes cancellation, denied principal, cards, and counters alongside catalog metadata. A metadata refresh can otherwise absorb unrelated failures. |
| Verify visitor dispatch as well as management | Accepted | Management has no per-turn registration list. Runtime must also omit an unbound reviewed action from schemas and refuse it before dispatch. |

## 1. Already done

- **Published install and typechecks passed in the historical run.** Run `48914943026` tested `d1e689a26a`, including the lockfile repair `8b79f168bd`. The published-package typecheck, desktop tests, and browser job passed. The nine `0.7.16` packages are `agent-plugins`, `agent-runtime`, `agentic`, `chat`, `core`, `daemon`, `plugin-catalog`, `protocol`, and `provider-plugins`. Keep the current lockfiles for this build. [CI run](https://github.com/AINSEP/Tovu/actions/runs/48914943026) · [Root manifest](/Users/la/Programming/Tovu/package.json:130)
- **Charts were re-pinned after the run.** `21ecd31c51` points the existing admission check at packaged Recharts `0.7.16`. The provider JS, CSS, and server wrapper retained their reviewed digests. The package-license digest changed. [Tovu chart pin](/Users/la/Programming/Tovu/apps/website/src/server/runtime/composition/charts-recharts-source.ts:25) · [Packaged manifest](/Users/la/Programming/Tovu/node_modules/@jini-ai/provider-plugins/plugins/charts-recharts/0.7.16/jini.plugin.json:4)
- **Trash wording and display landed after the run.** `7e8ec00819` makes the immediate, undoable move explicit. The list and permanent-delete cards show the page’s display kind and title. The stored kind remains `post`. The general catalog comparison already uses the host’s `content_post_delete` wording. [Trash binding](/Users/la/Programming/Tovu/apps/website/src/features/trash/trash-item-tool.ts:95) · [Trash list](/Users/la/Programming/Tovu/apps/website/src/features/trash/tool-registrations.ts:63) · [Permanent-delete card](/Users/la/Programming/Tovu/apps/website/src/server/runtime/composition/permanent-delete-deps.ts:130) · [Post catalog](/Users/la/Programming/Tovu/apps/website/src/features/post/post-catalog-host.ts:13)
- **The panel version check is wired.** `b01ff26493` adds the optional panel field through Tovu’s binding. It compares against the authorized read used by the existing write path. The Forms and Menus suites already pin the field and cover stale versions. The general descriptor comparison still starts from the unextended catalog schemas. [Panel binding](/Users/la/Programming/Tovu/apps/website/src/features/admin-parity/panel-version.ts:8) · [Forms behavior](/Users/la/Programming/Tovu/apps/website/src/assistant/__tests__/tool-registrations.forms.test.ts:826) · [Menus behavior](/Users/la/Programming/Tovu/apps/website/src/assistant/__tests__/tool-registrations.menus.test.ts:488)
- **Typed-error work is in Jini source.** `65ffb9660`, `c885c868b`, and `e8ed3194d` cover typed refusals, unusable incident references, and typed 5xx. The current source External MCP 400 mapper returns the actual field message. Installed CMS still substitutes `Check the highlighted server field and try again.` through `recordFailureCopy`. Installed Integrations already puts screenshot site-path resolution inside `try/finally`, so verify the historical leak on the current pack before proposing another fix. [Jini reporter](/Users/la/Programming/Jini/packages/core/src/errors/reporter.ts:118) · [Jini MCP mapper](/Users/la/Programming/Jini/packages/cms/src/admin-http/routes/external-mcp/error-answers.ts:5) · [Installed MCP mapper](/Users/la/Programming/Tovu/node_modules/@jini-ai/cms/dist/admin-http/routes/external-mcp/error-answers.js:3) · [Installed screenshot implementation](/Users/la/Programming/Tovu/node_modules/@jini-ai/integrations/dist/web-screenshot/web-screenshot.js:298)

## 2. Gap list and failed-file inventory

The seven completed root shards reported **116, 119, 75, 112, 125, 97, and 87** failures in shard order 1, 2, 4, 5, 6, 7, 8. Admin reported **57 and 62** failures across **31 and 27** files. Shard 7’s three expected-to-fail TODOs are outside the total.

| Bucket | Files | Failures | Outcome and disposition |
|---|---:|---:|---|
| **A — Tovu** | 171 | 275 | Repair the proven app and fixture mismatches in §5. This total includes six files for landed-fix verification, twelve with a documented older failure, and residual candidates that need current-base evidence. |
| **B — Jini typed-error release** | 190 | 478 | Restore actionable refusals and reliable incident ownership. Keep the assertions and rerun against published producer packages. |
| **C — Other package or shared-contract candidates** | 25 | 55 | Reproduce the functional differences through the owning entry point. Includes the pre-existing Fly declaration issue. |
| **D — Runner and fixture isolation** | 14 | 42 | Reproduce with the intended workspace, toolchain, process, and database setup. |
| **Total, completed shards** | **400** | **850** | |

Counts assign each file one primary bucket and include all failures reported in that file. `import-errors` contributes five to A for inventory purposes. Its three response-fixture cases are A work and its two typed-error cases belong in the post-release rerun. The current Forms catalog contract gap and the new visitor runtime assertions are outside the historical totals.

**Shard 3.** The captured job started at `01:50:21Z`, started tests at `01:52:43Z`, last printed progress at `01:57:35Z`, and was canceled at `03:20:33Z`. Matrix fail-fast was disabled. The timing supports a stalled test process reaching the job limit. Nine visible failing cases in four additional files remain outside the completed-shard totals. Rerun `domain-no-direct-tool-registration.boundary.test.ts`, `external-mcp-federation-runtime.test.ts`, `merged-readers-batch.test.ts`, and `tool-registrations.authorization.test.ts` under `apps/website/src/assistant/__tests__/`. The last printed test does not identify the stalled worker. [Shard 3 job](https://github.com/AINSEP/Tovu/actions/runs/48914943026/job/150440178267) · [Workflow timeout](/Users/la/Programming/Tovu/.github/workflows/test-branch.yml:74)

The inventories give paths as directory plus filename and failure count. `W/` expands to `apps/website/src/`, `M/` to `apps/admin/src/`, `S/` to `apps/site-chat/src/`, `P/` to `content/agent-plugin-overlays/`, and `R/` to `apps/website/src/server/inbound/admin-http/routes/`. In C and D, `@` is the first relevant line in the captured log. The log is review evidence. The Cloud commands use the repository alone. [Completed-shard log](/Users/la/.claude/harness-tmp/claude-501/s/757674548482/scratchpad/ci/clean.log)

<details>
<summary><strong>A — 171 files · 275 failures</strong></summary>

**Landed-fix verification — 6 files, 10 failures**

```text
W/features/trash/__tests__ | trash-item-page.unit.test.ts 1
R/plugins/__tests__/integration | browser-provider.integration.test.ts 1
W/server/runtime/composition/__tests__ | browser-provider.integration.test.ts 2, bundled-chart-boot.integration.test.ts 1, memory-root-shared-instances.pin.test.ts 1, recharts-package-pin.unit.test.ts 4
```

**Documented older reds — 12 files, 18 failures in this run**

```text
M/__tests__/unit | focus-ring-css.unit.test.ts 1, list-table-detail-card-css.unit.test.ts 1, locale-hook-required-props.source-pin.unit.test.ts 1, narrow-content-column-css.unit.test.ts 2
M/hooks/__tests__ | content-refresh-coverage.unit.test.ts 2
M/lib/__tests__ | admin-literal-copy.unit.test.ts 1, api-request-onok-and-null-body.unit.test.ts 1, dictionary-lookup-sinks.unit.test.ts 1, untranslated-copy.unit.test.ts 3
M/styles/__tests__ | content-editor-header-css.unit.test.ts 3
W/features/agent-plugins/__tests__/unit | tw2-L224-characterization.unit.test.ts 1
W/server/runtime/composition/modules/__tests__ | route-modules.unit.test.ts 1
```

The older Admin note also names `security-panel`, which was absent from these completed summaries. The historical note identifies baseline overlap. It does not establish that every current failure in those files has the same cause. [Merge-23 baseline notes](/Users/la/Programming/Tovu/development/open-bugs.md:1023)

**Confirmed fixes and residual Tovu candidates — 153 files, 247 failures**

```text
M/__tests__/unit | admin-route-lazy-loading.unit.test.tsx 5, selection-ring-css.unit.test.ts 1
M/admin-themes/__tests__ | admin-themes.unit.test.ts 2
M/components/AssistantDock/__tests__ | dock-header.unit.test.tsx 1, use-assistant-runtime-preferences.hooks.unit.test.ts 2
M/components/__tests__ | shared-components-i18n.unit.test.ts 1
M/features/media/__tests__ | media-card-metadata.unit.test.tsx 1, media-i18n.unit.test.ts 1
M/features/pages/__tests__ | PageEditor.unit.test.tsx 1
M/features/publish-content/__tests__ | PublishContentDialog.unit.test.tsx 1
M/features/settings/__tests__ | ExternalMcpSettingsPanel.unit.test.tsx 2
M/features/source-control/__tests__ | SourceControl.unit.test.tsx 1
M/lib/__tests__ | agent-navigation-entities.unit.test.ts 1, credential-input-autocomplete.unit.test.ts 1
M/styles/__tests__ | roles-list-table-css.unit.test.ts 12
W/__tests__ | index-boot.characterization.test.ts 6
W/__tests__/lane-su-pins | p5ab-member-bearer-digest.test.ts 1
W/assistant/__tests__ | byok-google-catalog.test.ts 1, frontend-control-capabilities.test.ts 3, mcp-ui-sandbox-proxy-route.test.ts 1, mcp-ui-secret-form-cards.test.ts 1, moved-tools.golden.test.ts 1, tool-metadata-projections.test.ts 2, tool-read-wording.integration.test.ts 1, tool-registrations.media.test.ts 1
W/assistant/persistence/__tests__ | ddl-parity.test.ts 3
W/cli/__tests__/unit | plugin-command.unit.test.ts 5
W/contracts/core/__tests__ | human-confirm.test.ts 1, tool-surface-exchanges.test.ts 1
W/contracts/core/__tests__/unit | describe-error-for-log.unit.test.ts 1
W/contracts/core/events/__tests__ | forms-notification-retry.test.ts 2, outbox-retry-policies.unit.test.ts 1, outbox-worker.test.ts 1
W/features/__tests__ | features-no-server-imports.boundary.test.ts 1
W/features/agent-plugins/__tests__/unit | bundled-automatic-relevance.unit.test.ts 4, bundled-tovu-theme-package.unit.test.ts 2, search-host-soon.unit.test.ts 2
W/features/api-connections/__tests__ | vendor-neutrality.test.ts 1
W/features/comments/__tests__ | tool-contract.characterization.test.ts 1
W/features/custom-credentials/__tests__ | extract-s8-c2p2-host-inputs.test.ts 1, extract-s8-c2p2c-ports.test.ts 1, extract-s8-x-host-operations.test.ts 1, set-token-agent-tool.unit.test.ts 1
W/features/deployments/deploy-ops/__tests__ | extract-s9-g-deploy.test.ts 1
W/features/deployments/static-publish/__tests__ | deploy-public-url.integration.test.ts 4
W/features/domain-dns/__tests__ | catalog-pin.test.ts 1
W/features/external-mcp/__tests__ | external-mcp-frozen-db.postgres.test.ts 1, frozen-fixture-dump.integration.test.ts 1
W/features/external-mcp/__tests__/unit | operations-tools.unit.test.ts 1
W/features/forms/__tests__ | tool-contract.characterization.test.ts 1
W/features/identity/__tests__ | default-credential-exposure.test.ts 1, repo.sqlite.test.ts 2
W/features/media/__tests__ | content-duplicate.media.test.ts 1, large-upload-routing.test.ts 1, publish-content.overwrite.test.ts 3, upload-limit-single-source.test.ts 1, view-video-tool.test.ts 1
W/features/newsletter/__tests__ | send-pipeline.test.ts 1
W/features/pages/__tests__ | tool-registrations.move-region.test.ts 2, write-region-discovery.integration.test.ts 1
W/features/permanent-delete/__tests__ | catalog-pin.test.ts 1
W/features/post/__tests__ | post.split.characterization.test.ts 1
W/features/publish-content/__tests__ | backstop-policy.private-tables.unit.test.ts 1
W/features/redirects/__tests__ | tool-contract.characterization.test.ts 1
W/features/seo/__tests__ | tool-contract.characterization.test.ts 1
W/features/site-backup/__tests__ | import-download.integration.test.ts 1, import-restore.unit.test.ts 1
W/features/site-backup/__tests__/integration | archive-round-trip.integration.test.ts 1
W/features/site-export/__tests__ | hosted-forms-static.unit.test.ts 1, media-original-urls.test.ts 1
W/features/source-control/__tests__ | credential-setup-projections.unit.test.ts 1
W/features/storage/__tests__ | compaction-recovery.test.ts 1
W/features/taxonomy/__tests__ | tool-contract.characterization.test.ts 1
W/features/theme/__tests__ | tovu-starter-theme-toggle-storage-key.test.ts 2, tovu-theme-theme-toggle-storage-key.test.ts 2
W/features/trash/__tests__ | tool-contract.characterization.test.ts 1
W/features/webhooks/__tests__ | site-key-ensure.pins.unit.test.ts 3, tool-contract.characterization.test.ts 3
W/platform/db/__tests__/parity | vault-boundary-parity.test.ts 1, vault-write-parity.test.ts 6
W/platform/db/__tests__ | schema-postgres-drift.test.ts 2, schema-postgres-parity.test.ts 2, seed-content-store.postgres.test.ts 1, watermark-kernel.dialects.test.ts 1
W/platform/db/migrations/__tests__ | chat-package-adoption.test.ts 3, checksums.test.ts 2, postgres-baseline.test.ts 1, runner.postgres.test.ts 2
W/platform/db/sqlite/__tests__ | publish-backstop-row.sqlite.test.ts 1
W/platform/mail/__tests__/integration | purpose-scoped-mailer-call-sites.integration.test.ts 1
W/platform/site-dir/__tests__/integration | boot-site-dir.integration.test.ts 1, init-site-branches.integration.test.ts 1, move-sites-home.integration.test.ts 1
W/server/__tests__ | admin-post-update-rollback-ledger.test.ts 2, assistant-byok-routes.test.ts 2, b07-trash-handler-gaps.test.ts 2, helper-teardown.unit.test.ts 2
W/server/__tests__/integration | composition-served-site-dir.integration.test.ts 1, hydrate-blob-store-boot.integration.test.ts 2
W/server/__tests__/routes | forms-submit.test.ts 2
W/server/inbound/admin-http/__tests__ | admin-failure-copy.test.ts 1, admin-json-route-ports.test.ts 1
R/fs-files/__tests__ | uncaught-error-dispatch.test.ts 2
R/publish-content/__tests__ | import-errors.test.ts 5
R/users/__tests__ | read-lists.test.ts 1
W/server/inbound/assistant/__tests__ | agent-daemon-server.executable-tools-wiring.unit.test.ts 1, every-cli-default-settings.contract.test.ts 1
W/server/inbound/public-http/http/site/__tests__ | render.golden.characterization.test.ts 1
W/server/inbound/public-http/middleware/__tests__ | site-cookie-consent.regressions.unit.test.ts 1
W/server/inbound/public-http/routes/__tests__/integration | plugin-contributions.auth.integration.test.ts 1
W/server/inbound/public-http/routes/site/__tests__ | comments-submit.test.ts 1, commerce-strip-parity.test.ts 2, pages.response-matrix.characterization.test.ts 3
W/server/runtime/boot/__tests__ | mail-send.golden.test.ts 1
W/server/runtime/composition/__tests__ | agent-plugin-tool-search-ranking.integration.test.ts 1, boot-settings-rejection.integration.test.ts 1, create-app-route-table.pin.test.ts 7, deps-project-credentials.integration.test.ts 1, deps-provider-plugin-boot.integration.test.ts 1, form-file-cleanup-wiring.test.ts 2, memory-root-route-deps-shape.pin.test.ts 1, plugin-runtime-l005-characterization.test.ts 1, process-root-parity.test.ts 1, product-telemetry.unit.test.ts 1, site-guide-tools.test.ts 1, visitor-tools-management.unit.test.ts 2
W/server/runtime/composition/retention-policies | db-free-pages.test.ts 1
W/server/runtime/composition/site-deps/__tests__ | identity-settings.unit.test.ts 1, route-deps-content-chat.characterization.unit.test.ts 1, route-deps-members-mail.characterization.unit.test.ts 1, route-deps-site-providers.characterization.unit.test.ts 1
P/calendly/__tests__ | guidance.test.mjs 1
P/fly/__tests__ | deploy-config.test.mjs 2, package-manifest.test.mjs 1
P/github/__tests__ | source-control-credential.test.mjs 1
P/google-login/__tests__ | exports.test.mjs 1
P/railway/__tests__ | credential-card.test.mjs 1, deploy-config.test.mjs 1
P/render/__tests__ | credential-card.test.mjs 1, deploy-config.test.mjs 1
P/s3-compatible/__tests__ | media-store.integration.test.mjs 1
development/eslint-rules/__tests__ | error-gate.unit.test.ts 4
development/scripts/__tests__ | app-runtime-dependencies.test.ts 1, backfill-media-slugs.test.ts 1, backfill-trashed-items.test.ts 2, bundled-agent-plugin-selection.test.ts 1, dead-path-sweep.test.ts 2, dependency-cruiser.test.ts 1, desktop-assistant-admission.integration.test.ts 1, openapi-contract-fixtures.test.ts 1, sites-move-home.test.ts 3
development/scripts/__tests__/unit | af-cli-characterization.unit.test.ts 3, script-inventory-characterization.unit.test.ts 1
```

The error-adjacent assignments are provisional where the owner is still unclear. `admin-failure-copy` reports a missing `sign-in-handoffs` route noun. `admin-json-route-ports` and the two filesystem cases disagree about Express forwarding and writes. `describe-error-for-log` disagrees on the diagnostic class for hostile objects. `error-gate` is a static rule fixture. Those symptoms need their own app-boundary check before an upstream attribution. The real Postgres fixtures in A reached their assertions. The external MCP case observed `updateOAuthRuntime: 1`, the seed case saw an added `version`, and the runner had additional migration IDs. D’s database-transfer cases failed in setup. [Route-copy failure](/Users/la/.claude/harness-tmp/claude-501/s/757674548482/scratchpad/ci/clean.log:208454) · [External MCP Postgres failure](/Users/la/.claude/harness-tmp/claude-501/s/757674548482/scratchpad/ci/clean.log:139101) · [Transfer setup failure](/Users/la/.claude/harness-tmp/claude-501/s/757674548482/scratchpad/ci/clean.log:110612)

</details>

<details>
<summary><strong>B — 190 files · 478 failures</strong></summary>

This is a rerun queue. Files with only related copy or incident-count symptoms still need attribution at their producer. Also rerun the two typed-error cases in A’s `import-errors`.

```text
M/__tests__ | fqfix-actions.unit.test.tsx 9
M/__tests__/unit | app-hooks-admin-webmcp.unit.test.tsx 8
M/components/__tests__ | EmbedInsertControl.hooks.unit.test.tsx 1, WidgetConfigFields.unit.test.tsx 8
M/features/ai-assistant/__tests__ | AdminSubagents.unit.test.tsx 1, rules.unit.test.ts 1
M/features/deployment/__tests__ | StaticSiteTab.unit.test.tsx 1
M/features/deployment/hooks/__tests__ | use-deployment-overview.unit.test.tsx 1
M/features/email/__tests__ | email-hooks-host.unit.test.ts 2
M/features/import-export/__tests__ | GitBackupCard.unit.test.tsx 1
M/features/plugins/__tests__ | Plugins.unit.test.tsx 1, use-plugin-package-files.hooks.unit.test.ts 2
M/features/roles/__tests__ | Roles.unit.test.tsx 1
M/features/settings/hooks/__tests__ | use-external-mcp.unit.test.ts 1
M/features/sites/__tests__ | SiteExportTab.static.unit.test.tsx 1, Sites.unit.test.tsx 1
M/features/skills/__tests__ | chat-drop.unit.test.tsx 2, skill-dialogs-and-row.unit.test.tsx 1, use-skill-files.hooks.unit.test.ts 3
M/features/storage/__tests__ | Storage.unit.test.tsx 1
M/features/workspace/__tests__ | rules.unit.test.ts 1
M/lib/__tests__ | assistant-transport.ag-ui.approvals.unit.test.ts 1, assistant-transport.ag-ui.unit.test.ts 6, assistant-transport.run-death.unit.test.ts 3, assistant-transport.run-status.unit.test.ts 2, settings-events.unit.test.ts 1, widget-embed-extension.hooks.unit.test.ts 1, widget-embed-extension.unit.test.tsx 1
S/__tests__ | site-assistant-transport.ag-ui.test.ts 2, site-assistant-transport.test.ts 3
W/assistant/__tests__ | ask-choice-typed-input.integration.test.ts 1, batch-tool-inputs.test.ts 1, delegated-tool-error-disclosure.test.ts 1, theme-list-files-malformed-input-status.integration.test.ts 3
W/cli/__tests__/integration | serve-export-teardown.integration.test.ts 2
W/features/agent-plugins/__tests__/integration | layout-b-memory.integration.test.ts 2
W/features/agent-plugins/__tests__/unit | federate-mcp.unit.test.ts 4
W/features/deployments/__tests__ | publish-agent-tools.unit.test.ts 2
W/features/deployments/static-publish/__tests__ | adapter.provider-errors.unit.test.ts 3, adapter.unit.test.ts 3, domain-publish-tool.unit.test.ts 1, publish-operation.unit.test.ts 1, publish-run.unit.test.ts 6
W/features/fs-files/__tests__ | copy-tool.test.ts 1
W/features/media-import/__tests__ | import-video-conversion-wiring.test.ts 1
W/features/navigation/__tests__ | publish-content.characterization.test.ts 1
W/features/newsletter/__tests__ | http-error-responses.cutover.test.ts 3
W/features/pages/__tests__ | html-undo.integration.test.ts 1
W/features/post/__tests__ | tool-registrations.optimistic-concurrency.test.ts 1
W/features/publish-content/__tests__ | apply-loop.characterization.test.ts 6, apply-loop.test.ts 4, peer-transport.test.ts 1, repo-handler.characterization.test.ts 1
W/features/redirects/__tests__ | publish-content.characterization.test.ts 1, publish-content.test.ts 1
W/features/site-backup/__tests__ | import-failures.integration.test.ts 1, import-registry.unit.test.ts 1, share-snapshot-location.integration.test.ts 3, sources.unit.test.ts 2, static-copy.unit.test.ts 1
W/features/site-export/__tests__ | site-exporter.test.ts 2
W/features/site-update/__tests__ | apply-tool.test.ts 2
W/features/theme/__tests__ | theme-edit-batch-same-file.test.ts 3
W/features/trash/__tests__ | directory-adapter.test.ts 3
W/platform/db/sqlite/__tests__ | import-database.unit.test.ts 3, share-database.integration.test.ts 2
W/server/__tests__ | admin-external-mcp-oauth-routes.test.ts 1, admin-external-mcp-routes.test.ts 1, admin-integrations-routes.test.ts 3, admin-page-html-route.test.ts 2, api-key-routes.test.ts 2, assistant-run-finalizer.reporting.unit.test.ts 1, b07-workspace-handler-gaps.test.ts 2, composed-reporter-bound-sites.unit.test.ts 6, identity-policy-permission-removal.test.ts 3, media-rendition-route.test.ts 1, visitor-assistant-readiness.integration.test.ts 5
W/server/__tests__/integration | credentials-real-composition.unrun.integration.test.ts 4, forms-real-composition.unrun.integration.test.ts 4, gated-mutations-real-composition.unrun.integration.test.ts 1, member-magic-link-real-composition.unrun.integration.test.ts 2, recovery-restore-real-composition.unrun.integration.test.ts 1, redirects-real-composition.unrun.integration.test.ts 2, settings-real-composition.unrun.integration.test.ts 2, themes-activation-real-composition.unrun.integration.test.ts 2
W/server/__tests__/routes | change-sets-revert.test.ts 2, content-post-get-by-slug.test.ts 4, database-migrate-forward-routes.test.ts 1, database-restore-points-routes.test.ts 1, members-auth.test.ts 1, members-public-sign-in.test.ts 3, pages-update-html-auth.test.ts 2, publish-content-pull-blobs.integration.test.ts 1, publish-content-types-round-trip.test.ts 1, publish-credentials-route.test.ts 1, publish-trust-revocation-gate.test.ts 1, redirects-create.test.ts 4, source-control-credentials-route.test.ts 1, system-routes-gap-fill.test.ts 2
W/server/__tests__/unit | forms-module-sender.unit.test.ts 1
W/server/inbound/admin-http/__tests__ | admin-raw-route-ports.test.ts 1, owner-passkey-ceremony-http.integration.test.ts 1, owner-passkey-routes.unit.test.ts 1, owner-recovery-routes.test.ts 6
W/server/inbound/admin-http/http/__tests__ | plugin-hook-error.redaction.unit.test.ts 1, plugin-hook-error.test.ts 3, unexpected-route-errors.test.ts 2
R/agent-plugins/__tests__/integration | agent-plugin-install-zip.integration.test.ts 7, agent-plugin-install-zip.wire.integration.test.ts 1, agent-plugin-set-enabled.integration.test.ts 7
R/agent-plugins/__tests__ | memory.errors.unit.test.ts 1
R/agent-plugins/__tests__/unit | install-response.unit.test.ts 13
R/api-keys/__tests__ | deps.test.ts 4, handler-failures.test.ts 2
R/consent/__tests__ | routes.test.ts 2
R/database/__tests__ | migrate-forward-errors.test.ts 1
R/external-mcp/__tests__ | external-mcp-route-failures.unit.test.ts 3, oauth-error-mapping.test.ts 14
R/forms/__tests__ | pull-submissions-tw4.unit.test.ts 3, pull-submissions.unit.test.ts 1
R/integrations/__tests__ | create.test.ts 7, integrations-route-failures.unit.test.ts 2
R/integrations/__tests__/integration | create-delete-pause.integration.test.ts 3
R/members/__tests__ | disable.test.ts 2, disable.unit.test.ts 1, members-route-failures.unit.test.ts 2
R/members/__tests__/unit | h4-magic-link.unit.test.ts 2
R/newsletter/__tests__ | create-list.test.ts 2, error-mapping.test.ts 10, import-subscriptions.test.ts 1, send-test-campaign.test.ts 1
R/pages/__tests__ | pages-route-gaps.test.ts 1
R/plugins/__tests__/unit | install-route.unit.test.ts 1, preview-route.unit.test.ts 1, provider-settings-route.unit.test.ts 1
R/posts/__tests__ | author.test.ts 1, read-routes.test.ts 1
R/posts/__tests__/unit | h4-autosave.unit.test.ts 1
R/presentation/__tests__ | get.test.ts 1, patch-active-theme.test.ts 3
R/publish-content/__tests__ | backstop.routes.pins.test.ts 2, import.routes.pins.test.ts 3, peer-transport.routes.pins.test.ts 22, peers.routes.test.ts 1
R/settings/__tests__ | comments-provider-protection.test.ts 4, shared.unit.test.ts 1, visitor-tools-protection.integration.test.ts 6
R/skills/__tests__/integration | skills-http.integration.test.ts 1
R/system/__tests__ | mail-activity.unit.test.ts 1, mail-dns-and-test-send.unit.test.ts 3, publish-site-listing.unit.test.ts 2, site-share-failures.test.ts 9, site-shares.integration.test.ts 2, site-shares.wire.test.ts 2
R/system/__tests__/unit | h4-publish.unit.test.ts 1
R/themes/__tests__ | explore-file-reset-route-branches.test.ts 1
R/trash/__tests__ | l255-characterization.test.ts 2
R/users/__tests__ | assign-role.test.ts 3, attach-policy.test.ts 3, create-policy.test.ts 1, create-role.test.ts 1, create.test.ts 3, delete-policy.test.ts 1, delete-role.test.ts 1, disable.test.ts 4, enable.test.ts 9, owner-protection.test.ts 4, reset-password.test.ts 2, update-policy.test.ts 1, update-role.test.ts 4, update.test.ts 4, write-policy-permission.test.ts 3
R/workspace/__tests__ | read-update.test.ts 2
W/server/inbound/assistant/__tests__ | agent-daemon-scope.behavior.integration.test.ts 1
W/server/inbound/public-http/routes/__tests__ | mail-feedback.unit.test.ts 4, plugin-contributions.unit.test.ts 3
W/server/inbound/public-http/routes/content/posts/__tests__ | get-by-slug-errors.test.ts 2
W/server/inbound/public-http/routes/members/__tests__ | member-auth-errors.test.ts 3
W/server/inbound/public-http/routes/site/__tests__/integration | site-title.integration.test.ts 1
W/server/inbound/public-http/routes/site/__tests__ | search.route.test.ts 2, seo-documents.wire-pins.test.ts 4
W/server/inbound/public-http/routes/site/__tests__/unit | h4-newsletter.unit.test.ts 2
W/server/inbound/shared/__tests__ | observability-error-report.test.ts 2
W/server/runtime/boot/__tests__ | resolve-mailer.unit.test.ts 1
W/server/runtime/composition/__tests__ | create-app-precedence.pin.test.ts 1, plugin-runtime.provider-plugins.test.ts 2, provider-plugins.unit.test.ts 3
W/server/runtime/composition/modules/__tests__ | assistant-routines.integration.test.ts 2, assistant-tool-exec.integration.test.ts 1
W/server/runtime/composition/modules/run-finalizer/__tests__ | checkpointer.unit.test.ts 3
```

</details>

<details>
<summary><strong>C — 25 files · 55 failures</strong></summary>

```text
M/components/__tests__ | WidgetPickerDialog.hooks.unit.test.tsx 1 @28156, WidgetSelectionDialog.unit.test.tsx 1 @28183
M/features/pages/__tests__ | use-page-editor.unit.test.ts 3 @28650
M/features/plugins/__tests__ | AgentPlugins.unit.test.tsx 1 @58512
M/features/posts/__tests__ | PostUrlDialog.chromecheck.unit.test.tsx 1 @28686
W/assistant/__tests__ | ask-choice-tool.test.ts 2 @109929, automatic-agent-plugins.integration.test.ts 2 @84509, tool-catalog-query.entries.test.ts 2 @138915, tool-registrations.theme-set-active.test.ts 1 @138993
W/assistant/site/__tests__ | capability-registry.test.ts 2 @162776
W/features/custom-credentials/__tests__ | tool-registrations.model-facing-errors.test.ts 2 @110436
W/features/members/__tests__ | tool-registrations.model-facing-errors.test.ts 1 @183783
W/features/pages/__tests__ | tool-registrations.write-region.test.ts 4 @163048
W/features/permanent-delete/__tests__ | tool-registrations.test.ts 10 @183869
W/features/plugin-runtime/__tests__/unit | host-binding.unit.test.ts 1 @111067
W/features/plugins/__tests__ | data-module-indexes.test.ts 1 @85127, data-module.test.ts 4 @111077
W/features/post/__tests__ | tool-registrations.kind-status-validation-status.integration.test.ts 3 @139320, tool-registrations.model-facing-errors.test.ts 2 @226523
W/features/site-export/__tests__ | site-exporter.observability.unit.test.ts 2 @140388
W/features/theme/__tests__ | theme-read-file-window.test.ts 1 @111392
W/features/web-screenshot/__tests__ | web-screenshot.unit.test.ts 1 @208055
R/forms/__tests__ | l244-characterization.unit.test.ts 4 @85617
R/media/__tests__ | media-route-failures.unit.test.ts 1 @85737
P/fly/__tests__ | host-signals.test.mjs 2 @209491
```

The credential, member, and post validation cases carry `BAD_REQUEST` with structured command recovery, including field issue paths. Verify the compatibility of that envelope and the plain message through the shared command gate. The media case changed HTTP status from `200` to `409`. The plugin data failures concern rollback diagnostics and path disclosure, so verify rollback state and the redacted diagnostic separately. The Admin signals concern selection, preview submission, focus, and one transport terminal outcome. These are leads to verify with the owning entry points. [Command recovery implementation](/Users/la/Programming/Jini/packages/core/src/tool-command-contract.ts:66)

</details>

<details>
<summary><strong>D — 14 completed-shard files · 42 failures</strong></summary>

```text
W/__tests__ | no-first-party-require.boundary.test.ts 1 @84505
W/cli/__tests__/integration | init-storage.postgres.test.ts 3 @207558
W/features/database-transfer/__tests__ | copy-engine.postgres.test.ts 14 @110612, tool-registrations.postgres.test.ts 7 @207702
W/features/deployments/deploy-targets/__tests__ | no-vendor-in-core.boundary.test.ts 2 @162996
W/features/source-control/__tests__ | bundled-github-providers-boot.integration.test.ts 1 @163256
W/features/webhooks/__tests__ | secret-scan-guard.test.ts 1 @226612
W/platform/db/migrations/__tests__ | archive-legacy-commerce.postgres.test.ts 1 @163476
W/server/__tests__ | admin-local-boot-session-route.test.ts 1 @184364
W/server/__tests__/integration | database-migration-reconciliation-boot.integration.test.ts 5 @163773
W/server/__tests__/routes | deployment-overview-site-key.test.ts 2 @111985
W/server/inbound/admin-http/__tests__ | sign-in-handoff.unit.test.ts 1 @184704
W/server/runtime/lifecycle/__tests__ | agent-daemon-real-spawn.test.ts 2 @165493
development/scripts/__tests__ | desktop-assistant-evidence.unit.test.ts 1 @165561
```

`no-first-party-require` rejected the workspace glob `apps/desktop`. `no-vendor-in-core` could not find its required desktop scan input. The secret scan hit `spawnSync /usr/bin/git ENOBUFS`. The held GitHub-provider fixture failed on `EACCES`. The desktop evidence suite could not load Electron in the lean install. The separate desktop admission suite is in A because its failure names a moved import, and the installed daemon exports the replacement. `init-storage.postgres`, deployment overview, sign-in handoff, and daemon spawn show real-home isolation refusals. The archive suite shows PG16 rejecting `SET transaction_timeout`. [Workspace glob failure](/Users/la/.claude/harness-tmp/claude-501/s/757674548482/scratchpad/ci/clean.log:62437) · [Archive failure](/Users/la/.claude/harness-tmp/claude-501/s/757674548482/scratchpad/ci/clean.log:163476) · [Desktop admission import failure](/Users/la/.claude/harness-tmp/claude-501/s/757674548482/scratchpad/ci/clean.log:225979)

</details>

## 3. Design per gap

### A1. Catalog and tool contracts — Tovu

**Outcome.** Discovery describes the inputs the installed executor accepts, and catalog changes can be reviewed without weakening behavior assertions.

- In `product-telemetry.unit.test.ts`, pin the declared `@jini-ai/plugin-catalog` range to `^0.7.16` and the lock resolution to `0.7.16`. Preserve the package ownership, subpath, and standalone vendor dependency assertions.
- In `tool-registrations.contracts.test.ts`, extend the **expected** catalog descriptor before the existing routing, batch, and rewrite steps. Add `expectedVersion` to `properties` for `forms_set_definition_status`, `menus_assign_location`, and `trash_item`. Pin `{ type: "integer", minimum: 0 }` with the existing per-tool description. Forms and Menus use `Pass panel.version from get_page_context for the open item.` Trash uses `For menus only, pass panel.version from get_page_context.` Keep each original `required` array and compare the full wire schema and description. Use the catalog’s existing post override through `postAgentToolCatalog`. The live `withPanelVersion` handler and its authorization and write ordering already satisfy this change.
- Run the moved-tools golden read-only first. Generate a candidate through `MOVED_TOOLS_GOLDEN_WRITE=1` and retain only changes attributable to the current catalog, including verified guidance metadata and the single-or-batch note schema. Preserve refusal specificity, cancelled and denied-principal outcomes, authorization, card behavior, and I/O counters. Apply the same review to the feature characterizations and two SHA pins in §5. If a golden mixes verified catalog drift with unresolved safe-failure copy, retain the expected refusal and report the remaining diff. For Webhooks, the two version failures are separate from the descriptor fixture. [General comparison](/Users/la/Programming/Tovu/apps/website/src/assistant/__tests__/tool-registrations.contracts.test.ts:473) · [Panel descriptions](/Users/la/Programming/Tovu/apps/website/src/features/admin-parity/panel-version.ts:15) · [Golden writer](/Users/la/Programming/Tovu/apps/website/src/assistant/__tests__/moved-tools.golden.test.ts:163)

### A2. Runtime contracts and fixtures — Tovu

**Visitor tools.** Use one explicit list in `visitor-page-tools.ts`, in the order already asserted by management: `page.find_elements`, `page.highlight`, `page.scroll_to`, `page.click`, `page.fill`, `page.select_option`, `page.navigate`. Filter `VISITOR_PAGE_CAPABILITIES` against that list and preserve Tovu’s navigation-by-slug descriptor. `builtinVisitorToolsCatalog({})` uses the same reviewed capabilities for page rows and their effect metadata. In `createVisitorPageCapabilities({ deps, page })`, omit reviewed capabilities for which `page.registrations` supplies no handler. In `createSiteCapabilityRegistry(deps, options)`, project page schemas from the reviewed descriptors for the IDs that were actually bound, then apply the existing `executor.isAdvertised` filter. The management view lists eligible tools site-wide. The turn registry additionally depends on the current registration set, visitor policy, and current publication. Route and workspace checks, live DOM checks, and the existing visitor Fill/Select/Submit rules in SPEC-046 continue to apply. [Visitor page binding](/Users/la/Programming/Tovu/apps/website/src/assistant/site/visitor-page-tools.ts:53) · [Registry](/Users/la/Programming/Tovu/apps/website/src/assistant/site/capability-registry.ts:139) · [Management catalog](/Users/la/Programming/Tovu/apps/website/src/server/runtime/composition/visitor-tools-management.ts:13) · [SPEC-046](/Users/la/Programming/Tovu/ADS-memory/specs/046-site-assistant-page-actions/spec.md:323)

**CLI settings and exchange deadlines.** In the existing CLI fixture, assert the per-CLI outcome for both the site-wide and per-agent personal-MCP-off settings. Expect Claude Code `{ verdict: "RUN", loadsOwn: false, bridged: true }` and preserve the two `ASK` cases, the owner default, and host restriction coverage. In `human-confirm.test.ts`, assert the card deadline against `DEFAULT_SURFACE_IDLE_TTL_MS`. In `tool-surface-exchanges.test.ts`, use `APPROVAL_WAIT_TIMEOUT_MS` from `@jini-ai/core`, both surface defaults from `@jini-ai/daemon/surface-exchanges`, and `DEFAULT_DELEGATED_TOOL_TIMEOUT_MS` from `@jini-ai/mcp`. Require `approval < idle <= lifetime` and require any finite delegated timeout to exceed the lifetime. Keep the existing fake-clock expiry, cancellation, and single settlement checks. [Installed planner](/Users/la/Programming/Tovu/node_modules/@jini-ai/agent-runtime/dist/native-tool-policy.js:96) · [Installed exchange defaults](/Users/la/Programming/Tovu/node_modules/@jini-ai/daemon/dist/surface-exchanges.js:13) · [Installed MCP default](/Users/la/Programming/Tovu/node_modules/@jini-ai/mcp/dist/server/tools/delegated-tool.js:114)

**SQLite fixtures.** In `mcp-credentials-frozen.fixture.ts`, use `.safeIntegers()` on the frozen dump’s `SELECT` and on both sides of the exact-value snapshot comparison in the integration case. Keep the default snapshot shape for existing callers by adding an optional `safeIntegers` setting to `snapshotFrozenRows({ db }, options)` if needed. Remove the three `defaultSafeIntegers` calls from the test. Keep `9007199254740993n`, BLOB bytes, REAL values, workspace isolation, and credential-open assertions. The driver already supports the statement method and the fixture serializer already handles `bigint`. For contention fixtures, use Tovu’s `openSqliteDatabase(file, options)` for both sides of an in-process lock, and preserve the real transaction and cleanup. For boot EC-05, which specifies another process, use the existing child-process lock pattern from `apps/desktop/src/nested-sites-migration.test.ts`. Wait for the child’s lock signal before boot and then close the child. Preserve the existing real page touch under exclusive locking mode. [SQLite statement adapter](/Users/la/Programming/Tovu/apps/website/src/platform/db/kernel/drivers/sqlite-driver.ts:199) · [Dump fixture](/Users/la/Programming/Tovu/apps/website/src/features/external-mcp/__tests__/fixtures/mcp-credentials-frozen.fixture.ts:116) · [Child lock pattern](/Users/la/Programming/Tovu/apps/desktop/src/nested-sites-migration.test.ts:140)

**Postgres schema and history.** Run `schema-postgres-drift`, `schema-postgres-parity`, `postgres-baseline`, `checksums`, `runner.postgres`, and `seed-content-store.postgres` together. The generated contract maps the SQLite `blob_gc_journal.attempts` counter to `bigint`. Checked-in Postgres schema and migration `0048_blob_gc_journal` currently use `integer`. The historical baseline report also names `external_mcp_servers.version`, and the checksum suite names older steps `0002` and `0012`. A generator run alone cannot reconcile those discrepancies. Inspect the generated delta and record the fresh and migrated physical schemas and migration IDs. The build may commit generator output if the current base already has matching physical schema and history. Otherwise report the concrete delta, with existing ledger pins and shipped migrations preserved. Treat seed workspace ownership and the external MCP lease/write count as separate assertions. [Schema generator](/Users/la/Programming/Tovu/development/scripts/generate-postgres-schema.ts:696) · [Postgres generated schema](/Users/la/Programming/Tovu/apps/website/src/platform/db/schema.postgres.ts:105) · [Migration 0048](/Users/la/Programming/Tovu/apps/website/src/platform/db/migrations/0048_blob_gc_journal.ts:19) · [Checksum contract](/Users/la/Programming/Tovu/apps/website/src/platform/db/migrations/__tests__/checksums.test.ts:12)

**Other proven fixtures.** In `import-errors.test.ts`, allocate one `capturingResponse()` per send, including the explicit-503-versus-default-507 case, and reuse the reporter across the paired sends. Keep the existing per-request status, incident count, and redaction assertions. The response marker remains single-use. In the Fly, Railway, and Render deploy-config tests, capture `stdout({ message })` and `stderr({ message })` as strings. Preserve the actual config, file, and operator-note assertions. In `desktop-assistant-admission.integration.test.ts`, import `createRunActiveContextStore` from installed `@jini-ai/daemon/http` and keep `registerRunActiveContextRoute` from Tovu’s host binding. The test supplies a local stand-in for Electron evaluation while exercising real HTTP and durable admission. [Import fixture](/Users/la/Programming/Tovu/apps/website/src/server/inbound/admin-http/routes/publish-content/__tests__/import-errors.test.ts:46) · [CLI output port](/Users/la/Programming/Tovu/apps/website/src/cli/commands/deploy-config.ts:55) · [Daemon export](/Users/la/Programming/Tovu/node_modules/@jini-ai/daemon/dist/http/index.js:5)

### A3. Admin compatibility — Tovu

**Outcome.** The dock reflects the selected reply length, direct links still lazy-load the right screens, and the Policies table keeps desktop and narrow layouts.

- In `dock-header.unit.test.tsx`, expect Short checked with installed `DEFAULT_CHAT_DISPLAY` and keep all three selection callbacks. In `use-assistant-runtime-preferences.hooks.unit.test.ts`, assert Short before hydration and Detailed after hydration. Seed the rapid-reversal case with a stored Normal preference and wait for hydration before calling Short then Normal. Assert both save diffs and the final preference.
- In `admin-route-lazy-loading.unit.test.tsx`, mock the exact leaves imported by `panel-pages.ts`: `features/providers/Providers`, `features/plugins/Plugins`, `features/email/email-panel`, `features/security/Security`, and `features/pages/PageEditor`. Export the actual symbols, including `EmailPanel` and `EmailTemplateEditorPanel`, and keep the expected user-visible probe names. Give the Pages list and editor separate mock module IDs so the editor route still proves the list module was never evaluated.
- In `roles-list-table-css.unit.test.ts`, extract the class from the emitted `table` element in installed `PoliciesSection.js`. The heading now has `jini-visually-hidden` and occurs first. Keep the exact `jini-roles-list-table` check and all desktop and responsive selector checks against Tovu’s existing stylesheet. [Installed preferences](/Users/la/Programming/Tovu/apps/admin/node_modules/@jini-ai/admin/dist/shell/components/AssistantDock/assistant-runtime-preferences.js:4) · [Lazy imports](/Users/la/Programming/Tovu/apps/admin/src/panel-pages.ts:25) · [Policy table test](/Users/la/Programming/Tovu/apps/admin/src/styles/__tests__/roles-list-table-css.unit.test.ts:13)

### B. Typed refusals and incident ownership — Jini

**Outcome.** The caller gets the actionable refusal or one usable incident reference, and operator diagnostics are redacted.

Check the **actual response/body or received tool result** together with its status, code, field details, and reporter calls. Use the patterns as search aids. For a typed input or policy refusal, a reference is unexpected and the reporter count should be zero. For a genuine fault with a working reporter, check one incident and the corresponding reference. A deterministic `ERR-7E57-…` can be correct for that case. A typed 5xx should retain approved text and its code even when the reporter is missing or throwing. The all-zero ID is unusable and should be absent from caller copy.

```regex
 \(error ERR-[0-9A-Fa-f]{4}(?:-[0-9A-Fa-f]{4}){3}\)$
 \([A-Z][A-Z0-9_-]*, error ERR-[0-9A-Fa-f]{4}(?:-[0-9A-Fa-f]{4}){3}\)$
 \([A-Z][A-Z0-9_-]*\)$
ERR-0000-0000-0000-0000
ERR-7E57-0000-0000-[0-9A-Fa-f]{4}
Check the highlighted server field and try again\.
Check the newsletter settings and try again\.
Check that the value matches the setting type and allowed values\.
The server could not finish this request\. Nothing was changed\.
The browser action could not finish\.
```

For the code-only form, assert the expected code from the envelope as well. Where a test expects raw exception or process output, verify the relevant detail at the redacted operator boundary and preserve the caller’s actionable contract. [Jini formatters and receipt API](/Users/la/Programming/Jini/packages/core/src/errors/reporter.ts:118) · [Tovu deterministic reporter](/Users/la/Programming/Tovu/apps/website/src/server/__tests__/helpers/route-incident-reporter.ts:22)

### C. Functional package behavior — Jini and Tovu boundary verification

**Outcome.** The released packages preserve publication eligibility, cancellation, cleanup, structured validation, and discovery. The handoff in §5 names the package and the observed behavior. The present Tovu build can constrain its visitor projection through its existing binding. The shared `pageActionPublishedForTarget` fallback requires a Jini change.

### D. Runner and fixture isolation — Tovu CI

**Outcome.** The existing branch workflow completes with a usable summary. Use the existing selected-file workflow for shard 3’s four partial files and partition the original shard input to isolate a reproducing stall. Run the home-isolation cases with the existing helpers. Match PG16 server, `pg_dump`, and `pg_restore` for the archive case. Reproduce the transfer fixture’s `psql` setup separately before interpreting transfer assertions. Run desktop-dependent checks in their supported workspace and distinguish static inventory errors from test behavior. Change the workflow only when reproduction identifies a workflow defect. [Selected-file workflow](/Users/la/Programming/Tovu/.github/workflows/test-files.yml:31) · [Branch workflow](/Users/la/Programming/Tovu/.github/workflows/test-branch.yml:74) · [Transfer fixture](/Users/la/Programming/Tovu/apps/website/src/features/database-transfer/__tests__/pg-test-db.ts:21)

## 4. Tests

“Failing-first” means capture the current reproducible failure first, or add the narrow assertion before the corresponding production edit. Existing settled behavior is a regression guard.

| Gap | Test and assertion | Type |
|---|---|---|
| A1 telemetry | `product-telemetry.unit.test.ts` checks the manifest range and lock resolution. Capture the old `0.7.15` assertion failure before updating the pin. | **failing-first** |
| A1 catalog | `tool-registrations.contracts.test.ts` compares every wire descriptor with the independently extended expectations for all three panel tools. `moved-tools.golden.test.ts`, the feature characterizations, and the two catalog-pin suites start with comparison mode. | **failing-first** |
| A1 behavior | `tool-registrations.forms.test.ts`, `tool-registrations.menus.test.ts`, and `trash-item-page.unit.test.ts` retain valid/stale panel behavior and correct page Trash dispatch. Moved-tools keeps refusal, approvals, cards, and counter checks. | **regression guard** |
| A2 visitor management | `visitor-tools-management.unit.test.ts` asserts the exact eleven rows, presentation fields, effects, and default modes. The current 22-row projection fails. | **failing-first** |
| A2 visitor execution | Add cases in `visitor-page-policy.unit.test.ts` exercising `createVisitorPageCapabilities` and `createSiteCapabilityRegistry`. An admin-only registration stays out of visitor capabilities and model schemas and never dispatches. A missing reviewed registration leaves registry creation usable, stays out of schemas, and is refused without a handler call. A reviewed, registered action can still execute on a live eligible publication under the existing mode. | **failing-first** |
| A2 visitor behavior | Existing `visitor-page-resolver.unit.test.ts` and `visitor-page-confirmation.unit.test.ts` retain public target resolution, stale publication refusal, and existing consent behavior. | **regression guard** |
| A2 CLI and exchange | `every-cli-default-settings.contract.test.ts`, `human-confirm.test.ts`, and `tool-surface-exchanges.test.ts` witness the old Claude `ASK`, old card deadline, and old six-minute invariant, then assert the installed contracts. | **failing-first** |
| A2 SQLite | `frozen-fixture-dump.integration.test.ts` preserves exact signed-64-bit value, BLOB, REAL and usable credential pointers. The contention tests in §5 preserve busy/refusal, no interleaved write, and unchanged source/destination data. | **failing-first** |
| A2 Postgres | `schema-postgres-{drift,parity}.test.ts` witness the current mismatch. `postgres-baseline.test.ts`, `checksums.test.ts`, `runner.postgres.test.ts`, and `seed-content-store.postgres.test.ts` separately exercise applied DDL, immutable history, both ledger namespaces, and existing-workspace ownership. | **failing-first** |
| A2 boundary fixtures | `import-errors.test.ts` runs both request orders and the 503/507 case with distinct responses and expected incident counts. The three deploy-config tests verify delivered strings and config output. Desktop admission imports from the installed owner and still checks the existing admitted and refused HTTP outcomes. | **failing-first** |
| Landed changes | Rerun the six named chart and Trash files in §2 on the current base. | **regression guard** |
| A3 Admin | The two reply-length tests, the lazy-loading suite, and the Policies CSS suite reproduce their current mismatches before changing expectations or mock paths. | **failing-first** |
| A3 preferences | The same Admin suites keep stored Normal and Detailed, both rapid reversal saves, and the unrelated-route and responsive-style assertions. | **regression guard** |
| B typed errors | Jini’s `reporter.test.ts` and `external-mcp-route-failures.unit.test.ts` must distinguish typed 400 with zero records, typed 503 with one usable receipt, and unknown 500 with safe copy. Include missing and throwing reporters. | **failing-first** |
| B release | Keep and rerun the Bucket B assertions and the two typed import cases against the owning published packages, checking status, code, details, and counts. | **regression guard** |
| C publication | In Jini’s existing agentic publication tests, a capability with no explicit visitor rule stays ineligible even with an otherwise valid published element. Existing reviewed navigation, discovery, read, and action classes still work. | **failing-first** |
| C cancellation and cleanup | The existing Tovu permanent-delete case requires `removed: false` and zero writes when abort occurs during final authorization. The screenshot case requires exactly one server close on a rejected site-path operation. Capture a red before changing either package. A pass on the current pack is a regression guard for the historical failure. | **failing-first** |
| C shared contracts | Reproduce the nested-choice rejection, empty discovered properties, region decoding, Fly advice conflict, and form no-op version increment with the referenced fixtures before changing their owners. | **failing-first** |
| D runner | The existing selected-file reproduction for transfer setup, archive restore, or the isolated shard-3 stall must fail in the observed setup before a runner repair. Keep the underlying integration assertions. | **failing-first** |

## 5. Build brief — Bucket A only

**Repository** `AINSEP/Tovu`. **Base** `origin/fix/jini-0715-wiring`. The prior design inspected `020fc07631`. Use the latest remote base and record its SHA. Check that the landed chart, Trash, and panel-version commits are present. Use the current checked-in npm locks and the latest Node 24 patch, with the CI Node version recorded alongside results. Use the following distinct branches, each from that base:

| Task | Branch | Write scope |
|---|---|---|
| 1. Catalog contracts | `codex/37-catalog` | The telemetry assertion, general descriptor test, moved-tools JSON, seven feature descriptor goldens, and two catalog SHA pins listed below. |
| 2. Runtime and fixtures | `codex/37-runtime-db` | The visitor projection files and targeted tests, CLI and exchange tests, SQLite/import/deploy/desktop fixtures below. PG work is diagnosis plus a generated-file change only if existing physical schema and history already agree. |
| 3. Admin compatibility | `codex/37-admin` | The four Admin test files listed below. |

The commands below are the dispatch scope. The remaining inventory is available for reporting and later triage. Preserve the operator’s authority, existing permanent-delete confirmation, and the existing scoped visitor policy. Tovu wires the packages at the app boundary. Package manifests and lockfiles stay pinned, and the existing scripts and exports are sufficient.

**Common setup and checks**

```bash
node development/scripts/install-without-desktop.mjs ci
npm run build --workspace=packages/sdk
npm ci --prefix apps/site-chat
npm ci --prefix apps/admin

root_test() {
  TSX_TSCONFIG_PATH=apps/site-chat/tsconfig.json \
    node --no-wasm-code-gc --import tsx \
    --import ./development/test-support/composed-bundle-env.ts \
    --test --experimental-test-module-mocks --test-concurrency=1 -- "$@"
}
```

Record the untouched baseline for the relevant command blocks, including any baseline reds. Run the same targeted checks after each logical change. At the end of each branch, run the following checks and report the outcomes.

```bash
mapfile -t lint_files < <(
  git diff --name-only origin/fix/jini-0715-wiring...HEAD |
    rg '\.(ts|tsx|js|jsx|mjs|mts|cjs|cts)$'
)
if ((${#lint_files[@]})); then
  npx --no-install oxlint -c .oxlintrc.json -- "${lint_files[@]}"
fi
npm run typecheck
npm run typecheck:admin
```

Commit per logical unit or every 5–10 minutes, whichever comes first. Rebase immediately before pushing, verify each push, and report the branch and every pushed SHA. Record exact checks, residual failures and their causes when established. Keep each task on its own branch.

### Task 1. Catalog contracts

Use the existing catalog descriptor and schema derivations described in A1. The tests and fixtures in this task are:

```bash
root_test \
  apps/website/src/server/runtime/composition/__tests__/product-telemetry.unit.test.ts \
  apps/website/src/assistant/__tests__/tool-registrations.contracts.test.ts \
  apps/website/src/assistant/__tests__/tool-registrations.forms.test.ts \
  apps/website/src/assistant/__tests__/tool-registrations.menus.test.ts \
  apps/website/src/assistant/__tests__/moved-tools.golden.test.ts \
  apps/website/src/features/{comments,forms,redirects,seo,taxonomy,trash,webhooks}/__tests__/tool-contract.characterization.test.ts \
  apps/website/src/features/{domain-dns,permanent-delete}/__tests__/catalog-pin.test.ts
```

Write `apps/website/src/assistant/__tests__/fixtures/moved-tools.golden.json` only after reviewing the candidate. Use the existing writer and inspect the complete diff.

```bash
MOVED_TOOLS_GOLDEN_WRITE=1 root_test \
  apps/website/src/assistant/__tests__/moved-tools.golden.test.ts
git diff -- apps/website/src/assistant/__tests__/fixtures/moved-tools.golden.json
```

The seven feature fixtures are `apps/website/src/features/{comments,forms,redirects,seo,taxonomy,trash,webhooks}/__tests__/tool-contract.characterization.golden.json`, one per named directory. Edit only verified descriptor entries. For the two `catalog-pin.test.ts` files, review the serialized input to the existing SHA-256 assertion before updating the literal digest. Keep the independent ID, permission, and validation checks. The moved-tools test itself, Forms and Menus behavior tests, and production catalogs are read-only targets for this task. A typed-error-dependent diff remains in the post-release queue.

### Task 2. Runtime and fixtures

**Visitor write files**

```text
apps/website/src/assistant/site/visitor-page-tools.ts
apps/website/src/assistant/site/capability-registry.ts
apps/website/src/server/runtime/composition/visitor-tools-management.ts
apps/website/src/assistant/site/__tests__/visitor-page-policy.unit.test.ts
```

Use the installed `@jini-ai/agentic` `PAGE_CAPABILITIES`, `CapabilityDef`, `VisitorCapabilityContract`, and the existing `VisitorPageTools.registrations` array. Compare registration IDs via `descriptor.id`. Reuse the production management and executor entry points in the tests. The existing management test already pins the seven page IDs and remains an acceptance test.

```bash
root_test \
  apps/website/src/server/runtime/composition/__tests__/visitor-tools-management.unit.test.ts \
  apps/website/src/assistant/site/__tests__/visitor-page-{policy,confirmation,resolver}.unit.test.ts \
  apps/website/src/assistant/site/__tests__/visitor-schemas-gemini.unit.test.ts
```

**CLI, exchange, SQLite, and fixture write files** are the exact test files in the next block, plus `apps/website/src/features/external-mcp/__tests__/fixtures/mcp-credentials-frozen.fixture.ts`. `external-mcp-frozen-db.test.ts` is a regression guard for the shared fixture. The production SQLite driver, approval runtime, CLI, and admin failure sender already supply the interfaces described in A2.

```bash
root_test \
  apps/website/src/server/inbound/assistant/__tests__/every-cli-default-settings.contract.test.ts \
  apps/website/src/contracts/core/__tests__/{human-confirm,tool-surface-exchanges}.test.ts \
  apps/website/src/features/external-mcp/__tests__/{frozen-fixture-dump.integration,external-mcp-frozen-db}.test.ts \
  apps/website/src/features/storage/__tests__/compaction-recovery.test.ts \
  apps/website/src/platform/db/__tests__/watermark-kernel.dialects.test.ts \
  apps/website/src/platform/site-dir/__tests__/integration/{boot-site-dir,move-sites-home}.integration.test.ts \
  apps/website/src/server/runtime/composition/retention-policies/db-free-pages.test.ts \
  apps/website/src/server/inbound/admin-http/routes/publish-content/__tests__/import-errors.test.ts \
  content/agent-plugin-overlays/{fly,railway,render}/__tests__/deploy-config.test.mjs \
  development/scripts/__tests__/{sites-move-home,desktop-assistant-admission.integration}.test.ts
```

`import-errors` can have residual typed-error failures on the installed packages. Report those separately from the three fixture cases. `watermark-kernel.dialects` can use the same PG16 fixture as the next block.

**Postgres and landed-fix checks.** Use a disposable Postgres 16 service at `localhost:5432` with a role that can create and drop test databases. The following values mirror CI’s local service fixtures. Confirm PG16 `psql` is available.

```bash
export PGHOST=localhost PGPORT=5432 PGUSER=postgres PGPASSWORD=postgres
psql --dbname=postgres --tuples-only --command='SHOW server_version'
npx --no-install tsx development/scripts/generate-postgres-schema.ts --check

root_test \
  apps/website/src/platform/db/__tests__/{schema-postgres-drift,schema-postgres-parity,seed-content-store.postgres}.test.ts \
  apps/website/src/platform/db/migrations/__tests__/{postgres-baseline,checksums,runner.postgres}.test.ts \
  apps/website/src/features/external-mcp/__tests__/external-mcp-frozen-db.postgres.test.ts

root_test \
  apps/website/src/features/trash/__tests__/trash-item-page.unit.test.ts \
  apps/website/src/server/inbound/admin-http/routes/plugins/__tests__/integration/browser-provider.integration.test.ts \
  apps/website/src/server/runtime/composition/__tests__/{browser-provider.integration,bundled-chart-boot.integration,memory-root-shared-instances.pin,recharts-package-pin.unit}.test.ts
```

The only conditional PG write is `apps/website/src/platform/db/schema.postgres.ts`, via `npx --no-install tsx development/scripts/generate-postgres-schema.ts`. Inspect it against `schema.sqlite.ts`, `migrations/0048_blob_gc_journal.ts`, and the observed database before keeping it. With the source inspected here, `attempts integer` versus generated `bigint` is a real physical mismatch. Report it with the companion results if it persists. Keep shipped migration sources, ledger checksums, and assertions intact.

### Task 3. Admin compatibility

Edit only the four test files in this command. Use `panel-pages.ts` for the exact lazy import paths, the installed `DEFAULT_CHAT_DISPLAY` and `DEFAULT_ASSISTANT_RUNTIME_PREFERENCES` for fixture setup, and the emitted Policies table markup for the class probe. Keep the explicit Short expectation so a future default change calls for review.

```bash
npm --prefix apps/admin test -- --maxWorkers=2 \
  src/components/AssistantDock/__tests__/dock-header.unit.test.tsx \
  src/components/AssistantDock/__tests__/use-assistant-runtime-preferences.hooks.unit.test.ts \
  src/__tests__/unit/admin-route-lazy-loading.unit.test.tsx \
  src/styles/__tests__/roles-list-table-css.unit.test.ts
```

### For jini-5e

1. **Ship and verify typed error copy and the associated receipt behavior.** Start in `packages/core/src/errors/reporter.ts` and `packages/cms/src/admin-http/routes/external-mcp/error-answers.ts`. Follow the affected producers in CMS, User Management, Chat, Daemon, DevOps, and Admin where the B rerun shows the same issue. A caller-safe typed 400 retains status, exact message and field details with zero incidents. A typed 5xx retains safe code and text and carries one usable receipt when the reporter works. An unknown fault gets approved copy and a correlated redacted diagnostic. Verify the packed package versions, including missing and throwing reporters. Wire package responsibilities through the app and existing interfaces. [Jini reporter tests](/Users/la/Programming/Jini/packages/core/src/errors/__tests__/reporter.test.ts:396) · [Jini External MCP boundary tests](/Users/la/Programming/Jini/packages/cms/src/admin-http/routes/external-mcp/__tests__/external-mcp-route-failures.unit.test.ts:31)
2. **Require explicit eligibility in Jini page publication.** In `packages/agentic/src/core/page-publication.ts`, replace the permissive fallback with explicit entries for supported visitor capabilities. Keep existing no-target behavior for navigation and discovery, and encode the reviewed target rules for the supported reads and actions in the existing policy. Remove the trusted-action denylist if explicit eligibility makes it redundant. Test unknown and trusted-only IDs, applicable action classes, and the existing supported cases through the same publication helpers. [Jini publication policy](/Users/la/Programming/Jini/packages/agentic/src/core/page-publication.ts:11)
3. **Resolve permanent-delete and screenshot results on the actual packs.** The historical permanent-delete test directly invokes the Tovu registration, using a fake `prepare` and a real exchange. Trace its original `ctx.signal` across `contracts/core/human-confirm.ts`, installed `daemon/surface-exchanges/human-confirm`, Core’s batch approval chain, and CMS’s final reauthorization callback. If it reproduces there, fix the first binding that loses the signal or bypasses the final check. For a failure confined to composed dispatch, trace the incoming run signal to the same callback and to the existing Tovu prepared-plan boundary; `permanent-delete-deps.ts` currently exposes `plan.execute()` and is outside the direct fixture. Require zero writes after abort during final authorization. For screenshots, first rerun against installed Integrations `0.7.12`; both inspected implementations now protect path resolution with `finally`. Keep the exactly-one-close assertion. [Tovu abort fixture](/Users/la/Programming/Tovu/apps/website/src/features/permanent-delete/__tests__/tool-registrations.test.ts:160) · [Installed CMS abort check](/Users/la/Programming/Tovu/node_modules/@jini-ai/cms/dist/trash/permanent/tool-registrations.js:56) · [Tovu prepared plan](/Users/la/Programming/Tovu/apps/website/src/server/runtime/composition/permanent-delete-deps.ts:141) · [Jini screenshot cleanup](/Users/la/Programming/Jini/packages/integrations/src/web-screenshot/web-screenshot.ts:378)
4. **Verify shared command and discovery contracts.** Start with `packages/core/src/tool-command-contract.ts` and the contributing CMS or runtime entries. Trace the flat-choice normalization, parameterless visitor read, region aliases and delegated response decoding, and the derived catalog entries with empty properties. Pin the supported call shape end to end and require zero writes for rejected inputs. Verify whether invalid credential, member, and post inputs should display issue-path detail through the current recovery envelope. For automatic plugins, reproduce the 50-ID case against `packages/agent-plugins/src/site/automatic-agent-plugins.ts` and verify the existing 600-byte note budget and redaction assertions. [Command recovery](/Users/la/Programming/Jini/packages/core/src/tool-command-contract.ts:66) · [Choice failure](/Users/la/.claude/harness-tmp/claude-501/s/757674548482/scratchpad/ci/clean.log:109946) · [Catalog failure](/Users/la/.claude/harness-tmp/claude-501/s/757674548482/scratchpad/ci/clean.log:138915) · [Budget test](/Users/la/Programming/Tovu/apps/website/src/assistant/__tests__/automatic-agent-plugins.integration.test.ts:523)
5. **Check Fly declaration and the other C behavior through the owning entry points.** Compare `packages/agent-plugins/fly/plugin.json` and `packages/agent-plugins/src/site/host-signals.ts` against Tovu’s captured conflicting-advice case. The absent Fly advice leaves only the other provider’s advice in a fixture expecting disagreement. Use the existing declaration and merge rule after confirming which package or overlay owns the copy. Also reproduce the form no-op version increase, the omitted media-provider-map `409`, the additional export span, and the Admin selection, preview, focus and terminal-outcome cases. The C log references give the exact observed conditions. [Fly manifest](/Users/la/Programming/Jini/packages/agent-plugins/fly/plugin.json:13) · [Advice merge](/Users/la/Programming/Jini/packages/agent-plugins/src/site/host-signals.ts:86) · [Older Fly baseline](/Users/la/Programming/Tovu/development/open-bugs.md:1069)

### After Jini release

Rerun B and the two typed import cases from A with the actual published producer tarballs. Use the status, copy, details, and incident criteria in §3. Re-run any C case tied to a shipped package fix at the normal Tovu entry point. Recheck approved moved-tools fixture sections that were blocked by safe-failure copy. Package adoption and version changes are outside this row’s build.

## 6. Open questions and risks

- **Shard 3 remains incomplete.** The timeout explains termination, while the stalled file and any failures after the last printed progress remain unknown.
- **Postgres has both generated drift and historical migration discrepancies.** `blob_gc_journal.attempts` is a concrete type disagreement. The historical `external_mcp_servers.version`, migration checksum, and seed failures need independent reproduction. A generated diff by itself would leave the applied database in question.
- **Residual files remain triage candidates.** This build repairs the named current-package gaps and leaves older or unresolved behavior to its owner. Mixed failures in `import-errors`, the moved-tools golden, and Webhooks can remain visible after the scoped fixes.
- **Verification was read-only.** I re-counted the completed job summaries, checked Tovu plus the installed packages and Jini source, and reproduced the stale confirmation deadline and Claude Code planner assertions. An in-memory SQLite probe preserved `9007199254740993n`. The permanent-delete test stopped in setup because the sandbox could not create its temporary test home. The Cloud command blocks still need a run on the recorded base. No repository files or Jini versions changed.

Second opinion: Gemini 4 Neon disagreed because the original design mixed release-dependent and local fixes, under-specified visitor and fixture behavior, and assigned concurrent Cloud work to one branch. The revision incorporates the verified corrections and rejects the redundant post catalog override, connection-wide SQLite change, and Fly deploy-config attribution.