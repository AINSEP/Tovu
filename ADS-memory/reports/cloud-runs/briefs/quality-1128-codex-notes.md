# Q-J01
Q-J01: 28 items done, 4 skipped. No tests, builds, typechecks, lint, installs, network calls, or Git writes.

```text
diagnostics/web-evidence/page-structure-script.ts:collectPageStructure | SKIPPED (published collector must serialize without module scope) | —
agent-runtime/skills/web-clone/scripts/recon-site.mjs:collectSignals | SKIPPED (moving the oversized callback alone would leave it over the limit) | —
agent-runtime/skills/web-clone/scripts/recon-site.mjs:page.evaluate callback | SKIPPED (splitting would change the single Playwright evaluation or its serialization) | —
agent-runtime/agent-protocol/acp/rpc.ts:isJsonRpcId | DONE | —
agent-runtime/agent-protocol/pi-rpc/events.ts:handleTurnEnd | DONE | —
agent-runtime/agent-protocol/pi-rpc/events.ts:handleAssistantTextDelta | DONE | —
agent-runtime/agent-protocol/pi-rpc/events.ts:handleAssistantError | DONE | —
agent-runtime/agent-protocol/pi-rpc/events.ts:handleMessageUpdate | DONE | —
agent-runtime/agent-protocol/pi-rpc/internal.ts:isRecord | DONE | —
agent-runtime/claude-code-models.ts:normalizeClaudePickerModelId | DONE | —
agent-runtime/defs/amr/executable-resolution.ts:packagedAmrExecutable | DONE | —
agent-runtime/defs/codex/event-stream.ts:handleCodexEvent | DONE | —
agent-runtime/defs/codex/launch.ts:resolveCodexLaunch | DONE | —
agent-runtime/defs/cursor-agent/event-stream.ts:handleCursorEvent | DONE | —
agent-runtime/defs/gemini/event-stream.ts:handleLegacyGoogleStreamEvent | DONE | —
agent-runtime/defs/kimi/event-stream.ts:handleKimiEvent | DONE | —
agent-runtime/defs/opencode/event-stream.ts:handleOpenCodeEvent | DONE | —
agent-runtime/defs/opencode/model-discovery.ts:parseOpenCodeRecentModel | DONE | —
agent-runtime/defs/pi/model-discovery.ts:parsePiDefaultModel | DONE | —
agent-runtime/json-event-stream-shared.ts:isRecord | DONE | getRecord, isRecordElement
agent-runtime/model-discovery-adapters.ts:probeProviderApi | DONE | probeProviderCatalog
agent-runtime/model-discovery-native.ts:createAgentModelDiscovery | SKIPPED (explicitly retained positional API for published consumers) | —
agent-runtime/runtime-strategies.ts:mcpStrategySlots | DONE | —
agent-runtime/skills/web-clone/scripts/interaction-probe.mjs:candidates | DONE | collectCandidatesInPage
agent-runtime/skills/web-clone/scripts/interaction-probe.mjs:page.evaluate callback | DONE | roundedRect, canClick, describeInteractive, describeCanvas
agent-runtime/skills/web-clone/scripts/lib/playwright-loader.mjs:launchChromium | DONE | —
agent-runtime/skills/web-clone/scripts/lib/script-cli.mjs:rejectUnknown | DONE | —
agent-runtime/skills/web-clone/scripts/visual-diff.mjs:compareInBrowser | DONE | compareScreenshotsInPage
agent-runtime/skills/web-clone/scripts/visual-diff.mjs:page.evaluate callback | DONE | comparePixels, shade
artifacts/manifest.ts:noopManifestInferrer | DONE | —
diagnostics/web-evidence/live-url.ts:fetchLiveUrl | DONE | —
diagnostics/web-evidence/page-performance-script.ts:collectPagePerformance | DONE | sampleDom
```

Files changed: 50 (48 Jini, 2 Tovu). Production LOC: **+361 / −319 (net +42)**. Most additions are required-bag declarations and callback adapters.

Signature changes and call-site files follow. Each required bag is followed by `_optional = {}`.

- `isJsonRpcId({ value })` → ACP `session.ts`, `session-permission.ts`, `__tests__/rpc.test.ts`.
- `handleTurnEnd({ raw, send, ctx })`, `handleAssistantTextDelta({ ev, send, ctx })`, `handleAssistantError({ ev, send, _ctx, raw })`, `handleMessageUpdate({ raw, send, ctx })` → Pi RPC `events.ts`.
- Pi RPC `isRecord({ value })` → `internal.ts`, `session.ts`, `__tests__/internal.test.ts`.
- `normalizeClaudePickerModelId({ raw })` → `claude-code-models.ts`. `packagedAmrExecutable({ configuredEnv, options, services })` → `executables.ts`. `resolveCodexLaunch({ selectedPath, childPathPrepend })` → `launch.ts`.
- `handleCodexEvent`, `handleCursorEvent`, `handleLegacyGoogleStreamEvent`, `handleOpenCodeEvent` each take `({ obj, onEvent, state })`. `handleKimiEvent` takes `({ obj, onEvent })`. All five are bound in `json-event-stream.ts`.
- `parseOpenCodeRecentModel({ model })`, `parsePiDefaultModel({ model, settings })` → `model-discovery-config.ts`.
- JSON-stream `isRecord({ value })` → `json-event-stream-shared.ts`, `json-event-stream.ts`, the Codex, Cursor, Gemini, Kimi, and OpenCode `event-stream.ts` files, `defs/antigravity/permissions.ts`, `defs/codex/isolation.ts`, `defs/opencode/mcp-config.ts`.
- `probeProviderApi({ agentId, context, deps, signal })` → `model-discovery-adapters.ts`, `__tests__/model-discovery-adapters.test.ts`.
- `launchChromium({ chromium })` → web-clone `asset-harvest.mjs`, `interaction-probe.mjs`, `mirror-site.mjs`, `network-capture.mjs`, `recon-site.mjs`, `route-crawl.mjs`, `visual-diff.mjs`, `__tests__/lib-wc2.unit.test.mjs`.
- `rejectUnknown({ arg })` → web-clone `asset-harvest.mjs`, `audit-clone.mjs`, `compare-recon.mjs`, `init-clone.mjs`, `__tests__/script-cli.test.mjs`.
- `noopManifestInferrer({ entry }, _optional = {})` → `artifacts/store.ts` and `artifacts/__tests__/manifest.test.ts` remain compatible without edits.
- `fetchLiveUrl({ deps, input })` → Jini diagnostics `__tests__/live-url.test.ts` and `__tests__/live-url.characterization.test.ts`, plus Tovu `apps/website/src/features/site-inspection/tool-registrations.ts` and `__tests__/fetch-live-url.test.ts` in that directory.

# Q-J02
Completed all 31 Q-J02 items. Paths use the lane’s shorthand.

| Path:function | Status | New private helpers |
|---|---|---|
| `!agent-plugins/vercel/targets/vercel.mjs:bindVercel` | DONE | `createVercelResponseReaders`, `createVercelDomainResolver`, `createVercelUploadAttempt`, `createVercelFileUploader`, `createVercelDeploymentCreator`, `createVercelDeploymentWaiter`, `createVercelPublicLinkResolver`, `createVercelTarget` |
| `!agent-plugins/github/source-control/commit-site.mjs:createSiteCommitter` | DONE | `createSiteCommitTransport`, `createCommitRepositoryReads`, `createManagedManifestReads`, `createCommitPrerequisiteReader`, `createManagedTreeEntries`, `createManagedTreeWriter`, `createSiteRefWriter` |
| `!agent-plugins/github-pages/targets/github-pages.mjs:bindGitHubPages` | DONE | `pagesPublishResult`, `createPagesResponseReaders`, `createPagesTreeWriter`, `createPagesRefOperations`, `createPagesCommitPusher`, `createPagesBuildPoller`, `createPagesSitePreparer`, `createGitHubPagesTarget` |
| `!agent-plugins/github/source-control/write-files.mjs:createFileWriter` | DONE | `createDirectoryFileStateReader`, `createFileWritePlanner`, `createFileModeReader` |
| `!agent-plugins/github/source-control/backup-push.mjs:createBackupPusher` | DONE | `createBackupBranchReader`, `createBackupRepositoryInspector`, `createBackupFolderWriter` |
| `devops/checks/env-access.ts:createEnvAccessInspector` | DONE | `createEnvAccessSyntax`, `createEnvBindingReads` |
| `!agent-plugins/github/source-control/write-files.mjs:enc` | DONE | — |
| `!agent-plugins/github/source-control/write-files.mjs:createGitDataClient` | DONE | `createGitHubSender`, `createGitHubJsonOperations` |
| `!agent-plugins/s3-compatible/object-stores/s3-compatible.mjs:createS3ObjectStore` | DONE | `createStagedWriterResolver` |
| `agent-plugins/core/identity-namespace.ts:resolveAgentPluginLifecycleNamespace` | DONE | `keepsLifecycleNamespace` |
| `agent-plugins/ffmpeg-transcode/adapter.ts:transcodeStaged` | DONE | `stagedCommand`, `stagedSignalOptions`, `stagedProcessFailureReason`, `stagedAbortRequested` |
| `agent-plugins/lifecycle/activation.ts:createActivationReads` | DONE | `createActivationsDocumentReader` |
| `agent-plugins/lifecycle/activation.ts:createDurableActivationWrites` | DONE | `createAtomicActivationWriter` |
| `agent-plugins/lifecycle/capability-projection.ts:buildModule` | DONE | `createInstalledMcpConfigReader` |
| `agent-plugins/lifecycle/manifest.ts:parseMcpServers` | DONE | `selectMcpServerMetadataReader` |
| `agent-plugins/lifecycle/package-paths.ts:buildModule` | DONE | `createOnDiskPackagePathResolver` |
| `agent-plugins/lifecycle/set-enabled.ts:buildModule` | DONE | `notifyActivationChange` |
| `agent-plugins/lifecycle/trusted-plugin-files.ts:buildModule` | DONE | `createTrustedPluginReaders` |
| `desktop-host/electron/partitions/cache-maintenance.ts:listedByHolder` | DONE | — |
| `desktop-host/electron/partitions/maintenance-marker.ts:createMaintenanceMarker` | DONE | `createMarkerDocumentStore` |
| `desktop-host/electron/partitions/profile-interlock.ts:partitionDirName` | DONE | — |
| `devops/backup/site/backup-service.push.ts:pushPlannedBackup` | DONE | `backupBlobUploadOptions` |
| `devops/backup/site/import-backend.ts:createSiteImportBackend` | DONE | `createImportHistoryReads`, `legacyImportPage`, `precedesImportCursor` |
| `devops/backup/site/import-restore.ts:createImportRestore` | DONE | `createImportStager` |
| `devops/backup/site/share-hosting.ts:createShareHosting` | DONE | `createServerShareDeliveries`, `createServerShareVerification` |
| `devops/backup/site/share-preparation-steps.ts:createShareSteps` | DONE | `createPortableSettingsStep` |
| `devops/deploy/site/export-run.ts:createExportRunner` | DONE | `observeExportRun` |
| `devops/deploy/site/publish-tool-credential.ts:readCredentialHints` | DONE | — |
| `devops/deploy/site/static-publish/inspection.ts:inspectStaticPublish` | DONE | `hasInspectionProject`, `inspectionResult` |
| `devops/deploy/site/static-publish/publish-run.ts:recordHistoryIfPublished` | DONE | `historyDestinationFields` |
| `devops/static-export/site/media-original-urls.ts:localOriginalPaths` | DONE | `decodeOriginalMediaKey` |

**Files changed** 30 Jini and 4 Tovu, including two test files with call-site edits only. **Production LOC** +1,538 / −1,117 (net +421), including the private helpers and dependency wiring needed for the splits.

**Signature changes and call-site files**

- `enc({ value }, _optional = {})` — `!agent-plugins/github/source-control/write-files.mjs`, `!agent-plugins/github/source-control/backup-push.mjs`. Includes the `map` callback.
- `listedByHolder({ holders, name }, _optional = {})` — `desktop-host/electron/partitions/cache-maintenance.ts`.
- `partitionDirName({ partition }, _optional = {})` — Jini’s `desktop-host/electron/partitions/profile-interlock.ts` and `desktop-host/electron/partitions/partition-pass.ts`. Tovu’s `D/desktop-partition-lock.ts`, `D/main/boot/storage-sheet-sources.ts`, `D/main/boot/storage-sheet-sources.test.ts`, and `D/main/boot/desktop-partition-pass.test.ts`.
- `readCredentialHints({ raw, descriptor, deps }, _optional = {})` — `devops/deploy/site/publish-tool-credential.ts`, `devops/deploy/site/publish-agent-tools.ts`.

