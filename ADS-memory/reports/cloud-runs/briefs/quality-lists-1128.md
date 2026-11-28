## 1. Counts on `origin/fix/bugs-1128`

| List | Tovu `71aed388db` | Jini `e61adcb829` |
|---|---:|---:|
| a · Functions over 50 lines | 15 | 86 |
| a · Of those, over 80 | 0 | 16 |
| b · Distinct functions over 10 | 21 | 30 |
| b · Cyclomatic / cognitive hits | 20 / 5 | 28 / 7 |
| c · Runtime import cycles | 2 | 0 |
| d · Candidate signature rows after theme exclusion | 47 | 405 |
| d · FIX signature rows / distinct functions | 16 / 16 | 201 / 200 |
| d · EXEMPT signature rows | 31 | 204 |
| e · Bug-class hits before UI and large-file exclusions | 38 | 150 |
| e · Bug-class hits for triage | 33 | 139 |
| Quality lanes · distinct work items | 2 · 52 | 11 · 316 |

| Bug class | Tovu | Jini |
|---|---:|---:|
| Silent truncation | 15 | 38 |
| Lost update | 9 | 68 |
| Abort not reaching writes | 1 | 9 |
| Unenforced permission | 4 | 1 |
| Hung Express handler | 0 | 0 |
| Replacement-dollar expansion | 4 | 23 |
| Secrets in logs | 0 | 0 |

| Key | Meaning |
|---|---|
| Tovu paths | `A/` = `apps/admin/src/`, `D/` = `apps/desktop/src/`, `W/` = `apps/website/src/`, `K/` = `packages/contracts/src/` |
| Jini paths | `pkg/rest` = `packages/pkg/src/rest`, `!pkg/rest` = `packages/pkg/rest` |
| `L`, `cy`, `co` | ESLint lines excluding blank and comment lines, cyclomatic complexity, cognitive complexity. The 500-line file cutoff uses the same line options. |
| `FIX N+Mr` | `N` resolved direct call sites in that repo’s scanned source, plus `M` non-call value references such as callback or registry bindings. `0` is not a dead-code finding. |
| Lane ownership | Serial within each repo. The partition keeps each target file, resolved caller, value binding and type reference in one lane. Preserve an adapter for consumers outside the measured footprint. |
| Size order | Over-80 rows lead their lanes. Jini’s 86 include seven authored plugin `.mjs` functions outside the prior `/src/` size tally. |

## 2. Quality lanes

### Q-T01 · Website serving, assistant and admin routing · 27

```text
path | function:line | metric | list
W/assistant/admin-ag-ui-approvals.ts | createAdminAgUiApprovals:58 | 65L | a
W/assistant/ask-choice-tool.ts | buildAskChoiceRegistrations:403 | FIX 0+1r | d
W/assistant/desktop-mcp-runtime.ts | isDesktopMcpCapability:12 | FIX 1+1r | d
W/assistant/site/visitor-ag-ui-resume.ts | createVisitorAgUiResume:71 | 70L | a
W/features/routines/routine-commands.ts | toRunSummary:79 | FIX 2+1r | d
W/server/inbound/admin-http/admin-json-route-ports.ts | writeAdminFailure:299 | 11cy | b
W/server/inbound/admin-http/admin-raw-route-ports.ts | import:8 | cut runtime edge to ./admin-json-route-ports.js | c
W/server/inbound/assistant/agent-daemon-run-launch.ts | executeRun:68 | 12cy | b
W/server/inbound/assistant/agent-daemon-run-tool-access.ts | prepareAgentToolChoice:48 | 11cy | b
W/server/runtime/composition/deps.ts | composeSiteRouteDeps:89 | 54L | a
W/server/runtime/composition/http-app/mount-assistant.ts | mountAssistant:27 | 12cy | b
W/server/runtime/composition/modules/assistant-chats.ts | readChatPatch:224 | 12cy | b
W/server/runtime/composition/modules/assistant-routines.ts | composeAssistantRoutines:227 | 12cy | b
W/server/runtime/composition/modules/assistant-run-acceptance.ts | cancelOwnedRun:78 | FIX 2 | d
W/server/runtime/composition/modules/assistant-run-acceptance.ts | watchSettlement:103 | 14cy 22co | b
W/server/runtime/composition/modules/routine-recovery-admission.ts | anonymous:49 | 11cy | b
W/server/runtime/composition/modules/serving-routines.ts | startServingRoutines:130 | 11cy | b
W/server/runtime/composition/modules/site-assistant-preflight.ts | runSiteAssistantPreflight:394 | FIX 1 | d
W/server/runtime/composition/modules/storage-routes.ts | parseCleanupBody:63 | 16cy 11co | b
W/server/runtime/composition/project-store.ts | openProjectStore:235 | 53L | a
W/server/runtime/composition/retention.ts | startSiteRetention:86 | 52L 11cy | a/b
W/server/runtime/composition/serving-app.ts | createServingApp:114 | 75L 24cy 11co | a/b
W/server/runtime/composition/site-deps/route-deps-content-chat.ts | routeDepsContentTrash:74 | 51L | a
W/server/runtime/composition/site-deps/route-deps-members-mail.ts | routeDepsMailFormsNewsletter:131 | 52L | a
W/server/runtime/composition/site-deps/route-deps-site-providers.ts | routeDepsSiteThemesTelemetry:96 | 51L | a
W/server/runtime/composition/site-import-backend.ts | composeSiteImportBackend:35 | 58L | a
W/server/runtime/plugin-tier2/worker.ts | importPluginModule:50 | FIX 0+1r | d
```

### Q-T02 · Website features and storage, desktop, admin and contracts · 25

```text
path | function:line | metric | list
A/features/plugins/rules.ts | isApiError:16 | FIX 0 | d
A/features/publish-content/hooks/publish-content-dependencies.hooks.ts | createFakePublishContentPort:153 | 77L | a
A/hooks/assistant-chats-dependencies.hooks.ts | createFakeAssistantChatsPort:130 | 67L | a
D/site-theme-preview-ipc.ts | registerSiteThemePreviewIpc:13 | 51L | a
D/workspace-chat-ipc.ts | registerWorkspaceChatIpc:132 | 52L | a
W/cli/commands/storage-maintenance.ts | print:135 | 11cy 15co | b
W/cli/commands/storage-maintenance.ts | parseConfirmation:212 | 12cy | b
W/features/agent-plugins/admin-surfaces/public-config.ts | bundledPublicConfigNames:31 | 15co | b
W/features/analytics/warn.ts | warnAnalytics:16 | FIX 0+3r | d
W/features/custom-credentials/tool-registrations.ts | bindTovuCredentialToolOperations:307 | 53L | a
W/features/database/tool-registrations.ts | buildDatabaseRegistrations:49 | FIX 1 | d
W/features/deployments/static-publish/adapter.ts | import:11 | cut runtime edge to ./publish-run.js | c
W/features/mail-status/delivery-tool-registrations.ts | buildMailDeliveryRegistrations:15 | FIX 1 | d
W/features/media/tool-registrations.ts | buildMediaRegistrationsForTovu:172 | FIX 1 | d
W/features/routines/routine-run-handler.ts | checkExplicit:66 | 12cy | b
W/features/storage/compact-site.ts | compactStoppedSite:9 | 11cy | b
W/features/storage/compaction-recovery.ts | resumeFrom:232 | 11cy | b
W/features/taxonomy/tool-registrations.ts | buildTaxonomyRegistrations:162 | FIX 1 | d
W/platform/db/migrations/legacy-sqlite.ts | readFrozenChain:45 | FIX 3 | d
W/platform/db/migrations/legacy-sqlite.ts | adoptLegacySqlite:188 | FIX 1 | d
W/platform/db/sqlite/content-db.ts | openContentDb:168 | FIX 4 | d
W/platform/db/sqlite/copy-coordinator.ts | pruneMigrationCopies:111 | 14cy | b
W/platform/site-dir/site-databases.ts | classifySiteDatabaseDir:134 | 12cy | b
K/routines.ts | isRoutineReconcileMessage:44 | FIX 1 | d
K/routines.ts | parseRoutineRunMarker:79 | 14cy | b
```

| Lane | Exact cycle cut | Implementation boundary |
|---|---|---|
| Q-T01 | `W/server/inbound/admin-http/admin-raw-route-ports.ts:8` → `./admin-json-route-ports.js` | Move neutral public route helpers to a leaf and inject the auth-bound admin ports into raw admin mounting. Keep the raw module’s remaining links to JSON route wiring type-only. This is the single existing edge whose removal broke the entire seven-file component. |
| Q-T02 | `W/features/deployments/static-publish/adapter.ts:11` → `./publish-run.js` | Move `publishJobs` to a shared leaf. Both files use the same store instance without `adapter.ts` importing the runner. |

### Q-J01 · Agent runtime, artifacts and web-evidence diagnostics · 32