Source parsing and whitespace checks passed in both repos. No tests, builds, typecheck, lint, installs, or network calls were run. Generated plugin catalog digests were left untouched and need refreshing before release.

# Q-J03
Q-J03 completed 22 of 24 items. Both signature changes were skipped to preserve published contracts whose external callers could not be verified.

| Path and function | Status | New helpers |
|---|---|---|
| `admin/screens/plugins/rules.ts:createPluginRules` | DONE | `createPluginErrorRules`, `createPluginConflictRules`, `createPluginPresentationRules`, `createPluginActionRules`, `createAgentPluginNameRules`, `createAgentPluginGlyphRules`, `createAgentPluginDisableRules`, `createAgentPluginAvailabilityRules`, `createPackageFilesRules` |
| `cookie-consent/client/runtime.ts:createCookieConsent` | DONE | `createAdapterRuns`, `createConsentAdapters`, `createConsentChoiceState`, `createConsentActions` |
| `admin/react/components/RowMenu/RowMenu.hooks.tsx:trackOpenMenu` | DONE | `openMenuPosition` |
| `admin/screens/collections/api/collections-api.ts:createCollectionsApi` | DONE | `createCollectionEntryCalls` |
| `admin/screens/collections/hooks/collection-entry-editor-dependencies.hooks.ts:createFakeCollectionEntryEditorPort` | DONE | `locateFakeEntry` |
| `admin/screens/email/email-api.ts:createEmailApi` | DONE | `createEmailTemplateCalls` |
| `admin/screens/integrations/api/integrations-api.ts:createExternalMcpApi` | DONE | `createExternalMcpOAuthCalls` |
| `admin/screens/media/api/media-api.ts:createMediaApi` | DONE | `createMediaWriteCalls` |
| `admin/screens/media/hooks/fake-media-port.ts:createFakeMediaPort` | DONE | `buildFakeMediaItem` |
| `admin/screens/media/hooks/use-media.hooks.ts:upload` | DONE | `pendingUploadFile` |
| `admin/screens/menus/hooks/menus-dependencies.hooks.ts:createFakeMenusPort` | DONE | `buildFakeMenu` |
| `admin/screens/taxonomy/api/taxonomy-api.ts:createTaxonomyApi` | DONE | `createTermMergeCalls` |
| `admin/security/api/security-api.ts:createSecurityApi` | DONE | `createCustomCredentialCalls` |
| `admin/security/controllers/access-tokens.controller.ts:createAccessTokensController` | DONE | `createCredentialMutations` |
| `admin/security/controllers/root-key.controller.ts:createRootKeyController` | DONE | `createRootKeyExecutor` |
| `admin/shell/components/AssistantDock/agent-failure.ts:withAgentFailureSurface` | DONE | `wrapFailureHandlers` |
| `admin/shell/components/AssistantDock/dock-header-rules.ts:dockSettingsMenuSections` | DONE | `toolCallsSection` |
| `admin/shell/components/AssistantDock/hooks/messages-change.hooks.ts:shouldPublishContentOnToolProgress` | DONE | `publishedToolResultCount` |
| `admin/shell/lib/admin-frontend-session.ts:subscribeToAdminPageSurfaces` | SKIPPED (published positional React callback contract, external bindings not verifiable) | — |
| `admin/widgets/react/components/WidgetTableColumns.tsx:widgetsLibraryColumns` | DONE | `widgetTitleColumn` |
| `analytics/product/index.ts:withProductAnalyticsGuards` | DONE | `createConsentGate` |
| `analytics/site/visitor-analytics.ts:captureVisitorEvent` | DONE | `requireVisitorEventTracker` |
| `cookie-consent/contracts/policy.ts:isFlags` | SKIPPED (published type guard, external callers and narrowing contracts not verifiable) | — |
| `cookie-consent/site/http.ts:mountPluginHttp` | DONE | `writePluginHttpResponse` |

**Files changed** — 22 in Jini, none in Tovu.  
**Production LOC** — +696 / −495 (net +201), from private helper extraction and wiring.  
**Signature changes and call-site edits** — none. No tests, builds, typecheck, lint, installs, network calls, or Git mutations were run.

# Q-J04
Q-J04: 30 items done, 5 skipped. Changed 45 Jini files and 0 Tovu files. Production LOC **+780 / -471** against `e61adcb829` (+309 net), mostly from splitting large factories and making dependencies explicit. No tests, builds, typecheck, lint, installs, or network operations ran.

```text
chat/react/hooks/assistant-chats.ts:createAssistantChatsClient | SKIPPED(would require refactoring a React hook) | —
chat/embed-widget/vanilla/index.ts:mountVanillaChat | DONE | createChatElementFactory, createChatDialog, createChatRegions, createChatComposer, mountChatElements, renderChatChrome, createChatTranscript, trackLiveReplies, createChatFocus, createChatRenderer, listenForComposerInput, listenForChatKeyboard, installChatListeners
daemon/routines/routine-store.sqlite.ts:createSqliteRoutineStore | DONE | prepareRoutineReaders, prepareRunStatements, prepareDueSlotClaim, prepareRoutineUpdate, createRoutineMutationMethods, createRoutineHistoryMethods, updateRecordedRun, createRoutineRunPersistence
chat/react/features/chat-pane/create-daemon-attachment-uploader.ts:createDaemonAttachmentUploader | DONE | uploadOneAttachment, deletePartialAttachments, reserveAttachmentBatch, resolveUploadQuota
chat/core/assistant-client/ag-ui-approval-relay.ts:createAgUiApprovalRelay | DONE | forgetApprovalTurn, observeApprovalTurn
chat/core/assistant-client/ag-ui-transport.ts:durableStartEvent | DONE | isDurableSegmentEnd
chat/core/assistant-client/ag-ui-transport.ts:anonymous:291 | DONE | waitsForLaunchedRunStart
chat/core/question-form/normalize.ts:asRecord | DONE | —
chat/core/question-form/normalize.ts:stringOrUndefined | DONE | —
chat/core/question-form/normalize.ts:nonEmptyString | DONE | —
chat/core/surface-expiry.ts:formatRemainingTime | SKIPPED(published API with unverified external callers) | —
chat/embed-widget/browser/frontend-session-bridge.ts:createFrontendSessionBridge | DONE | createFrontendStreamConnection
chat/embed-widget/browser/lazy-loader.ts:installLazyChatLoader | DONE | createLazyChatActivation
chat/embed-widget/vanilla/state.ts:createVanillaChatController | DONE | createReplyHandlers
chat/react/components/mcp-ui-surface-state.ts:isDeliveredAnswer | DONE | —
chat/react/components/QuestionForm.values.ts:splitCustomEntries | SKIPPED(called by a React hook) | —
chat/react/features/chat-pane/model-options.ts:isConcretePickerModel | DONE | —
chat/react/features/chat-pane/model-options.ts:pickerModelLabel | SKIPPED(called by a React hook) | —
chat/react/features/chat-pane/model-options.ts:pickerModelValue | SKIPPED(called by a React component) | —
chat/server/chat-cleanup-routes.ts:createChatCleanupRoutes | DONE | defineCleanupApplyRoute
chat/server/run-finalizer/entry.ts:createAssistantRunFinalizer | DONE | followWatch
chat/store/sql/bulk-deletion.ts:createChatBulkDeletion | DONE | loadCleanupPreviewRows, applyDeletionBatch
chat/store/sql/store-rows.ts:ordinalId | DONE | —
chat/store/sql/store-rows.ts:conversationLockKey | DONE | —
chat/store/sql/store-rows.ts:parseJsonColumn | DONE | —
daemon/agent-executor/event-cleanup.ts:terminateChildTreeBestEffort | DONE | —
daemon/agent-executor/event-io.ts:sentJournalEntry | DONE | —
daemon/agent-executor/event-io.ts:receivedJournalEntry | DONE | —
daemon/agent-executor/mcp-bridge.ts:resolveMcpBridgeForRun | DONE | buildRunBridgeDelivery
daemon/agent-executor/values.ts:isRecord | DONE | —
daemon/http/attachment-body.ts:formatByteLimit | DONE | —
daemon/http/attachment-owner-read.ts:readUnchangedAttachment | DONE | selectPreviewReadResult
daemon/http/resource-request.ts:isRecord | DONE | —
daemon/routines/routine-store.ts:createInMemoryRoutineStore | DONE | createInMemoryRunReaders, createInMemoryRunMutations
daemon/surface-exchanges/site-assistant-confirm.ts:handle | DONE | confirmationReply
```

**Signature changes and call-site files.** Each required bag below is followed by `_optional = {}`. Paths use the lane key. No matching Tovu consumers were found.

```text
asRecord({ raw }), stringOrUndefined({ raw }) | chat/core/question-form/{normalize.ts,scan.ts,__tests__/normalize.test.ts}
nonEmptyString({ raw }) | chat/core/question-form/{normalize.ts,scan.ts}
isDeliveredAnswer({ result }) | chat/react/components/{mcp-ui-surface-state.ts,__tests__/mcp-ui-surface-state.test.ts}
isConcretePickerModel({ id }) | chat/react/features/chat-pane/{model-options.ts,rules.ts}
ordinalId({ dialect, column }) | chat/store/sql/store-queries.ts
conversationLockKey({ conversationId }) | chat/store/sql/store-writes.ts
parseJsonColumn({ value }) | chat/store/sql/{store-rows.ts,store.ts}
terminateChildTreeBestEffort({ deps, child, runId, phase, onCleanupFailure }) | daemon/agent-executor/{acp-events,pi-rpc-events,child-lifecycle,child-stream-events}.ts
sentJournalEntry({ content }) | daemon/agent-executor/child-input.ts
receivedJournalEntry({ channel, content }) | daemon/agent-executor/{acp-events,pi-rpc-events,child-lifecycle,child-stdout}.ts
isRecord({ value }) in values.ts | daemon/agent-executor/{event-translation.ts,live-session-state.ts,mcp-bridge.ts,mcp-bridge-probe.ts,__tests__/values.test.ts}
formatByteLimit({ bytes }) | daemon/http/{attachment-body,disk-attachment-store}.ts
isRecord({ value }) in resource-request.ts | daemon/http/{host-tools.ts,terminals.ts,__tests__/resource-request.test.ts}
```

# Q-J05
Completed 26 of 28 Q-J05 items. Skipped the published `isPublicPost` callback contract and the `isChosenPeerId` migration, which would require edits to excluded React hooks.

```text
cms/pages/agent-tools.ts:createPagesAgentToolCatalog | DONE | readPageHtmlDefinition, writePageHtmlDefinition, writePageRegionDefinition, movePageRegionDefinition
cms/media/site/provider-credential-store.ts:sealNewProviderKeys | DONE | —
cms/media/tool-registrations.ts:mediaUploadHandlers | DONE | mediaUploadInput
cms/pages/html-change-recording.ts:recordAssistantPageHtmlWrite | DONE | requireRecordableHtmlWrite
cms/pages/html-document-store.memory.ts:restore | DONE | isUnchangedHtmlRestore
cms/pages/html-reverter.ts:applyInverse | DONE | isRestoreConflict
cms/pages/tool-registrations.regions.ts:writePageRegion | DONE | planPageRegionReplacement
cms/posts/agent-tools.ts:postSearchDefinition | DONE | postSearchInputSchema
cms/posts/agent-tools.ts:postListDefinition | DONE | postListInputSchema
cms/posts/agent-tools.ts:postUpdateDefinition | DONE | postUpdateInputSchema
cms/posts/post-write-fields.ts:isValidPostStatus | DONE | —
cms/posts/post-write-fields.ts:isJsonObject | DONE | —
cms/posts/post.ts:isPublicPost | SKIPPED (published scalar type guard intentionally supports Array.filter) | —
cms/posts/sql/search-index.ts:postSearchFor | DONE | —
cms/posts/tiptap-block-schema.ts:mediaBlockNode | DONE | mediaBlockAttributes
cms/react/publish-content/api/publish-content-api.ts:createPublishContentApi | DONE | createPublishDestinationApi, createPublishPushApi
cms/react/publish-content/hooks/publish-selection.rules.ts:isChosenPeerId | SKIPPED (requires edits to excluded React hooks) | —
cms/site-inspection/tool-registrations.ts:buildSiteInspectionRegistrations | DONE | fetchLiveUrlTool
cms/widgets/content-embed-resolution.ts:resolveContentTypeEmbeds | DONE | —
cms/widgets/document-embed-refs.ts:collectWidgetEmbeds | DONE | —
cms/widgets/document-embed-refs.ts:collectMediaRefAssetIds | DONE | —
cms/widgets/html-widget-embeds.ts:resolveWidgetTypeEmbeds | DONE | —
cms/widgets/html-widget-embeds.ts:resolveFormTypeEmbeds | DONE | —
cms/widgets/media-embed-resolution.ts:resolveMediaTypeEmbeds | DONE | —
cms/widgets/post-embed-resolution.ts:findPublishedPostByRef | DONE | —
cms/widgets/post-embed-resolution.ts:resolvePostTypeEmbeds | DONE | —
cms/widgets/widget-instance-resolution.ts:toRenderIr | DONE | —
cms/widgets/widget-instance-resolution.ts:resolveWidgetInstances | DONE | —
```

**Files changed** — 28 total, 26 in Jini and 2 in Tovu. **Production LOC** — +468 / -375 (net +93), excluding the Tovu test call-site edit. No assertions changed. No tests, builds, typechecks, or lint ran.

**Signature changes and call-site files**  
`cms/` means `packages/cms/src/`, and `W/` means Tovu’s `apps/website/src/`. Each second bag defaults to `{}`.

```text
sealNewProviderKeys({ deps, input, policy }, _optional) → cms/media/site/provider-credential-store.ts, cms/media/site/provider-credential-batch.ts
isValidPostStatus({ status }, _optional) → cms/posts/post-create.ts, cms/posts/post-update.ts
isJsonObject({ value }, _optional) → cms/posts/post-create.ts, cms/posts/post-update.ts
postSearchFor({ kernel, config }, _optional) → cms/posts/sql/search-index.ts, cms/posts/sql/repo.ts, W/features/post/repo.sqlite.ts, W/features/post/__tests__/search-index.reindex.test.ts
resolveContentTypeEmbeds({ refs, deps, context }, _optional) → cms/widgets/resolver-service.ts
collectWidgetEmbeds({ root, out }, _optional) → cms/widgets/page-widget-resolution.ts, cms/widgets/post-content-context.ts
collectMediaRefAssetIds({ root, out }, _optional) → cms/widgets/post-content-context.ts
resolveWidgetTypeEmbeds({ refs, deps, context }, _optional) → cms/widgets/resolver-service.ts
resolveFormTypeEmbeds({ refs, _deps, context }, _optional) → cms/widgets/resolver-service.ts
resolveMediaTypeEmbeds({ refs, deps, context }, _optional) → cms/widgets/resolver-service.ts, cms/widgets/media-embed-resolution.ts
findPublishedPostByRef({ postRepo, ref, context, host }, _optional) → cms/widgets/post-embed-resolution.ts, cms/widgets/content-embed-resolution.ts
resolvePostTypeEmbeds({ refs, deps, context }, _optional) → cms/widgets/resolver-service.ts
toRenderIr({ result }, _optional) → cms/widgets/html-widget-embeds.ts, cms/widgets/page-widget-resolution.ts, cms/widgets/widget-instance-resolution.ts
resolveWidgetInstances({ deps, workspaceId, referencedIds, context }, { overrides = [], originalIds = referencedIds }) → cms/widgets/html-widget-embeds.ts, cms/widgets/page-widget-resolution.ts, cms/widgets/post-content-context.ts
publishContentPeerPath({ workspaceId, peerId }, _optional) [private] → cms/react/publish-content/api/publish-content-api.ts
```

# Q-J06
Q-J06 complete. Refactored 23 of 26 items and left three published signatures unchanged because their external callers could not be verified. Changed 39 Jini files and no Tovu files. No tests, builds, typechecks, or lint were run.

Paths use the lane’s `pkg/rest` shorthand.

```text
cms/admin-http/routes/email-templates/shared.ts:emailTemplateBody | DONE | —
cms/admin-http/routes/forms/shared.ts:routeParam | DONE | —
cms/admin-http/routes/plugins/install.ts:readInstallInput | DONE | readInstallIntent
cms/admin-http/routes/posts/template-preview-embeds.ts:youtubeIdOf | DONE | youtubePathId
cms/admin-http/routes/publish-content/peer-transport.ts:readPublishScope | DONE | readScopeFields
cms/asset-transfer/asset-destinations.ts:writeAssetFiles | DONE | writeThemeFiles
cms/asset-transfer/copy-tool.ts:prepare | DONE | readOverwritePolicy
cms/asset-transfer/copy-tool.ts:readGroup | DONE | requireMediaCopySizes
cms/content-duplication/agent-tools.ts:buildContentDuplicationAgentToolCatalog | DONE | describeContentDuplication
cms/content-types/site/publish-content.ts:contributeContentTypePublish | DONE | createContentTypeWriter
cms/entries/site/publish-content.ts:contributeCollectionEntryPublish | DONE | collectionEntryPublishErrors
cms/forms/site/publish-content.ts:contributeFormPublish | DONE | createFormWriter
cms/html/document-marks.ts:renderMarks | DONE | markRendererFor
cms/public-http/http/site/bare-page.ts:renderBareEntryDocument | DONE | bareDocumentOptions
cms/public-http/http/site/member-auth-script.ts:memberAuthStyle | DONE | memberIdentityStyle
cms/public-http/http/site/render/content-html.ts:createContentHtmlRenderer | DONE | renderTaxonomyWidget
cms/public-http/http/site/render/value-readers.ts:isObject | SKIPPED (published subpath with unverified external callers) | —
cms/public-http/routes/plugin-contributions.ts:invokeLivePluginRoute | DONE | pluginRouteReply
cms/public-http/routes/site/pages/render-context/media-metadata.ts:resolveMediaAssetMetadataForRender | DONE | readPendingMediaAssetMeta
cms/publish/content/tool-registrations.ts:connectWithTrust | DONE | publishTrustFailure
cms/taxonomy/write-validation.ts:authorizeTaxonomyManage | DONE | —
cms/trash/site/adapters/post.ts:createPostTrashAdapter | DONE | createPostPurgeCascade
db/kernel/postgres-lock.ts:postgresLockKey | SKIPPED (published positional driver callback) | —
db/migrate/runner.ts:runMigrations | SKIPPED (published positional contract also used by out-of-scope commerce) | —
db/transfer/internal-ddl.ts:quoteIdent | DONE | —
db/transfer/internal-ddl.ts:quoteLiteral | DONE | —
```

**Production LOC** +347 / -250 (net +97), primarily from extracting private helpers and making callback arguments explicit. The 39 changed files include one test file with call-site edits only.

**Signature changes** all use a required object followed by `_optional = {}`.

- `emailTemplateBody({ raw }, _optional)` — `cms/admin-http/routes/email-templates/{create,edit-html,preview,rename,render}.ts`
- `routeParam({ params, name }, _optional)` — `cms/admin-http/routes/forms/{authoring,delete-submission,get-by-id,get-submission,list-submissions,update}.ts`
- `authorizeTaxonomyManage({ deps, principalId }, _optional)` — `cms/taxonomy/{assignment-service,delete-service,import-service,write-service}.ts`
- `quoteIdent({ name }, _optional)` and `quoteLiteral({ value }, _optional)` — both in `db/transfer/{internal-ddl,copy-engine,postgres-ddl}.ts` and `db/__tests__/transfer/internal-ddl.test.ts`. The public quoting signatures were already in the required form and did not change.

# Q-J07
```text
core/contracts/agents/proxy-provider-kit.ts:isRecord | DONE | —
core/contracts/agents/proxy-provider-kit.ts:nonEmptyString | DONE | —
core/contracts/agents/proxy-provider-kit.ts:isString | DONE | —
core/contracts/agents/proxy-provider-kit.ts:isNumber | DONE | —
core/contracts/agents/proxy-provider-kit.ts:isArray | DONE | —
core/contracts/agents/proxy-provider-kit.ts:parseCommon | DONE | —
core/contracts/agents/proxy-provider-kit.ts:parseToolsProxyRequest | DONE | —
core/contracts/agents/proxy-provider-kit.ts:toolsOption | DONE | —
core/contracts/server/route-reply.ts:isRouteReply | DONE | —
core/contracts/storage/rows.ts:row | DONE | —
core/contracts/storage/rows.ts:rows | DONE | —
core/redaction-labels.ts:emptyAssignmentRanges | DONE | —
core/redaction-patterns.ts:isMaskedValue | DONE | —
core/redaction-spans.ts:collectMatches | DONE | —
core/settings/write-service.ts:authorizeDefinitionsManage | DONE | —
core/settings/write-service.ts:resolveActiveDefinitionOrThrow | DONE | —
provider-plugins/attribution.ts:attributionOf | DONE | —
provider-plugins/charts-echarts/descriptor.ts:isFiniteNumber | DONE | —
provider-plugins/model-proxy-anthropic/index.ts:parseAnthropicProxyRequest | DONE | —
provider-plugins/model-proxy-azure/index.ts:parseAzureProxyRequest | DONE | —
provider-plugins/model-proxy-google/index.ts:parseGoogleProxyRequest | DONE | —
provider-plugins/observability-opentelemetry/index.ts:otlpHeadersOf | DONE | —
provider-plugins/observability-opentelemetry/otel-port.ts:outboundTargetAttributes | DONE | —
provider-plugins/trim-trailing-slashes.ts:trimTrailingSlashes | DONE | —
server/create-local-node-daemon.ts:createLocalNodeDaemon | DONE | —
user-management/mail/status/delivery-tool-registrations.ts:buildMailDeliveryRegistrations | DONE | —
user-management/newsletter/confirmation.ts:consumeConfirmationToken | DONE | requireUnconsumedConfirmationToken
user-management/project-keys/tools.ts:buildProjectKeyRegistrations | DONE | createRestartApprovalHandler
user-management/react/testing.ts:createFakeUsersPort | DONE | createFakeUserWriteMethods
user-management/react/users/api/users-api.ts:createUsersApi | DONE | createUserAccessApi
```

**51 files changed** (50 Jini, 1 Tovu). Production LOC **+258/-173** (net +85). Static inspection and diff checks passed. Tests, builds, typecheck, and lint were not run.

**Signature changes and call sites** use the lane path key. `P` means `provider-plugins`. All signatures take the defaulted second bag.
```text
isRecord, isArray → {value} | core/contracts/agents/{proxy-provider-kit.ts,__tests__/proxy-provider-kit.test.ts}
nonEmptyString → {value} | same two core files, P/model-proxy-azure/index.ts
isString, isNumber → {value} | same two core files, P/model-proxy-anthropic/index.ts (string), P/model-proxy-google/index.ts (number)
parseCommon → {body} | core/contracts/agents/proxy-provider-kit.ts, P/model-proxy-{anthropic,azure,google}/index.ts
parseToolsProxyRequest → {body} | P/model-proxy-{openai,ollama}/index.ts
toolsOption → {tools} | P/model-proxy-{anthropic,azure,google,openai,ollama}/index.ts
isRouteReply → {value} | http-kit/adapter.ts, core/contracts/server/__tests__/route-reply.test.ts, search/public-http/routes/site/__tests__/search.test.ts, user-management/admin-http/routes/users/__tests__/remove-policy-permission.test.ts, cms/admin-http/routes/{forms/__tests__/authoring,media/__tests__/patch-delete-providers,media/__tests__/providers,system/__tests__/browser-telemetry,system/__tests__/dockerfile-source}.test.ts, cms/public-http/routes/content/posts/__tests__/get-by-slug.test.ts
row, rows → {value} | server/storage/__tests__/legacy-sqlite.test.ts (both), core/contracts/storage/rows.ts (row), chat/store/legacy/sqlite/conversations.ts (rows)
emptyAssignmentRanges → {text} | core/{redaction-labels,redaction-collectors}.ts
isMaskedValue → {value} | core/{redaction-labels,redaction-spans,redaction-collectors}.ts
collectMatches → {pass,regex,spanOf} | core/{redaction-collectors,redaction-exact-secrets}.ts
authorizeDefinitionsManage → {deps,callerPrincipalId,authWorkspaceId}; resolveActiveDefinitionOrThrow → {deps,input,verb} | core/settings/write-definition-{rename,retype,status}.ts
attributionOf → {value} | P/{ai-trace-langfuse,analytics-posthog,observability-opentelemetry,observability-sentry}/index.ts, P/__tests__/attribution.test.ts
isFiniteNumber → {value} | P/charts-echarts/{descriptor,option}.ts
parseAnthropicProxyRequest, parseAzureProxyRequest, parseGoogleProxyRequest → {body} | callback in each defining file
otlpHeadersOf → {value} | P/observability-opentelemetry/index.ts, P/__tests__/observability-opentelemetry.test.ts
outboundTargetAttributes → {url} | P/observability-opentelemetry/otel-port.ts
trimTrailingSlashes → {text} | P/observability-{opentelemetry/opentelemetry,sentry/sentry}.ts
createLocalNodeDaemon → existing config plus optional bag | no caller edits. Existing callers in examples/{minimal-host/src/index,reference-web/src/daemon}.ts, server/create-local-node-daemon.typecheck.ts, server/__tests__/{create-local-node-daemon.headers.test,create-local-node-daemon.test,fixtures/graceful-shutdown-child,host-order.characterization.test,kernel-runtime.test}.ts
buildMailDeliveryRegistrations → {deps,surfaces,collaborators} | user-management/mail/status/{delivery-tool-registrations.ts,__tests__/registrations.test.ts}, Tovu W/features/mail-status/delivery-tool-registrations.ts
```