```text
path | function:line | metric | list
diagnostics/web-evidence/page-structure-script.ts | collectPageStructure:56 | 275L | a
agent-runtime/skills/web-clone/scripts/recon-site.mjs | collectSignals:116 | 260L | a
agent-runtime/skills/web-clone/scripts/recon-site.mjs | page.evaluate callback:117 | 258L | a
agent-runtime/agent-protocol/acp/rpc.ts | isJsonRpcId:43 | FIX 2 | d
agent-runtime/agent-protocol/pi-rpc/events.ts | handleTurnEnd:85 | FIX 0+1r | d
agent-runtime/agent-protocol/pi-rpc/events.ts | handleAssistantTextDelta:93 | FIX 0+1r | d
agent-runtime/agent-protocol/pi-rpc/events.ts | handleAssistantError:123 | FIX 0+1r | d
agent-runtime/agent-protocol/pi-rpc/events.ts | handleMessageUpdate:139 | FIX 0+1r | d
agent-runtime/agent-protocol/pi-rpc/internal.ts | isRecord:23 | FIX 3 | d
agent-runtime/claude-code-models.ts | normalizeClaudePickerModelId:81 | FIX 1+1r | d
agent-runtime/defs/amr/executable-resolution.ts | packagedAmrExecutable:40 | FIX 0+1r | d
agent-runtime/defs/codex/event-stream.ts | handleCodexEvent:375 | FIX 0+1r | d
agent-runtime/defs/codex/launch.ts | resolveCodexLaunch:5 | FIX 0+1r | d
agent-runtime/defs/cursor-agent/event-stream.ts | handleCursorEvent:92 | FIX 0+1r | d
agent-runtime/defs/gemini/event-stream.ts | handleLegacyGoogleStreamEvent:125 | FIX 0+1r | d
agent-runtime/defs/kimi/event-stream.ts | handleKimiEvent:39 | FIX 0+1r | d
agent-runtime/defs/opencode/event-stream.ts | handleOpenCodeEvent:114 | FIX 0+1r | d
agent-runtime/defs/opencode/model-discovery.ts | parseOpenCodeRecentModel:5 | FIX 0+1r | d
agent-runtime/defs/pi/model-discovery.ts | parsePiDefaultModel:6 | FIX 0+1r | d
agent-runtime/json-event-stream-shared.ts | isRecord:42 | FIX 37+2r | d
agent-runtime/model-discovery-adapters.ts | probeProviderApi:131 | FIX 1+3r | d
agent-runtime/model-discovery-native.ts | createAgentModelDiscovery:27 | FIX 29 | d
agent-runtime/runtime-strategies.ts | mcpStrategySlots:124 | 11cy | b
agent-runtime/skills/web-clone/scripts/interaction-probe.mjs | candidates:127 | 67L | a
agent-runtime/skills/web-clone/scripts/interaction-probe.mjs | page.evaluate callback:128 | 65L | a
agent-runtime/skills/web-clone/scripts/lib/playwright-loader.mjs | launchChromium:50 | FIX 0+1r | d
agent-runtime/skills/web-clone/scripts/lib/script-cli.mjs | rejectUnknown:66 | FIX 1+3r | d
agent-runtime/skills/web-clone/scripts/visual-diff.mjs | compareInBrowser:56 | 79L | a
agent-runtime/skills/web-clone/scripts/visual-diff.mjs | page.evaluate callback:57 | 77L | a
artifacts/manifest.ts | noopManifestInferrer:366 | FIX 0+1r | d
diagnostics/web-evidence/live-url.ts | fetchLiveUrl:137 | FIX 0 | d
diagnostics/web-evidence/page-performance-script.ts | collectPagePerformance:25 | 56L | a
```

### Q-J02 · Agent plugins, deployment, backup and desktop host · 31

```text
path | function:line | metric | list
!agent-plugins/vercel/targets/vercel.mjs | bindVercel:89 | 349L | a
!agent-plugins/github/source-control/commit-site.mjs | createSiteCommitter:80 | 272L | a
!agent-plugins/github-pages/targets/github-pages.mjs | bindGitHubPages:50 | 268L | a
!agent-plugins/github/source-control/write-files.mjs | createFileWriter:262 | 159L | a
!agent-plugins/github/source-control/backup-push.mjs | createBackupPusher:83 | 126L | a
devops/checks/env-access.ts | createEnvAccessInspector:64 | 84L | a
!agent-plugins/github/source-control/write-files.mjs | enc:37 | FIX 8+1r | d
!agent-plugins/github/source-control/write-files.mjs | createGitDataClient:158 | 76L | a
!agent-plugins/s3-compatible/object-stores/s3-compatible.mjs | createS3ObjectStore:176 | 61L | a
agent-plugins/core/identity-namespace.ts | resolveAgentPluginLifecycleNamespace:71 | 11cy | b
agent-plugins/ffmpeg-transcode/adapter.ts | transcodeStaged:150 | 20cy 14co | b
agent-plugins/lifecycle/activation.ts | createActivationReads:402 | 54L | a
agent-plugins/lifecycle/activation.ts | createDurableActivationWrites:625 | 59L | a
agent-plugins/lifecycle/capability-projection.ts | buildModule:21 | 56L | a
agent-plugins/lifecycle/manifest.ts | parseMcpServers:593 | 11co | b
agent-plugins/lifecycle/package-paths.ts | buildModule:30 | 52L | a
agent-plugins/lifecycle/set-enabled.ts | buildModule:24 | 53L | a
agent-plugins/lifecycle/trusted-plugin-files.ts | buildModule:70 | 59L | a
desktop-host/electron/partitions/cache-maintenance.ts | listedByHolder:101 | FIX 1 | d
desktop-host/electron/partitions/maintenance-marker.ts | createMaintenanceMarker:35 | 55L | a
desktop-host/electron/partitions/profile-interlock.ts | partitionDirName:64 | FIX 5 | d
devops/backup/site/backup-service.push.ts | pushPlannedBackup:26 | 11cy | b
devops/backup/site/import-backend.ts | createSiteImportBackend:288 | 57L | a
devops/backup/site/import-restore.ts | createImportRestore:92 | 69L | a
devops/backup/site/share-hosting.ts | createShareHosting:91 | 73L | a
devops/backup/site/share-preparation-steps.ts | createShareSteps:85 | 56L | a
devops/deploy/site/export-run.ts | createExportRunner:135 | 66L | a
devops/deploy/site/publish-tool-credential.ts | readCredentialHints:33 | FIX 2 | d
devops/deploy/site/static-publish/inspection.ts | inspectStaticPublish:27 | 12cy 11co | b
devops/deploy/site/static-publish/publish-run.ts | recordHistoryIfPublished:156 | 11cy | b
devops/static-export/site/media-original-urls.ts | localOriginalPaths:30 | 11cy 13co | b
```

### Q-J03 · Admin services, analytics and consent · 24

```text
path | function:line | metric | list
admin/screens/plugins/rules.ts | createPluginRules:119 | 328L | a
cookie-consent/client/runtime.ts | createCookieConsent:26 | 133L | a
admin/react/components/RowMenu/RowMenu.hooks.tsx | trackOpenMenu:55 | 51L | a
admin/screens/collections/api/collections-api.ts | createCollectionsApi:10 | 53L | a
admin/screens/collections/hooks/collection-entry-editor-dependencies.hooks.ts | createFakeCollectionEntryEditorPort:60 | 52L | a
admin/screens/email/email-api.ts | createEmailApi:28 | 56L | a
admin/screens/integrations/api/integrations-api.ts | createExternalMcpApi:130 | 53L | a
admin/screens/media/api/media-api.ts | createMediaApi:97 | 69L | a
admin/screens/media/hooks/fake-media-port.ts | createFakeMediaPort:22 | 70L | a
admin/screens/media/hooks/use-media.hooks.ts | upload:182 | 12cy | b
admin/screens/menus/hooks/menus-dependencies.hooks.ts | createFakeMenusPort:46 | 57L | a
admin/screens/taxonomy/api/taxonomy-api.ts | createTaxonomyApi:10 | 59L | a
admin/security/api/security-api.ts | createSecurityApi:17 | 60L | a
admin/security/controllers/access-tokens.controller.ts | createAccessTokensController:72 | 68L | a
admin/security/controllers/root-key.controller.ts | createRootKeyController:34 | 56L | a
admin/shell/components/AssistantDock/agent-failure.ts | withAgentFailureSurface:152 | 56L | a
admin/shell/components/AssistantDock/dock-header-rules.ts | dockSettingsMenuSections:123 | 61L | a
admin/shell/components/AssistantDock/hooks/messages-change.hooks.ts | shouldPublishContentOnToolProgress:68 | 11cy | b
admin/shell/lib/admin-frontend-session.ts | subscribeToAdminPageSurfaces:23 | FIX 0 | d
admin/widgets/react/components/WidgetTableColumns.tsx | widgetsLibraryColumns:8 | 52L | a
analytics/product/index.ts | withProductAnalyticsGuards:106 | 64L | a
analytics/site/visitor-analytics.ts | captureVisitorEvent:26 | 11cy | b
cookie-consent/contracts/policy.ts | isFlags:97 | FIX 2 | d
cookie-consent/site/http.ts | mountPluginHttp:117 | 12cy | b
```

### Q-J04 · Chat and daemon · 35

```text
path | function:line | metric | list
chat/react/hooks/assistant-chats.ts | createAssistantChatsClient:10 | 382L | a
chat/embed-widget/vanilla/index.ts | mountVanillaChat:55 | 256L | a
daemon/routines/routine-store.sqlite.ts | createSqliteRoutineStore:55 | 176L | a
chat/react/features/chat-pane/create-daemon-attachment-uploader.ts | createDaemonAttachmentUploader:202 | 97L | a
chat/core/assistant-client/ag-ui-approval-relay.ts | createAgUiApprovalRelay:147 | 62L | a
chat/core/assistant-client/ag-ui-transport.ts | durableStartEvent:263 | 11cy | b
chat/core/assistant-client/ag-ui-transport.ts | anonymous:291 | 14cy | b
chat/core/question-form/normalize.ts | asRecord:16 | FIX 6 | d
chat/core/question-form/normalize.ts | stringOrUndefined:21 | FIX 12 | d
chat/core/question-form/normalize.ts | nonEmptyString:26 | FIX 8 | d
chat/core/surface-expiry.ts | formatRemainingTime:40 | FIX 1 | d
chat/embed-widget/browser/frontend-session-bridge.ts | createFrontendSessionBridge:401 | 60L | a
chat/embed-widget/browser/lazy-loader.ts | installLazyChatLoader:21 | 68L | a
chat/embed-widget/vanilla/state.ts | createVanillaChatController:31 | 72L | a
chat/react/components/mcp-ui-surface-state.ts | isDeliveredAnswer:75 | FIX 1 | d
chat/react/components/QuestionForm.values.ts | splitCustomEntries:38 | FIX 1 | d
chat/react/features/chat-pane/model-options.ts | isConcretePickerModel:11 | FIX 4 | d
chat/react/features/chat-pane/model-options.ts | pickerModelLabel:28 | FIX 1 | d
chat/react/features/chat-pane/model-options.ts | pickerModelValue:34 | FIX 2 | d
chat/server/chat-cleanup-routes.ts | createChatCleanupRoutes:15 | 53L | a
chat/server/run-finalizer/entry.ts | createAssistantRunFinalizer:199 | 55L | a
chat/store/sql/bulk-deletion.ts | createChatBulkDeletion:27 | 66L | a
chat/store/sql/store-rows.ts | ordinalId:19 | FIX 4 | d
chat/store/sql/store-rows.ts | conversationLockKey:24 | FIX 1 | d
chat/store/sql/store-rows.ts | parseJsonColumn:81 | FIX 3 | d
daemon/agent-executor/event-cleanup.ts | terminateChildTreeBestEffort:111 | FIX 6 | d
daemon/agent-executor/event-io.ts | sentJournalEntry:18 | FIX 3 | d
daemon/agent-executor/event-io.ts | receivedJournalEntry:27 | FIX 6 | d
daemon/agent-executor/mcp-bridge.ts | resolveMcpBridgeForRun:197 | 14cy 11co | b
daemon/agent-executor/values.ts | isRecord:2 | FIX 13 | d
daemon/http/attachment-body.ts | formatByteLimit:6 | FIX 2 | d
daemon/http/attachment-owner-read.ts | readUnchangedAttachment:293 | 11cy 12co | b
daemon/http/resource-request.ts | isRecord:15 | FIX 4 | d
daemon/routines/routine-store.ts | createInMemoryRoutineStore:218 | 56L | a
daemon/surface-exchanges/site-assistant-confirm.ts | handle:35 | 12cy | b
```

### Q-J05 · CMS pages, posts, media and widgets · 28

```text
path | function:line | metric | list
cms/pages/agent-tools.ts | createPagesAgentToolCatalog:49 | 159L | a
cms/media/site/provider-credential-store.ts | sealNewProviderKeys:233 | FIX 3 | d
cms/media/tool-registrations.ts | mediaUploadHandlers:274 | 52L | a
cms/pages/html-change-recording.ts | recordAssistantPageHtmlWrite:68 | 52L | a
cms/pages/html-document-store.memory.ts | restore:237 | 11cy | b
cms/pages/html-reverter.ts | applyInverse:37 | 11cy | b
cms/pages/tool-registrations.regions.ts | writePageRegion:17 | 51L | a
cms/posts/agent-tools.ts | postSearchDefinition:193 | 51L | a
cms/posts/agent-tools.ts | postListDefinition:245 | 57L | a
cms/posts/agent-tools.ts | postUpdateDefinition:367 | 62L | a
cms/posts/post-write-fields.ts | isValidPostStatus:10 | FIX 2 | d
cms/posts/post-write-fields.ts | isJsonObject:206 | FIX 2 | d
cms/posts/post.ts | isPublicPost:185 | FIX 14+2r | d
cms/posts/sql/search-index.ts | postSearchFor:32 | FIX 4 | d
cms/posts/tiptap-block-schema.ts | mediaBlockNode:116 | 62L | a
cms/react/publish-content/api/publish-content-api.ts | createPublishContentApi:4 | 65L | a
cms/react/publish-content/hooks/publish-selection.rules.ts | isChosenPeerId:16 | FIX 7 | d
cms/site-inspection/tool-registrations.ts | buildSiteInspectionRegistrations:165 | 51L | a
cms/widgets/content-embed-resolution.ts | resolveContentTypeEmbeds:141 | FIX 0+1r | d
cms/widgets/document-embed-refs.ts | collectWidgetEmbeds:36 | FIX 2 | d
cms/widgets/document-embed-refs.ts | collectMediaRefAssetIds:67 | FIX 1 | d
cms/widgets/html-widget-embeds.ts | resolveWidgetTypeEmbeds:119 | FIX 0+1r | d
cms/widgets/html-widget-embeds.ts | resolveFormTypeEmbeds:144 | FIX 0+1r | d
cms/widgets/media-embed-resolution.ts | resolveMediaTypeEmbeds:237 | FIX 4 | d
cms/widgets/post-embed-resolution.ts | findPublishedPostByRef:27 | FIX 2 | d
cms/widgets/post-embed-resolution.ts | resolvePostTypeEmbeds:65 | FIX 0+1r | d
cms/widgets/widget-instance-resolution.ts | toRenderIr:13 | FIX 5 | d
cms/widgets/widget-instance-resolution.ts | resolveWidgetInstances:68 | FIX 3 | d
```

### Q-J06 · CMS HTTP, publishing and transfer, plus DB · 26

```text
path | function:line | metric | list
cms/admin-http/routes/email-templates/shared.ts | emailTemplateBody:69 | FIX 5 | d
cms/admin-http/routes/forms/shared.ts | routeParam:61 | FIX 8 | d
cms/admin-http/routes/plugins/install.ts | readInstallInput:34 | 13cy | b
cms/admin-http/routes/posts/template-preview-embeds.ts | youtubeIdOf:113 | 16cy | b
cms/admin-http/routes/publish-content/peer-transport.ts | readPublishScope:121 | 14cy | b
cms/asset-transfer/asset-destinations.ts | writeAssetFiles:129 | 11cy | b
cms/asset-transfer/copy-tool.ts | prepare:123 | 14cy | b
cms/asset-transfer/copy-tool.ts | readGroup:165 | 11cy | b
cms/content-duplication/agent-tools.ts | buildContentDuplicationAgentToolCatalog:36 | 70L | a
cms/content-types/site/publish-content.ts | contributeContentTypePublish:33 | 53L | a
cms/entries/site/publish-content.ts | contributeCollectionEntryPublish:132 | 52L | a
cms/forms/site/publish-content.ts | contributeFormPublish:29 | 56L | a
cms/html/document-marks.ts | renderMarks:83 | 11co | b
cms/public-http/http/site/bare-page.ts | renderBareEntryDocument:81 | 11cy | b
cms/public-http/http/site/member-auth-script.ts | memberAuthStyle:92 | 51L | a
cms/public-http/http/site/render/content-html.ts | createContentHtmlRenderer:25 | 51L | a
cms/public-http/http/site/render/value-readers.ts | isObject:23 | FIX 24+1r | d
cms/public-http/routes/plugin-contributions.ts | invokeLivePluginRoute:20 | 12cy | b
cms/public-http/routes/site/pages/render-context/media-metadata.ts | resolveMediaAssetMetadataForRender:128 | 54L | a
cms/publish/content/tool-registrations.ts | connectWithTrust:191 | 51L | a
cms/taxonomy/write-validation.ts | authorizeTaxonomyManage:47 | FIX 9 | d
cms/trash/site/adapters/post.ts | createPostTrashAdapter:26 | 53L | a
db/kernel/postgres-lock.ts | postgresLockKey:8 | FIX 0+3r | d
db/migrate/runner.ts | runMigrations:217 | FIX 1 | d
db/transfer/internal-ddl.ts | quoteIdent:28 | FIX 14+7r | d
db/transfer/internal-ddl.ts | quoteLiteral:32 | FIX 12+1r | d
```

### Q-J07 · Core, providers, server and user management · 30