# Q-J08
Q-J08: 18 done, 5 skipped. The skipped functions are published APIs whose external callers could not be verified.

| Item | Result | New private helper |
|---|---|---|
| `platform/asset-cache.ts:assertSafePublicUrl` | SKIPPED (published API) | — |
| `platform/download-lock.ts:releaseLock` | DONE | — |
| `platform/download-store.ts:errorCode` | DONE | — |
| `platform/download-store.ts:errorMessage` | DONE | — |
| `platform/download-store.ts:pathExists` | DONE | — |
| `platform/download-store.ts:readJson` | DONE | — |
| `platform/download-store.ts:writeJson` | DONE | — |
| `platform/download-store.ts:isPlainObject` | DONE | — |
| `platform/download-store.ts:ensureManagedBase` | DONE | — |
| `platform/download-store.ts:readManifest` | DONE | — |
| `platform/download-store.ts:hashFile` | DONE | — |
| `platform/download-store.ts:statFileSize` | DONE | — |
| `platform/download-target.ts:digest` | DONE | — |
| `platform/download-target.ts:normalizeBasePath` | DONE | — |
| `platform/mail/sql/capture.repo.ts:createMailCaptureRepo` | DONE | `deleteReviewedCaptureRows` |
| `platform/object-store/local-fs.ts:createLocalFsObjectStore` | DONE | `createLocalStagedWriter` |
| `platform/process-probes.ts:parsePsUsage` | DONE | — |
| `platform/process-probes.ts:parseCimUsage` | DONE | — |
| `platform/process-probes.ts:processUsageCommand` | DONE | — |
| `platform/process.ts:isProcessAlive` | SKIPPED (published API) | — |
| `platform/process.ts:waitForProcessExit` | SKIPPED (published API) | — |
| `platform/process.ts:stopProcesses` | SKIPPED (published API) | — |
| `platform/shell.ts:execFileBuffered` | SKIPPED (published API) | — |

**Files changed:** 11 under `packages/platform/src/` — `download-lock.ts`, `download-maintenance.ts`, `download-state.ts`, `download-store.ts`, `download-target.ts`, `download-transfer.ts`, `download.ts`, `mail/sql/capture.repo.ts`, `object-store/local-fs.ts`, `process-probes.ts`, `process.ts`.  
**Production LOC:** +143 / -120 (net +23) from helper boundaries and argument bags. No calls to the migrated signatures were found in Tovu. Tests, builds, typecheck, and lint were not run.

Each changed signature adds `_optional: Record<string, never> = {}` as its second parameter. The required bags and updated call-site files are below, relative to `packages/platform/src/`.

| Signature | Updated call-site files |
|---|---|
| `releaseLock({ lock })` | `download-state.ts` |
| `errorCode({ error })` | `download-lock.ts`, `download-store.ts` |
| `errorMessage({ error })` | `download-state.ts`, `download-target.ts`, `download-transfer.ts`, `download.ts` |
| `pathExists({ path })` | `download-maintenance.ts`, `download-state.ts` |
| `readJson<T>({ path })` | `download-lock.ts`, `download-store.ts` |
| `writeJson({ path, payload })` | `download-state.ts`, `download-store.ts`, `download-transfer.ts` |
| `isPlainObject(required: { value: unknown })` narrows `required.value` | `download-lock.ts`, `download-store.ts` |
| `ensureManagedBase({ basePath })` | `download-maintenance.ts`, `download-state.ts` |
| `readManifest({ path })` | `download-maintenance.ts`, `download-state.ts` |
| `hashFile({ path, algorithm })` | `download-state.ts`, `download.ts` |
| `statFileSize({ path })` | `download-state.ts`, `download-transfer.ts`, `download.ts` |
| `digest({ value })` | `download-target.ts` |
| `normalizeBasePath({ basePath })` | `download-maintenance.ts`, `download-target.ts` |
| `parsePsUsage({ stdout })` | `process.ts` |
| `parseCimUsage({ stdout })` | `process.ts` |
| `processUsageCommand({ windows })` | `process.ts` |

# Q-J09
Completed 38 of 39 Q-J09 items, including 36 signature migrations. No tests, builds, typechecks, lint, installs, or Git mutations were run.

```text
integrations/api-connections/hosted-mcp/sign-in-flow.ts:ownerKeyOf | DONE | —
integrations/api-connections/hosted-mcp/sign-in-flow.ts:resourceOption | DONE | —
integrations/api-connections/hosted-mcp/sign-in-provider.ts:oauthClientOptions | DONE | —
integrations/api-connections/hosted-mcp/sign-in-provider.ts:requireOAuthRecord | DONE | —
integrations/api-connections/hosted-mcp/sign-in-provider.ts:resolveClient | DONE | —
integrations/api-connections/hosted-mcp/sign-in-status.ts:setOAuthStatus | DONE | —
integrations/api-connections/vault-stores.ts:createApiConnectionVaultRecordStore | DONE | createVaultAttemptOperations
integrations/media-providers/dispatch/openai-compatible.ts:sniffImageExt | DONE | —
integrations/media-providers/sqlite-task-store.ts:createSqliteMediaTaskStore | SKIPPED (explicit legacy signature for published callers outside the workspace) | —
mcp/client/css-url-refs.ts:cssUrlRefs | DONE | —
mcp/federation/hosted/store-credentials.ts:resolveExternalMcpSealedEnv | DONE | —
mcp/federation/hosted/store-input.ts:assertValidExternalMcpServerId | DONE | —
mcp/federation/hosted/store-input.ts:assertSupportedExternalMcpTransport | DONE | —
mcp/federation/hosted/store-input.ts:resolveTransportTarget | DONE | —
mcp/federation/hosted/store-oauth-fields.ts:firstTrimmed | DONE | —
mcp/federation/hosted/store-oauth-fields.ts:resolveOAuthFields | DONE | —
mcp/federation/hosted/store-view.ts:toView | DONE | —
mcp/react/external-mcp/hooks/external-mcp-source-actions.ts:addSource | DONE | hostedTokenDraftIssue
mcp/server/tool-arguments.ts:isRecord | DONE | —
oauth/loopback-callback.ts:isCallbackFieldName | DONE | —
search/indexer-backfill.ts:createIndexerScanSource | DONE | —
search/indexer-backfill.ts:createIndexerPromote | DONE | —
search/indexer-backfill.ts:createIndexerDropRetired | DONE | —
search/indexer-backfill.ts:createIndexerBackfillTarget | DONE | —
search/indexer-backfill.ts:createIndexerBackfill | DONE | —
search/indexer-reconcile.ts:createIndexerSettleTask | DONE | —
search/indexer-reconcile.ts:createIndexerCheckRevisions | DONE | —
search/indexer-reconcile.ts:createIndexerCheckChunk | DONE | —
search/indexer-reconcile.ts:createIndexerSettleInFlight | DONE | —
search/indexer-reconcile.ts:createIndexerRewriteRow | DONE | —
search/indexer-reconcile.ts:createIndexerReconcileTarget | DONE | —
search/indexer-reconcile.ts:createIndexerReconcile | DONE | —
search/indexer-write.ts:guarded | DONE | —
search/indexer-write.ts:chunks | DONE | —
search/indexer-write.ts:createIndexerPutPlan | DONE | —
search/indexer-write.ts:createIndexerSettleCall | DONE | —
search/indexer-write.ts:createIndexerWriteChunks | DONE | —
search/indexer-write.ts:createIndexerWriteToTarget | DONE | —
search/site/settings.ts:isSearchProviderId | DONE | —
```

**Files changed** 39 (37 Jini, 2 Tovu). **Production LOC** +354 / −150 (net +204), mostly from explicit argument bags.

**Signature changes and callers** — all second bags default to `{}`. Paths use the lane key, with sibling callers shortened.

- `ownerKeyOf({workspaceId, serverId})` → `sign-in.ts`. `resourceOption({resource})` and `setOAuthStatus({deps, serverId, status}, options)` → `sign-in.ts`, `sign-in-flow.ts`.
- `oauthClientOptions({ports, record, redirectUri})` → `sign-in.ts`, `sign-in-discovery.ts`. `requireOAuthRecord({deps, serverId})` → `sign-in.ts`, `sign-in-configuration.ts`. `resolveClient({deps, record, provider})` → `sign-in.ts`.
- `sniffImageExt({bytes})` → `media-wire.ts`, `providers/{custom-image,imagerouter,nanobanana,openrouter}.ts`, `__tests__/openai-compatible.test.ts`.
- `cssUrlRefs({text})` → `mcp/client/client.ts`. `resolveExternalMcpSealedEnv({deps, identity, rawEnv, existing})`, `assertValidExternalMcpServerId({serverId})`, `assertSupportedExternalMcpTransport({transport})`, `resolveTransportTarget({transport, input, ports})`, and `resolveOAuthFields({authMode, transport, input, existing, credential})` → `mcp/federation/hosted/store.ts`.
- `firstTrimmed({candidates})` → `store-oauth-fields.ts`, `store-credentials.ts`. `toView({record, ports}, {sealer})` → `store.ts`, `store-view.ts`.
- `isRecord({value})` → `mcp/server/{tool-arguments.ts,tool-protocol.ts,tools/tool-catalog-tools.ts,__tests__/tool-arguments.test.ts}`.
- `isCallbackFieldName({name})` → `oauth/loopback-callback.ts`, `packages/oauth/tests/{loopback-callback.unit,loopback-receiver.security}.test.ts`, `integrations/api-connections/__tests__/fixtures/real-capabilities.ts`, `examples/neutral-host/src/api-connection-sheets-get.test.ts`, Tovu `W/features/api-connections/oauth-bindings.ts`.
- `createIndexer` backfill factories → `search/indexer.ts`. Required fields are `dependencies` plus `state, scanPageSize` for ScanSource, `targets, state` for Promote and DropRetired, `sources` for BackfillTarget, and `targets` for Backfill.
- `createIndexer` reconcile factories → `search/indexer.ts`. Required fields are `dependencies` for SettleTask, CheckRevisions, CheckChunk, and SettleInFlight, plus `sources, now` for RewriteRow, `state, maxAttempts` for ReconcileTarget, and `state` for Reconcile.
- `createIndexer` write factories → `search/indexer.ts`. PutPlan and SettleCall take `{state, dependencies}`. WriteChunks and WriteToTarget take `{dependencies}`.
- `guarded({call})` → `search/{indexer-backfill,indexer-reconcile,indexer-write}.ts`. `chunks({items, size})` → `search/{indexer-reconcile,indexer-write}.ts`.
- `isSearchProviderId({value})` → `search/site/settings.ts`, `search/site/__tests__/settings.test.ts`, Tovu `W/features/site-search/__tests__/settings.test.ts`.

# Q-J10
Q-J10 complete: 5 items done, 16 skipped. Paths below are relative to `packages/ui/src/`.

```text
features/admin-widgets/components/InfoTip.hooks.tsx:claimOpenTip | SKIPPED(called by useInfoTipPinLifecycle) | —
features/admin-widgets/components/InfoTip.rules.ts:infoTipLines | SKIPPED(called by InfoTipBubbleText) | —
features/iframe-pool/react/dom-sync.ts:setForwardedRef | SKIPPED(called by ClientPooledIframe) | —
features/iframe-pool/react/dom-sync.ts:propNameToAttributeName | DONE | —
features/iframe-pool/react/dom-sync.ts:setAttribute | DONE | —
features/iframe-pool/react/dom-sync.ts:syncStyle | DONE | —
features/iframe-pool/react/dom-sync.ts:syncIframeProps | SKIPPED(called by ClientPooledIframe) | —
features/integrations/rules.ts:snippetForClient | DONE | buildSharedJsonClientSnippet
features/memory/react/hooks/useMemoryConnectors.rules.ts:withoutSetMember | DONE | —
features/memory/react/hooks/useMemoryConnectors.rules.ts:isRecentFailedConnectorExtraction | SKIPPED(called by useSuggestAction) | —
features/memory/react/hooks/useMemoryExtractions.store.ts:createExtractionHistoryStore | SKIPPED(called by useMemoryExtractions) | —
features/schedule-picker/react/components/ScheduleSummary.tsx:translatedScheduleSummaryLabel | SKIPPED(called by RecurringSchedulePicker) | —
features/sketch-editor/rules.ts:defaultExcalidrawLangCode | SKIPPED(callback fallback in SketchEditor) | —
features/sketch-editor/rules.ts:validateSketchEmbeddableUrl | SKIPPED(callback prop in SketchEditor) | —
features/skills/rules.ts:humanizeSkillCategory | SKIPPED(used by SkillsTab and SkillRow) | —
features/viewer-shell/rules.ts:hasUnsafeJsonNumber | SKIPPED(released API with callers outside the workspace not verifiable) | —
react/components/BrandLogo.tsx:buildFaviconUrl | SKIPPED(callback default in useBrandLogo) | —
react/components/BrandLogo.tsx:brandMonogram | SKIPPED(called by BrandLogo) | —
react/components/CustomSelect.tsx:flattenCustomSelectOptions | SKIPPED(called by useCustomSelect) | —
react/components/CustomSelect.tsx:nextCustomSelectActiveValue | SKIPPED(called by useCustomSelect) | —
react/components/CustomSelect.tsx:resolveInitialCustomSelectActiveValue | SKIPPED(released API with callers outside the workspace not verifiable) | —
```