```text
path | function:line | metric | list
core/contracts/agents/proxy-provider-kit.ts | isRecord:16 | FIX 1+1r | d
core/contracts/agents/proxy-provider-kit.ts | nonEmptyString:20 | FIX 3 | d
core/contracts/agents/proxy-provider-kit.ts | isString:24 | FIX 0+3r | d
core/contracts/agents/proxy-provider-kit.ts | isNumber:25 | FIX 0+4r | d
core/contracts/agents/proxy-provider-kit.ts | isArray:26 | FIX 0+1r | d
core/contracts/agents/proxy-provider-kit.ts | parseCommon:106 | FIX 4 | d
core/contracts/agents/proxy-provider-kit.ts | parseToolsProxyRequest:146 | FIX 0+2r | d
core/contracts/agents/proxy-provider-kit.ts | toolsOption:153 | FIX 5 | d
core/contracts/server/route-reply.ts | isRouteReply:33 | FIX 1 | d
core/contracts/storage/rows.ts | row:36 | FIX 1 | d
core/contracts/storage/rows.ts | rows:45 | FIX 1 | d
core/redaction-labels.ts | emptyAssignmentRanges:145 | FIX 2 | d
core/redaction-patterns.ts | isMaskedValue:222 | FIX 6 | d
core/redaction-spans.ts | collectMatches:86 | FIX 16 | d
core/settings/write-service.ts | authorizeDefinitionsManage:159 | FIX 5 | d
core/settings/write-service.ts | resolveActiveDefinitionOrThrow:178 | FIX 5 | d
provider-plugins/attribution.ts | attributionOf:28 | FIX 4 | d
provider-plugins/charts-echarts/descriptor.ts | isFiniteNumber:18 | FIX 7 | d
provider-plugins/model-proxy-anthropic/index.ts | parseAnthropicProxyRequest:26 | FIX 0+1r | d
provider-plugins/model-proxy-azure/index.ts | parseAzureProxyRequest:17 | FIX 0+1r | d
provider-plugins/model-proxy-google/index.ts | parseGoogleProxyRequest:22 | FIX 0+1r | d
provider-plugins/observability-opentelemetry/index.ts | otlpHeadersOf:40 | FIX 1 | d
provider-plugins/observability-opentelemetry/otel-port.ts | outboundTargetAttributes:46 | FIX 1 | d
provider-plugins/trim-trailing-slashes.ts | trimTrailingSlashes:3 | FIX 2 | d
server/create-local-node-daemon.ts | createLocalNodeDaemon:501,508,515 | FIX 0, preserve overload inference | d
user-management/mail/status/delivery-tool-registrations.ts | buildMailDeliveryRegistrations:187 | FIX 1 | d
user-management/newsletter/confirmation.ts | consumeConfirmationToken:146 | 11cy | b
user-management/project-keys/tools.ts | buildProjectKeyRegistrations:19 | 66L | a
user-management/react/testing.ts | createFakeUsersPort:64 | 80L | a
user-management/react/users/api/users-api.ts | createUsersApi:13 | 54L | a
```

### Q-J08 · Platform · 23

```text
path | function:line | metric | list
platform/asset-cache.ts | assertSafePublicUrl:95 | FIX 1 | d
platform/download-lock.ts | releaseLock:80 | FIX 1 | d
platform/download-store.ts | errorCode:7 | FIX 2 | d
platform/download-store.ts | errorMessage:13 | FIX 4 | d
platform/download-store.ts | pathExists:17 | FIX 4 | d
platform/download-store.ts | readJson:26 | FIX 3 | d
platform/download-store.ts | writeJson:34 | FIX 5 | d
platform/download-store.ts | isPlainObject:50 | FIX 4 | d
platform/download-store.ts | ensureManagedBase:86 | FIX 5 | d
platform/download-store.ts | readManifest:138 | FIX 2 | d
platform/download-store.ts | hashFile:179 | FIX 5 | d
platform/download-store.ts | statFileSize:185 | FIX 6 | d
platform/download-target.ts | digest:8 | FIX 3 | d
platform/download-target.ts | normalizeBasePath:55 | FIX 2 | d
platform/mail/sql/capture.repo.ts | createMailCaptureRepo:69 | 51L | a
platform/object-store/local-fs.ts | createLocalFsObjectStore:90 | 68L | a
platform/process-probes.ts | parsePsUsage:78 | FIX 1 | d
platform/process-probes.ts | parseCimUsage:97 | FIX 1 | d
platform/process-probes.ts | processUsageCommand:114 | FIX 1 | d
platform/process.ts | isProcessAlive:254 | FIX 3+2r | d
platform/process.ts | waitForProcessExit:271 | FIX 0 | d
platform/process.ts | stopProcesses:401 | FIX 0 | d
platform/shell.ts | execFileBuffered:37 | FIX 2+4r | d
```

### Q-J09 · Integrations, MCP, OAuth and search · 39

```text
path | function:line | metric | list
integrations/api-connections/hosted-mcp/sign-in-flow.ts | ownerKeyOf:17 | FIX 2 | d
integrations/api-connections/hosted-mcp/sign-in-flow.ts | resourceOption:23 | FIX 4 | d
integrations/api-connections/hosted-mcp/sign-in-provider.ts | oauthClientOptions:16 | FIX 2 | d
integrations/api-connections/hosted-mcp/sign-in-provider.ts | requireOAuthRecord:23 | FIX 7 | d
integrations/api-connections/hosted-mcp/sign-in-provider.ts | resolveClient:147 | FIX 5 | d
integrations/api-connections/hosted-mcp/sign-in-status.ts | setOAuthStatus:151 | FIX 8 | d
integrations/api-connections/vault-stores.ts | createApiConnectionVaultRecordStore:70 | 53L | a
integrations/media-providers/dispatch/openai-compatible.ts | sniffImageExt:98 | FIX 5 | d
integrations/media-providers/sqlite-task-store.ts | createSqliteMediaTaskStore:130 | FIX 0 | d
mcp/client/css-url-refs.ts | cssUrlRefs:54 | FIX 0+1r | d
mcp/federation/hosted/store-credentials.ts | resolveExternalMcpSealedEnv:137 | FIX 1 | d
mcp/federation/hosted/store-input.ts | assertValidExternalMcpServerId:162 | FIX 1 | d
mcp/federation/hosted/store-input.ts | assertSupportedExternalMcpTransport:170 | FIX 1 | d
mcp/federation/hosted/store-input.ts | resolveTransportTarget:242 | FIX 1 | d
mcp/federation/hosted/store-oauth-fields.ts | firstTrimmed:89 | FIX 5 | d
mcp/federation/hosted/store-oauth-fields.ts | resolveOAuthFields:263 | FIX 1 | d
mcp/federation/hosted/store-view.ts | toView:69 | FIX 2 | d
mcp/react/external-mcp/hooks/external-mcp-source-actions.ts | addSource:27 | 11cy | b
mcp/server/tool-arguments.ts | isRecord:50 | FIX 9 | d
oauth/loopback-callback.ts | isCallbackFieldName:48 | FIX 1 | d
search/indexer-backfill.ts | createIndexerScanSource:9 | FIX 1 | d
search/indexer-backfill.ts | createIndexerPromote:36 | FIX 1 | d
search/indexer-backfill.ts | createIndexerDropRetired:58 | FIX 1 | d
search/indexer-backfill.ts | createIndexerBackfillTarget:70 | FIX 1 | d
search/indexer-backfill.ts | createIndexerBackfill:94 | FIX 1 | d
search/indexer-reconcile.ts | createIndexerSettleTask:29 | FIX 1 | d
search/indexer-reconcile.ts | createIndexerCheckRevisions:46 | FIX 1 | d
search/indexer-reconcile.ts | createIndexerCheckChunk:62 | FIX 1 | d
search/indexer-reconcile.ts | createIndexerSettleInFlight:81 | FIX 1 | d
search/indexer-reconcile.ts | createIndexerRewriteRow:98 | FIX 1 | d
search/indexer-reconcile.ts | createIndexerReconcileTarget:111 | FIX 1 | d
search/indexer-reconcile.ts | createIndexerReconcile:126 | FIX 1 | d
search/indexer-write.ts | guarded:21 | FIX 5 | d
search/indexer-write.ts | chunks:29 | FIX 2 | d
search/indexer-write.ts | createIndexerPutPlan:67 | FIX 1 | d
search/indexer-write.ts | createIndexerSettleCall:99 | FIX 1 | d
search/indexer-write.ts | createIndexerWriteChunks:112 | FIX 1 | d
search/indexer-write.ts | createIndexerWriteToTarget:126 | FIX 1 | d
search/site/settings.ts | isSearchProviderId:25 | FIX 2 | d
```

### Q-J10 · UI package non-React feature and widget helpers · 21

```text
path | function:line | metric | list
ui/features/admin-widgets/components/InfoTip.hooks.tsx | claimOpenTip:25 | FIX 1 | d
ui/features/admin-widgets/components/InfoTip.rules.ts | infoTipLines:131 | FIX 1 | d
ui/features/iframe-pool/react/dom-sync.ts | setForwardedRef:8 | FIX 2 | d
ui/features/iframe-pool/react/dom-sync.ts | propNameToAttributeName:16 | FIX 1 | d
ui/features/iframe-pool/react/dom-sync.ts | setAttribute:27 | FIX 2 | d
ui/features/iframe-pool/react/dom-sync.ts | syncStyle:61 | FIX 1 | d
ui/features/iframe-pool/react/dom-sync.ts | syncIframeProps:92 | FIX 1 | d
ui/features/integrations/rules.ts | snippetForClient:134 | 68L | a
ui/features/memory/react/hooks/useMemoryConnectors.rules.ts | withoutSetMember:16 | FIX 3 | d
ui/features/memory/react/hooks/useMemoryConnectors.rules.ts | isRecentFailedConnectorExtraction:80 | FIX 1 | d
ui/features/memory/react/hooks/useMemoryExtractions.store.ts | createExtractionHistoryStore:415 | FIX 1 | d
ui/features/schedule-picker/react/components/ScheduleSummary.tsx | translatedScheduleSummaryLabel:20 | FIX 1 | d
ui/features/sketch-editor/rules.ts | defaultExcalidrawLangCode:213 | FIX 0+1r | d
ui/features/sketch-editor/rules.ts | validateSketchEmbeddableUrl:288 | FIX 0+1r | d
ui/features/skills/rules.ts | humanizeSkillCategory:271 | FIX 2+1r | d
ui/features/viewer-shell/rules.ts | hasUnsafeJsonNumber:191 | FIX 1+2r | d
ui/react/components/BrandLogo.tsx | buildFaviconUrl:32 | FIX 0+1r | d
ui/react/components/BrandLogo.tsx | brandMonogram:37 | FIX 1 | d
ui/react/components/CustomSelect.tsx | flattenCustomSelectOptions:104 | FIX 1 | d
ui/react/components/CustomSelect.tsx | nextCustomSelectActiveValue:142 | FIX 1 | d
ui/react/components/CustomSelect.tsx | resolveInitialCustomSelectActiveValue:158 | FIX 1 | d
```

### Q-J11 · UI package non-React shell and renderer helpers · 27

```text
path | function:line | metric | list
ui/react/components/ExportDiagnosticsButton.tsx | fileNameFromHeader:34 | FIX 1 | d
ui/react/components/ExportDiagnosticsButton.tsx | fallbackFilename:47 | FIX 1 | d
ui/react/components/HeaderActionsMenu.tsx | filterVisibleActionGroups:43 | FIX 1 | d
ui/react/components/HeaderActionsMenu.tsx | isHeaderMenuDismissKey:48 | FIX 1 | d
ui/react/components/HeaderActionsMenu.tsx | headerMenuItemRole:63 | FIX 1 | d
ui/react/components/HeaderActionsMenu.tsx | headerMenuItemAriaChecked:68 | FIX 1 | d
ui/react/components/LanguageMenu.tsx | isLanguageMenuDismissKey:39 | FIX 1 | d
ui/react/components/LanguageMenu.tsx | isOutsideLanguageMenu:48 | FIX 1 | d
ui/react/components/LanguageMenu.tsx | languageMenuPillClassName:56 | FIX 1 | d
ui/react/components/LanguageMenu.tsx | languageMenuItemClassName:69 | FIX 1 | d
ui/react/components/OnboardingDropdown.tsx | resolveOnboardingSelectedValues:90 | FIX 1 | d
ui/react/components/OnboardingDropdown.tsx | resolveOnboardingTriggerLabel:100 | FIX 1 | d
ui/react/components/OnboardingDropdown.tsx | filterOnboardingOptions:116 | FIX 1 | d
ui/react/components/OnboardingDropdown.tsx | onboardingEmptyMessageKey:129 | FIX 1 | d
ui/react/components/OnboardingDropdown.tsx | resolveOnboardingMenuMetrics:146 | FIX 1 | d
ui/react/components/Toast.tsx | toastShouldAutoDismiss:96 | FIX 1 | d
ui/react/components/Toast.tsx | toastFadeDelay:108 | FIX 1 | d
ui/react/components/TooltipLayer.tsx | isTooltipTarget:34 | FIX 2 | d
ui/react/components/TooltipLayer.tsx | readTooltipTarget:41 | FIX 6 | d
ui/react/components/TooltipLayer.tsx | clamp:52 | FIX 2 | d
ui/react/components/TooltipLayer.tsx | positionTooltip:56 | FIX 1 | d
ui/react/components/WorkingDirPicker.tsx | basename:81 | FIX 2 | d
ui/react/mcp-ui/host-message-source.ts | subscribeToViewMessages:53 | FIX 0 | d
ui/renderers/annotation-canvas/rules.ts | computeDockPlacement:79 | 68L | a
ui/renderers/renderers/markdown.ts | renderMarkdownToSafeHtml:13 | FIX 1+1r | d
ui/utils/file-system-errors.ts | isFileSystemReadError:31 | FIX 1 | d
ui/utils/zip.ts | buildZip:53 | 79L | a
```

### d · EXEMPT ledger · not dispatched

| Code | Disposition |
|---|---|
| `S` | EXEMPT · already two object bags. The syntax scanner could not establish the shape from the intersection, union, contextual type or JavaScript parameter. |
| `UI` | EXEMPT · React component or hook. |
| Other reason | EXEMPT · reason shown. |

**Tovu**

```text
path | function:line | reason
apps/admin/dev-proxy-upstream-close.ts | destroyClientWhenUpstreamCloses:29 | Vite configure callback
A/features/media/hooks/use-media-preview.hooks.ts | useWiredMediaPreview:19 | UI
A/features/pages/hooks/page-editor-dependencies.hooks.ts | useLivePreviewEmbedIds:276 | UI
A/features/settings/hooks/use-external-mcp-tool-picker.hooks.ts | useWiredExternalMcpToolPicker:19 | UI
A/features/sites/hooks/sites-dependencies.hooks.ts | useHostSitesSnapshot:37 | UI
A/integrations/jini-admin/kit.ts | tovuAgentAttrs:9 | S
A/integrations/jini-admin/settings-external-mcp-shared-choice.hooks.ts | toAdminApiError:12 | Promise rejection callback
W/features/external-mcp/external-mcp-oauth.ts | tovuSealExternalMcpOAuthPayload:113 | Jini hosted-MCP port
W/features/mail-status/provider-tool-registrations.ts | buildMailProviderRegistrations:13 | S
W/features/media/import-video-conversion.ts | createConvertingUploader:8, createConvertingStagedUploader:15 | S
W/features/settings/settings-write-policies.ts | set:54 | S
W/features/site-backup/import-database.ts | rebuildImportDatabase:25 | S
W/platform/db/kernel/drivers/sqlite.ts | openNativeSqlite:48 | native SQLite opener contract
W/platform/db/migrations/0000_legacy_baseline.ts | legacyBaseline:47 | checksum-pinned migration
W/platform/db/migrations/0001_post_search.ts | postSearch:39 | checksum-pinned migration
W/platform/db/migrations/0002_drop_empty_legacy_chat_tables.ts | dropEmptyLegacyChatTables:39 | checksum-pinned migration
W/platform/db/migrations/0003_coercion_json_as_json.ts | coercionJsonAsJson:25 | checksum-pinned migration
W/platform/db/migrations/chat/0000_chat_baseline.ts | chatBaseline:81 | checksum-pinned migration
W/platform/db/migrations/chat/0001_sqlite_chat_tables.ts | sqliteChatTables:78 | checksum-pinned migration
W/platform/db/migrations/project/0000_project_vault.ts | projectVault:54 | checksum-pinned migration
W/platform/db/migrations/project/0001_project_credential_kinds.ts | projectCredentialKinds:67 | checksum-pinned migration
W/platform/temp/site-temp-roots.ts | siteTempRootLock:27 | Jini owned-temp-root lock port
W/server/inbound/public-http/middleware/theme-content-security-headers.ts | themeAssetSecurityHeaders:18 | Express middleware
W/server/inbound/public-http/routes/site/forms-multipart.ts | parseFormMultipartMiddleware:7 | Express middleware
W/server/inbound/public-http/routes/site/pages.ts | registerSiteRoutes:11 | S
W/server/inbound/shared/json-body-parsers.ts | parsePublicJsonBody:102, parseAuthenticatedJsonBody:112, respondToOversizedBody:125 | Express middleware
W/server/inbound/shared/observability-middleware.ts | captureRouteError:143 | Express error middleware
W/server/runtime/composition/modules/external-mcp.ts | createExternalMcpModule:170 | S
W/features/theme/theme-manifest-fields.ts | isObject:11 | theme, outside scoped count
```

**Jini**