Six files changed. Production LOC **+73 / −44 (net +29)** against `e61adcb829`, from extracting the shared JSON snippet logic and spelling out the argument bags.

- `features/integrations/rules.ts`
- `features/iframe-pool/react/dom-sync.ts`
- `features/iframe-pool/react/dom-sync.test.ts`
- `features/memory/react/hooks/useMemoryConnectors.rules.ts`
- `features/memory/react/hooks/useMemoryConnectors.hooks.ts` (call sites in two non-hook helpers)
- `features/memory/__tests__/react/hooks/useMemoryConnectors.rules.test.ts`

Signature changes and migrated call-site files. Each signature has a second `_optional: Record<string, never> = {}` bag.

- `propNameToAttributeName({ name }, _optional)` → `dom-sync.ts`, `dom-sync.test.ts`
- `setAttribute({ frame, name, value }, _optional)` → `dom-sync.ts`, `dom-sync.test.ts`
- `syncStyle({ frame, style, appliedStyleKeys }, _optional)` → `dom-sync.ts`, `dom-sync.test.ts`
- `withoutSetMember<T>({ set, value }, _optional)` → `useMemoryConnectors.hooks.ts`, `useMemoryConnectors.rules.test.ts`

No matching Tovu call sites. No test assertions changed. No tests, builds, typecheck, lint, installs, or network operations ran.

# Q-J11
Q-J11: 9 done, 18 skipped. The skipped signatures have call sites inside React components or hooks, which were left unchanged.

```text
ui/react/components/ExportDiagnosticsButton.tsx:fileNameFromHeader | DONE | —
ui/react/components/ExportDiagnosticsButton.tsx:fallbackFilename | DONE | —
ui/react/components/HeaderActionsMenu.tsx:filterVisibleActionGroups | SKIPPED(hook call site) | —
ui/react/components/HeaderActionsMenu.tsx:isHeaderMenuDismissKey | SKIPPED(hook call site) | —
ui/react/components/HeaderActionsMenu.tsx:headerMenuItemRole | SKIPPED(component call site) | —
ui/react/components/HeaderActionsMenu.tsx:headerMenuItemAriaChecked | SKIPPED(component call site) | —
ui/react/components/LanguageMenu.tsx:isLanguageMenuDismissKey | SKIPPED(hook call site) | —
ui/react/components/LanguageMenu.tsx:isOutsideLanguageMenu | SKIPPED(hook call site) | —
ui/react/components/LanguageMenu.tsx:languageMenuPillClassName | SKIPPED(component call site) | —
ui/react/components/LanguageMenu.tsx:languageMenuItemClassName | SKIPPED(component call site) | —
ui/react/components/OnboardingDropdown.tsx:resolveOnboardingSelectedValues | SKIPPED(hook call site) | —
ui/react/components/OnboardingDropdown.tsx:resolveOnboardingTriggerLabel | SKIPPED(hook call site) | —
ui/react/components/OnboardingDropdown.tsx:filterOnboardingOptions | SKIPPED(hook call site) | —
ui/react/components/OnboardingDropdown.tsx:onboardingEmptyMessageKey | SKIPPED(hook call site) | —
ui/react/components/OnboardingDropdown.tsx:resolveOnboardingMenuMetrics | SKIPPED(hook call site) | —
ui/react/components/Toast.tsx:toastShouldAutoDismiss | SKIPPED(hook call site) | —
ui/react/components/Toast.tsx:toastFadeDelay | SKIPPED(hook call site) | —
ui/react/components/TooltipLayer.tsx:isTooltipTarget | SKIPPED(hook call site) | —
ui/react/components/TooltipLayer.tsx:readTooltipTarget | DONE | —
ui/react/components/TooltipLayer.tsx:clamp | DONE | —
ui/react/components/TooltipLayer.tsx:positionTooltip | DONE | —
ui/react/components/WorkingDirPicker.tsx:basename | SKIPPED(component call sites) | —
ui/react/mcp-ui/host-message-source.ts:subscribeToViewMessages | DONE | —
ui/renderers/annotation-canvas/rules.ts:computeDockPlacement | DONE | dockFitsHost, buildDockCandidates
ui/renderers/renderers/markdown.ts:renderMarkdownToSafeHtml | DONE | renderMarkdownToSafeHtml (local Tovu callback adapters)
ui/utils/file-system-errors.ts:isFileSystemReadError | SKIPPED(useFileDropTarget call site) | —
ui/utils/zip.ts:buildZip | DONE | encodeLocalFileHeader, encodeCentralDirectoryHeader
```

**Files changed** — 16 total, 12 in Jini and 4 in Tovu. The files below plus the two size-split files are the entire diff.

**Production LOC** — +120 / −89 (net +31). Jini +116 / −87, Tovu +4 / −2. The increase comes from the extracted helpers and callback adapters.

**Signature changes and call-site files** — Each signature takes the listed required bag followed by `_optional: Record<string, never> = {}`. `ViewMessageSource` now matches the subscription signature.

| Signature | Updated call-site files |
|---|---|
| `fileNameFromHeader({ header })` | `ui/react/components/ExportDiagnosticsButton.tsx`, `ui/react/__tests__/components/ExportDiagnosticsButton.test.tsx` |
| `fallbackFilename({ prefix })` | Same two ExportDiagnosticsButton files |
| `readTooltipTarget({ start })` | `ui/react/components/TooltipLayer.tsx`, `ui/react/__tests__/components/TooltipLayer.test.tsx` |
| `clamp({ value, min, max })` | Same two TooltipLayer files |
| `positionTooltip({ target, tooltip, placement })` | Same two TooltipLayer files |
| `subscribeToViewMessages({ handler })` | `ui/react/mcp-ui/__tests__/host-message-source.test.ts`, `ui/react/mcp-ui/__tests__/host-message-source.ssr.test.ts` |
| `renderMarkdownToSafeHtml({ markdown })` | Jini: `ui/renderers/renderers/markdown.ts`, `ui/renderers/react/components/ArtifactView.tsx`, `ui/renderers/renderers/__tests__/markdown.test.ts`. Tovu: `A/integrations/jini-kits.ts`, `A/features/library/hooks/use-wired-library.hooks.ts`, `A/features/library/__tests__/Library.unit.test.tsx`, `A/features/library/__tests__/use-library.hooks.unit.test.tsx` |

Diff and call sites reviewed. No tests, builds, typecheck, lint, installs, network access, or commits.

# Q-JB01
Q-JB01 triage found **8 distinct defects** and added **8 regression tests in 7 new test files**. Only test files changed. Expected failures are based on code inspection. No tests, builds, lint, network, or Git commands were run.

Paths in the first column use the lane’s `packages/<pkg>/src/` shorthand.