```text
path | function:line | reason
admin/agent-plugins/react/hooks/AgentPluginsPorts.hooks.ts | useAgentPluginsController:18 | UI
admin/comments/react/hooks/CommentsPorts.hooks.ts | useCommentsController:29 | UI
admin/forms/react/hooks/FormsPorts.hooks.ts | useFormsController:40 | UI
admin/media/react/hooks/MediaPorts.hooks.ts | useMediaController:27 | UI
admin/react/kit.tsx | useAgentHandle:666, useFocusTrap:667, useConfirmController:672, useNativeDialog:673, useTabBarKeyboard:679, useAgentPluginFileTree:686, useInfoTip:687, usePanelPosition:688, useSelectDropdown:689, useTabbedDialog:690, useCopyToClipboard:691, useExecutionCredential:692, useSettingsSlice:693, useStandingDraftAutosave:694, useWiredCopyToClipboard:695, useCursorPages:696, useDebouncedHtmlPreview:698, useFabPosition:710, useFetchQuery:741, useFetchMutation:742, useCachedLoader:744, useFetchQueryScope:745, useMediaProvidersTab:747 | UI, file 596L
admin/react/shell/AdminShell.tsx | AdminShell:161 | UI
admin/redirects/react/hooks/RedirectsPorts.hooks.ts | useRedirectsController:20 | UI
admin/screens/content-analysis/hooks/use-content-analysis.hooks.ts | useContentAnalysis:68 | UI
admin/screens/media/hooks/use-media-preview.hooks.ts | useMediaPreview:63 | UI
admin/screens/media/hooks/use-media-tabs.hooks.ts | useMediaTabs:66 | UI
admin/seo/react/hooks/SeoPorts.hooks.ts | useSeoController:31 | UI
admin/source-control/react/hooks/SourceControlPorts.hooks.ts | useSourceControlController:16 | UI
admin/widgets/react/hooks/WidgetsPorts.hooks.ts | useWidgetsController:44 | UI
admin/widgets/react/hooks/use-widget-region-editor.hooks.ts | useWiredWidgetRegionEditor:35 | UI
ui/browser/useFileDropTarget.ts | useFileDropTarget:28 | UI
ui/features/asset-tree-browser/react/hooks/useAssetTreeCopyLocalPath.ts | useAssetTreeCopyLocalPath:16 | UI
ui/features/asset-tree-browser/react/hooks/useAssetTreePreview.ts | useAssetTreePreview:20 | UI
ui/features/asset-tree-browser/react/hooks/useAssetTreeSelection.ts | useAssetTreeSelection:32 | UI
ui/features/browser-chrome/react/hooks/useBrowserBridgeRegistration.ts | useBrowserBridgeRegistration:13 | UI
ui/features/browser-chrome/react/hooks/useBrowserHistory.ts | useBrowserHistory:22 | UI
ui/features/execution/react/hooks/useReasoningControl.ts | useReasoningControl:106,111 | UI, overload and implementation
ui/features/file-dropzone/react/hooks/useFileDialogTracking.ts | useFileDialogTracking:54 | UI
ui/features/html-editor/react/hooks/useInteractiveHtmlEditor.ts | useInteractiveHtmlEditor:274 | UI
ui/features/html-viewer/react/hooks/useZoomControl.ts | useZoomControl:20 | UI
ui/features/list-detail-panel/react/hooks/useListDetailSelection.ts | useListDetailSelection:20 | UI
ui/features/memory/react/render-markdown.tsx | renderMarkdown:15 | UI
ui/features/panel-kit/fetch-query/binding.react.tsx | useFetchQuery:37, useFetchMutation:39, useCachedLoader:43 | UI
ui/features/panel-kit/hooks/use-settings-slice-refresh.hooks.ts | useSettingsSliceSubscription:72 | UI
ui/features/panel-kit/hooks/use-settings-slice-save.hooks.ts | useSettingsSliceChange:69 | UI
ui/features/panel-kit/hooks/use-standing-draft-autosave.hooks.ts | useStandingDraftAutosave:142 | UI
ui/features/panel-kit/hooks/use-standing-draft-writes.hooks.ts | useStandingDraftWriter:13, useStandingDraftSchedule:51, useStandingDraftDiscard:157 | UI
ui/features/version-manager/react/hooks/useVersionManager.state.ts | usePreviewFrame:239 | UI
ui/features/viewer-shell/react/hooks/useCommentReorder.ts | useCommentReorder:22 | UI
ui/features/viewer-shell/react/hooks/useCopyToClipboard.ts | useCopyToClipboard:18, useWiredCopyToClipboard:60 | UI
ui/react/components/ExportDiagnosticsButton.tsx | useAutoClearStatus:138 | UI
ui/react/components/HeaderActionsMenu.tsx | useVisibleActionGroups:106, useHeaderActionsMenu:150 | UI
ui/react/components/LanguageMenu.tsx | useLanguageMenu:136 | UI
ui/react/components/OnboardingDropdown.tsx | useOnboardingDropdownPlacement:186 | UI
ui/react/components/WorkingDirPicker.tsx | useDismissablePanel:103, useRecentFlyout:157 | UI
ui/react/hooks/useCoalescedCallback.ts | useCoalescedCallback:42 | UI
ui/react/hooks/useEdgeAutoScroll.ts | useEdgeAutoScroll:27 | UI
ui/react/kit.tsx | useOverlayContainer:72, useSecretReveal:73 | UI
user-management/react/kit.tsx | useFetchQuery:106, useFetchMutation:107, useCachedLoader:109 | UI
admin/comments/messages.en.ts | englishComments:53 | React i18n callback
admin/forms/messages.en.ts | translateForms:180 | React i18n callback
admin/redirects/messages.en.ts | translateRedirectsEn:58 | React i18n callback
admin/security/messages.en.ts | englishSecurity:43 | React i18n callback
admin/widgets/messages.en.ts | widgetsEnglish:78 | React i18n callback
admin/react/components/ConfirmDialog/confirm-dialog-attrs.ts | confirmDialogAgentAttrs:12 | S
admin/screens/import-export/git-backup-rules.ts | isGitBackupPlan:36 | S
!agent-plugins/cloudflare/lib/domains.mjs | assertDomainApproval:49 | S
!agent-plugins/cloudflare/lib/target.mjs | validateConfig:175 | S
!agent-plugins/github-pages/targets/github-pages.mjs | bindGitHubPages:50 | S
!agent-plugins/github/source-control/backup-push.mjs | createBackupPusher:83 | S
!agent-plugins/github/source-control/commit-site.mjs | createSiteCommitter:80 | S
!agent-plugins/github/source-control/write-files.mjs | repoPathOf:47, isOk:53, parseJsonBody:65, createGitDataClient:158, createFileWriter:262 | S
!agent-plugins/google-workspace/form-destinations/dedupe.mjs | findSubmissionRows:34 | S
!agent-plugins/google-workspace/form-destinations/delivery-result.mjs | failureResult:52, resultForError:63 | S
!agent-plugins/google-workspace/form-destinations/mapping.mjs | cellValue:32, buildMapping:48, readMarkers:76, planColumns:132, buildRow:149 | S
!agent-plugins/google-workspace/lib/auth.mjs | createHooks:68 | S
!agent-plugins/google-workspace/lib/drive-files.mjs | readAccount:24, copyFile:45 | S
!agent-plugins/google-workspace/lib/form-destination-settings.mjs | readFormDestinations:43, saveFormDestination:62 | S
!agent-plugins/google-workspace/lib/http.mjs | accessTokenFor:44, pathSegment:64, buildUrl:71, createGoogleClient:101 | S
!agent-plugins/google-workspace/lib/picker-flow.mjs | pollReply:140, readPickedSpreadsheets:156, rememberPickedSpreadsheet:166 | S
!agent-plugins/google-workspace/lib/picker-selection.mjs | parsePickedFileIds:38, verifySpreadsheetAccess:80, verifySelectedSpreadsheet:100 | S
!agent-plugins/google-workspace/lib/product-state.mjs | readCatalog:37, scopesFor:56, isProductEnabled:76, assertProductEnabled:89 | S
!agent-plugins/google-workspace/lib/request-policy.mjs | errorReasons:83, parseRetryAfter:94, capRetryAfterMs:107, codeForStatus:116, classifyFailure:140, backoffMs:154, shouldRetryInline:161 | S
!agent-plugins/google-workspace/lib/sheets-a1.mjs | columnName:15, columnIndex:22, tabRange:27, parseA1Range:38, parseBoundsA1:53, gridRangeLabel:74 | S
!agent-plugins/google-workspace/lib/sheets-admin-csv.mjs | planChunks:29, encodeCsv:73 | S
!agent-plugins/google-workspace/lib/sheets-admin-request-kinds.mjs | checkRequests:161, describeRequests:180 | S
!agent-plugins/google-workspace/lib/sheets-client.mjs | assertSpreadsheetId:61, sheetsUrl:75, sendSheetsRequest:88, googleClientFor:94, sheetsClientFor:108, spreadsheetFields:130, resourceLines:146, valueInputOption:154, readOptions:159, cellCount:165, assertPayloadWithin:174, outputFits:184, assertOutputWithin:194, getSpreadsheet:207, runBatchUpdate:221, spreadsheetLine:231, tabsOf:239, continuationRange:250, boundValueRanges:270 | S
!agent-plugins/google-workspace/lib/surface-actions.mjs | surfaceRefusal:37, surfaceSheetsClient:49, surfaceAccount:57, sheetsUnavailableReason:75, withSurfaceFailures:101 | S
!agent-plugins/google-workspace/ui/connection-panel.mjs | initConnectionPanel:175 | S
!agent-plugins/google-workspace/ui/connection-view.mjs | connectionSummary:50, revocationMessage:69, reassignmentMessage:80, productRows:113 | S
!agent-plugins/google-workspace/ui/destination-panel.mjs | initDestinationPanel:139 | S
!agent-plugins/google-workspace/ui/dom.mjs | connectToHost:16, notice:88 | S
!agent-plugins/google-workspace/ui/picker-flow.mjs | chooseSpreadsheet:84 | S
!agent-plugins/google-workspace/ui/picker-view.mjs | pickerIntro:24, pollText:37, selectedText:42 | S
!agent-plugins/google-workspace/ui/picker.mjs | initPickerPanel:72 | S
!agent-plugins/google-workspace/ui/surface-client.mjs | createAdminSurfaceClient:203 | S
!agent-plugins/resend/lib/domains.mjs | domainRequirements:116, domainStatus:132 | mail-adapter SDK callback
!agent-plugins/s3-compatible/targets/s3-compatible.mjs | bindS3Compatible:30 | file 539L
!agent-plugins/vercel/targets/vercel.mjs | bindVercel:89 | S
agent-plugins/site/bundled-id-upgrade.ts | seedWithBundledIdUpgrade:177 | S
agent-runtime/claude-code-models.ts | loadClaudeCodeModels:316,317 | published positional compatibility overload and its implementation
analytics/product/browser.ts | injectBrowserAnalytics:112 | S
cms/admin-http/routes/posts/template-preview-render.ts | createPostPreviewRenderer:213 | S
cms/media/site/publish-content.ts | bindMediaPublishContributor:306 | S
cms/media/video-frames.ffmpeg.ts | findVideoBinaries:32 | S
cms/public-http/routes/site/pages/handlers/post-not-found.ts | handlePostNotFoundOnSlugRoute:38 | S
cms/public-http/routes/site/pages/handlers/slug-routes.ts | serveNestedPage:18 | S
cms/themes/manifest-v2-fields.ts | isObject:13 | theme, outside scoped count
commerce/http/purchase.ts | admitPurchase:10 | S
cookie-consent/client/index.ts | createCookieConsent:9 | S
core/contracts/site/site-serving-gate.ts | dispatchSiteServingGate:12 | S
core/daemon.ts | createDaemon:73 | S
db/core/pg-types.ts | parseInt8:17 | Postgres type-parser callback
devops/backup/site/saved-keys.ts | leaveSavedKeysOut:21 | S
integrations/api-connections/shared-owner.ts | createSharedOAuthLabels:94 | S
oauth/pending-authorizations.ts | createPendingAuthorizationStore:98 | S
platform/aws-sigv4.ts | encodeS3PathSegment:171 | native map callback
platform/fetch-with-timeout.ts | readFetchResponseText:197 | S
platform/secrets/root-key/ordered-keyring.ts | bindSiteKeyrings:69 | S
provider-plugins/charts-recharts/chart-config.ts | chartTickFormatter:53 | Recharts callback
search/testkit/assert.ts | check:18 | testkit assertion
ui/features/browser-chrome/rules.ts | isHistoryEntry:122 | native filter type guard
ui/features/sketch-editor/rules.ts | isNonDeletedExcalidrawElement:117 | native filter callback
user-management/mail/status/provider-tool-registrations.ts | buildMailProviderRegistrations:101 | S
```