| Candidate | Disposition | Severity |
|---|---|---|
| `admin/screens/taxonomy/rules.ts:286` | REAL — [TermPicker.unit.bug-1128b.test.tsx](sandbox:/Users/la/.claude/harness-tmp/claude-501/-Users-la-Programming-Tovu/81ca64ac-0873-42b8-9895-c3d908fa6d80/scratchpad/codex-trial/c-quality-jini/packages/admin/src/screens/taxonomy/__tests__/TermPicker.unit.bug-1128b.test.tsx), `BUG Q-JB01-1: search reveals an exact unselected match even when pinned terms fill the expanded list`. Expected Astronomy plus the pinned terms. Today only pinned terms appear. | med |
| `agent-plugins/lifecycle/automatic-use.ts:324` | NOT-A-BUG — Ten results cap the advisory note for disabled plugins. Explicit loading looks up the ID independently. | low |
| `agentic/core/published-page-input.ts:24` | NOT-A-BUG — The cap applies only to discovery metadata. Known IDs can still navigate, and the resolved target leads the summary. | low |
| `analytics/site/tool-registrations.ts:53` | NOT-A-BUG — The tool explicitly filters and summarizes a bounded recent window, not all matching history. | low |
| `chat/store/sql/cursor.ts:11` | NOT-A-BUG — The default is a page size, oversized requests are rejected, and keyset cursors continue the list. | low |
| `cms/admin-http/routes/integrations/list.ts:57` | NOT-A-BUG — The wired SQL and memory repos select newest deliveries before limiting, so the latest delivery survives the cap. | low |
| `cms/entries/site/public-list.ts:295` | NOT-A-BUG — The collection widget contract bounds how many entries it renders. It is not a full listing. | low |
| `cms/posts/search.ts:264` | NOT-A-BUG — The post-search contract explicitly clamps the requested hit count to 1–50. | low |
| `cms/redirects/resolver.ts:102` | REAL — [marker-adapters.bug-1128b.test.ts](sandbox:/Users/la/.claude/harness-tmp/claude-501/-Users-la-Programming-Tovu/81ca64ac-0873-42b8-9895-c3d908fa6d80/scratchpad/codex-trial/c-quality-jini/packages/cms/src/trash/site/__tests__/marker-adapters.bug-1128b.test.ts), `BUG Q-JB01-9: restoring from Trash cannot activate a 501st wildcard redirect`. Expected 500 active and the restored rule still in Trash. Today generic restore bypasses the capacity check and leaves 501 active for a 500-rule resolver. | med |
| `commerce/catalog-tools.ts:51` | NOT-A-BUG — The warning only asks whether active products exceed 24. Reading 25 answers that exactly. | low |
| `commerce/catalog/repo.storefront.ts:26` | NOT-A-BUG — The grid intentionally shows at most 24 eligible products. Price eligibility is checked before the cap, and direct lookup bypasses it. | low |
| `commerce/catalog/repo.ts:92` | NOT-A-BUG — The active-product list is bounded by design. Its live caller requests 25 for a threshold check, not inventory enumeration. | low |
| `daemon/core/read-only-tools.ts:112` | REAL — [read-only-tools.bug-1128b.test.ts](sandbox:/Users/la/.claude/harness-tmp/claude-501/-Users-la-Programming-Tovu/81ca64ac-0873-42b8-9895-c3d908fa6d80/scratchpad/codex-trial/c-quality-jini/packages/daemon/src/__tests__/read-only-tools.bug-1128b.test.ts), `BUG Q-JB01-13: a retired search hit does not crowd out a live read-only tool`. Expected `[read_status]`. Today a stale top hit fills the registry-sized window and filtering returns `[]`. | med |
| `daemon/http/research-tavily.adapter.ts:135` | NOT-A-BUG — The route validates positive finite input, and the adapter floors and clamps it to the documented provider maximum of 20. | low |
| `devops/deploy/ops-runner.ts:159` | NOT-A-BUG — The log tool already normalizes the input to 1–500. The runner’s 100 is a fallback, not a second cap. | low |
| `diagnostics/tool-audit/tool-gaps.repo.ts:26` | REAL — [tool-gaps.repo.bug-1128b.test.ts](sandbox:/Users/la/.claude/harness-tmp/claude-501/-Users-la-Programming-Tovu/81ca64ac-0873-42b8-9895-c3d908fa6d80/scratchpad/codex-trial/c-quality-jini/packages/diagnostics/src/tool-audit/__tests__/tool-gaps.repo.bug-1128b.test.ts), `BUG Q-JB01-16: an undecodable audit row does not consume the tool-gap result limit`. Expected the older valid gap at limit 1. Today the unreadable newest row uses the only slot and the result is `[]`. | low |
| `integrations/webhooks/tools/tool-handlers.ts:75` | NOT-A-BUG — The SQL and memory repos select newest deliveries before limiting, so the latest delivery survives the cap. | low |
| `registry/tool-catalog-builder/query.ts:59` | NOT-A-BUG — Ten is an overridable default. Valid explicit limits pass through unchanged. | low |
| `registry/tool-catalog-builder/scoped-query.ts:166` | NOT-A-BUG — The search window grows until it has enough visible results or exhausts the index. | low |
| `registry/tool-catalog/sqlite.ts:119` | NOT-A-BUG — FTS ranks matches before applying the requested limit. Ten is only the default. | low |
| `user-management/newsletter/repo.memory.ts:234` | REAL — [send-pipeline.seams.bug-1128b.test.ts](sandbox:/Users/la/.claude/harness-tmp/claude-501/-Users-la-Programming-Tovu/81ca64ac-0873-42b8-9895-c3d908fa6d80/scratchpad/codex-trial/c-quality-jini/packages/user-management/src/newsletter/__tests__/send-pipeline.seams.bug-1128b.test.ts), `BUG Q-JB01-21: campaign resume queues every pending send when opaque IDs cross a page boundary`. Expected 1,001 queued IDs. Today locale sorting disagrees with the cursor comparison, so 1,000 queue and `send-Z` is skipped. | med |
| `chat/store/runtime/attempt-base-retention.ts:73` | NOT-A-BUG — Each pass clears a bounded batch and rechecks eligibility on write. Cleared rows cannot fill the next batch. | low |
| `chat/store/sql/maintenance.ts:14` | NOT-A-BUG — The expiry runner repeats 500-row deletes until it drains the backlog. | low |
| `cms/forms/attachment-purge.ts:32` | NOT-A-BUG — The purge scan advances by submission ID until an empty page, including after short pages. | low |
| `cms/forms/attachment-purge.ts:75` | NOT-A-BUG — Attachment protection also advances by ID until an empty page. | low |
| `cms/forms/sql/submission-ip-retention-repo.ts:15` | NOT-A-BUG — The caller repeats bounded updates with a fixed cutoff, and cleared rows stop qualifying. | low |
| `cms/posts/revision-thinning.ts:28` | NOT-A-BUG — Preview and apply intentionally process one confirmed oldest batch. A protected revision is an explicit stop, not an omitted result. | low |
| `core/batch-tool-inputs.ts:328` | NOT-A-BUG — Both batch modes reject oversized inputs rather than executing a truncated subset. | low |
| `devops/backup/site/import-index/sweep.ts:11` | NOT-A-BUG — Import and replay sweeps both repeat full 500-row transactions until drained. | low |
| `devops/backup/site/share-retention.ts:112` | REAL — [share-retention.bug-1128b.test.ts](sandbox:/Users/la/.claude/harness-tmp/claude-501/-Users-la-Programming-Tovu/81ca64ac-0873-42b8-9895-c3d908fa6d80/scratchpad/codex-trial/c-quality-jini/packages/devops/src/backup/site/__tests__/share-retention.bug-1128b.test.ts), `BUG Q-JB01-29: a busy ZIP does not starve another expired share across bounded sweeps`. Expected only the busy ZIP to remain after two sweeps. Today both remain because the busy ZIP takes the first slot again. | med |
| `integrations/media-providers/dispatch/sqlite-async-operation-store.ts:270` | NOT-A-BUG — Ten bounds one lease tick. Unclaimed operations remain due for later ticks, and boot recovery supplies its own limit. | low |
| `integrations/media-providers/staging.ts:170` | NOT-A-BUG — Exceeding the item cap throws before staging begins. The list is not sliced. | low |
| `integrations/web-screenshot/capture-retention.ts:64` | NOT-A-BUG — Manual cleanup explicitly previews a bounded batch and applies only the token-bound selection. | low |
| `oauth/pending-authorizations.ts:103` | NOT-A-BUG — The cache validates capacity, sweeps expired entries, and deliberately evicts the oldest pending entry at capacity. | low |
| `search/indexer-reconcile.ts:127` | REAL — [indexer-reconcile.bug-1128b.test.ts](sandbox:/Users/la/.claude/harness-tmp/claude-501/-Users-la-Programming-Tovu/81ca64ac-0873-42b8-9895-c3d908fa6d80/scratchpad/codex-trial/c-quality-jini/packages/search/src/__tests__/indexer-reconcile.bug-1128b.test.ts), `BUG Q-JB01-34: an older pending task does not starve a completed task across bounded reconcile passes`. Expected the later task to become indexed. Today both stay pending because each pass selects the same unchanged oldest row. | med |
| `user-management/newsletter/send-pipeline.ts:188` | REAL — [send-pipeline.seams.bug-1128b.test.ts](sandbox:/Users/la/.claude/harness-tmp/claude-501/-Users-la-Programming-Tovu/81ca64ac-0873-42b8-9895-c3d908fa6d80/scratchpad/codex-trial/c-quality-jini/packages/user-management/src/newsletter/__tests__/send-pipeline.seams.bug-1128b.test.ts), `BUG Q-JB01-35: freezing an existing audience returns send IDs beyond the first 100000`. Expected 100,001 IDs on retry. Today the one-shot read returns 100,000. | low |
| `user-management/newsletter/send-pipeline.ts:420` | REAL — Shares `BUG Q-JB01-21` in the send-pipeline test above. Resume advances the cursor correctly for a consistent repo, but today the memory repo drops `send-Z` at the page boundary. | med |
| `user-management/server/sql/passkeys.ts:23` | NOT-A-BUG — Enrollment enforces five credentials inside the identity transaction. The read allows six to detect overflow. | low |

**Counts:** 38 cited locations, 9 REAL, 29 NOT-A-BUG. The two newsletter pagination locations share one regression.

# Q-JB02
Q-JB02 found **6 real bugs and 8 false alarms**. Added one regression test per real bug. Only new test files were edited. The expected failures below are based on code inspection, not execution.

| Candidate | Verdict | Severity |
|---|---|---|
| `chat/store/runtime/durable-run-queries.ts:128` | NOT-A-BUG. Callers resolve the current attempt under the run lock and write metadata in the same transaction. | low |
| `cms/content-types/sql/repo.ts:46` | REAL. `sql.repo.dialects.bug-1128b.test.ts` — `BUG Q-JB02-2: only one schema edit can commit against the same content type version`. Expected one commit and one version conflict. Today both commit at version 4 and the second overwrites the first. | high |
| `cms/entries/sql/repo.ts:136` | NOT-A-BUG. Updates and imports use compare-and-set or insert-if-absent. The ordinary create path uses a fresh ID and cannot overwrite a trashed row. | low |
| `cms/forms/sql/form-pull-lease-repo.ts:60` | NOT-A-BUG. Claim checks and writes under a per-receiver transaction lock. Release matches the holder token. | low |
| `cms/posts/sql/repo.ts:176` | REAL. `y5-post-repo.bug-1128b.test.ts` — `BUG Q-JB02-5: an unversioned edit cannot revive a post trashed during its before-save hook`. Expected not-found and the trash marker retained. Today the edit succeeds and clears the marker. | high |
| `cms/posts/sql/search-index.postgres.ts:69` | REAL. `search-index.postgres.bug-1128b.test.ts` — `BUG Q-JB02-6: backfill does not replace a live edit's newer search document`. Expected the newer term to find the post. Today the unlocked backfill overwrites the index with the older term. | med |
| `cms/posts/sql/search-index.ts:254` | NOT-A-BUG. The boot-marker upsert writes the same reserved projection version on every concurrent run of this code. It does not update indexed documents. | low |
| `cms/publish/content/sql/baseline-repo.ts:99` | REAL. `sql-baseline-repo.bug-1128b.test.ts` — `BUG Q-JB02-8: a delayed import cannot replace the baseline for a newer landed version`. Expected the newer run’s hash to remain. Today the delayed run stamps its older hash over it. | med |
| `cms/publish/transfer/sql/backstop-audit-repo.ts:57` | REAL. `sql-backstop-audit-repo.bug-1128b.test.ts` — `BUG Q-JB02-9: a duplicate send cannot overwrite the successful backstop receipt`. Expected the successful receipt to remain. Today the losing request can replace it with `failure` and clear the run ID. | med |
| `cms/redirects/sql/repo.ts:169` | NOT-A-BUG. Updates read, compare, and write under the redirect writer lock. Slug capture inserts a fresh ID. | low |
| `commerce/catalog/repo.price-refs.ts:27` | NOT-A-BUG. The port explicitly replaces the mapping on the full five-part key. Checkout only reads it. | low |
| `commerce/catalog/repo.ts:131` | NOT-A-BUG. The caller creates fresh product IDs, and the workspace lock protects the slug check through the write. | low |
| `commerce/catalog/repo.ts:163` | NOT-A-BUG. Image saves intentionally replace the complete record by ID. No caller performs a read-modify-write through this port. | low |
| `commerce/catalog/repo.ts:212` | REAL. `repo.vitest.bug-1128b.test.ts` — `BUG Q-JB02-14: replaying an old active price leaves it archived after replacement`. Expected only the replacement to be active. Today replay reactivates the archived price and leaves both active. | high |

**Counts:** 14 candidates, 6 REAL, 8 NOT-A-BUG, 6 tests added. No tests, builds, lint, network, or git commands run.

# Q-JB03
SKIPPED by driver: OpenAI cyber-safety filter refused this lane (platform/identity upserts). Triage moved to the Opus cloud verification run.

# Q-JB04
Q-JB04 found **9 real bugs across 31 candidate sites**. I added one regression test per bug and changed no production code. Expected failures are based on source inspection. No tests, builds, lint, network, or Git commands were run.

- `chat/store/legacy/sqlite/messages.ts:171` | NOT-A-BUG — Full snapshot replacement is intentional. `BEGIN IMMEDIATE` serializes the upsert and the update preserves the telemetry latch. | low
- `chat/store/runtime/durable-run-queries.ts:159` | NOT-A-BUG — Callers re-read the current run under the same message lock as continuation, so a superseded generation cannot reset its successor’s budget. | low
- `chat/store/runtime/run-ledger.ts:152` | NOT-A-BUG — The reset follows a guarded checkpoint in the same locked transaction. | low
- `chat/store/runtime/run-ledger.ts:275` | NOT-A-BUG — The terminal update predicates on the active run and checks whether the write matched. | low
- `cms/forms/sql/form-delivery-repo.ts:181` | REAL — Expected answers scrubbed and status still `delivered`. Today a stale purge read changes it to `failed`. `BUG Q-JB04-4: scrubbing answers preserves delivery completed after the purge read`. [delivery-status-limits.bug-1128b.test.ts](sandbox:/Users/la/.claude/harness-tmp/claude-501/-Users-la-Programming-Tovu/81ca64ac-0873-42b8-9895-c3d908fa6d80/scratchpad/codex-trial/c-quality-jini/packages/cms/src/forms/__tests__/delivery-status-limits.bug-1128b.test.ts) | med
- `cms/forms/sql/repo.ts:133` | NOT-A-BUG — Production definition edits pass `expectedVersion` and use the conditional branch. | low
- `cms/taxonomy/sql/term-repo.ts:40` | REAL — Expected parent `parent`, status `deprecated`, version `8`. Today rename writes `null`, `active`, version `2` from a narrow read. `BUG Q-JB04-6: renaming a SQL term preserves its parent and status and advances its stored version`. [rename-atomicity.bug-1128b.test.ts](sandbox:/Users/la/.claude/harness-tmp/claude-501/-Users-la-Programming-Tovu/81ca64ac-0873-42b8-9895-c3d908fa6d80/scratchpad/codex-trial/c-quality-jini/packages/cms/src/taxonomy/__tests__/rename-atomicity.bug-1128b.test.ts) | med
- `cms/trash/site/adapters/marker-sql.ts:87` | NOT-A-BUG — The update requires the source marker state and compares the version when supplied. Read-back shares the transaction. | low
- `commerce/payments/ledger/repo.sql.ts:96` | REAL — Expected the newer replay’s `ok` attempt outcome to survive. Today an expired worker’s late timeout replaces it with `unknown`. `BUG Q-JB04-8: an expired recovery worker cannot overwrite a newer successful payment attempt`. [intent-recovery.vitest.bug-1128b.test.ts](sandbox:/Users/la/.claude/harness-tmp/claude-501/-Users-la-Programming-Tovu/81ca64ac-0873-42b8-9895-c3d908fa6d80/scratchpad/codex-trial/c-quality-jini/packages/commerce/src/payments/ops/__tests__/intent-recovery.vitest.bug-1128b.test.ts) | high
- `daemon/routines/routine-store.sqlite.ts:167` | NOT-A-BUG — Delete checks the revision and writes inside one immediate SQLite transaction. | low
- `daemon/routines/routine-store.sqlite.ts:214` | NOT-A-BUG — Run updates require queued or running status. Approval expiry requires waiting status, and pruning shares the immediate transaction. | low
- `db/recovery/journal-repo.sql.ts:256` | NOT-A-BUG — No production caller of `updateState` was found. Restore resolution uses `markResolved` through the operation lock. | low
- `db/verified-origin/register.ts:68` | NOT-A-BUG — The workspace lock spans the read and write. The update leaves allowlists untouched. | low
- `integrations/webhooks/sql/webhook-repo.ts:305` | REAL — Expected no second claim and status `delivered`. Today reclaim reopens the row as `delivering`, attempt `2`, after attempt `1` already succeeded. `BUG Q-JB04-12: a lease reclaim does not reopen a delivery settled after the due read`. [webhook-repo.dialects.bug-1128b.test.ts](sandbox:/Users/la/.claude/harness-tmp/claude-501/-Users-la-Programming-Tovu/81ca64ac-0873-42b8-9895-c3d908fa6d80/scratchpad/codex-trial/c-quality-jini/packages/integrations/src/webhooks/sql/__tests__/webhook-repo.dialects.bug-1128b.test.ts) | high
- `integrations/webhooks/sql/webhook-repo.ts:344` | NOT-A-BUG — The worker passes `claimedAttempts` and the delivered update compares it. | low
- `integrations/webhooks/sql/webhook-repo.ts:373` | NOT-A-BUG — The worker also passes `claimedAttempts` when recording failure, fencing out stale outcomes after a newer claim. | low
- `platform/mail/sql/retention.ts:29` | NOT-A-BUG — Redaction predicates on age and the retained flag in one atomic statement. | low
- `platform/mail/sql/retention.ts:32` | NOT-A-BUG — Only old, processed feedback is scrubbed. The update leaves verified event IDs and suppression state intact. | low
- `cms/comments/tool-registrations.ts:420` | NOT-A-BUG — The tool writes explicit values to independent setting keys. Omitted keys are not read and written back. | low
- `cms/seo/tool-registrations.ts:234` | REAL — Expected the second editor’s `{noindex: false, nofollow: false}`. Today two separate ledger writes can leave `{noindex: false, nofollow: true}`, which neither editor submitted. `BUG Q-JB04-15: overlapping robots settings updates cannot store a directive neither editor submitted`. [settings.unit.bug-1128b.test.ts](sandbox:/Users/la/.claude/harness-tmp/claude-501/-Users-la-Programming-Tovu/81ca64ac-0873-42b8-9895-c3d908fa6d80/scratchpad/codex-trial/c-quality-jini/packages/cms/src/seo/site/__tests__/settings.unit.bug-1128b.test.ts) | med
- `user-management/mail/status/provider-tool-registrations.ts:115` (LU) | NOT-A-BUG — Configuration only plans credential setup. It does not overwrite a stored key. | low
- `cms/fs-files/tool-registrations.ts:190` | NOT-A-BUG — The approval wrapper checks cancellation immediately before the synchronous batch write. | low
- `cms/publish/content/tool-registrations.ts:350` | NOT-A-BUG — The backstop-gap handler only queries audit data. | low
- `devops/deploy/site/publish-agent-tools.ts:66` | NOT-A-BUG — The status handler reads a retained snapshot. It makes no provider request or durable write. | low
- `devops/deploy/tool.ts:139` | REAL — Expected cancellation during target preparation to prevent publication. Today the executor reports `cancelled` but the target publishes. `BUG Q-JB04-20: cancelling deploy.publish during target preparation prevents publication`. [tool.bug-1128b.test.ts](sandbox:/Users/la/.claude/harness-tmp/claude-501/-Users-la-Programming-Tovu/81ca64ac-0873-42b8-9895-c3d908fa6d80/scratchpad/codex-trial/c-quality-jini/packages/devops/src/deploy/__tests__/tool.bug-1128b.test.ts) | high
- `mcp/external/tool-registrations.ts:308` | REAL — Expected no hosted probe after cancellation during lookup. Today the probe starts and can refresh a stored OAuth grant. `BUG Q-JB04-21: cancelling during the connection lookup prevents the hosted MCP probe`. [tool-registrations.bug-1128b.test.ts](sandbox:/Users/la/.claude/harness-tmp/claude-501/-Users-la-Programming-Tovu/81ca64ac-0873-42b8-9895-c3d908fa6d80/scratchpad/codex-trial/c-quality-jini/packages/mcp/src/external/__tests__/tool-registrations.bug-1128b.test.ts) | med
- `user-management/mail/status/provider-tool-registrations.ts:115` (AW) | NOT-A-BUG — Reads and recovery metadata do not save or activate a credential. The separate human form owns that write. | low
- `user-management/server/agent-tool-registrations.ts:373` | REAL — Expected no new rows after cancellation during hashing. Today both the user and principal are saved. `BUG Q-JB04-23: cancelling during password hashing leaves no user or principal`. [agent-tool-registrations.contracts.bug-1128b.test.ts](sandbox:/Users/la/.claude/harness-tmp/claude-501/-Users-la-Programming-Tovu/81ca64ac-0873-42b8-9895-c3d908fa6d80/scratchpad/codex-trial/c-quality-jini/packages/user-management/src/server/__tests__/agent-tool-registrations.contracts.bug-1128b.test.ts) | high
- `db/tools/read-tools.ts:75` | NOT-A-BUG — Cancellation is checked before capture starts. After capture succeeds, saving the ledger row registers the already-created artifact. Skipping it would orphan the backup. | low
- `plugins/host/tools/install.ts:65` | REAL — Expected no live plugin after cancellation during install inspection. Today installation proceeds to publication. `BUG Q-JB04-25: cancelling during install inspection leaves the plugin unpublished`. [public-entry.bug-1128b.test.ts](sandbox:/Users/la/.claude/harness-tmp/claude-501/-Users-la-Programming-Tovu/81ca64ac-0873-42b8-9895-c3d908fa6d80/scratchpad/codex-trial/c-quality-jini/packages/plugins/src/host/tools/__tests__/public-entry.bug-1128b.test.ts) | med
- `user-management/mail/status/delivery-tool-registrations.ts:217` | NOT-A-BUG — The domain write rechecks both the permission and owner status after human approval. | low

**Counts** — 31 candidate sites, 9 REAL, 22 NOT-A-BUG, 9 new tests.

# Q-JB05
Q-JB05 found **one real bug** in the exported site-keyring binding. I added one regression test and left production code unchanged. The expected failure was established by reading the code, not by running the test.

| File:line | Verdict | Severity |
|---|---|---|
| `admin/comments/rules.ts:71` | NOT-A-BUG — a runtime number check guards `currentVersion` before interpolation. | low |
| `admin/pages/page-editor-rules.ts:226,244,246,266` | NOT-A-BUG — versions are numeric, null versions use fallback text, and translated fragments are inserted via callbacks. | low |
| `admin/screens/media/hooks/use-media.hooks.ts:176` | NOT-A-BUG — dividing the byte cap produces a number before interpolation. | low |
| `admin/widgets/controllers/instance-editor.controller.ts:48` | NOT-A-BUG — the replacement is the saved widget’s numeric version. | low |
| `admin/widgets/controllers/region-editor.controller.ts:44` | NOT-A-BUG — the replacement is the saved region’s numeric version. | low |
| `core/text/format-timestamp.ts:53` | NOT-A-BUG — the replacement comes from arithmetic and cannot contain dollar tokens. | low |
| `integrations/react/credentials/other-credential-stores.ts:109,130,132` | NOT-A-BUG — replacements are numeric counts, and the free-text query is inserted via a callback. | low |
| `admin/security/controllers/other-credentials.controller.ts:39` | NOT-A-BUG — `replace` is a credential write port, not a string operation. | low |
| `cms/media/site-import/tool-registrations.ts:210` | NOT-A-BUG — `replace` is a media persistence port, not a string operation. | low |
| `chat/core/user-text-redaction.ts:39` | NOT-A-BUG — marker handling uses a callback and a fixed, dollar-free sentinel. | low |
| `cookie-consent/render/css.ts:138` | NOT-A-BUG — the replacement is the fixed `#jini-consent` selector. | low |
| `diagnostics/redaction.ts:41` | NOT-A-BUG — even with host-supplied patterns, the replacement is always `[REDACTED]`. | low |
| `platform/shell.ts:59` | NOT-A-BUG — the fixed POSIX quote escape contains no dollar token. | low |
| `sandbox/e2b/shell-quote.ts:21` | NOT-A-BUG — the fixed quote escape contains no dollar token. | low |
| `ui/features/source-config-list/agent-handles.ts:76` | NOT-A-BUG — the camel-case split uses a callback, and the other replacement is a fixed hyphen. | low |
| `cms/public-http/http/site/render/widgets/post-content.ts:173` | NOT-A-BUG — both replacement branches are fixed HTML literals with no dollar tokens. | low |
| `platform/secrets/root-key/site-keyring-errors.ts:42` | **REAL** — [y5m-site-keyring-binding.bug-1128b.test.ts](sandbox:/Users/la/.claude/harness-tmp/claude-501/-Users-la-Programming-Tovu/81ca64ac-0873-42b8-9895-c3d908fa6d80/scratchpad/codex-trial/c-quality-jini/packages/platform/src/secrets/root-key/__tests__/y5m-site-keyring-binding.bug-1128b.test.ts), `BUG Q-JB05-17: preserves literal dollar text in site key refusal copy`. Expected `Cash $& Carry refuses this material`. Today it produces `Cash The keyring refuses Carry refuses this material`. | low |
| `cms/public-http/middleware/theme-preview-refresh.ts:17` | NOT-A-BUG — the caller validates revisions, and URL encoding converts `$` to `%24` even for direct calls. | low |

**Counts:** 18 candidate rows covering 23 sites. 1 REAL, 17 NOT-A-BUG, 1 regression test added and not run.

# Q-T01
Q‑T01 complete. All 27 items were edited. No tests, builds, typecheck, lint, installs, network operations, commits, or pushes were run.

`W/` means `apps/website/src/`.

```text
W/assistant/admin-ag-ui-approvals.ts:createAdminAgUiApprovals | DONE | createAdminApprovalCleanup
W/assistant/ask-choice-tool.ts:buildAskChoiceRegistrations | DONE | —
W/assistant/desktop-mcp-runtime.ts:isDesktopMcpCapability | DONE | —
W/assistant/site/visitor-ag-ui-resume.ts:createVisitorAgUiResume | DONE | createVisitorApprovalExit, validateResume (moved)
W/features/routines/routine-commands.ts:toRunSummary | DONE | —
W/server/inbound/admin-http/admin-json-route-ports.ts:writeAdminFailure | DONE | failureOptionsFor (both now in admin-request-ports.ts)
W/server/inbound/admin-http/admin-raw-route-ports.ts:import | DONE | existing ports moved to admin-request-ports.ts and route-mount-support.ts
W/server/inbound/assistant/agent-daemon-run-launch.ts:executeRun | DONE | runModelOptions
W/server/inbound/assistant/agent-daemon-run-tool-access.ts:prepareAgentToolChoice | DONE | planForSelectedAgent
W/server/runtime/composition/deps.ts:composeSiteRouteDeps | DONE | siteProviderBootArgs
W/server/runtime/composition/http-app/mount-assistant.ts:mountAssistant | DONE | bootAssistantByok
W/server/runtime/composition/modules/assistant-chats.ts:readChatPatch | DONE | chatPatchFields
W/server/runtime/composition/modules/assistant-routines.ts:composeAssistantRoutines | DONE | bindRoutineService
W/server/runtime/composition/modules/assistant-run-acceptance.ts:cancelOwnedRun | DONE | —
W/server/runtime/composition/modules/assistant-run-acceptance.ts:watchSettlement | DONE | observeSettlement, settlementPollWait
W/server/runtime/composition/modules/routine-recovery-admission.ts:anonymous | DONE | runMatchesTurn
W/server/runtime/composition/modules/serving-routines.ts:startServingRoutines | DONE | routineStorePorts
W/server/runtime/composition/modules/site-assistant-preflight.ts:runSiteAssistantPreflight | DONE | —
W/server/runtime/composition/modules/storage-routes.ts:parseCleanupBody | DONE | parseCleanupDryRun, parseCleanupClasses
W/server/runtime/composition/project-store.ts:openProjectStore | DONE | assertProjectStoreOutsideSites
W/server/runtime/composition/retention.ts:startSiteRetention | DONE | createRetentionReports
W/server/runtime/composition/serving-app.ts:createServingApp | DONE | startServingStorage, mountServingApp, startServingRoutineHost, startServingBackgroundWork
W/server/runtime/composition/site-deps/route-deps-content-chat.ts:routeDepsContentTrash | DONE | contentTrashRemovalPorts
W/server/runtime/composition/site-deps/route-deps-members-mail.ts:routeDepsMailFormsNewsletter | DONE | newsletterRouteDeps
W/server/runtime/composition/site-deps/route-deps-site-providers.ts:routeDepsSiteThemesTelemetry | DONE | siteTelemetryProviderDeps
W/server/runtime/composition/site-import-backend.ts:composeSiteImportBackend | DONE | bindImportHistory
W/server/runtime/plugin-tier2/worker.ts:importPluginModule | DONE | —
```