## 3. Bug-class triage lanes · read-only

| Code | Candidate class |
|---|---|
| `ST` | Silent truncation |
| `LU` | Lost update |
| `AW` | Abort not reaching writes |
| `UP` | Unenforced permission |
| `RE` | Replacement-dollar expansion |

### Q-TB01 · Tovu · 33

```text
file:line | class / shared cause
D/main/boot/desktop-cache-policy.ts:83 | ST / bounded batch or cache
D/site-dir-store.ts:124 | ST / bounded batch or cache
W/assistant/site/visitor-turn-dedupe.ts:88 | ST / bounded batch or cache
W/platform/db/sqlite/copy-coordinator.ts:113 | ST / bounded batch or cache
W/platform/db/vault-credential-inventory.ts:197 | ST / bounded batch or cache
W/platform/server-logs/log-buffer.ts:68 | ST / bounded batch or cache
W/server/runtime/composition/retention-policies/database-copies.ts:20 | ST / bounded batch or cache
D/workspace-conversation-store.ts:103 | ST / list or search cap
W/assistant/component-catalog-query.ts:99 | ST / list or search cap
W/assistant/component-catalog-tool.ts:150 | ST / list or search cap
W/assistant/permanent-delete-tool-gate.ts:17 | ST / list or search cap
W/assistant/tool-catalog-query.ts:139 | ST / list or search cap
W/server/runtime/composition/commerce.ts:376 | ST / list or search cap
W/server/runtime/composition/domain-dns-adapters.ts:142 | ST / list or search cap
W/server/runtime/composition/other-site-keys.ts:142 | ST / list or search cap
W/platform/db/repos/blob-gc-journal.ts:57 | LU / upsert without compare predicate
W/platform/db/repos/external-mcp-tool-approval-repo.ts:51 | LU / upsert without compare predicate
W/platform/db/repos/media-repo.ts:656 | LU / upsert without compare predicate
W/platform/db/repos/oauth-pending-store.ts:124 | LU / upsert without compare predicate
W/platform/db/repos/publish-content-run-repo.ts:73 | LU / upsert without compare predicate
W/platform/db/repos/media-repo.ts:286,536 | LU / UPDATE without compare predicate
W/server/inbound/admin-http/routes/system/site-shares.ts:133 | LU / PUT without precondition
W/server/runtime/composition/modules/assistant-chats.ts:479 | LU / PUT without precondition
W/server/runtime/composition/site-guide-tools.ts:110 | AW / signal not read
W/assistant/admin-screen-link-tool.ts:192 | UP / catalog permission, unconditional policy
W/assistant/component-catalog-tool.ts:143,153 | UP / catalog permission, unconditional policy
W/assistant/demo-image-tool.ts:72 | UP / catalog permission, unconditional policy
W/features/agent-plugins/exports/runtime.ts:11 | RE / encoded URL segment
W/features/api-connections/browser-binding.ts:39,45 | RE / encoded URL segment
W/server/inbound/shared/admin-failure.ts:151 | RE / computed replacement
```

### Q-JB01 · List and batch caps · 38

```text
file:line | class / shared cause
admin/screens/taxonomy/rules.ts:286 | ST / list or search cap
agent-plugins/lifecycle/automatic-use.ts:324 | ST / list or search cap
agentic/core/published-page-input.ts:24 | ST / list or search cap
analytics/site/tool-registrations.ts:53 | ST / list or search cap
chat/store/sql/cursor.ts:11 | ST / list or search cap
cms/admin-http/routes/integrations/list.ts:57 | ST / list or search cap
cms/entries/site/public-list.ts:295 | ST / list or search cap
cms/posts/search.ts:264 | ST / list or search cap
cms/redirects/resolver.ts:102 | ST / list or search cap
commerce/catalog-tools.ts:51 | ST / list or search cap
commerce/catalog/repo.storefront.ts:26 | ST / list or search cap
commerce/catalog/repo.ts:92 | ST / list or search cap
daemon/core/read-only-tools.ts:112 | ST / list or search cap
daemon/http/research-tavily.adapter.ts:135 | ST / list or search cap
devops/deploy/ops-runner.ts:159 | ST / list or search cap
diagnostics/tool-audit/tool-gaps.repo.ts:26 | ST / list or search cap
integrations/webhooks/tools/tool-handlers.ts:75 | ST / list or search cap
registry/tool-catalog-builder/query.ts:59 | ST / list or search cap
registry/tool-catalog-builder/scoped-query.ts:166 | ST / list or search cap
registry/tool-catalog/sqlite.ts:119 | ST / list or search cap
user-management/newsletter/repo.memory.ts:234 | ST / list or search cap
chat/store/runtime/attempt-base-retention.ts:73 | ST / bounded batch or cache
chat/store/sql/maintenance.ts:14 | ST / bounded batch or cache
cms/forms/attachment-purge.ts:32,75 | ST / bounded batch or cache
cms/forms/sql/submission-ip-retention-repo.ts:15 | ST / bounded batch or cache
cms/posts/revision-thinning.ts:28 | ST / bounded batch or cache
core/batch-tool-inputs.ts:328 | ST / bounded batch or cache
devops/backup/site/import-index/sweep.ts:11 | ST / bounded batch or cache
devops/backup/site/share-retention.ts:112 | ST / bounded batch or cache
integrations/media-providers/dispatch/sqlite-async-operation-store.ts:270 | ST / bounded batch or cache
integrations/media-providers/staging.ts:170 | ST / bounded batch or cache
integrations/web-screenshot/capture-retention.ts:64 | ST / bounded batch or cache
oauth/pending-authorizations.ts:103 | ST / bounded batch or cache
search/indexer-reconcile.ts:127 | ST / bounded batch or cache
user-management/newsletter/send-pipeline.ts:188,420 | ST / bounded batch or cache
user-management/server/sql/passkeys.ts:23 | ST / bounded batch or cache
```

### Q-JB02 · Chat, CMS and commerce upserts · 14