**Files changed** 43, including 8 test files with call-site-only edits. **Production LOC** +985 / −735 (net +250), including moved code and new helper boundaries. The cycle cut preserves the raw mount signature and leaves the theme caller untouched.

**Signature changes and updated call-site files** (`C/` = `W/server/runtime/composition/`, `P/` = `W/server/runtime/plugin-tier2/`)

- `buildAskChoiceRegistrations({ _routeDeps, surfaces }, _optional = {})` — `W/assistant/tool-registrations.ts` and `W/assistant/__tests__/` files `ask-choice-custom-answer.test.ts`, `ask-choice-tool.test.ts`, `ask-choice-typed-input.integration.test.ts`, `mcp-ui-tool-calls-route.ask-choice.integration.test.ts`, and `mcp-ui-tool-calls-route.ask-choice-typed-answer.integration.test.ts`.
- `isDesktopMcpCapability({ value }, _options = {})` — `W/assistant/desktop-mcp-runtime.ts`, `C/modules/desktop-mcp-handoff.ts`, and `W/assistant/__tests__/desktop-mcp-capability.unit.test.ts`.
- `toRunSummary({ run }, _optional = {})` — `W/features/routines/routine-commands.ts` and `C/modules/assistant-routines.ts`.
- `cancelOwnedRun({ ports, principalId, workspaceId, conversationId, messageId }, optional = {})` — `C/modules/assistant-run-acceptance.ts`, `C/modules/assistant-chats.ts`, and `C/modules/__tests__/assistant-run-acceptance.unit.test.ts`.
- `runSiteAssistantPreflight({ req, res, deps, env, _resolution, reportError, wire }, _optional = {})` — `C/modules/site-assistant.ts`.
- `importPluginModule({ entryPath }, _optional = {})` — `P/worker.ts` and `P/__tests__/worker.unit.test.ts`.

# Q-T02
Q‑T02 complete. Refactored 24 of 25 items. Skipped `isApiError` because changing its signature would require edits to a protected React component and hook.

```text
A/features/plugins/rules.ts:isApiError | SKIPPED (protected React callers) | —
A/features/publish-content/hooks/publish-content-dependencies.hooks.ts:createFakePublishContentPort | DONE | fakeConnectedDestination, fakePublishPlanResult, fakePublishExecution
A/hooks/assistant-chats-dependencies.hooks.ts:createFakeAssistantChatsPort | DONE | fakeConversation, requireFakeConversationIndex, persistFakeAssistantMessage
D/site-theme-preview-ipc.ts:registerSiteThemePreviewIpc | DONE | previewSubscriptionId
D/workspace-chat-ipc.ts:registerWorkspaceChatIpc | DONE | registerConversationHandlers
W/cli/commands/storage-maintenance.ts:print | DONE | cleanResultLines
W/cli/commands/storage-maintenance.ts:parseConfirmation | DONE | readConfirmationMarker
W/features/agent-plugins/admin-surfaces/public-config.ts:bundledPublicConfigNames | DONE | collectPublicConfigNames
W/features/analytics/warn.ts:warnAnalytics | DONE | —
W/features/custom-credentials/tool-registrations.ts:bindTovuCredentialToolOperations | DONE | bindCredentialCardForms
W/features/database/tool-registrations.ts:buildDatabaseRegistrations | DONE | —
W/features/deployments/static-publish/adapter.ts:import | DONE | publishJobs moved to publish-jobs.ts
W/features/mail-status/delivery-tool-registrations.ts:buildMailDeliveryRegistrations | DONE | —
W/features/media/tool-registrations.ts:buildMediaRegistrationsForTovu | DONE | —
W/features/routines/routine-run-handler.ts:checkExplicit | DONE | acceptsExplicitModel
W/features/storage/compact-site.ts:compactStoppedSite | DONE | isSingleLinkRegularFile
W/features/storage/compaction-recovery.ts:resumeFrom | DONE | canRollBackStaging
W/features/taxonomy/tool-registrations.ts:buildTaxonomyRegistrations | DONE | —
W/platform/db/migrations/legacy-sqlite.ts:readFrozenChain | DONE | —
W/platform/db/migrations/legacy-sqlite.ts:adoptLegacySqlite | DONE | —
W/platform/db/sqlite/content-db.ts:openContentDb | DONE | —
W/platform/db/sqlite/copy-coordinator.ts:pruneMigrationCopies | DONE | isPublishedAnchor, isCopyPruningBlocked, migrationCopyFiles, ignoreMissingCopyFile
W/platform/site-dir/site-databases.ts:classifySiteDatabaseDir | DONE | isPlainDatabaseDirectory
K/routines.ts:isRoutineReconcileMessage | DONE | —
K/routines.ts:parseRoutineRunMarker | DONE | isMarkerId, isMarkerSlot
```

**221 files changed. Production LOC +286 / −176 (net +110).** The [file and call-site inventory](sandbox:/private/tmp/tovu-q-t02-inventory.md) lists every changed file and all nine signature changes with their callers.

No tests, builds, typechecks, or lint were run. No commits were made.

# Q-TB01
**Q-TB01: 3 REAL, 30 NOT-A-BUG.** Added three regression tests. Red outcomes are inferred from source because the tests were not run. No production files changed.

`D/` = `apps/desktop/src/` · `W/` = `apps/website/src/`

| File:line | Disposition | Severity |
|---|---|---|
| `D/main/boot/desktop-cache-policy.ts:83` | NOT-A-BUG — Over-budget scans return `unknown` and cannot trigger a cache clear. | low |
| `D/site-dir-store.ts:124` | NOT-A-BUG — The ten-entry limit applies to recent sites, not the site catalog. | low |
| `W/assistant/site/visitor-turn-dedupe.ts:88` | NOT-A-BUG — Oldest-first eviction is the documented behavior when the bounded dedupe cache fills. | low |
| `W/platform/db/sqlite/copy-coordinator.ts:113` | NOT-A-BUG — The prune call intentionally removes a bounded batch and reports what it removed. | low |
| `W/platform/db/vault-credential-inventory.ts:197` | NOT-A-BUG — An oversized inventory raises a typed error instead of returning a partial count. | low |
| `W/platform/server-logs/log-buffer.ts:68` | NOT-A-BUG — The recent-log buffer intentionally evicts old entries and still delivers new entries to subscribers. | low |
| `W/server/runtime/composition/retention-policies/database-copies.ts:20` | NOT-A-BUG — `measure()` counts all copies. The owner-confirmed sweep applies a shared deletion budget. | low |
| `D/workspace-conversation-store.ts:103` | NOT-A-BUG — The caller explicitly lists recent tool gaps, not the entire retained history. | low |
| `W/assistant/component-catalog-query.ts:99` | NOT-A-BUG — Search ranks all matches before taking the requested top results. Exact-ID lookup is uncapped. | low |
| `W/assistant/component-catalog-tool.ts:150` | NOT-A-BUG — The tool advertises the 1–25 result range and deliberately clamps the limit to it. | low |
| `W/assistant/permanent-delete-tool-gate.ts:17` | NOT-A-BUG — The query fetches enough extra hits to cover the entire withheld set before taking the requested count. | low |
| `W/assistant/tool-catalog-query.ts:139` | NOT-A-BUG — Ten is a default, not a hard cap. The adapter forwards the caller’s limit. | low |
| `W/server/runtime/composition/commerce.ts:376` | REAL — [commerce-attention.unit.bug-1128b.test.ts](sandbox:/Users/la/.claude/harness-tmp/claude-501/-Users-la-Programming-Tovu/81ca64ac-0873-42b8-9895-c3d908fa6d80/scratchpad/codex-trial/c-quality-tovu/apps/website/src/server/runtime/composition/__tests__/commerce-attention.unit.bug-1128b.test.ts) · `BUG Q-TB01-13: other sites' payments cannot crowd out this site's attention list` · Expected `["current-order"]`, today `[]` because site filtering follows the limit. | med |
| `W/server/runtime/composition/domain-dns-adapters.ts:142` | REAL — [domain-dns-adapters.bug-1128b.test.ts](sandbox:/Users/la/.claude/harness-tmp/claude-501/-Users-la-Programming-Tovu/81ca64ac-0873-42b8-9895-c3d908fa6d80/scratchpad/codex-trial/c-quality-tovu/apps/website/src/server/runtime/composition/__tests__/domain-dns-adapters.bug-1128b.test.ts) · `BUG Q-TB01-14: frequent publishes do not hide another target's last confirmed DNS host` · Expected both hosts, today only `site-primary.vercel.app`. | med |
| `W/server/runtime/composition/other-site-keys.ts:142` | NOT-A-BUG — The list exposes `omittedCount` when capped. Exact-ID reads do not use the list cap. | low |
| `W/platform/db/repos/blob-gc-journal.ts:57` | NOT-A-BUG — One pending entry per file is intentional. The journal and blob provenance update commit together. | low |
| `W/platform/db/repos/external-mcp-tool-approval-repo.ts:51` | NOT-A-BUG — An explicit regrant replaces the prior grant. Approval lookup still checks the current fingerprint. | low |
| `W/platform/db/repos/media-repo.ts:656` | NOT-A-BUG — Generated rendition writes verify the source under the same lock used for file replacement. | low |
| `W/platform/db/repos/oauth-pending-store.ts:124` | NOT-A-BUG — `put` intentionally replaces the single pending device authorization for that connection. | low |
| `W/platform/db/repos/publish-content-run-repo.ts:73` | NOT-A-BUG — One apply call owns each generated run ID and awaits its progress writes in order. | low |
| `W/platform/db/repos/media-repo.ts:286` | REAL — [repo.contract.bug-1128b.test.ts](sandbox:/Users/la/.claude/harness-tmp/claude-501/-Users-la-Programming-Tovu/81ca64ac-0873-42b8-9895-c3d908fa6d80/scratchpad/codex-trial/c-quality-tovu/apps/website/src/features/media/__tests__/repo.contract.bug-1128b.test.ts) · `BUG Q-TB01-21: a pending slug edit preserves a concurrent caption edit` · Expected renamed slug, new caption and v3. Today the rename restores the old caption and leaves v2. | med |
| `W/platform/db/repos/media-repo.ts:536` | NOT-A-BUG — The blob repo reads and writes under a per-hash transaction lock. It preserves recorded ownership and leaves content type untouched. | low |
| `W/server/inbound/admin-http/routes/system/site-shares.ts:133` | NOT-A-BUG — The registry exclusively reserves the token before writing the ZIP and refuses a replay. | low |
| `W/server/runtime/composition/modules/assistant-chats.ts:479` | NOT-A-BUG — The nearby message PUT uses an owner-scoped store whose run guard preserves settled messages and server-owned daemon rows. | low |
| `W/server/runtime/composition/site-guide-tools.ts:110` | NOT-A-BUG — The guide reads facts and topics. No write needs the abort signal. | low |
| `W/assistant/admin-screen-link-tool.ts:192` | NOT-A-BUG — Registry assembly attaches the `admin.assistant.use` check before dispatch. | low |
| `W/assistant/component-catalog-tool.ts:143` | NOT-A-BUG — Registry assembly attaches `admin.assistant.use` to `search_components`. | low |
| `W/assistant/component-catalog-tool.ts:153` | NOT-A-BUG — Registry assembly attaches `admin.assistant.use` to `describe_component`. | low |
| `W/assistant/demo-image-tool.ts:72` | NOT-A-BUG — Registry assembly attaches `admin.assistant.use` to the demo tool. | low |
| `W/features/agent-plugins/exports/runtime.ts:11` | NOT-A-BUG — URL encoding escapes `$` before either replacement. | low |
| `W/features/api-connections/browser-binding.ts:39` | NOT-A-BUG — Both MCP link segments are URL-encoded before substitution. | low |
| `W/features/api-connections/browser-binding.ts:45` | NOT-A-BUG — Both hosted sign-in segments are URL-encoded before substitution. | low |
| `W/server/inbound/shared/admin-failure.ts:151` | NOT-A-BUG — Only a hex-and-hyphen error ID can reach the replacement string. | low |

**Counts** — 33 locations, 3 real defects, 30 false positives, 3 new test files.