```text
file:line | class / shared cause
chat/store/runtime/durable-run-queries.ts:128 | LU / upsert without compare predicate
cms/content-types/sql/repo.ts:46 | LU / upsert without compare predicate
cms/entries/sql/repo.ts:136 | LU / upsert without compare predicate
cms/forms/sql/form-pull-lease-repo.ts:60 | LU / upsert without compare predicate
cms/posts/sql/repo.ts:176 | LU / upsert without compare predicate
cms/posts/sql/search-index.postgres.ts:69 | LU / upsert without compare predicate
cms/posts/sql/search-index.ts:254 | LU / upsert without compare predicate
cms/publish/content/sql/baseline-repo.ts:99 | LU / upsert without compare predicate
cms/publish/transfer/sql/backstop-audit-repo.ts:57 | LU / upsert without compare predicate
cms/redirects/sql/repo.ts:169 | LU / upsert without compare predicate
commerce/catalog/repo.price-refs.ts:27 | LU / upsert without compare predicate
commerce/catalog/repo.ts:131,163,212 | LU / upsert without compare predicate
```

### Q-JB03 · Platform and identity upserts · 33

```text
file:line | class / shared cause
db/gated-mutations/repo.sql.ts:58 | LU / upsert without compare predicate
db/settings/repo.sql.ts:123,171,185,201 | LU / upsert without compare predicate
devops/backup/site/import-index/store.ts:37 | LU / upsert without compare predicate
integrations/webhooks/sql/webhook-repo.ts:174 | LU / upsert without compare predicate
mcp/federation/hosted/external-mcp-repo.ts:191 | LU / upsert without compare predicate
plugins/host/sql/repo.ts:49 | LU / upsert without compare predicate
search/site/index-state-store.ts:108,239 | LU / upsert without compare predicate
user-management/identity/repo.authentication.ts:101,215 | LU / upsert without compare predicate
user-management/identity/repo.authorization.ts:109,203,260 | LU / upsert without compare predicate
user-management/identity/repo.ts:117,226 | LU / upsert without compare predicate
user-management/members/repo.sessions.ts:78,154 | LU / upsert without compare predicate
user-management/members/repo.ts:133,313,380,424 | LU / upsert without compare predicate
user-management/newsletter/repo-sends.ts:168 | LU / upsert without compare predicate
user-management/newsletter/repo-subscribers.ts:86,181 | LU / upsert without compare predicate
user-management/newsletter/repo.ts:112 | LU / upsert without compare predicate
user-management/server/sql/assignments.ts:79,132,191 | LU / upsert without compare predicate
user-management/server/sql/mfa.ts:46,61 | LU / upsert without compare predicate
```

### Q-JB04 · Updates, cancellation and permission · 31

```text
file:line | class / shared cause
chat/store/legacy/sqlite/messages.ts:171 | LU / UPDATE without compare predicate
chat/store/runtime/durable-run-queries.ts:159 | LU / UPDATE without compare predicate
chat/store/runtime/run-ledger.ts:152,275 | LU / UPDATE without compare predicate
cms/forms/sql/form-delivery-repo.ts:181 | LU / UPDATE without compare predicate
cms/forms/sql/repo.ts:133 | LU / UPDATE without compare predicate
cms/taxonomy/sql/term-repo.ts:40 | LU / UPDATE without compare predicate
cms/trash/site/adapters/marker-sql.ts:87 | LU / UPDATE without compare predicate
commerce/payments/ledger/repo.sql.ts:96 | LU / UPDATE without compare predicate
daemon/routines/routine-store.sqlite.ts:167,214 | LU / UPDATE without compare predicate
db/recovery/journal-repo.sql.ts:256 | LU / UPDATE without compare predicate
db/verified-origin/register.ts:68 | LU / UPDATE without compare predicate
integrations/webhooks/sql/webhook-repo.ts:305,344,373 | LU / UPDATE without compare predicate
platform/mail/sql/retention.ts:29,32 | LU / UPDATE without compare predicate
cms/comments/tool-registrations.ts:420 | LU / write tool without precondition
cms/seo/tool-registrations.ts:234 | LU / write tool without precondition
user-management/mail/status/provider-tool-registrations.ts:115 | LU / write tool without precondition
cms/fs-files/tool-registrations.ts:190 | AW / signal not read
cms/publish/content/tool-registrations.ts:350 | AW / signal not read
devops/deploy/site/publish-agent-tools.ts:66 | AW / signal not read
devops/deploy/tool.ts:139 | AW / signal not read
mcp/external/tool-registrations.ts:308 | AW / signal not read
user-management/mail/status/provider-tool-registrations.ts:115 | AW / signal not read
user-management/server/agent-tool-registrations.ts:373 | AW / signal not read
db/tools/read-tools.ts:75 | AW / await after last signal check
plugins/host/tools/install.ts:65 | AW / await after last signal check
user-management/mail/status/delivery-tool-registrations.ts:217 | UP / catalog permission, unconditional policy
```

### Q-JB05 · Replacement argument shapes · 23

```text
file:line | class / shared cause
admin/comments/rules.ts:71 | RE / numeric interpolation
admin/pages/page-editor-rules.ts:226,244,246,266 | RE / numeric interpolation
admin/screens/media/hooks/use-media.hooks.ts:176 | RE / numeric interpolation
admin/widgets/controllers/instance-editor.controller.ts:48 | RE / numeric interpolation
admin/widgets/controllers/region-editor.controller.ts:44 | RE / numeric interpolation
core/text/format-timestamp.ts:53 | RE / numeric interpolation
integrations/react/credentials/other-credential-stores.ts:109,130,132 | RE / numeric interpolation
admin/security/controllers/other-credentials.controller.ts:39 | RE / non-string replace lookalike
cms/media/site-import/tool-registrations.ts:210 | RE / non-string replace lookalike
chat/core/user-text-redaction.ts:39 | RE / constant replacement
cookie-consent/render/css.ts:138 | RE / constant replacement
diagnostics/redaction.ts:41 | RE / constant replacement
platform/shell.ts:59 | RE / constant replacement
sandbox/e2b/shell-quote.ts:21 | RE / constant replacement
ui/features/source-config-list/agent-handles.ts:76 | RE / constant replacement
cms/public-http/http/site/render/widgets/post-content.ts:173 | RE / computed replacement
platform/secrets/root-key/site-keyring-errors.ts:42 | RE / computed replacement
cms/public-http/middleware/theme-preview-refresh.ts:17 | RE / encoded URL segment
```

### Bug hits excluded from dispatch · 16

```text
repo | file:line | class / exclusion
Tovu | W/assistant/byok-tool-surface.ts:305,504 | ST / file over 500L
Tovu | A/features/ai-assistant/AiAssistant.tsx:411 | RE / file over 500L
Tovu | A/integrations/jini-admin/site-update-notice.tsx:41 | RE / component body
Tovu | K/credential-copy.ts:582 | RE / file over 500L
Jini | admin/screens/observability/hooks/use-recent-server-errors.hooks.ts:77 | ST / hook
Jini | cms/react/media/hooks/use-grid-pages.hooks.ts:125 | ST / hook body
Jini | cms/react/widgets/WidgetConfigFields/WidgetConfigFields.tsx:211 | ST / component
Jini | admin/forms/react/hooks/forms-view.hooks.ts:91 | RE / hook body
Jini | admin/screens/media/MediaCards.tsx:88 | RE / component
Jini | admin/screens/media/MediaLibraryPanel.tsx:101 | RE / component
Jini | admin/screens/taxonomy/TermDetailPanel.tsx:86 | RE / component
Jini | admin/seo/react/hooks/SitemapModal.hooks.ts:23 | RE / hook
Jini | admin/widgets/react/components/WidgetInstanceNotices.tsx:11 | RE / component
Jini | admin/widgets/react/components/WidgetsLibraryNotices.tsx:25 | RE / component
Jini | ui/features/execution/react/components/LocalCliAgentList.tsx:153 | RE / component
```

## 4. Measurement boundaries

| Item | Status or limitation |
|---|---|
| Merge-28 comparison | The old 189 bug hits were 39 Tovu and 150 Jini. The requested tips gave 38 and 150 before the UI and large-file exclusions. The 172 dispatched hits are candidates, not confirmed bugs. |
| Call counts and lane overlap | Exact for resolved direct calls in the measured repo source. Indirect registry dispatch, computed references, excluded tests and external consumers were not counted. Two Jini subpaths did not resolve to scanned source, `@jini-ai/core/plugin-directory` and `@jini-ai/agent-plugins/persistent-state`. No claim of disjointness for those unmeasured consumers. |
| Args candidate scope | Replayed the prior exported-candidate heuristic and classified its hits, including overloads. This is not a new census of every export the heuristic previously considered `ok` or `unsure`. |
| Runtime cycle scope | Tovu website and Jini package-source imports, re-exports and literal dynamic imports. Type-only edges excluded. Computed runtime loading was not measured. |
| Bug scanner scope | Same seven syntax-based checks as merge-28, with Jini’s bug pass scoped to package `src/`. No confirmation of cross-file guards or runtime reachability. |
| Verification | Git blobs only. No file changes, tests, builds or network calls. |
