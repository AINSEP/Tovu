# Exported type duplicates

380 groups share a normalized shape hash across at least two types of at least three members.

## Matching normalized shapes

| Normalized shape hash | Count | Members (file:line, name, member count) |
| --- | ---: | --- |
| 6487366f44cc811f9a8523fafa489ed24ad494b55a084a3788950c3fc2cb9d76 | 5 | Jini/packages/agent-runtime/src/providers/anthropic-messages.ts:148 (AnthropicToolCall, 3), Jini/packages/agent-runtime/src/providers/azure-chat.ts:127 (AzureToolCall, 3), Jini/packages/agent-runtime/src/providers/ollama-chat.ts:164 (OllamaToolCall, 3), Jini/packages/agent-runtime/src/providers/openai-chat-types.ts:46 (OpenAiToolCall, 3), Jini/packages/agent-runtime/src/providers/tool-turn-types.ts:67 (ProviderToolCall, 3) |
| 5677868160299165f7c068036059ca2d28d67187209fc787a9bd8aee616d40b0 | 4 | Jini/packages/admin/src/react/kit-chat-types.ts:20 (KitChatAttachment, 5), Jini/packages/chat/src/core/messages.ts:26 (ChatAttachment, 5), Jini/packages/core/src/contracts/site/daemon-http.ts:26 (StoredAttachment, 5), Jini/packages/daemon/src/http/attachment-types.ts:16 (StoredAttachment, 5) |
| 8b9bf632862538aae7b1a8c24773b12d0b1e88680987bf7372fa8ebc4d4d470d | 4 | Jini/packages/desktop-host/src/electron/usability/window-bounds-store.ts:5 (WindowBounds, 4), Jini/packages/ui/src/renderers/annotation-canvas/types.ts:18 (NormalizedRect, 4), Jini/packages/ui/src/renderers/annotation-canvas/types.ts:33 (Rect, 4), Jini/packages/ui/src/utils/polygon-selection.ts:33 (Rect, 4) |
| 36520c2e9530caa3b64b25e0ab6064a48f5abe620f6d85de81796c69bc9f17c9 | 4 | Jini/packages/admin/src/screens/sites/sites-screen-ports.ts:15 (SitesScreenTrashedSite, 3), Jini/packages/core/src/contracts/site/admin-sites.ts:45 (AdminTrashedSite, 3), Jini/packages/core/src/contracts/site/hooks-sites-port-hooks.ts:45 (AdminTrashedSite, 3), Tovu/apps/website/src/platform/site-dir/site-trash.ts:18 (TrashedSite, 3) |
| 694edad762e639c5545f85c03c88bf1e899bbd61d5368a678abe0bc3ce58ba88 | 4 | Jini/packages/core/src/contracts/site/cms-plugins.ts:26 (AdminPluginErrorDto, 3), Jini/packages/core/src/contracts/site/host-node.ts:110 (PluginValidationError, 3), Jini/packages/plugins/src/glue/manifest.ts:22 (GlueManifestValidationError, 3), Jini/packages/plugins/src/host/manifest-types.ts:105 (PluginValidationError, 3) |
| 7caaa0b7116fe6f9d9b64e65d1f1178174895380e51bf98472e9af935072d1ad | 4 | Jini/packages/cms/src/admin-http/routes/taxonomy/delete-taxonomy.ts:16 (TaxonomyDeleteOutput, 3), Jini/packages/cms/src/admin-http/routes/taxonomy/delete-term.ts:16 (TaxonomyDeleteTermOutput, 3), Jini/packages/cms/src/admin-http/routes/widgets/trash.ts:17 (WidgetTrashResponse, 3), Jini/packages/core/src/contracts/site/cms-menus.ts:117 (AdminTrashMenuEnvelope, 3) |
| 8f586135b4b8466c0b1215cc875ec8ef8f031d2ba667f8c74a5fa9b90c33deec | 4 | Jini/packages/admin/src/react/kit-admin-surfaces.ts:23 (AdminSurfaceMessageEvent, 3), Jini/packages/agent-plugins/src/admin-surfaces/host-validator.ts:18 (AdminSurfaceMessageEvent, 3), Jini/packages/agent-plugins/src/admin-surfaces/surface-client.ts:30 (AdminSurfaceIncomingMessage, 3), Jini/packages/ui/src/features/mcp-ui/early-message-buffer.ts:27 (BufferedWindowMessage, 3) |
| fad54a078266da5387b0c5846ecf714a52cfe3c0de70a2c7a9505e51bb3a17c4 | 4 | Jini/packages/admin/src/react/kit-chat-types.ts:159 (LastConversationStorage, 3), Jini/packages/chat/src/embed-widget/browser/session-store.ts:4 (SessionStoragePort, 3), Jini/packages/chat/src/react/hooks/last-conversation-store.ts:28 (LastConversationStorage, 3), Tovu/apps/site-chat/src/session-store.ts:25 (SessionStore, 3) |
| 1266f703ce55d48a8a588339fe2c77676c82dba6c38f4c06903910760a04dafd | 3 | Jini/packages/admin/src/react/kit-chat-types.ts:135 (ComposerDiscoveryItem, 9), Jini/packages/admin/src/screens/plugins/composer-capabilities.ts:20 (ComposerDiscoveryItem, 9), Jini/packages/chat/src/react/slots.ts:93 (ComposerDiscoveryItem, 9) |
| 7001194026a7d16e5cfafa4e2930fc121d73008ca67b8d5dace46f84a45a4de7 | 3 | Jini/packages/admin/src/react/kit-ui-types.ts:33 (ExecutionCredentialPatch, 6), Jini/packages/core/src/contracts/site/api-ai-assistant-api-types.ts:64 (AdminExecutionCredentialPatch, 6), Jini/packages/ui/src/features/execution/react/hooks/use-execution-credential.hooks.ts:10 (ExecutionCredentialPatch, 6) |
| 8a7992a1d89367fe9c7892d2fd65e43accfd1e16316d2f8150622fedd2a12198 | 3 | Jini/packages/admin/src/react/kit-chat-types.ts:161 (AssistantChatsPort, 6), Jini/packages/admin/src/shell/hooks/use-assistant-chats.hooks.ts:16 (ChatLibraryPort, 6), Jini/packages/chat/src/react/hooks/assistant-chats-contracts.ts:32 (AssistantChatsPort, 6) |
| 5d212ca0d3f2bf8c0cdbca60bafa82d649b350f85ab265fef01b525ff7a750d4 | 3 | Jini/packages/cms/src/publish/content/destination-credential.ts:47 (ResolvedDestinationCredential, 5), Jini/packages/cms/src/publish/content/peer-registry.ts:366 (ResolvedPeerCredential, 5), Jini/packages/cms/src/publish/content/peer-transport.ts:75 (PeerTransportCredential, 5) |
| 747bd28661189d3184ad8a930a50bc2e8e957d688e6d65bd0c3d5cff7a8228a0 | 3 | Jini/packages/integrations/src/api-connections/host-ports.ts:67 (ApiConnectionSharedIssuingContext, 5), Jini/packages/integrations/src/api-connections/hosted-mcp/shared-sign-in.ts:15 (SharedSignInIssuingContext, 5), Jini/packages/integrations/src/api-connections/shared-owner.ts:12 (SharedOAuthIssuingContext, 5) |
| a42a19764f42cd3722c2fe3e02ddc603200efd1c3cdf12ee4eaa8340a122f87f | 3 | Jini/packages/cms/src/navigation/site/repoint-menu-refs.ts:30 (ReferenceHolder, 4), Jini/packages/cms/src/publish/content/type-registry.ts:125 (ReferenceHolder, 4), Jini/packages/core/src/contracts/site/cms-publish-content.ts:33 (PublishContentReferenceHolderDto, 4) |
| cf26b96cc834483248aaec1e8995ece06b58252134cebca1ee8606fa2f77c583 | 3 | Jini/packages/cms/src/admin-http/routes/skills/files.ts:14 (SkillPackageFileLimits, 4), Jini/packages/core/src/contracts/site/cms-plugins.ts:73 (AdminPluginFileLimitsDto, 4), Jini/packages/plugins/src/host/node/package-files.ts:39 (PluginPackageFileLimits, 4) |
| 16e68f8b3c966e39249cf1c8d0b5650013886c008ee6f4d9435fb28c7584339a | 3 | Jini/packages/agent-plugins/src/admin-surfaces/protocol.ts:78 (AdminSurfaceActionFailure, 3), Jini/packages/agent-plugins/src/admin-surfaces/surface-client.ts:75 (AdminSurfaceClientFailure, 3), Jini/packages/core/src/contracts/site/agent-plugins-admin-surfaces.ts:45 (AdminSurfaceActionFailure, 3) |
| 217a007c6baee2db5108c3bc3f66cea621dccc72cf173dd9041b6433c8e500c7 | 3 | Jini/packages/diagnostics/src/observability/errors.ts:5 (ReportedErrorDescription, 3), Jini/packages/provider-plugins/src/observability-opentelemetry/contract.ts:43 (ReportedErrorDescription, 3), Jini/packages/provider-plugins/src/observability-sentry/contract.ts:6 (ReportedErrorDescription, 3) |
| 39662a57d761a6d714f2d9ba56631db4d9c7dde95075e52d5340e49861ff903d | 3 | Jini/packages/admin/src/shell/lib/version-conflict.ts:30 (SaveConflict, 3), Jini/packages/cms/src/react/posts/post-editor-rules.ts:37 (PostSaveConflict, 3), Jini/packages/core/src/optimistic-concurrency.ts:173 (SaveConflict, 3) |
| 3d0511ecf5b882a8a953acd9c63e93481ac29335b9a9dada9830aee5e6330146 | 3 | Jini/packages/admin/src/react/kit-chat-types.ts:214 (CreateA2uiActionPosterOptions, 3), Jini/packages/chat/src/core/assistant-client/a2ui-action-poster.ts:54 (CreateA2uiActionPosterOptions, 3), Jini/packages/chat/src/react/features/chat-pane/create-mcp-ui-tool-caller.ts:52 (CreateMcpUiToolCallerOptions, 3) |
| 44768f7db1a492d9a72fbde23b1c9c3a4a03c1f0c750ca3b2829568bcd5e74a8 | 3 | Jini/packages/cms/src/admin-http/routes/system/mail-activity.ts:74 (MailCaptureClearBinding, 3), Jini/packages/user-management/src/mail/site/capture-clear.ts:23 (MailCaptureClearBinding, 3), Jini/packages/user-management/src/mail/status/delivery-tool-registrations.ts:119 (CaptureClearPlan, 3) |
| 4838a840e40a46fe8cd96780d9509f134cd90db966679d1b2f5ed8f392bb17c9 | 3 | Jini/packages/core/src/contracts/site/admin-sites.ts:80 (AdminCreatedSite, 3), Jini/packages/core/src/contracts/site/hooks-sites-port-hooks.ts:72 (AdminCreatedSite, 3), Tovu/apps/website/src/assistant/host-contracts.ts:13 (RegisteredSiteSource, 3) |
| 4bf87bd6f5ab880ad49e759ec322d2800dd7fcddfeb7319dee7acb5cfe465dc9 | 3 | Jini/packages/admin/src/react/kit-chat-types.ts:139 (ComposerDiscoveryGroup, 3), Jini/packages/admin/src/screens/plugins/composer-capabilities.ts:33 (ComposerDiscoveryGroup, 3), Jini/packages/chat/src/react/slots.ts:119 (ComposerDiscoveryGroup, 3) |
| 4ebecc0d31c7dd1be74dd3287b71fd0eed026b4ed433c880fe06aa2b39546ff5 | 3 | Jini/packages/core/src/contracts/site/media-provider-contribution.ts:35 (MediaVendorRequest, 3), Jini/packages/integrations/src/media-providers/dispatch/polling-adapter.ts:31 (UnsignedVendorRequest, 3), Jini/packages/integrations/src/media-providers/dispatch/types.ts:186 (VendorRequest, 3) |
| 77c8cd785c48534b2219d8151ff91ff8dcafb9a9f92f8e1946d6adcd89d0f5b6 | 3 | Jini/packages/core/src/contracts/site/admin-sites.ts:95 (AdminTokenSignInPlugin, 3), Jini/packages/core/src/contracts/site/hooks-sites-port-hooks.ts:87 (AdminTokenSignInPlugin, 3), Tovu/apps/desktop/src/contracts/project.ts:116 (TokenSignInPlugin, 3) |
| 934e65bf0728b92af3fdbe2da20ff9c2720d576987a115a3a59b5425d38707b4 | 3 | Jini/packages/cms/src/admin-http/routes/settings/shared.ts:62 (SettingsErrorRung, 3), Jini/packages/core/src/contracts/site/http-kit-settings.ts:8 (SettingsErrorMapping, 3), Jini/packages/http-kit/src/settings/shared.ts:3 (SettingsErrorMapping, 3) |
| a55d39f56417e43c32a17b116bf319476bcdd4ad72e8dacc2e78622d40ec8c3e | 3 | Jini/packages/cms/src/admin-http/routes/widgets/embed-insert.ts:11 (WidgetEmbedInsertRouteDeps, 3), Jini/packages/cms/src/admin-http/routes/widgets/embed-remove.ts:11 (WidgetEmbedRemoveRouteDeps, 3), Jini/packages/cms/src/admin-http/routes/widgets/embed-reorder.ts:11 (WidgetEmbedReorderRouteDeps, 3) |
| c7eaad734fd7620556104c2a16f2a9c4e7b4d3212f14754c5491b775bcbd9ad8 | 3 | Jini/packages/admin/src/react/kit-chat-component-types.ts:19 (KitChatPaneAgentToolAction, 3), Jini/packages/chat/src/react/features/chat-pane/types.ts:127 (ChatPaneAgentToolAction, 3), Jini/packages/daemon/src/frontend-session-registry.ts:75 (FrontendInvocation, 3) |
| dd5e69a8f5224ba2eaf49dc4dcdc8fa360d9b1be25443f6e56724b935e1f5a57 | 3 | Jini/packages/admin/src/pages/ThemePageDetailsModal.hooks.tsx:18 (ThemePageDetailsModalController, 3), Jini/packages/admin/src/screens/media/hooks/use-edit-media-modal.hooks.ts:43 (EditMediaModalController, 3), Jini/packages/admin/src/shell/components/AssistantDock/MessageOverflowModal.hooks.tsx:16 (MessageOverflowModalController, 3) |
| f9406c8817cbbc84fa5383d7f62486f3f6478e573e7452f3e15b397357b18390 | 3 | Jini/packages/agent-plugins/src/lifecycle/provider-contribution.ts:17 (ProviderContributionDescriptor, 3), Jini/packages/agent-plugins/src/site/analytics-provider-registry.ts:24 (AnalyticsProviderDescriptor, 3), Jini/packages/cms/src/media/site-generation/media-provider-registry.ts:27 (MediaProviderContributionDescriptor, 3) |
| fb16c8b52d5b051700cfc8c3743d78e297867847d8e27b7276d73a68e2f0f02d | 3 | Jini/packages/admin/src/react/kit-chat-types.ts:160 (LastConversationStore, 3), Jini/packages/admin/src/shell/hooks/use-assistant-chats.hooks.ts:6 (LastConversationStore, 3), Jini/packages/chat/src/react/hooks/last-conversation-store.ts:35 (LastConversationStore, 3) |
| fe04948413d8899ca69d1f6a77970b762682223c265763f5df767dc1c53b374a | 3 | Jini/packages/admin/src/deployment/api/deployment-api.types.ts:28 (AdminDockerfileSource, 3), Jini/packages/cms/src/admin-http/routes/system/dockerfile-source.ts:41 (DockerfileSourceSnapshot, 3), Jini/packages/devops/src/deploy/site/dockerfile.ts:44 (DockerfileSourceSnapshot, 3) |
| 861d460ff178fc6062cf918ed01dee369c610bf69e63fd54f755cd40e9104119 | 2 | Jini/packages/agent-runtime/src/agent-protocol/acp/session-types.ts:56 (AttachAcpSessionOptions, 22), Jini/packages/daemon/src/ports/agent-runtime-sessions.ts:111 (AttachAcpSessionOptions, 22) |
| 61f4832bfddf5ebb5f3d822546756e0cfa86f667e773ec9f8fe56b74eb1f4ae0 | 2 | Jini/packages/ui/src/react/components/CustomSelect.tsx:34 (CustomSelectProps, 20), Jini/packages/ui/src/react/components/CustomSelect.types.ts:6 (CustomSelectProps, 20) |
| 6f4f20502aeb38733fc3986dbed94f3de47b80a77a5f62f43c375d323ecbf522 | 2 | Jini/packages/devops/src/backup/site/share-backend.ts:13 (SiteShareRecord, 18), Jini/packages/devops/src/backup/site/share-registry.ts:19 (SiteShareRecord, 18) |
| 75c23f2b7d66e4475be9878471033ca2ab6e62ad5e82f8866ac73557dc062543 | 2 | Jini/packages/admin/src/react/kit-chat-types.ts:90 (ChatPaneAgent, 18), Jini/packages/chat/src/react/features/chat-pane/types.ts:40 (ChatPaneAgent, 18) |
| c69455fe62287e0ffe6ee583cb655c790c0573118b5245f6fc06d514779befe3 | 2 | Jini/packages/core/src/contracts/site/host-node.ts:53 (PluginManifest, 18), Jini/packages/plugins/src/host/manifest-types.ts:48 (PluginManifest, 18) |
| 5c718aa2d88129aab6bbd836e969a9485c0f35bc1620a8ef3b38a3460a2af469 | 2 | Jini/packages/admin/src/react/kit-chat-types.ts:47 (ChatMessage, 17), Jini/packages/chat/src/core/messages.ts:47 (ChatMessage, 17) |
| 060747bc81d91be18b5c6195ab8f2b145a28514814599803e165366b7f645087 | 2 | Jini/packages/cookie-consent/src/react/ConsentSettingsPanel.tsx:17 (ConsentSettingsView, 16), Jini/packages/core/src/contracts/site/cookie-consent-react.ts:20 (ConsentSettingsView, 16) |
| 32c52e2177cbf6b6744634af4494cdbdb11ef4b53bef2713f6c7bba4bdec8f73 | 2 | Jini/packages/analytics/src/types.ts:115 (NormalizedHit, 15), Jini/packages/core/src/contracts/site/analytics.ts:68 (NormalizedHit, 15) |
| 33a91b214a767a610cac030ae88b8ee2fe7d2e85a8bed42b0ab6fdf8254d7c6b | 2 | Jini/packages/core/src/contracts/site/host-node.ts:183 (PluginInstallPreview, 15), Jini/packages/plugins/src/host/node/install.ts:22 (PluginInstallPreview, 15) |
| d045d833834e4e3d72411d578af101ede5760ceecbc30c9f75ecafb059267d6d | 2 | Jini/packages/ui/src/react/components/CustomSelect.tsx:224 (UseCustomSelectResult, 15), Jini/packages/ui/src/react/components/CustomSelect.types.ts:54 (UseCustomSelectResult, 15) |
| d84af4f6a3f8e55e1fdd8153458829ed4e6e66694d1c222cdee06e8f5de6cf67 | 2 | Jini/packages/admin/src/security/api/security-api.types.ts:108 (AdminCustomCredentialSummary, 15), Jini/packages/core/src/contracts/site/api-security-api-types.ts:114 (AdminCustomCredentialSummary, 15) |
| 3220827f474778c7118c12e06b2e6858a04761513ab741e49f25327be2cb3c41 | 2 | Jini/packages/core/src/contracts/site/user-management-server.ts:20 (LoginProviderPreset, 14), Jini/packages/user-management/src/server/login-types.ts:5 (LoginProviderPreset, 14) |
| 90d4375fab9b32493a0c1239befb645989002e71c33a2505b643ba5b510e5fbb | 2 | Jini/packages/chat/src/core/util/types.ts:34 (ArtifactManifest, 14), Jini/packages/ui/src/renderers/types.ts:43 (ArtifactManifest, 14) |
| a88d7c635b1c871cdf36026d84f111b208986885c19e64ec1f7062545d83ee21 | 2 | Jini/packages/core/src/contracts/site/platform-mail.ts:21 (MailActivityRecord, 14), Jini/packages/platform/src/mail/activity/ports.ts:9 (MailActivityRecord, 14) |
| d0c23ce5943911095d0439618ca113187fdaecb5319a179984191a6d9e9a16ce | 2 | Jini/packages/admin/src/agent-plugins/models.ts:19 (AgentPluginListRow, 14), Jini/packages/agent-plugins/src/react/use-agent-plugins.hooks.ts:52 (AgentPluginListRow, 14) |
| 33a3fe596fce2df7507fb5b589c0f55ee5ee348d3b8119b89279ea22b8e8c103 | 2 | Jini/packages/admin/src/react/kit-ui-types.ts:54 (ExecutionCredentialController, 13), Jini/packages/ui/src/features/execution/react/hooks/use-execution-credential.hooks.ts:100 (ExecutionCredentialController, 13) |
| 6a0259d8bae731f47990becb645ed97ec21d1acfd1f382cf2967d031450599eb | 2 | Jini/packages/admin/src/screens/plugins/AgentPlugins.tsx:31 (AgentPluginsController, 13), Jini/packages/agent-plugins/src/react/use-agent-plugins.hooks.ts:110 (AgentPluginsController, 13) |
| 95ca914718ebd4679114e58a9cecf24e8fc259b59ecc624515f450a3716b7c5d | 2 | Jini/packages/admin/src/react/kit-chat-types.ts:76 (ExtEventRenderProps, 13), Jini/packages/chat/src/react/ext-event-renderer-registry.ts:38 (ExtEventRenderProps, 13) |
| be7acbe1da997be3b68c07e404bc99488fa67472068a5f17ac35d420befd09e2 | 2 | Jini/packages/agent-plugins/src/lifecycle/host-tools/provider-status-tool.ts:22 (ProviderStatusRow, 13), Jini/packages/core/src/contracts/site/lifecycle-host-tools.ts:20 (ProviderStatusRow, 13) |
| 0615ee8b50e64290c437d17896a4fb47a65c8281e822ecb5dc256d28a15adb2f | 2 | Jini/packages/admin/src/screens/plugins/api/plugins-api.types.ts:3 (AdminPluginProviderSettingField, 12), Jini/packages/plugins/src/react/PluginProviderSettingsDialog.tsx:37 (ProviderSettingFieldShape, 12) |
| 141cfc19a2548eae6368675540384537c5edfddae7fc570c69f7198434f0c128 | 2 | Jini/packages/admin/src/screens/collections/api/collections-api.types.ts:51 (AdminEntry, 12), Jini/packages/cms/src/entries/types.ts:24 (EntryRecord, 12) |
| b7ad22ca6421880117a686091e8e01407a0a6b3684653b12f42f5e4cdb86cb20 | 2 | Jini/packages/core/src/contracts/site/admin-sites.ts:56 (AdminSitesSnapshot, 12), Jini/packages/core/src/contracts/site/hooks-sites-port-hooks.ts:48 (AdminSitesSnapshot, 12) |
| 11d89e56e7e835894d43b8dfa45159c57a72a2265ae59d6c8716383296f7793b | 2 | Jini/packages/admin/src/react/kit-ui-types.ts:103 (MemoryExtractionRecord, 11), Jini/packages/ui/src/features/memory/types.ts:109 (MemoryExtractionRecord, 11) |
| 170caa7c9f9e201112855c0c88d2dfd5012dde88d706862f7731fd5c9d2c2718 | 2 | Jini/packages/admin/src/security/api/security-api.types.ts:20 (AdminPublishCredentialSummary, 11), Jini/packages/core/src/contracts/site/api-security-api-types.ts:25 (AdminPublishCredentialSummary, 11) |
| 3a6ddecaee60903eb4a1cd8485820d3e316d0aef12d25502da91a240f51c1270 | 2 | Jini/packages/core/src/contracts/site/search.ts:155 (SearchProvider, 11), Jini/packages/search/src/contract.ts:176 (SearchProvider, 11) |
| 5e2c6098098daf6c0c4b500eeee8929b237c7f57941bb3f808592c5ffc63b597 | 2 | Jini/packages/admin/src/react/kit-chat-types.ts:169 (UseAssistantChats, 11), Jini/packages/chat/src/react/hooks/assistant-chats-contracts.ts:49 (UseAssistantChats, 11) |
| bf6fc82ca67266910d2e312c04e5a049a94d0a1488bd20b32bfe6f1ba0c03fda | 2 | Jini/packages/user-management/src/react/users/Users.tsx:354 (UserRowProps, 11), Jini/packages/user-management/src/react/users/UsersTable.tsx:173 (UserRowProps, 11) |
| 3cd5447227cb8e14494522e270edd36d41a5c689acc7583ac3dd07a03cdaee65 | 2 | Jini/packages/agent-runtime/src/types.ts:20 (DetectedAgent, 10), Jini/packages/core/src/contracts/site/agent-runtime.ts:88 (DetectedAgent, 10) |
| 51cb4bfe1e02a9d55f728da5a240f9acea5a1cd8815012308a9aea33ec06b943 | 2 | Jini/packages/cms/src/forms/types.ts:25 (FormDefinitionRecord, 10), Jini/packages/core/src/contracts/site/cms-forms.ts:139 (FormDefinitionRecord, 10) |
| 542890cce31e98cb96fa761b6fccd14e5ef3d94059330d7826ffa16b142a05b4 | 2 | Jini/packages/core/src/contracts/site/daemon-tool-audit.ts:51 (ToolGapEntry, 10), Jini/packages/daemon/src/core/tool-gaps.ts:6 (ToolGapEntry, 10) |
| 6bdb334805cd6f0f430c178e23d683eb9c7f504b71b2bf71f89931bfae15509f | 2 | Jini/packages/user-management/src/react/users/Users.tsx:404 (UsersTableProps, 10), Jini/packages/user-management/src/react/users/UsersTable.tsx:223 (UsersTableProps, 10) |
| 7505472b2f2f26e1964d2540c5b859ae076ae66d23c21f6edf4ae68179c72dee | 2 | Jini/packages/admin/src/react/kit-ui-types.ts:40 (ExecutionCredentialEffects, 10), Jini/packages/ui/src/features/execution/react/hooks/use-execution-credential.hooks.ts:19 (ExecutionCredentialEffects, 10) |
| be687355d74e4f2a4e61a05a44bc4a699009a7c12536470ecf6dfee5a7c59bd8 | 2 | Jini/packages/agent-plugins/src/lifecycle/host-tools/provider-status-tool.ts:13 (ProviderSettingFieldProjection, 10), Jini/packages/core/src/contracts/site/lifecycle-host-tools.ts:12 (ProviderSettingFieldProjection, 10) |
| d638f6d92940d7c023a3251fb3559e810cb1c4b60f35de9c2997ce8864b6441d | 2 | Jini/packages/user-management/src/react/users/Users.tsx:338 (UserRowActionsController, 10), Jini/packages/user-management/src/react/users/UsersTable.tsx:157 (UserRowActionsController, 10) |
| eaa12a25dd74d3b0b1ba2a9d6951f88c0d6028e2af97503304077611e97bc4ba | 2 | Jini/packages/core/src/contracts/site/user-management.ts:285 (IdentityRepos, 10), Jini/packages/user-management/src/core/ports.ts:166 (IdentityRepos, 10) |
| f66f8bac9970e76184200e8a4e9ac8e9e29aec43b761c97134e1e86bc5448b2b | 2 | Jini/packages/admin/src/react/kit.tsx:362 (AdminThemeColors, 10), Jini/packages/ui/src/core/theme/types.ts:2 (AdminThemeColors, 10) |
| fafe79dafc02298592bc97615bba0968e00ad79553445376146806670bfc017a | 2 | Jini/packages/admin/src/react/kit.tsx:110 (TabBarTab, 10), Jini/packages/ui/src/features/tab-strip/react/components/TabBar.tsx:12 (TabBarTab, 10) |
| 04decb494deb2f511d16a89b42f7b1a91a40a7044b33025d21762d4eb59c021a | 2 | Jini/packages/core/src/contracts/site/user-management.ts:73 (SessionRecord, 9), Jini/packages/user-management/src/core/types.ts:78 (SessionRecord, 9) |
| 246ac24f772a736b4b9ef114203fbdc6fd9cd21abde49ace7d058d4591f1a627 | 2 | Jini/packages/admin/src/react/kit-media-providers.ts:149 (UseMediaProvidersTabResult, 9), Jini/packages/ui/src/features/media-providers/react/hooks/useMediaProvidersTab.ts:37 (UseMediaProvidersTabResult, 9) |
| 30d6a1f1e1fbb4da38a56fa4ac2dfaf4ec019412e810ff140b8dd3c8fd763e94 | 2 | Jini/packages/core/src/contracts/hosted-mcp/config.ts:132 (SaveExternalMcpOAuthInput, 9), Jini/packages/core/src/contracts/site/cms-external-mcp.ts:132 (AdminExternalMcpOAuthInput, 9) |
| 971ab75b9a493a3d15cc35d132a8448c864e7482879c2ac9622bbbc2a61a01df | 2 | Jini/packages/chat/src/react/chat-cleanup/chat-cleanup.hooks.ts:28 (ChatCleanupCopy, 9), Tovu/apps/admin/src/components/AssistantDock/chat-cleanup-copy.ts:10 (ChatCleanupCopy, 9) |
| b00ad2c545ee298183d4adc3d2682f6fd752b31ac8e65297256a5c594428ca38 | 2 | Jini/packages/integrations/src/credentialed-http/sets/store.ts:394 (UpdateCredentialSetInput, 9), Tovu/apps/website/src/features/custom-credentials/store.ts:82 (UpdateCustomCredentialInput, 9) |
| c67fc5dbc73326978afed9fc74c2a919c0a0918f3d6951790a98070079cd195a | 2 | Jini/packages/core/src/contracts/site/daemon-tool-audit.ts:34 (ToolAttemptEvent, 9), Jini/packages/daemon/src/core/tool-audit.ts:14 (ToolAttemptEvent, 9) |
| daee28313f34fdd466b9e9ab3d2e3fd225c8da5a39cb3313b28c39cd98ea81e9 | 2 | Jini/packages/cms/src/admin-http/http/members.ts:29 (AdminMemberSource, 9), Jini/packages/cms/src/admin-http/http/members.ts:42 (AdminMemberResponse, 9) |
| ec02443442b2d65ac9c1b146fdcc8d95eea122d85bdb937743f0b1bb4fa12c58 | 2 | Jini/packages/agent-runtime/src/agent-protocol/pi-rpc/session.ts:25 (PiRpcSessionOptions, 9), Jini/packages/daemon/src/ports/agent-runtime-sessions.ts:170 (PiRpcSessionOptions, 9) |
| f7f27350be8bd78340314b20ec781f65b5b22392e847bb66c7272c97e5329918 | 2 | Jini/packages/core/src/contracts/site/host-node.ts:120 (PluginDiscoveryRecord, 9), Jini/packages/plugins/src/host/discovery-types.ts:13 (PluginDiscoveryRecord, 9) |
| fa3e326bead785ed8795abb8363669ab3eb7d50b739bdd5248b6d53210aacfb6 | 2 | Jini/packages/admin/src/security/host/hooks/use-other-credentials.hooks.ts:43 (OtherCredentialRowState, 9), Jini/packages/integrations/src/react/credentials/OtherCredentialsSection.hooks.tsx:6 (OtherCredentialRowState, 9) |
| 11ca34167bf73324ae12fc05495c63416dae604a9b1ff27ee46ac7ee62e6f434 | 2 | Jini/packages/core/src/contracts/site/platform-mail.ts:74 (MailSuppressionRemoval, 8), Jini/packages/platform/src/mail/activity/ports.ts:62 (MailSuppressionRemoval, 8) |
| 3044681c2b0958b6fbf2dbea8b7a1fee7ddb1d53ad468cd2041870df901be041 | 2 | Jini/packages/admin/src/screens/content-analysis/rules.ts:41 (ContentAnalysisReport, 8), Jini/packages/cms/src/seo/content-analysis/analyze-content.ts:57 (ContentAnalysisReport, 8) |
| 4413bb7e9d95fe9d09f91a369f9d7ff9130c7055702d4201720f32e996147c91 | 2 | Jini/packages/integrations/src/credentialed-http/sets/store.ts:312 (CreateCredentialSetInput, 8), Tovu/apps/website/src/features/custom-credentials/store.ts:63 (CreateCustomCredentialInput, 8) |
| 6423d1912a0232760041464ea62b2104c2100d0e7223dd56d9d0a9d040781b0e | 2 | Jini/packages/core/src/contracts/site/search.ts:28 (SearchDocument, 8), Jini/packages/search/src/contract.ts:49 (SearchDocument, 8) |
| 9bfafd14091474e2772e3a4b6b9b9d6e820c2992e0b519f605217f37cd4f08ba | 2 | Jini/packages/admin/src/screens/sites/sites-screen-ports.ts:84 (SitesListToolbarCopy, 8), Jini/packages/ui/src/features/site-card/SiteListToolbar.tsx:5 (SiteListToolbarCopy, 8) |
| c246418ab21c65adc86493f08ba9fb07b967b0fca63a4604a7b3597dfad3a126 | 2 | Jini/packages/agent-plugins/src/connect/credential-save-tool.ts:11 (CredentialSaveAdapters, 8), Jini/packages/core/src/contracts/site/agent-plugins-connect.ts:13 (CredentialSaveAdapters, 8) |
| cb47318b9ecf336465127178dd79f75ce9cf2fceecb7673b8e59e9a44af0e67d | 2 | Jini/packages/analytics/src/types.ts:78 (IngestBeacon, 8), Jini/packages/core/src/contracts/site/analytics.ts:31 (IngestBeacon, 8) |
| cbe31f032207f8e20811a64937bb0bad5f181762b2ed8c0850520a8e77537d4d | 2 | Jini/packages/core/src/contracts/site/admin-sites.ts:40 (AdminLocalSiteState, 8), Jini/packages/core/src/contracts/site/hooks-sites-port-hooks.ts:40 (AdminLocalSiteState, 8) |
| d6570819ea00ad39fda3a87139eaad856e2926b075e53d4060c1c5bcd6bc0fc9 | 2 | Jini/packages/core/src/contracts/site/secrets-credential-sets.ts:23 (VaultPutInput, 8), Jini/packages/platform/src/secrets/credential-sets/vault.service.ts:35 (VaultPutInput, 8) |
| 1882eb9c8963b7bb8d77b33faa836d1c3431dbc1e7387aaa7b0e31183d739900 | 2 | Jini/packages/core/src/contracts/site/search.ts:137 (SearchProviderContext, 7), Jini/packages/search/src/contract.ts:158 (SearchProviderContext, 7) |
| 1a5fe6d1e201ddf822126a7831ea05018ffc7090b25326c94cc312c67aaa1ead | 2 | Jini/packages/core/src/contracts/site/user-management.ts:53 (UserRecord, 7), Jini/packages/user-management/src/core/types.ts:58 (UserRecord, 7) |
| 218680a3b8b50bda81513471d79b1ad9a1d736b5e7b0bac15917e760092160b0 | 2 | Jini/packages/admin/src/screens/email/email-api.types.ts:184 (EmailTemplatePreview, 7), Jini/packages/platform/src/mail/email-template-operations.ts:88 (EmailTemplatePreview, 7) |
| 27999ea6b05aca43f36fc2eb2b7c1c9039814a9a947e1d3f7acd18bb52afa153 | 2 | Jini/packages/admin/src/react/kit-ui-types.ts:83 (SourceConfigPort, 7), Jini/packages/ui/src/features/source-config-list/ports.ts:25 (SourceConfigPort, 7) |
| 322aada49892b4368246f0dce8bb774df240f517b362ecfc6b5a6511889f9f63 | 2 | Jini/packages/cms/src/media/image-codec.ts:8 (ImageGeometry, 7), Jini/packages/core/src/contracts/site/cms-media.ts:153 (ImageGeometry, 7) |
| 3f9b67545e1ccb424618f798b2f7dafd3036903dc1d980d9952022face41e4b5 | 2 | Jini/packages/agentic/src/core/site-guide/types.ts:14 (GuideTopic, 7), Jini/packages/core/src/contracts/site/agentic-core.ts:34 (GuideTopic, 7) |
| 40624712049c80fdb97ae9362a14b375574d36cfed6687f3fce6dfca8cc81499 | 2 | Jini/packages/admin/src/shell/hooks/assistant-chats-port.hooks.ts:4 (AssistantConversation, 7), Jini/packages/chat/src/core/assistant-client/messages.ts:5 (AssistantConversation, 7) |
| 5088c75b9e3585daeb47ca382c5ae4a3bd8ca815848ad548adf89d30e9d7f838 | 2 | Jini/packages/core/src/contracts/site/host-node.ts:91 (PluginContributions, 7), Jini/packages/plugins/src/host/manifest-types.ts:86 (PluginContributions, 7) |
| 5bcd310c761671f8719deb7dcda4fb1ca96c125aee3b9051accad2af5dceae26 | 2 | Jini/packages/core/src/contracts/site/user-management.ts:102 (PolicyRecord, 7), Jini/packages/user-management/src/core/types.ts:107 (PolicyRecord, 7) |
| 700ee37a89a83054af9198d4302d8a00b8057c5762fc831d1ec6dfa8a01416bd | 2 | Jini/packages/core/src/contracts/site/user-management.ts:36 (PrincipalRecord, 7), Jini/packages/user-management/src/core/types.ts:41 (PrincipalRecord, 7) |
| 7fd9bb4f6157b51eada4b5d05feb0a63c449e834ca85d33ecddb8dd011f6c01d | 2 | Jini/packages/provider-plugins/src/charts-recharts/bar-chart.tsx:6 (BarChartProps, 7), Jini/packages/provider-plugins/src/charts-recharts/line-chart.tsx:7 (LineChartProps, 7) |
| 806606b14ce4f9f104a0a4aa1a0e5ffabc45502d07a7213e6c5ee3220e0441e1 | 2 | Jini/packages/cookie-consent/src/react/ConsentSettingsPanel.tsx:6 (ConsentAppearanceView, 7), Jini/packages/core/src/contracts/site/cookie-consent-react.ts:9 (ConsentAppearanceView, 7) |
| 948a76dba11da2f2071a8df49e1516837c94bdf5faa93416621aefe08224eef4 | 2 | Jini/packages/core/src/contracts/site/user-management-react.ts:44 (AdminPolicy, 7), Jini/packages/user-management/src/admin-http/http/users.ts:45 (AdminPolicyResponse, 7) |
| 95756aa20ff38162a0f373af64c07ad690c3d68ff71a380dbb620e95158c0b70 | 2 | Jini/packages/admin/src/screens/taxonomy/api/taxonomy-api.types.ts:13 (AdminTerm, 7), Jini/packages/cms/src/taxonomy/write-contracts.ts:22 (Term, 7) |
| 96f0e26e5cd4c91b56fde3f6195d329d334b6cec35297f71f523171a5544f196 | 2 | Jini/packages/admin/src/react/kit-ui-types.ts:77 (SourceConfigItem, 7), Jini/packages/ui/src/features/source-config-list/types.ts:94 (SourceConfigItem, 7) |
| a5e25e215c912e03b3e32e94b271fa73a1738891953326b565a541eae51e560f | 2 | Jini/packages/devops/src/static-export/site/site-exporter.ts:47 (ExportSiteOptions, 7), Tovu/apps/website/src/features/site-export/site-exporter.ts:32 (ExportSiteOptions, 7) |
| b37daf8d6bac0f1d9ac9bd4cd943ac226448daaf0b6a85f2fbe7fdc59c24ddd7 | 2 | Jini/packages/cms/src/admin-http/routes/database/restore-points.ts:10 (RestorePointListRow, 7), Jini/packages/db/src/tools/restore-points.ts:96 (RestorePointRecord, 7) |
| b4c4549ac347c665d4c4e532d4a923b60dc04f2fbb7a6f38f2835d3d17338288 | 2 | Jini/packages/agentic/src/core/page-navigation.ts:9 (AgentNavigationScreen, 7), Jini/packages/core/src/contracts/site/agentic.ts:14 (AgentNavigationScreen, 7) |
| bb6f890691c4824d24f5af41c418025020683866a130bc6563c16324370bf08f | 2 | Jini/packages/admin/src/react/kit-chat-component-types.ts:62 (KitChatPermissionsPort, 7), Jini/packages/chat/src/react/components/ChatSettingsDialog.hooks.ts:16 (ChatPermissionsPort, 7) |
| c72a1bf6f48526d4fcd2df8052dcf560f7b74a847321ad37a8a12e6f52ab2dfa | 2 | Jini/packages/admin/src/screens/assistant-settings/visitor-credential-form-port.ts:38 (ByokConfig, 7), Jini/packages/core/src/contracts/execution.ts:84 (ByokConfig, 7) |
| d7514f12ebcf58d577d0429464b6f944f6c45a9d95dbadaa664b0d6c75cf1e4d | 2 | Jini/packages/agent-plugins/src/admin-surfaces/surface-capabilities.ts:79 (AdminSurfaceConnections, 7), Jini/packages/core/src/contracts/site/agent-plugins-admin-surfaces.ts:162 (AdminSurfaceConnections, 7) |
| e68fd73076a20fa2857ab83284d48a0750ec53f4cca5d57bafe0afeee5f1d182 | 2 | Jini/packages/admin/src/deployment/api/deployment-api.types.ts:132 (AdminStaticPublishPreview, 7), Jini/packages/devops/src/deploy/react/hooks/use-static-publish.hooks.ts:44 (AdminStaticPublishPreview, 7) |
| f4f6f39d599e59ef632ecaf23d237298b7a0e6c55ccb5b5e2fef478c2860d477 | 2 | Jini/packages/admin/src/react/kit-ui-types.ts:114 (CursorPages, 7), Jini/packages/ui/src/features/panel-kit/fetch-query/use-cursor-pages.hooks.ts:27 (CursorPages, 7) |
| f97f2373e91f0be56889860f6de012afa27bb0f262a2ad3bb7e8df1e70b8496d | 2 | Jini/packages/core/src/contracts/site/search.ts:71 (SearchHit, 7), Jini/packages/search/src/contract.ts:92 (SearchHit, 7) |
| fa27d8e68de2ed358d9a46ba08bc6b6e7ac21b5fb2f6cea541eecd3272dc6cbe | 2 | Jini/packages/core/src/contracts/site/search.ts:50 (SearchQuery, 7), Jini/packages/search/src/contract.ts:71 (SearchQuery, 7) |
| 00f6fa74dc8b6af3cc66cdf3e0aabfdf684eeccf60bc23efa998fe7feffd0c24 | 2 | Jini/packages/core/src/contracts/site/admin-sites.ts:105 (AdminSiteActivation, 6), Jini/packages/core/src/contracts/site/hooks-sites-port-hooks.ts:97 (AdminSiteActivation, 6) |
| 0136655ae4ffbd6081a990e06af8c1d4e625abd533326e1f4a5339a11a5010a2 | 2 | Jini/packages/admin/src/deployment/api/deployment-api.types.ts:58 (AdminPublishTargetField, 6), Jini/packages/devops/src/deploy/react/rules.ts:5 (AdminPublishTargetField, 6) |
| 050218050501f38d973b1932dcb6716895f24e81e1a327da84a38559b4cccb1f | 2 | Jini/packages/admin/src/react/kit-ui-types.ts:18 (SettingsSliceOptions, 6), Jini/packages/ui/src/features/panel-kit/hooks/settings-slice.helpers.ts:20 (SettingsSliceOptions, 6) |
| 07d6bf0ec2f10321bd1e9d8b298e4d2482e0a2deae8ac6bf323b58a5158cf7bf | 2 | Jini/packages/core/src/contracts/site/admin-sites.ts:10 (AdminSiteListEntry, 6), Jini/packages/core/src/contracts/site/hooks-sites-port-hooks.ts:10 (AdminSiteListEntry, 6) |
| 081582dd284b4aa1d50df4d179a8ad749a2bba8c20ff5403ead8133b4b8b6c2b | 2 | Jini/packages/core/src/contracts/site/user-management.ts:121 (PolicyPermissionRecord, 6), Jini/packages/user-management/src/core/types.ts:126 (PolicyPermissionRecord, 6) |
| 0b26da54539faa3400fa3ec28719d4b4694ed7fb11674d060ba00920790a141c | 2 | Tovu/apps/admin/src/features/themes/api/held-back-themes-api.ts:14 (HeldBackTheme, 6), Tovu/apps/website/src/features/theme/held-back-themes.ts:25 (HeldBackTheme, 6) |
| 0bbe5e7c779f5f8f760fa1fd0704ee690550e4b1ef66a581ccbb5919e1310ec8 | 2 | Jini/packages/admin/src/screens/email/email-api.types.ts:170 (EmailTemplateSummary, 6), Jini/packages/platform/src/mail/email-template-operations.ts:73 (EmailTemplateSummary, 6) |
| 0cdab943e223b3dd9173ea4c0a5fa6a74491ebc29bca85fa92cd19f93f002a20 | 2 | Jini/packages/user-management/src/admin-http/owner/mfa-routes.ts:49 (OwnerMfaRoute, 6), Jini/packages/user-management/src/admin-http/owner/recovery-routes.ts:50 (OwnerRecoveryRoute, 6) |
| 0fa8d1226549d86df0b897b1ab6a571913550265e3e2efe99915716397d96806 | 2 | Jini/packages/admin/src/core/manifest/types.ts:80 (AdminNavEntry, 6), Jini/packages/core/src/contracts/site/nav.ts:11 (AdminNavEntry, 6) |
| 3442020121b1a8129f7400cf3377ca0697b6b674778a6ca939155394b27b9928 | 2 | Jini/packages/admin/src/react/kit.tsx:366 (AdminTheme, 6), Jini/packages/ui/src/core/theme/types.ts:16 (AdminTheme, 6) |
| 3770fc9dfd9706686cc7b8f44d4844f02ee07d3c9521920049d48d98c0a64f39 | 2 | Jini/packages/artifacts/src/text-suppression.ts:34 (ArtifactTextSuppressorStats, 6), Jini/packages/core/src/text/tagged-text-suppression.ts:31 (ArtifactTextSuppressorStats, 6) |
| 3c2b7f08c10592d334f9a679f7773c526e76421e1daaf20ca0fb98fc2013ab9a | 2 | Jini/packages/admin/src/react/kit-media-providers.ts:22 (MediaProviderCredentials, 6), Jini/packages/ui/src/features/media-providers/types.ts:37 (MediaProviderCredentials, 6) |
| 51c64724c5c31de9379c9cb2c7a5f9eb13ef1fd26dcc1d446cceee09d2ed27a1 | 2 | Jini/packages/admin/src/deployment/api/deployment-api.types.ts:72 (AdminPublishTargetCredentialSpec, 6), Jini/packages/devops/src/deploy/react/rules.ts:6 (AdminPublishTargetCredentialSpec, 6) |
| 596eb98fe980d7af62b21ec8a1ea5530b4458ef8d6de8e03da290c72a86ec27b | 2 | Jini/packages/agent-plugins/src/admin-surfaces/surface-capabilities.ts:51 (AdminSurfaceConnectionStatus, 6), Jini/packages/core/src/contracts/site/agent-plugins-admin-surfaces.ts:134 (AdminSurfaceConnectionStatus, 6) |
| 5ad5c59160ee43ee03e79c7b50b8e93dd3122e989d8dc012ee0bb9014ad1bd66 | 2 | Jini/packages/admin/src/screens/comments/api/comments-api.types.ts:35 (CommentsSettings, 6), Jini/packages/cms/src/comments/types.ts:157 (CommentsSettings, 6) |
| 5e4a63faf34761d2999be8494b54ffcd212dea3255833bfbb2f591ab20f49cde | 2 | Jini/packages/cms/src/media/blob-store.selection.ts:26 (MediaStoreEnvDeclaration, 6), Jini/packages/platform/src/object-store/descriptors.ts:10 (ObjectStoreEnvDeclaration, 6) |
| 610128f31d8f62455a0bcca6ffcbeec1267e9b9618c8881a55af7f77e7587231 | 2 | Jini/packages/core/src/contracts/site/secrets-credential-sets.ts:41 (VaultCopyInput, 6), Jini/packages/platform/src/secrets/credential-sets/vault.service.ts:53 (VaultCopyInput, 6) |
| 62c1c10c47925d8269887e3e03373515699485e34088e393449c4602c7664535 | 2 | Jini/packages/ui/src/react/components/CompactToggle.tsx:8 (CompactToggleProps, 6), Jini/packages/ui/src/react/components/ToggleRow.tsx:7 (ToggleRowProps, 6) |
| 634eb34771a1e12e7b1479256c3ef6147195047e45301039c083174fe2af84e6 | 2 | Jini/packages/user-management/src/newsletter/hooks.ts:17 (RecipientFilterContext, 6), Jini/packages/user-management/src/newsletter/types.ts:362 (RecipientFilterContext, 6) |
| 661e424f6fa5296c18343d12f8887f8728ad4f9a926be6665980a2a041d88ffb | 2 | Jini/packages/cms/src/publish/content/ui/sections.ts:11 (PublishSection, 6), Jini/packages/core/src/contracts/site/ui-sections.ts:13 (PublishSection, 6) |
| 6f594d88a32a15682a3e3e8d3ac492617acebf46c0570b42e922bba33f915e78 | 2 | Jini/packages/cms/src/redirects/ports.ts:198 (SlugChangeCaptureInput, 6), Jini/packages/cms/src/routing/types.ts:158 (SlugChangeCaptureInput, 6) |
| 71222e4ccb8d117f8a41c804d53d01a7afbf7db13e31033d1d3b5cfbb6f71619 | 2 | Jini/packages/agent-runtime/src/providers/oauth-provider.ts:33 (OAuthPkceProviderConfig, 6), Jini/packages/provider-plugins/src/xai/oauth-port.ts:7 (OAuthPkceProviderConfig, 6) |
| 784cd312812363f772cc21571b520b2e5c1f74de3739fd114989ec5d25432c5e | 2 | Jini/packages/cms/src/publish/content/peer-registry.ts:94 (PublishContentPeerSummary, 6), Jini/packages/core/src/contracts/site/cms-publish-content.ts:111 (PublishContentPeerView, 6) |
| 871b02b0e6dc039ab6b89ae30127a7062719cea811abf932937d6ac1f285be5f | 2 | Jini/packages/cms/src/media/image-codec.ts:3 (ImageMetadata, 6), Jini/packages/core/src/contracts/site/cms-media.ts:148 (ImageMetadata, 6) |
| 90ca34cadefa40fbf5b7f9cef4c66a6402ade0d69fdc943850797881546eeaf1 | 2 | Jini/packages/core/src/contracts/site/host-node.ts:20 (BrowserProviderDeclaration, 6), Jini/packages/plugins/src/host/manifest-types.ts:5 (BrowserProviderDeclaration, 6) |
| 95ab9aa2d890c32751aed4ee06fa7b8bf0e21f5167b1ca7d3d5829d2f9ea1e23 | 2 | Jini/packages/admin/src/screens/taxonomy/api/taxonomy-api.types.ts:4 (AdminTaxonomy, 6), Jini/packages/cms/src/taxonomy/write-contracts.ts:13 (Taxonomy, 6) |
| a0aaaa295f58600c19c9f3a547f02a47be59ab8b22b50a7001344fd64d99cdfc | 2 | Jini/packages/agent-runtime/src/providers/oauth-tokens.ts:25 (StoredOAuthToken, 6), Jini/packages/provider-plugins/src/xai/oauth-port.ts:30 (StoredOAuthToken, 6) |
| a0fc2672b69dfa1d263b1fced369abbb7e2c28cd56316f3834cf421c33df1bcf | 2 | Jini/packages/admin/src/deployment/api/deployment-api.types.ts:117 (AdminPublishRunSnapshot, 6), Jini/packages/devops/src/deploy/react/hooks/use-static-publish.hooks.ts:29 (AdminPublishRunSnapshot, 6) |
| aa0ad006043bc15fcb097084fd84dffd84b74aad1928d1b8887ac5c767c3d6d4 | 2 | Jini/packages/admin/src/screens/sites/sites-port.hooks.ts:15 (SitesPort, 6), Jini/packages/core/src/contracts/site/hooks-sites-port-hooks.ts:116 (SitesPort, 6) |
| ae6953ab1289a1aa2c4c6479bc272b54309d3271bedfedb4f2787978e2ea967e | 2 | Jini/packages/agentic/src/core/dom/model-context.ts:34 (AgentModelContextToolRegistration, 6), Jini/packages/chat/src/react/surfaces.tsx:28 (AgentModelContextToolRegistration, 6) |
| cc64e311d145039b83d23ba6c66273275b42f8628bc23427d1219319e774c7ef | 2 | Jini/packages/cms/src/forms/ports.ts:9 (FormDefinitionRepoPort, 6), Jini/packages/core/src/contracts/site/cms-forms.ts:159 (FormDefinitionRepoPort, 6) |
| cd9851693b626dd02b403efc5f751e9f106809cf26e2346761e30c3c4cba0142 | 2 | Jini/packages/ui/src/react/components/CustomSelect.tsx:214 (UseCustomSelectParams, 6), Jini/packages/ui/src/react/components/CustomSelect.types.ts:44 (UseCustomSelectParams, 6) |
| cfbc310bb0b18f9f843df2cabea71f2e041829bd4d12d3e4dd769525de9f237c | 2 | Jini/packages/devops/src/backup/site/sources.ts:71 (ReviewedFile, 6), Jini/packages/platform/src/fs/reviewed-file.ts:6 (ReviewedFile, 6) |
| d4d6b48a0a6102ba57bab7f86965ac830147308a1d00c1e034bbf88b76ee3344 | 2 | Jini/packages/core/src/contracts/site/user-management-server.ts:71 (MfaStore, 6), Jini/packages/user-management/src/server/mfa/ports.ts:12 (MfaStore, 6) |
| d5ce597102109876f2a131f51de19b38ac12e1b6579bbab39277d7dd821d3377 | 2 | Jini/packages/admin/src/screens/widgets/api/widgets-api.types.ts:30 (AdminWidgetPlacement, 6), Jini/packages/admin/src/widgets/models.ts:24 (AdminWidgetPlacement, 6) |
| d6f6fa1fc6cfe07a943bcbf2dcdcadafe6368c53472196c67ad4ae1115de0492 | 2 | Jini/packages/devops/src/source-control/contracts.ts:23 (SourceControlHostFacts, 6), Jini/packages/devops/src/source-control/site/provider-module.ts:129 (SourceControlHostFacts, 6) |
| e5a895c46414263669456cec2f6a2b1128908bfde08cc8e565e4615ad995255d | 2 | Jini/packages/admin/src/react/kit-ui-types.ts:73 (SourceFieldSpec, 6), Jini/packages/ui/src/features/source-config-list/types.ts:45 (SourceFieldSpec, 6) |
| f05e65d629810502cdcffda7c438a3079cfcf1b0e36f3163c6d5a87ff57e1f9d | 2 | Jini/packages/admin/src/security/api/security-api.types.ts:149 (AdminCredentialCopySource, 6), Jini/packages/core/src/contracts/site/api-security-api-types.ts:155 (AdminCredentialCopySource, 6) |
| ff5f7e856a901a5cb6082f64731918f80e5524d39dd58bb0c40c814747500503 | 2 | Jini/packages/core/src/contracts/site/agent-runtime.ts:71 (AgentDiagnostic, 6), Jini/packages/protocol/src/agent-catalog.ts:122 (AgentDiagnostic, 6) |
| 00eafcdd3e71c511a8e97150e64bcece4e49a0eb7d087461e5a2b9c32933e5fd | 2 | Jini/packages/cms/src/media/ports.ts:32 (MediaRepoPort, 5), Jini/packages/core/src/contracts/site/cms-media.ts:109 (MediaRepoPort, 5) |
| 09b5cf3717fb131ac76d09d86796d81612e5bfd3fc5c87114ec8a745faf5316e | 2 | Jini/packages/agent-runtime/src/agent-protocol/acp/session-types.ts:22 (AcpPermissionRequest, 5), Jini/packages/daemon/src/ports/agent-runtime-sessions.ts:77 (AcpPermissionRequest, 5) |
| 0a2a171c8900d63f28324a80edad74cd777ffc2cd3b199832d247cd508d9205c | 2 | Jini/packages/admin/src/react/kit-chat-types.ts:52 (RunHandlers, 5), Jini/packages/chat/src/core/transport.ts:33 (RunHandlers, 5) |
| 0aaffcd85cd253663720aad665d5d4265ee16ac4501dc12b96d3b1e79af69212 | 2 | Jini/packages/cms/src/admin-http/routes/database/timeline.ts:17 (DatabaseTimelineRow, 5), Jini/packages/db/src/tools/timeline.ts:22 (LedgerRow, 5) |
| 15bba570cc94ac0e5ba476b452ba47d91ca9971448d747af11fbd5ef53841291 | 2 | Jini/packages/platform/src/mail/mail-status.ts:8 (MailProviderControl, 5), Jini/packages/user-management/src/mail/status/provider-operations.ts:4 (MailProviderControl, 5) |
| 1669e30127db17fa5962d8efedce39c758194a76b42fcb4994c30312d52ba21e | 2 | Jini/packages/core/src/contracts/site/platform-mail.ts:66 (MailSuppressionEntry, 5), Jini/packages/platform/src/mail/activity/ports.ts:54 (MailSuppressionEntry, 5) |
| 1e7848164e240eec611fdb7e57a64b3c4a7b6f6c84bf42e4dad455996bbddc68 | 2 | Jini/packages/core/src/contracts/site/daemon-http.ts:43 (PendingAttachmentSummary, 5), Jini/packages/daemon/src/http/attachment-records.ts:32 (PendingAttachmentSummary, 5) |
| 1f78dd70c1695b24dd02777917b2e0c802c17014a251a3737eccf7b020a2b0d4 | 2 | Jini/packages/cms/src/navigation/menu-service.ts:559 (AssignLocationDeps, 5), Jini/packages/cms/src/navigation/menu-service.ts:695 (DeleteMenuDeps, 5) |
| 22028c1a1255aef3e655fbd8dddfbd01bf8f4073c549937e65dd82ff3d7b9212 | 2 | Jini/packages/agent-runtime/src/providers/pkce.ts:44 (OAuthTokenResponse, 5), Jini/packages/provider-plugins/src/xai/oauth-port.ts:18 (OAuthTokenResponse, 5) |
| 249cf6f61e5c2e2da938c0c812c5fd0764129c220ad3244cb82adec1350418ea | 2 | Jini/packages/agentic/src/core/page-publication.ts:3 (PublishedPageElement, 5), Jini/packages/core/src/contracts/site/agentic-core.ts:11 (PublishedPageElement, 5) |
| 29166e82e12863f2a02d44b0d8457a8f48180af95778c212999796ef6c0a3cb6 | 2 | Jini/packages/admin/src/react/kit-chat-types.ts:61 (FeedbackChange, 5), Jini/packages/chat/src/core/transport.ts:111 (FeedbackChange, 5) |
| 29c42e1fa6f5544e23c39b513e8dce85b644a00fe418cc99a7467fe57cfa4418 | 2 | Jini/packages/admin/src/react/kit-chat-types.ts:86 (ChatPaneAgentOption, 5), Jini/packages/chat/src/react/features/chat-pane/types.ts:26 (ChatPaneAgentOption, 5) |
| 33c6e8d8573dec3de1f3537b36d3cf23aad94c89e13a7d8b7eef3d7bfadb24c9 | 2 | Jini/packages/cms/src/content-types/lifecycle-dispatch.ts:38 (LifecycleDispatchInput, 5), Jini/packages/cms/src/content-types/lifecycle.ts:34 (LifecycleTransitionInput, 5) |
| 3ae7a520e3e3cc5a9db5518d8c4b78f6282f230413bf4d0d94da2c4df4611071 | 2 | Jini/packages/analytics/src/types.ts:65 (UtmParams, 5), Jini/packages/core/src/contracts/site/analytics.ts:18 (UtmParams, 5) |
| 3b946e3a9e226eb42ba2fb8334a5f0b28a1ecc1c1acf763e15272c448ef1a8e4 | 2 | Jini/packages/core/src/contracts/site/user-management.ts:205 (PolicyRepoPort, 5), Jini/packages/user-management/src/core/ports.ts:86 (PolicyRepoPort, 5) |
| 3fc6e9c34b5b92b464e7fe638933500aa14fdafc40bb374817c2a278fb28b513 | 2 | Jini/packages/core/src/contracts/site/user-management.ts:177 (SessionRepoPort, 5), Jini/packages/user-management/src/core/ports.ts:58 (SessionRepoPort, 5) |
| 4630a7c20f9986b6a52e32576b46007b1d870614d8b8e4d682cbca3b6247cc34 | 2 | Jini/packages/core/src/contracts/site/user-management-server.ts:64 (MfaPending, 5), Jini/packages/user-management/src/server/mfa/ports.ts:5 (MfaPending, 5) |
| 47a83aa241c31a613c53dbc388b8597051d8dd18548dce533b18c035640ab8e5 | 2 | Jini/packages/core/src/contracts/site/user-management.ts:191 (RoleRepoPort, 5), Jini/packages/user-management/src/core/ports.ts:72 (RoleRepoPort, 5) |
| 4ddd1243ddf215a0842fcd17b11294d166ee825a8bc698ead3035d8c3f732f3d | 2 | Jini/packages/admin/src/screens/widgets/api/widgets-api.types.ts:39 (AdminWidgetArea, 5), Jini/packages/admin/src/widgets/models.ts:32 (AdminWidgetArea, 5) |
| 56ce5601acff862dad670373c5c0ed173d6502e9a2fa91f3aa2b67c4367cd785 | 2 | Jini/packages/admin/src/security/api/security-api.types.ts:159 (AdminCredentialCopyResult, 5), Jini/packages/core/src/contracts/site/api-security-api-types.ts:165 (AdminCredentialCopyResult, 5) |
| 56efb98d7ead29feebffa2bcc3825b531cf72d7f9aa93e2883594278ccefaee8 | 2 | Jini/packages/agent-plugins/src/lifecycle/mail/catalog.ts:11 (MailProviderCatalog, 5), Jini/packages/core/src/contracts/mail/engine-contracts.ts:94 (MailProviderCatalog, 5) |
| 57a727b440ff8183ed26234bd38ab9aade4d0ce1c686a3662d64a86d07b0df73 | 2 | Jini/packages/admin/src/shell/lib/agent-screen-context.ts:19 (AgentScreenEntry, 5), Tovu/apps/website/src/assistant/run-page-context.ts:20 (RunPageContextEntry, 5) |
| 5818e8f8e3af96576a88ee70f659aa03a3d1562ae9351abe36651a0e6e49e2e9 | 2 | Jini/packages/admin/src/react/kit.tsx:282 (PanelPosition, 5), Jini/packages/ui/src/features/admin-widgets/components/Select/Select.hooks.tsx:38 (PanelPosition, 5) |
| 586044e19538ebd35f6a82c42dde76010b821f5253c4814476b83300144bc4b6 | 2 | Jini/packages/cms/src/public-http/routes/publish-trust/handshake.ts:58 (PublishTrustChallengeResponse, 5), Jini/packages/cms/src/publish/trust/challenge.ts:61 (PublishChallengeResponse, 5) |
| 5b64555a3aa84f2ffae1004d5a78529022a025ed7c96ca113ec3043409f69b1d | 2 | Jini/packages/admin/src/react/kit-chat-types.ts:63 (ChatTransport, 5), Jini/packages/chat/src/core/transport.ts:97 (ChatTransport, 5) |
| 5ea3c5c64b2d276b77df31c97539c87d9e80d89201297779820e7be05cb1d4f5 | 2 | Jini/packages/admin/src/react/kit-chat-types.ts:146 (ExtEventRendererRegistry, 5), Jini/packages/chat/src/react/ext-event-renderer-registry.ts:112 (ExtEventRendererRegistry, 5) |
| 608b6a4a017e30baa6a87686494e68770036674d5a08bea5275b96f662ecd979 | 2 | Jini/packages/core/src/contracts/site/platform-mail.ts:120 (MailSuppressionDeps, 5), Jini/packages/platform/src/mail/activity/suppressions.ts:18 (MailSuppressionDeps, 5) |
| 64cb9db0c8fc101a624f034f11daa8596b8f2045c3dab3f52ecd7b36640c4d27 | 2 | Jini/packages/cms/src/navigation/menu-service.ts:307 (CreateMenuDeps, 5), Jini/packages/cms/src/navigation/menu-service.ts:404 (UpdateMenuTreeDeps, 5) |
| 708683fcf2bbc17105ae3641499fb3de0df380785637075ab9c55196f25db163 | 2 | Jini/packages/core/src/contracts/site/platform-mail.ts:38 (MailFeedbackRecord, 5), Jini/packages/platform/src/mail/activity/ports.ts:26 (MailFeedbackRecord, 5) |
| 7190d07af924a9b0a9de417bf1876c6f14a8fcfefce079023e705b123e24fb98 | 2 | Jini/packages/agent-runtime/src/providers/connection-guard.ts:183 (PinnedFetchInit, 5), Jini/packages/core/src/contracts/agents/provider-ports.ts:32 (PinnedFetchInit, 5) |
| 74ae9c64573cfa5d82839defbb169ac2b77c4c6db9a84571e139b07c54ce2ad9 | 2 | Jini/packages/cms/src/navigation/types.ts:109 (NavItemAttrs, 5), Jini/packages/core/src/contracts/site/cms-menus.ts:47 (AdminMenuAttrsDto, 5) |
| 796f310b2211a7d04e8dcce6f847a61d03fc7920c27cd01c9d0e31ee413b9663 | 2 | Jini/packages/ui/src/features/memory/types.ts:65 (UpsertMemoryRequest, 5), Jini/packages/ui/src/features/memory/types.ts:82 (DraftEntry, 5) |
| 7a7a3f5d24d6bf5b2d5c80f22d692bbb8259c8206ba6b5292d43fa12b59ba39e | 2 | Jini/packages/admin/src/react/kit.tsx:210 (PreviewModalSidebar, 5), Jini/packages/ui/src/renderers/preview-modal-shell/react/components/PreviewModalShell.tsx:36 (PreviewModalSidebar, 5) |
| 89777d654d267f86751e88dae38294f38ed55b1bf2387c072f8cbef7c14b38fa | 2 | Jini/packages/admin/src/screens/settings/external-mcp-drift-types.ts:90 (AdmissionDriftConnection, 5), Jini/packages/mcp/src/react/external-mcp/hooks/use-external-mcp-admissions.hooks.ts:19 (AdmissionDriftConnection, 5) |
| 8df358ae6279f180a8850297298f63e63af072a14f2c0fd8151e4d09af686e64 | 2 | Jini/packages/admin/src/screens/storage/api/screenshot-cleanup-api.ts:7 (ScreenshotCleanupPreview, 5), Jini/packages/integrations/src/web-screenshot/capture-retention.ts:34 (CaptureRetentionPreview, 5) |
| 8e0c97302ab7a154dc16ed4d720b34d303ef72d3463b6d9bb635ba7f124bd031 | 2 | Jini/packages/admin/src/react/kit.tsx:80 (TabItem, 5), Jini/packages/ui-kit/src/react/types.ts:54 (TabItem, 5) |
| 90452a64b6ab7f2e3b76257e97cfbf462f989f06edf0d8af393cafaacd143765 | 2 | Jini/packages/core/src/contracts/site/assistant-mcp-services.ts:10 (ConversationToolApprovalKey, 5), Jini/packages/mcp/src/federation/tool-approvals.ts:93 (ConversationToolApprovalKey, 5) |
| 9122ec361af8c1a9cf1c5a633b3f1a65ada0835bd62bb831f852a5454ce5fb7d | 2 | Jini/packages/admin/src/react/kit-chat-types.ts:187 (SaveFailureInput, 5), Jini/packages/chat/src/react/hooks/assistant-chats-contracts.ts:95 (SaveFailureInput, 5) |
| 9a31ad9e6be071f1333f10985adc1d0e7088cd195aaee99a9b17c2dfa57538d9 | 2 | Tovu/apps/desktop/src/project-ipc.types.ts:70 (RegistryRow, 5), Tovu/apps/desktop/src/site-child-registry.ts:87 (SiteProcessRow, 5) |
| 9b2932215868889475b6b7da067daeee28ab64df424fd34ed2acf4cc997ac4a4 | 2 | Jini/packages/core/src/contracts/site/user-management.ts:86 (RoleRecord, 5), Jini/packages/user-management/src/core/types.ts:91 (RoleRecord, 5) |
| 9c40f999efda312848a7529ab462965eaed24515e04b9fd58a91794e0fb37a39 | 2 | Jini/packages/admin/src/shell/lib/visitor-tools.ts:24 (VisitorToolsView, 5), Jini/packages/core/src/contracts/site/api-ai-assistant-api-types.ts:133 (VisitorToolsView, 5) |
| 9e7a8a5669a3d3a89be9de45aac4b2133d296397dcb8af39637271e88eb781e1 | 2 | Jini/packages/admin/src/screens/widgets/api/widgets-api.types.ts:47 (AdminWidgetRegionBinding, 5), Jini/packages/admin/src/widgets/models.ts:39 (AdminWidgetRegionBinding, 5) |
| a21884ba59cda69ba27352318e30167288f1b8056f825cf14931b97ae62b3ca2 | 2 | Jini/packages/core/src/contracts/site/user-management.ts:165 (UserRepoPort, 5), Jini/packages/user-management/src/core/ports.ts:42 (UserRepoPort, 5) |
| a4079bfc30501885ac2621d3436746360fa84f4f2db4344eb061110b5c8d39c6 | 2 | Jini/packages/artifacts/src/text-suppression.ts:26 (ArtifactTextSuppressor, 5), Jini/packages/core/src/text/tagged-text-suppression.ts:17 (ArtifactTextSuppressor, 5) |
| ae7d6cf1ba427b62b417ec29f96f53813fcbfec27a56350f34fe27cc84ee19a5 | 2 | Jini/packages/admin/src/screens/settings/external-mcp-drift-types.ts:110 (SavedConnectionIntent, 5), Jini/packages/mcp/src/react/external-mcp/hooks/use-external-mcp-admissions.hooks.ts:28 (SavedConnectionIntent, 5) |
| af5b99e412d1e755360bf1c53442e946bc34121e406b6997fd437f2dfbc71bee | 2 | Jini/packages/diagnostics/src/observability/delivery.ts:2 (ProviderTelemetryReport, 5), Jini/packages/provider-plugins/src/telemetry-reporter.ts:3 (ProviderTelemetryReport, 5) |
| b1b71ffdae186490d91915b0a5bb8b2ec0d36e054a6d7861d1c1facfa1701043 | 2 | Jini/packages/admin/src/react/kit.tsx:408 (FailureChannel, 5), Jini/packages/ui/src/features/panel-kit/failure-channel.ts:4 (FailureChannel, 5) |
| c37129d9198da54a7cf9aef1c48ca5d35a55348e54b3d08165cc413202b9b3ec | 2 | Jini/packages/user-management/src/react/users/Users.tsx:202 (UserManageController, 5), Jini/packages/user-management/src/react/users/UsersTable.tsx:40 (UserManageController, 5) |
| d0b20b6c27c6128033b353d123aa0e86bc5dd0328e23a844f3b3bbc28c41923e | 2 | Jini/packages/admin/src/react/kit.tsx:103 (WidgetSelectOption, 5), Jini/packages/ui/src/features/admin-widgets/components/Select/Select.hooks.tsx:19 (SelectOption, 5) |
| d511569e31c408f067ffba9489699d0536796e283ae853706bb22ab55beb46ac | 2 | Jini/packages/agent-plugins/src/lifecycle/ports.ts:22 (AgentPluginProcessPort, 5), Jini/packages/node-adapters/src/agent-plugins.ts:18 (AgentPluginProcessPort, 5) |
| d5e7c0eee194b63479ef97ba9bf4315344428889f3a811102b2345c8ab67b392 | 2 | Jini/packages/cms/src/public-http/routes/site/feed.ts:6 (FeedRouteDeps, 5), Jini/packages/cms/src/public-http/routes/site/llms.ts:6 (LlmsTxtRouteDeps, 5) |
| dac0bceed2ea5dcbc137505c97a081c1e86354ca1b5a98b607dd39dbb97c9166 | 2 | Jini/packages/core/src/contracts/site/user-management-react.ts:35 (AdminRole, 5), Jini/packages/user-management/src/admin-http/http/users.ts:35 (AdminRoleResponse, 5) |
| e2e5cf1237dfc33aae1ffc298f342497019f3a3d35e0c7f1dc0323f6f215bcf6 | 2 | Jini/packages/daemon/src/host/conversation-store.ts:6 (ConversationSummary, 5), Tovu/apps/desktop/src/contracts/workspace-conversations.ts:19 (WorkspaceConversationSummary, 5) |
| e8278ca977b1008509c786d607cb610e03bf4f8c923803efc1eec00a032476e8 | 2 | Jini/packages/agent-runtime/src/agent-protocol/acp/session-params.ts:14 (AcpMcpServerInput, 5), Jini/packages/daemon/src/ports/agent-runtime-sessions.ts:55 (AcpMcpServerInput, 5) |
| f43dc20c57607e3056f617f1357797c496ca8e64fc0390274327d69bbe08ccbb | 2 | Jini/packages/admin/src/react/kit.tsx:118 (CanvasStyling, 5), Jini/packages/ui/src/features/html-editor/canvas-style.ts:37 (CanvasStyling, 5) |
| f4e81c1990330fc121be425247315e5594ed400d3ea774aa80e3e4a5f7d627c2 | 2 | Jini/packages/cms/src/redirects/ports.ts:178 (RouteResolveContext, 5), Jini/packages/cms/src/routing/types.ts:94 (RouteResolveContext, 5) |
| f535934f65fd2397416e9ce17e0a1d033f6dad88ed26fc9b86304b38c550bc75 | 2 | Jini/packages/admin/src/shell/components/WidgetConfigFields/HtmlAttributeRows.hooks.ts:15 (HtmlAttributeRowsController, 5), Jini/packages/cms/src/react/widgets/WidgetConfigFields/HtmlAttributeRows.tsx:20 (HtmlAttributeRowsController, 5) |
| fe928e24779b333a932c0f43d492ee55e18dd7867a9f1896d2093e8b83e8133c | 2 | Jini/packages/core/src/contracts/site/search.ts:89 (SearchCapabilities, 5), Jini/packages/search/src/contract.ts:110 (SearchCapabilities, 5) |
| 01f6d2ff34073f19df27c7581f9903906d85e016eec86d987b2f6bbe8009b360 | 2 | Jini/packages/chat/src/react/chat-cleanup/chat-cleanup.hooks.ts:23 (ChatCleanupPreview, 4), Tovu/apps/admin/src/lib/assistant-chats.ts:109 (ChatCleanupPreview, 4) |
| 05cd96751d2d9547cf7ccfe363a21ec7068183868b82bf423e451047586b81a3 | 2 | Jini/packages/ui/src/features/panel-kit/hooks/use-async-action.hooks.ts:5 (AsyncActionState, 4), Jini/packages/user-management/src/react/kit.tsx:37 (AsyncActionState, 4) |
| 074c9e0b08c8ee2b04d263138df37de6e82dbb0dd345967896f9861a2669e541 | 2 | Jini/packages/admin/src/react/kit-ui-types.ts:99 (MemoryEntrySummary, 4), Jini/packages/ui/src/features/memory/types.ts:20 (MemoryEntrySummary, 4) |
| 0f82e9eaea64f258d810e3a50628c67e178c183e140cc2f1c3e79798c7f60877 | 2 | Jini/packages/agent-plugins/src/lifecycle/tools/capabilities.ts:25 (AgentPluginHttpOptions, 4), Jini/packages/integrations/src/api-connections/host-ports.ts:28 (ApiConnectionHttpOptions, 4) |
| 126b54cb004d2c73e8430259e1824daa32557ea6dbf704c4b76a20107c6318bc | 2 | Jini/packages/core/src/contracts/site/events-outbox.ts:24 (OutboxRetryPolicy, 4), Jini/packages/infra/src/events/outbox/ports.ts:89 (OutboxRetryPolicy, 4) |
| 13acf27cf0857e3e6f91a787beb5017c6629fd1f6a757848a8c12078a1c37f40 | 2 | Jini/packages/core/src/contracts/site/protocol-mcp-ui.ts:26 (UIResourceContent, 4), Jini/packages/protocol/src/mcp-ui-resource.ts:114 (UIResourceContent, 4) |
| 165c4598acfe71091ba1e7afc74d5830015adf8d3c539615488df92d6c295c9b | 2 | Jini/packages/agent-runtime/src/providers/connection-guard.ts:55 (BaseUrlValidationResult, 4), Jini/packages/core/src/contracts/agents/provider-ports.ts:11 (BaseUrlValidationResult, 4) |
| 16ca44bed7d7c5d4f72cd8df2cde3f8c3de76345022001e726a5a19a6955f834 | 2 | Jini/packages/mcp/src/federation/approvals/revocation.ts:22 (FederatedConnectionRefusal, 4), Jini/packages/mcp/src/federation/hosted/revocation.ts:35 (ExternalMcpRevocationMessageInput, 4) |
| 1c0405507cfb6a47f1b89075b1cc1d704235bb07291213cc7d410115cf102ecc | 2 | Jini/packages/db/src/tools/destination-port.ts:13 (DatabaseDestinationStorePort, 4), Jini/packages/db/src/transfer/destination-store.ts:18 (DatabaseDestinationStorePort, 4) |
| 1f97d8fb21ab0c82e8977ca956fe7680096f44ab398520f6c1c07573d71550b6 | 2 | Jini/packages/cms/src/forms/tool-handlers.types.ts:50 (FormsToolDeliveryStatusRow, 4), Jini/packages/core/src/contracts/headless/form-delivery-status.ts:11 (FormDeliveryStatusRow, 4) |
| 2484df0888fa9a7015a34b5b119b1ffef18689c3642d52623027452e6309d9d9 | 2 | Jini/packages/core/src/contracts/site/host-node.ts:167 (PluginPackageFile, 4), Jini/packages/plugins/src/host/node/package-files.ts:58 (PluginPackageFile, 4) |
| 26419d6f6488bed8f0e59cd3d7283e483aa9b2655530cfe043b8c3aeb6531618 | 2 | Jini/packages/admin/src/react/kit-chat-types.ts:107 (ChatPaneRuntimeAccess, 4), Jini/packages/chat/src/react/features/chat-pane/types.ts:87 (ChatPaneRuntimeAccess, 4) |
| 288a5a68eb7f0bcc1034850fe106b5232a31219dfdb63e86d07b86c39c73d5e4 | 2 | Jini/packages/agent-plugins/src/admin-surfaces/plugin-state-persistence.ts:4 (AdminSurfacePluginStatePersistence, 4), Jini/packages/core/src/contracts/site/agent-plugins-admin-surfaces.ts:65 (AdminSurfacePluginStatePersistence, 4) |
| 2f882d906fde7353b86f442cfb3d7dbbb3d55d2dc14230923a7a318903fba7d0 | 2 | Jini/packages/admin/src/react/kit-chat-types.ts:117 (ChatPaneWorkingDirectoryAccess, 4), Jini/packages/chat/src/react/features/chat-pane/types.ts:115 (ChatPaneWorkingDirectoryAccess, 4) |
| 32215d228b0ce6f96b9833d08ed712a062d7ff414b6fae635cd30954f74ce445 | 2 | Jini/packages/core/src/contracts/site/user-management.ts:140 (PrincipalRoleRecord, 4), Jini/packages/user-management/src/core/types.ts:145 (PrincipalRoleRecord, 4) |
| 375e00be82e7115c6216996ad71eb77711ef91e509e3bdeeb6c8d2a2244cef49 | 2 | Jini/packages/devops/src/source-control/contracts.ts:20 (UploadedBackupBlob, 4), Jini/packages/devops/src/source-control/site/provider-module.ts:99 (UploadedBackupBlob, 4) |
| 3ec0f5ac559f6690fd7c9d7165fa2f768a4b410099f89bbc726a1e12c392cb47 | 2 | Tovu/apps/desktop/src/site-archive-import.ts:24 (ImportedSiteArchive, 4), Tovu/apps/website/src/cli/commands/import-local.ts:22 (ImportLocalResult, 4) |
| 4053e77e22918e7f78e8889369635871003a8ac965838e38e31cab51214ca3c2 | 2 | Jini/packages/agent-runtime/src/defs/claude/config-dir.ts:17 (ClaudeConfigDirSeams, 4), Jini/packages/daemon/src/agent-executor/claude/contracts.ts:19 (ClaudeConfigDirSeams, 4) |
| 428458f12c5612f31baf494616edf8c5bf9e3030b5a56ca94f07826e7a86dc86 | 2 | Jini/packages/admin/src/react/kit-chat-component-types.ts:30 (KitByokRuntimeSummary, 4), Jini/packages/chat/src/react/features/chat-pane/types.ts:433 (ByokRuntimeSummary, 4) |
| 42afe716d8ca001f84eeb4c340bd1e215c96a797534dc9482743cf296dcc65cf | 2 | Jini/packages/core/src/contracts/site/user-management.ts:148 (PrincipalPolicyRecord, 4), Jini/packages/user-management/src/core/types.ts:153 (PrincipalPolicyRecord, 4) |
| 459dbceaacbcdf152de406bb4568c5abd309b9ca0194e92d6c998da143c80f06 | 2 | Jini/packages/admin/src/react/kit-chat-types.ts:25 (KitA2uiActionPosterInput, 4), Jini/packages/chat/src/core/assistant-client/a2ui-action-poster.ts:152 (A2uiActionPosterInput, 4) |
| 4838b03361dd983eefa77b416c1ff7464bd23750bae39e28e986cae44e4c888c | 2 | Jini/packages/core/src/contracts/credentials.ts:176 (CredentialAuthFailureDiagnostic, 4), Jini/packages/integrations/src/credentialed-http/credentialed-request.ts:174 (AuthFailureDiagnostic, 4) |
| 4ef64fa3cc03f2f95f6cdf7fbfd9a1155faac15c64012e0951e31839aa54c52a | 2 | Jini/packages/admin/src/react/kit-chat-types.ts:204 (ChatAttachmentValidatorInput, 4), Jini/packages/chat/src/core/assistant-client/attachment-liveness.ts:126 (ChatAttachmentValidatorInput, 4) |
| 4f83bc09617cb4b278b2373fd94f7ab4a530f074122487f27d337553a848db59 | 2 | Jini/packages/core/src/contracts/site/host-node.ts:36 (PluginManifestFieldDecl, 4), Jini/packages/plugins/src/host/manifest-types.ts:31 (PluginManifestFieldDecl, 4) |
| 525c6b9fd4dabdfc9d496c9351f0fc8e0c86a0043ce11b0e228b6ea90f0948a0 | 2 | Jini/packages/devops/src/backup/site/archive-manifest.ts:23 (ArchiveMedia, 4), Jini/packages/devops/src/backup/site/archive-media.ts:18 (ArchiveMediaEntry, 4) |
| 52f4ca45e9394e26d2a775b860ad565de1289a4221553fe5f1f77227f42b96e7 | 2 | Jini/packages/core/src/contracts/site/admin-surfaces-connections.ts:10 (AdminSurfaceCallbackFieldKey, 4), Jini/packages/integrations/src/api-connections/host-ports.ts:116 (ApiConnectionCallbackKey, 4) |
| 5997e650e8e2d799c609e74f56720d51dd1205be3e4f5477a82a189a8ffbd69e | 2 | Jini/packages/core/src/contracts/site/daemon-tool-recovery.ts:14 (ToolFailureDiagnostic, 4), Jini/packages/devops/src/deploy/ops-tool-contracts.ts:41 (DeployCredentialDiagnostic, 4) |
| 5a0e8755f6a3cace4eae22ccd9ddb1861ba4c255967f030358a04d65c8da347d | 2 | Jini/packages/user-management/src/newsletter/hooks.ts:26 (BeforeSendHookContext, 4), Jini/packages/user-management/src/newsletter/types.ts:354 (BeforeSendHookContext, 4) |
| 5b4d02b75e1f5415288c20788c13160f4ff9a96f9b8c78570a925b82ff1d6eb3 | 2 | Jini/packages/admin/src/posts/editor/template/PostEditorTemplatePicker.tsx:7 (PostEditorViewTemplateButtonProps, 4), Jini/packages/admin/src/shell/components/TemplateSource/ViewTemplateButton.tsx:17 (ViewTemplateButtonProps, 4) |
| 62b93059fa822b9240f17655f69fe8edff66e93a996d3622a89d15bad0991aef | 2 | Jini/packages/core/src/contracts/site/admin-sites.ts:26 (AdminSiteBinding, 4), Jini/packages/core/src/contracts/site/hooks-sites-port-hooks.ts:26 (AdminSiteBinding, 4) |
| 65858115becd0baddcd97425cfc6f5ced3c1e9722d972118e6d30712bc89a7ae | 2 | Jini/packages/agent-runtime/src/agent-protocol/acp/account-failure.ts:20 (AccountFailure, 4), Jini/packages/daemon/src/ports/agent-runtime-sessions.ts:30 (AccountFailure, 4) |
| 69ebcd6f83748dd2d8c1e74b6efc0c5fcae4a76806d698827d0b7c84639f4ae2 | 2 | Jini/packages/cms/src/publish/transfer/backstop-audit.ts:32 (RawColumn, 4), Jini/packages/db/src/kernel/sqlite/sqlite-only.ts:18 (SqliteTableColumn, 4) |
| 6c794f565dbf2a4584dd8bc4c6f9383aa3f2ac4052aa1f0f1bda37f72020cd74 | 2 | Jini/packages/core/src/contracts/site/platform-mail.ts:112 (MailActivityDeps, 4), Jini/packages/platform/src/mail/activity/activity.ts:34 (MailActivityDeps, 4) |
| 6de828fd8edcd5305753a890bea2049db78f1eab2047f8d3b2935a70924b1687 | 2 | Jini/packages/core/src/contracts/site/user-management.ts:218 (PolicyPermissionRepoPort, 4), Jini/packages/user-management/src/core/ports.ts:99 (PolicyPermissionRepoPort, 4) |
| 7593c8c9bb3d9173b9cfb2e4475aa1f33162c42aa6b0108c803bf2946cdf5480 | 2 | Jini/packages/admin/src/screens/settings/UserInterfaceSettingsPanel.tsx:7 (UserInterfaceSettingsPanelTab, 4), Tovu/apps/admin/src/features/settings/hooks/use-user-interface-tab.hooks.ts:18 (UserInterfaceTab, 4) |
| 81a48773a245080b0c53faae91148306de5c89554ab7289a6b713a20f2066876 | 2 | Jini/packages/agent-runtime/src/agent-protocol/acp/session-types.ts:8 (AcpPermissionOption, 4), Jini/packages/daemon/src/ports/agent-runtime-sessions.ts:64 (AcpPermissionOption, 4) |
| 872b104d64237df0d16b97663073fbd950ca99218966e0f859dd422e9eb7565f | 2 | Jini/packages/user-management/src/react/users/Users.tsx:185 (GrantSelectController, 4), Jini/packages/user-management/src/react/users/UsersTable.tsx:23 (GrantSelectController, 4) |
| 8a6edfb73488df838717be78d2c54aa8ad350b2d6d9c73c606179b847c38a40f | 2 | Jini/packages/core/src/contracts/site/platform-mail.ts:93 (MailSuppressionAdminRepo, 4), Jini/packages/platform/src/mail/activity/ports.ts:81 (MailSuppressionAdminRepo, 4) |
| 96172c08a9928782335f7e0b2433303fe452025c59b280aff8394c4cfbacb309 | 2 | Jini/packages/agent-runtime/src/providers/connection-guard.ts:192 (PinnedFetchResponse, 4), Jini/packages/core/src/contracts/agents/provider-ports.ts:41 (PinnedFetchResponse, 4) |
| 970240dde4b89fd63b383a43692b363a8ff6c99a8bfdd1aa3adadc32fd0f9ed0 | 2 | Jini/packages/user-management/src/react/auth/RecoveryCodesCard.hooks.ts:6 (OwnerRecoveryPort, 4), Jini/packages/user-management/src/react/auth/owner-recovery-api.ts:7 (OwnerRecoveryPort, 4) |
| 9a42c5a0edf96acaa0e10ff87f655314fe2fd495a2a5ea5f18f4e3a06ec32c66 | 2 | Jini/packages/core/src/contracts/site/search.ts:13 (SearchDocumentKey, 4), Jini/packages/search/src/contract.ts:34 (SearchDocumentKey, 4) |
| 9a55d56dacf3ea203d32637f6121447eca923ee7d25ae66b32b2b90c48c4fa58 | 2 | Jini/packages/admin/src/security/api/security-api.types.ts:62 (AdminPublishCredentialVerification, 4), Jini/packages/core/src/contracts/site/api-security-api-types.ts:67 (AdminPublishCredentialVerification, 4) |
| 9de027bb78fae93270f29eee4250a7e004a075600f786d8f44ca8670bc873215 | 2 | Jini/packages/agentic/src/core/site-guide/types.ts:3 (GuidePointer, 4), Jini/packages/core/src/contracts/site/agentic-core.ts:23 (GuidePointer, 4) |
| 9f23c798f776ad64fb3d8d343b5dde1f53da127925f7a0f6a33dfabb7bcfa063 | 2 | Jini/packages/admin/src/shell/lib/visitor-tools.ts:32 (VisitorToolConfigureInput, 4), Jini/packages/core/src/contracts/site/api-ai-assistant-api-types.ts:142 (VisitorToolConfigureInput, 4) |
| a318902ec29aa36834b0a47c0f97df225c9d89556f96f861de315bf1eff49839 | 2 | Jini/packages/diagnostics/src/observability/config.ts:3 (ObservabilityConfigEnabled, 4), Jini/packages/provider-plugins/src/observability-opentelemetry/contract.ts:8 (ObservabilityConfigEnabled, 4) |
| aa8b63fa2bfbb5d447d5239f0b2034cf9be8b2183282a92b23c9c0b522d7bdb2 | 2 | Jini/packages/admin/src/react/kit-chat-types.ts:179 (AssistantChatsClientPorts, 4), Jini/packages/chat/src/react/hooks/assistant-chats-contracts.ts:86 (AssistantChatsClientPorts, 4) |
| ac0a3bc7ff9d97968dad23ba0ab59c022452e8b8e3d064d7dc4db057ca78fb54 | 2 | Jini/packages/cookie-consent/src/contract.ts:58 (GrantInput, 4), Jini/packages/provider-plugins/src/analytics-posthog/contract.ts:33 (GrantInput, 4) |
| af370d8a874eede53874c5d4899213ec90e56b6bb3e2e8969066f8823c2d64f5 | 2 | Jini/packages/core/src/contracts/site/user-management.ts:132 (RolePolicyRecord, 4), Jini/packages/user-management/src/core/types.ts:137 (RolePolicyRecord, 4) |
| b137c8446d12950a35b9b8e32e8650897bbd66774c38c645e953de64e630c263 | 2 | Jini/packages/admin/src/screens/integrations/integrations-ports.ts:18 (IntegrationsPort, 4), Jini/packages/integrations/src/react/webhooks/hooks/use-integrations.hooks.ts:8 (IntegrationsPort, 4) |
| b3832d1a2cd806d3969c2e69121dfe18dd92866d02960a547a9b697c7a6f2dba | 2 | Jini/packages/cms/src/admin-http/routes/seo/get-entry-analyze.ts:10 (SeoGetEntryAnalyzeRouteDeps, 4), Jini/packages/cms/src/admin-http/routes/seo/get-entry.ts:10 (SeoGetEntryRouteDeps, 4) |
| b5c78e11289978fa28a1f35fbc1d54bd191ff6da65099124183d16f588295d76 | 2 | Jini/packages/core/src/contracts/site/platform-mail.ts:85 (MailSuppressionListFilter, 4), Jini/packages/platform/src/mail/activity/ports.ts:73 (MailSuppressionListFilter, 4) |
| b6d4c14853c6e76a93025213ca27ea08d517943f7df6734d666ef91fd89fd592 | 2 | Jini/packages/core/src/tool-registry.ts:234 (ToolAuthorizationContext, 4), Jini/packages/daemon/src/tool-executor-types.ts:8 (ToolAuthorizationRequest, 4) |
| b8c5696788a0010c396e6430729608c569098195180d8d40beb1488f644531fa | 2 | Jini/packages/user-management/src/react/users/Users.tsx:268 (UserManagePanelProps, 4), Jini/packages/user-management/src/react/users/UsersTable.tsx:106 (UserManagePanelProps, 4) |
| b93e4cb1379d1801ff78d49d42c81dcc0ba80187a11a8b6b0d642bb68886033f | 2 | Jini/packages/devops/src/source-control/contracts.ts:11 (CredentialedRepositoryTarget, 4), Jini/packages/devops/src/source-control/site/provider-module.ts:63 (CredentialedRepositoryTarget, 4) |
| ba6b499f0a352017d722f99629254003a1f36343f228504c6a4e2122f0ae0b7f | 2 | Jini/packages/core/src/contracts/site/user-management.ts:155 (PrincipalRepoPort, 4), Jini/packages/user-management/src/core/ports.ts:32 (PrincipalRepoPort, 4) |
| be0cf11b8e148f73f2154872a2d132060c0b783ee3d13062611a5b996ced2ada | 2 | Jini/packages/core/src/contracts/vault.ts:3 (SealedSecret, 4), Jini/packages/integrations/src/secrets/types.ts:4 (SealedSecret, 4) |
| c140512744a6ec17b20b4be92740e3af9e123f38206251594d3407d03e79e5a0 | 2 | Jini/packages/cms/src/admin-http/routes/posts/template-preview-render.ts:52 (PostPreviewRenderInput, 4), Jini/packages/cms/src/posts/preview-tool.ts:27 (PostPreviewInput, 4) |
| c14d22aa478c0026219ece959886fd2b7768ec6a770f7f7f5e112db824335b96 | 2 | Jini/packages/admin/src/screens/assistant-settings/visitor-credential-form-port.ts:29 (ByokProviderCredentials, 4), Jini/packages/core/src/contracts/execution.ts:57 (ByokProviderCredentials, 4) |
| c177dab2e5def72581a8d1e462d93d9a092deda8d481fd31dfdfc7aed2598cb4 | 2 | Jini/packages/agent-plugins/src/admin-surfaces/protocol.ts:27 (AdminSurfaceBootstrap, 4), Jini/packages/core/src/contracts/site/agent-plugins-admin-surfaces.ts:36 (AdminSurfaceBootstrap, 4) |
| c306a8241ec723fab16a2f6a474dfe2e26ae271fd564362801bb89f028468297 | 2 | Tovu/apps/desktop/src/contracts/owner-store.ts:42 (LegacyImportReport, 4), Tovu/apps/website/src/cli/commands/owner-store-import.ts:21 (LegacyImportReport, 4) |
| c31364d3325ebaaf14a93020eaf2126333557bbb6000f4f857453be6394f4f82 | 2 | Jini/packages/admin/src/pages/hooks/theme-pages-port.hooks.ts:33 (ThemePageSlugCollision, 4), Tovu/apps/admin/src/features/themes/hooks/theme-explore-port.hooks.ts:34 (ThemeExploreSlugCollision, 4) |
| c3ca89a9a50247ee8a890c1aca8b2b90b88ac59b13430bf7ff83cf985572582c | 2 | Jini/packages/devops/src/backup/site/sources.ts:81 (ReviewedFileHandle, 4), Jini/packages/platform/src/fs/reviewed-file.ts:16 (ReviewedFileHandle, 4) |
| d24c40e368a60a7e488ef16b326112df30926b8c848041c3a3157d2325595373 | 2 | Jini/packages/integrations/src/credentialed-http/tools/credential-tool-operations.ts:54 (CredentialCreatePrefill, 4), Jini/packages/integrations/src/custom-credentials/custom-credential-create-ui.ts:45 (CreateCredentialPrefill, 4) |
| d26853cc300831aeb5351f024d02011425859139380539afb48efefe233bb0ac | 2 | Jini/packages/admin/src/pages/api/pages-api.types.ts:2 (AdminPagePluginEmbed, 4), Jini/packages/cms/src/admin-http/routes/pages/get-by-id.ts:22 (PageEmbedSummary, 4) |
| d2c76e22d0d4c4c9aaefe72b141647498be89aaa1a72bff13c04db97b6a05463 | 2 | Jini/packages/cms/src/posts/post-retire.ts:30 (RetirePostForReplacementDeps, 4), Jini/packages/cms/src/posts/post-trash.ts:31 (DeletePostDeps, 4) |
| d378ca0cc9a88965b8e7dd498da948788672edcf39bf7a5290a1fad8c274631f | 2 | Jini/packages/agent-plugins/src/admin-surfaces/descriptor.ts:22 (AdminSurfaceAction, 4), Jini/packages/core/src/contracts/site/agent-plugins-admin-surfaces.ts:55 (AdminSurfaceAction, 4) |
| d6a3e852cb2b3b41e2226aa1713a23a2e6a8a34489e86e5145b510ab4d4b4f0e | 2 | Jini/packages/cms/src/publish/content/type-registry.ts:111 (RetireTarget, 4), Jini/packages/core/src/contracts/site/cms-publish-content.ts:23 (PublishContentRetireTargetDto, 4) |
| d9c461274204e3357f760e2db0fe8fced54a09931868cea217c5dbb91fc63c06 | 2 | Jini/packages/agent-plugins/src/lifecycle/yauzl-archive-reader.ts:41 (YauzlEntry, 4), Jini/packages/cms/src/media/site/document-archive.ts:4 (DocumentZipEntry, 4) |
| da09408c5b171a8567ca456929cb2eb9c4b612c668d51113fc7ee59cc89120bd | 2 | Jini/packages/daemon/src/http/memory.ts:124 (MemoryExtractionLog, 4), Jini/packages/daemon/src/http/memory.ts:131 (MemoryVerifyLog, 4) |
| db32094674741fc9b1e6a3778fc2c76aacbe6ffc292bd5130eece386ece70288 | 2 | Jini/packages/admin/src/react/kit-chat-types.ts:72 (ExtEventCall, 4), Jini/packages/chat/src/react/ext-event-renderer-registry.ts:30 (ExtEventCall, 4) |
| dd90f991c608e59207e3cfbf50d766200dcb05c419de2ab9d74595a13df4a231 | 2 | Jini/packages/agent-runtime/src/agent-protocol/acp/session-types.ts:45 (AcpSessionController, 4), Jini/packages/daemon/src/ports/agent-runtime-sessions.ts:100 (AcpSessionController, 4) |
| e011c3415548a4502e2df270071cc49100662b1bc74f557c4c29b123988730e9 | 2 | Jini/packages/core/src/contracts/site/search.ts:111 (SearchWriteOutcome, 4), Jini/packages/search/src/contract.ts:132 (SearchWriteOutcome, 4) |
| e0f7d9a15cb21279efc43e5c4582968d7868a36e2ea8b29f854ada6c8b2ab1bb | 2 | Jini/packages/cms/src/admin-http/routes/agent-plugins/admin-surfaces.ts:49 (AdminSurfaceRouteContext, 4), Tovu/apps/website/src/features/agent-plugins/admin-surfaces/surfaces.ts:44 (AdminSurfaceRequestContext, 4) |
| e7843219ded605f21ceee5cc78ddf288d608125080f70db5d33627e48ecf19d0 | 2 | Jini/packages/admin/src/screens/collections/api/collections-api.types.ts:27 (ContentTypeFieldDef, 4), Jini/packages/core/src/contracts/content-types.ts:11 (ContentTypeFieldDef, 4) |
| e7e4df9eab4a033d69cdde24a239c0f5ccba24482d0a0542fdc1a630d40477d1 | 2 | Jini/packages/capability-providers/src/storage.ts:18 (StorageObjectMeta, 4), Jini/packages/daemon/src/http/connectors.ts:83 (StorageObjectMeta, 4) |
| e9a48f6e2da7723813685ca5ceacf5bea6a448db60b6904bf082ba2ec692dff7 | 2 | Jini/packages/cli/src/prompt.ts:53 (ReadPromptFromFlagsOptions, 4), Jini/packages/cli/src/prompt.ts:212 (ReadBodyFromFlagsOptions, 4) |
| f0bb6c4425591fb1f7f6993d7357d3f838eae0186e673d178cfde32a5c9d82c5 | 2 | Jini/packages/admin/src/react/kit.tsx:246 (AgentControlProps, 4), Jini/packages/ui/src/react/hooks/useAgentHandle.ts:5 (AgentControlProps, 4) |
| f4245a16e06ada701a687c4b32cddecf46dc41e1a066455092ec7f79ffe4bf01 | 2 | Jini/packages/agent-plugins/src/lifecycle/host-tools/ports.ts:109 (PluginToolGuidance, 4), Jini/packages/agent-plugins/src/site/host-plugin-guidance.ts:169 (PluginToolGuidance, 4) |
| f7318fc7edfd9e17a059b9f83df73815b78cc9e2fd57ba0b5bf992d1a32e372c | 2 | Jini/packages/analytics/src/types.ts:100 (IngestContext, 4), Jini/packages/core/src/contracts/site/analytics.ts:53 (IngestContext, 4) |
| ffd3cde73e6c7f61ec4e4ff56ee8b2ff3496ca792e0c6b4e0beba1001b3d0156 | 2 | Jini/packages/admin/src/screens/taxonomy/api/taxonomy-api.types.ts:29 (MergeTermPlanDetails, 4), Jini/packages/cms/src/taxonomy/merge-term.ts:28 (MergeTermPlanDetails, 4) |
| 05fa86c9c2891d6a10b0ee2ef6d5052f4342561bdad1a84db2fa21cd401143d6 | 2 | Jini/packages/admin/src/screens/email/email-api.types.ts:147 (MailSuppressionPage, 3), Jini/packages/platform/src/mail/activity/suppressions.ts:45 (MailSuppressionPage, 3) |
| 0668d5f9877aa204512a2d30ac6325ea025acde49e294018f2fc7c014673e2f7 | 2 | Jini/packages/core/src/contracts/site/media-provider-contribution.ts:42 (MediaRenderResult, 3), Jini/packages/integrations/src/media-providers/dispatch/types.ts:152 (RenderResult, 3) |
| 07390337f9efdf61bbd5c762f123f18b445faac909ae3e9ba6b147fcf5af578c | 2 | Jini/packages/capability-providers/src/auth.ts:19 (AuthUser, 3), Jini/packages/daemon/src/http/connectors.ts:60 (AuthUser, 3) |
| 08b5bbab761c8ccbe371bec883521de31e3082649c05630b393ebcaf69f90d85 | 2 | Jini/packages/admin/src/screens/widgets/api/widgets-api.types.ts:19 (AdminWidgetWhereUsedReference, 3), Jini/packages/cms/src/widgets/where-used.ts:28 (WhereUsedReference, 3) |
| 0a0671ec39ab2a6168195aab9407419ea3aa905a9cb72413766108657674a6e1 | 2 | Jini/packages/cms/src/admin-http/routes/system/site-backups.ts:20 (SiteBackupRouteCall, 3), Jini/packages/devops/src/backup/site/backup-service.ts:81 (SiteBackupCall, 3) |
| 0a58d719eb4d517cdafe2d545cba54d0b54f921d9fefe6a5a99fd5c063457c86 | 2 | Jini/packages/cms/src/admin-http/routes/plugins/set-enabled.ts:12 (PluginSetEnabledInput, 3), Jini/packages/cms/src/site-inspection/site-profile.ts:260 (SiteProfilePluginActivationRow, 3) |
| 0b327bedc2cbabffd10af062d782eef91a2dc1623e4290fb4aefa9ef79e87c89 | 2 | Jini/packages/admin/src/react/kit-chat-types.ts:140 (ComposerDiscoverySelection, 3), Jini/packages/chat/src/react/slots.ts:125 (ComposerDiscoverySelection, 3) |
| 0bce5c4924c838bbdb30e256f6332bd45681bb27c33f2e8f579f5ef412021f99 | 2 | Tovu/apps/admin/src/features/themes/api/held-back-themes-api.ts:27 (ChosenThemeHeldBack, 3), Tovu/apps/website/src/features/theme/held-back-choice.ts:43 (ChosenThemeHeldBack, 3) |
| 146ac25a2f3d2e75f9f8e9e6e64f52ed617afa9ccfaa0d6cab3e6fcbb637f975 | 2 | Jini/packages/admin/src/shell/components/AssistantDock/hooks/use-assistant-runtime-preferences.hooks.ts:5 (AssistantRuntimePreferences, 3), Tovu/apps/website/src/assistant/runtime-preferences.ts:14 (AssistantRuntimePreferences, 3) |
| 1f107647796c05558b5c508ea383754e8dccfc60938922344d3ecdb160792b36 | 2 | Jini/packages/core/src/contracts/site/project-key-attachments.ts:31 (SiteOAuthBindings, 3), Jini/packages/integrations/src/api-connections/shared-api.ts:16 (SharedApiSiteBindings, 3) |
| 209782a7d840ae8b0c71100bdddf6ac91031367ab5ee36b4c437830f0f7535e1 | 2 | Jini/packages/admin/src/pages/page-editor-rules.ts:48 (PageSavePlan, 3), Jini/packages/cms/src/react/pages/hooks/page-editor-save.ts:9 (PageSavePlan, 3) |
| 23549a1c3fb077c0203d6df7a58a775bf287e1c1815a444f818a83a924c62361 | 2 | Jini/packages/admin/src/react/kit-ui-types.ts:76 (SourceTestResult, 3), Jini/packages/ui/src/features/source-config-list/types.ts:83 (SourceTestResult, 3) |
| 2683a30af45ee3a8b16f874c07e052e047008b7a80ab651bbf1bb8723da8d50f | 2 | Jini/packages/admin/src/screens/dashboard/Dashboard.tsx:7 (PersistedDisclosure, 3), Jini/packages/ui/src/react/hooks/usePersistedDisclosure.ts:26 (PersistedDisclosure, 3) |
| 26a783eb10e48438b696ca51dae774a42875c8291bc220cee4ae5f2a8897a901 | 2 | Jini/packages/user-management/src/react/auth/RecoveryCodesCard.hooks.ts:5 (OwnerRecoveryStatus, 3), Jini/packages/user-management/src/react/auth/owner-recovery-api.ts:6 (OwnerRecoveryStatus, 3) |
| 26fae2f1c9ae5e1a13601e1bb603a3a068736697bb9ab14757afeb069e059306 | 2 | Jini/packages/core/src/contracts/site/user-management-server.ts:52 (UsernameChangePort, 3), Jini/packages/user-management/src/core/runtime-ports.ts:8 (UsernameChangePort, 3) |
| 27da856b08ab270df8249444e919bce3c4231fa1df370e63f20680d0cddd7d80 | 2 | Jini/packages/admin/src/react/kit-ui-types.ts:32 (ExecutionCredentialView, 3), Jini/packages/ui/src/features/execution/react/hooks/use-execution-credential.hooks.ts:8 (ExecutionCredentialView, 3) |
| 2a26f822d482701057dd8c28e41dfe93acb69cb0222ebd31e3b44d3a93ae99d5 | 2 | Jini/packages/core/src/contracts/site/api-ai-assistant-api-types.ts:155 (AdminExecutionListModelsResponse, 3), Jini/packages/core/src/contracts/site/cms-assistant.ts:64 (AssistantListModelsResponseDto, 3) |
| 2bd9eab037325d47322b6210e3b64900c905cf728fd5647bffab588d7a98f3fb | 2 | Jini/packages/cms/src/admin-http/routes/database/restore-points.ts:21 (RestorePointCreatedSummary, 3), Jini/packages/db/src/tools/restore-points.ts:42 (RestorePointSummary, 3) |
| 2d69e6106c63b76eaa00b465c878eea3085ddee601c78bd50556cff0ea0710c0 | 2 | Jini/packages/cms/src/admin-http/routes/widgets/create.ts:11 (WidgetCreateRouteDeps, 3), Jini/packages/cms/src/admin-http/routes/widgets/update.ts:11 (WidgetUpdateRouteDeps, 3) |
| 35c3972e2e81cbdcee3e829e6cff4a09746fc042e7eefd65eee2458c16b8b5a4 | 2 | Jini/packages/ui/src/react/components/HeaderActionsMenu.tsx:91 (HeaderActionsMenuDisclosure, 3), Jini/packages/ui/src/react/components/LanguageMenu.tsx:77 (LanguageMenuDisclosure, 3) |
| 3fd8c7f356778b0f7a5df471ebe50847e939bc6da776b6b589604a18dc4a4047 | 2 | Jini/packages/cms/src/admin-http/routes/sites/site-previews.ts:24 (SitePreviewTarget, 3), Tovu/apps/website/src/features/sites/site-preview/site-preview-service.ts:23 (SitePreviewTarget, 3) |
| 43cb43a17c3e0bd3f7b2073404912047c77e7e94ecf34917dd2ccb8b4ea34f81 | 2 | Jini/packages/admin/src/react/kit-chat-component-types.ts:27 (KitChatPaneRunContextInput, 3), Jini/packages/chat/src/react/features/chat-pane/types.ts:161 (ChatPaneRunContextInput, 3) |
| 43e7058d79385c93c4e6d659b667061bb673eed3cd615756b28c6d34f76dcdb6 | 2 | Jini/packages/admin/src/screens/taxonomy/taxonomy-host-kit.ts:13 (TaxonomyApiErrorLike, 3), Jini/packages/core/src/admin-runtime/admin-http.ts:12 (AdminHttpError, 3) |
| 44f940aa427e9cdace23702e37de10e65aaf07d305156309fa491b0439bc623f | 2 | Jini/packages/agent-plugins/src/admin-surfaces/plugin-state.ts:30 (AgentPluginStateStore, 3), Jini/packages/core/src/contracts/site/agent-plugins-admin-surfaces.ts:103 (AgentPluginStateStore, 3) |
| 483ac586f342e30acc466ce030babbcc6927bc932485f8f78e3c98d809653a4e | 2 | Jini/packages/core/src/contracts/site/user-management.ts:248 (PrincipalRoleRepoPort, 3), Jini/packages/user-management/src/core/ports.ts:129 (PrincipalRoleRepoPort, 3) |
| 499440c28b6fbdd7d802c46c9c308db14a982238f9c7638192e22faddfe4be8c | 2 | Jini/packages/chat/src/react/chat-cleanup/chat-cleanup.hooks.ts:21 (ChatCleanupKept, 3), Tovu/apps/admin/src/lib/assistant-chats.ts:107 (ChatCleanupKept, 3) |
| 4e19d6b0943a1cfa26c68673f3164b8b7c311a6b08776cd68be76b0c37d5ab57 | 2 | Jini/packages/cms/src/core/authorization.ts:2 (AuthorizationRequired, 3), Jini/packages/core/src/tool-permissions.ts:2 (AuthorizationRequired, 3) |
| 539913e18c6fbbc04f76db32e0917655c44e9e4e338369780db4079fe74ddbd1 | 2 | Jini/packages/integrations/src/media-providers/dispatch/async-operation-store.ts:99 (AsyncOperationError, 3), Jini/packages/integrations/src/media-providers/task-store.ts:31 (MediaTaskError, 3) |
| 554164d1c31a6110e73cd2cf1af00163555d5f99b743579575c7820567ce899b | 2 | Jini/packages/ui/src/features/asset-tree-browser/rules.ts:250 (MenuAnchorRect, 3), Jini/packages/ui/src/features/tab-launcher-menu/types.ts:39 (TabLauncherAnchorRect, 3) |
| 556cc8f26fd8ad2361c1e595d1102cf689639da559d655b7feb2a7c349ca1c39 | 2 | Jini/packages/agentic/src/core/site-guide/types.ts:9 (GuideWorkflow, 3), Jini/packages/core/src/contracts/site/agentic-core.ts:29 (GuideWorkflow, 3) |
| 5612b71d612a3f9855cfd0aa737545c72f83fdf87f5e0fb66329726ef75c4207 | 2 | Jini/packages/admin/src/react/kit-ui-types.ts:82 (AddSourceResult, 3), Jini/packages/ui/src/features/source-config-list/types.ts:135 (AddSourceResult, 3) |
| 5645365a5b6d9f927d0f5ef5562fef7df02a5e347565483dbc83afbbfc75d974 | 2 | Jini/packages/agent-runtime/src/agent-protocol/pi-rpc/session.ts:38 (PiRpcSession, 3), Jini/packages/daemon/src/ports/agent-runtime-sessions.ts:183 (PiRpcSession, 3) |
| 591f385775caf58e5a8b8dde39eb466e1ae8efc2b98b3966800d3295afe5e07b | 2 | Jini/packages/admin/src/react/kit.tsx:57 (SelectOption, 3), Jini/packages/ui-kit/src/react/types.ts:29 (SelectOption, 3) |
| 59e06a94d2b827a9b9284c27a8d19a25308bd4e7cca5370b8fcf4e7833742f61 | 2 | Jini/packages/agent-plugins/src/lifecycle/skill-file-reader.ts:48 (SkillFileResult, 3), Jini/packages/agentic/src/skills/tools/installed-skill-tools.ts:16 (SkillFileReadResult, 3) |
| 5e5fe200db5b4f0b258bde17bb1da54bf464c31330c11724496e1f0a6b40f388 | 2 | Jini/packages/core/src/contracts/oauth/details.ts:48 (AuthorizationCallbackParams, 3), Jini/packages/integrations/src/api-connections/request-checks.ts:60 (CheckedCallback, 3) |
| 653c095d3cf3845c08be753408f08079eb703c1574ad590ee8f5f7af208b80f5 | 2 | Jini/packages/devops/src/source-control/contracts.ts:14 (FileWritePlan, 3), Jini/packages/devops/src/source-control/site/provider-module.ts:82 (FileWritePlan, 3) |
| 666a9925269fd58d9438907cf954675cf8babfe34266e352d7d3b03a84b59569 | 2 | Jini/packages/core/src/contracts/site/devops-deploy.ts:29 (ArtifactUpload, 3), Jini/packages/devops/src/core/artifact-store.ts:2 (ArtifactUpload, 3) |
| 677bca68165338ec3ef10d372e7f3ee70e6fb870482960bfca9657a0fb05044c | 2 | Jini/packages/cookie-consent/src/react/ConsentSettingsPanel.tsx:39 (ConsentFieldProblem, 3), Jini/packages/core/src/contracts/site/cookie-consent-react.ts:42 (ConsentFieldProblem, 3) |
| 680dfac6143a70eae9c4225d3f6833a00b65261090a2994407ef1453d5e51bc4 | 2 | Jini/packages/cms/src/media/image-codec.ts:19 (ImageCodecPort, 3), Jini/packages/core/src/contracts/site/cms-media.ts:164 (ImageCodecPort, 3) |
| 6a57eddf7fab9af0a511f381c212006d48e2184c3eb01cbcf02eee1f7e6eef9e | 2 | Jini/packages/daemon/src/agent-executor/contracts.ts:406 (McpHttpEndpoint, 3), Jini/packages/mcp/src/server/http-tool-server.adapter.ts:17 (McpHttpToolServerHandle, 3) |
| 6b02207ffa4eaafc1d2341606ee20220b622fae3a415aed9361f2fb15ca9e1c6 | 2 | Jini/packages/cms/src/media/image-codec.ts:18 (ImageTileInput, 3), Jini/packages/core/src/contracts/site/cms-media.ts:163 (ImageTileInput, 3) |
| 6e6f34235a42661aaad0168e57867966844967bdc62959166d6b1d68a6650895 | 2 | Jini/packages/devops/src/backup/site/archive-manifest.ts:22 (ArchiveFile, 3), Jini/packages/devops/src/backup/site/import-verifier-inventory.ts:19 (InventoryRecord, 3) |
| 6f02a96236cd5045248209d77f0b0cb565f03dcb83daf86468623cbcfba6e7e9 | 2 | Jini/packages/cms/src/themes/files/trash.node.ts:6 (ThemeTrashLocation, 3), Jini/packages/cms/src/trash/adapters/directory.node.ts:7 (DirectoryTrashLocation, 3) |
| 7379c2fcd76f10055ff7207622df6623f7f07e21febd5cbc834ed04bb6492534 | 2 | Jini/packages/core/src/contracts/credentials.ts:207 (CredentialAuthSchemeRule, 3), Jini/packages/core/src/contracts/site/integrations-credentialed-http.ts:8 (CredentialSchemeRule, 3) |
| 746f7e77e97f30b19d9162881947ca9fbc12a4b6d62736d2ebdcd784dfdc896f | 2 | Jini/packages/admin/src/react/kit-ui-types.ts:53 (UseExecutionCredentialInput, 3), Jini/packages/ui/src/features/execution/react/hooks/use-execution-credential.hooks.ts:87 (UseExecutionCredentialInput, 3) |
| 78c6bacd40a9e64ed3f16d643a4d500fd6332b03e6f3486ec9fcd6fad1e79149 | 2 | Jini/packages/user-management/src/react/users/Users.tsx:176 (GrantOption, 3), Jini/packages/user-management/src/react/users/UsersTable.tsx:14 (GrantOption, 3) |
| 810166c17d7c3baca8a91907bf8713f3557bc206de5a804d1d4f6dbb3008f156 | 2 | Jini/packages/admin/src/react/kit-ui-types.ts:96 (PrivacyConsentState, 3), Jini/packages/ui/src/features/privacy/types.ts:18 (PrivacyConsentState, 3) |
| 839c5e7c3f2db5a4e726c003aeb7917cc75b7f24a1fb4cd9e5bdadb6d234e24d | 2 | Jini/packages/admin/src/react/kit-ui-types.ts:80 (SourceUpdateInput, 3), Jini/packages/ui/src/features/source-config-list/types.ts:114 (SourceUpdateInput, 3) |
| 87ce210e999db2e860afeb96b358dab949ade451cfc00444d0d3736326991c08 | 2 | Jini/packages/cms/src/navigation/types.ts:75 (NavTermTarget, 3), Jini/packages/cms/src/routing/types.ts:53 (TermRefTarget, 3) |
| 8ca146de582134931507019b52ca3dd47f631c2be68e7b79775b8afd5ec1d73f | 2 | Jini/packages/cms/src/seo/types.ts:242 (RobotsRule, 3), Jini/packages/core/src/contracts/site/cms-seo.ts:20 (AdminSeoRobotsRuleDto, 3) |
| 91796623d240c481ae186fd9308c401f63cb0b69d6fde2c130e381d18a420661 | 2 | Jini/packages/capability-providers/src/auth.ts:25 (AuthSession, 3), Jini/packages/daemon/src/http/connectors.ts:66 (AuthSession, 3) |
| 91c6c927aef3b00894ea13da9483e6ad6beadf22c8ebd89a739582f8e5f55d91 | 2 | Jini/packages/admin/src/react/kit.tsx:125 (HtmlEditorTarget, 3), Jini/packages/ui/src/features/html-editor/editor-blocks.ts:19 (EditorHtmlTarget, 3) |
| 9c0d9f6b3e45b063edc85c4a315c42dacb27868336d54b27450e6acc839e707b | 2 | Jini/packages/core/src/contracts/site/devops-deploy.ts:41 (ArtifactStorePort, 3), Jini/packages/devops/src/core/artifact-store.ts:14 (ArtifactStorePort, 3) |
| 9c2e132920e6b28ebed5085c8078a11a8ad53c3eca6625059f5a9ccb0c7d483b | 2 | Jini/packages/admin/src/react/kit-chat-types.ts:105 (ChatPaneAgentSelection, 3), Jini/packages/chat/src/react/features/chat-pane/types.ts:80 (ChatPaneAgentSelection, 3) |
| 9c77d94798e03aa95227eb61252473541d7d60998988f8402c9f0337c33ecc0c | 2 | Jini/packages/daemon/src/http/principal-first-route.ts:18 (HostParsedRequest, 3), Jini/packages/daemon/src/http/surface-callback-route.ts:23 (SurfaceCallbackHttpRequest, 3) |
| 9fb252d422548a185341dbac3d6ee0344947ba2b6283596da4362f6352b341e6 | 2 | Jini/packages/chat/src/react/features/chat-pane/hooks/useChatPaneAgentControl.hooks.ts:9 (UseChatPaneAgentControlOptions, 3), Jini/packages/chat/src/react/features/chat-pane/types.ts:147 (ChatPaneAgentControlOptions, 3) |
| a01b24876086d2504c1fff49fd5943ac6efecf3f5d553dfed0ac4952711f5cff | 2 | Jini/packages/devops/src/static-export/contracts.ts:11 (RouteManifest, 3), Jini/packages/devops/src/static-export/site/ports.ts:90 (RouteManifest, 3) |
| a11e787468a9bbed1b6bdb9b35f00f4c7c255d35515cd14e4263590ddfdecd17 | 2 | Jini/packages/core/src/contracts/site/user-management.ts:255 (PrincipalPolicyRepoPort, 3), Jini/packages/user-management/src/core/ports.ts:136 (PrincipalPolicyRepoPort, 3) |
| abe94a49ad3108bf837d12900f63432eed37cb8639f5a57f4103e2f21f13581f | 2 | Jini/packages/core/src/contracts/site/user-management.ts:237 (RolePolicyRepoPort, 3), Jini/packages/user-management/src/core/ports.ts:118 (RolePolicyRepoPort, 3) |
| b4fc4d91d433c169fc8b9bfbe805c8f3d153f42e53de7e85599d573bbb80d987 | 2 | Jini/packages/chat/src/react/chat-cleanup/chat-cleanup.hooks.ts:25 (ChatCleanupResult, 3), Tovu/apps/admin/src/lib/assistant-chats.ts:111 (ChatCleanupResult, 3) |
| b518dc892922cb6faefac7a737413df05eb6d4fec40731f690152b32f0be6240 | 2 | Jini/packages/chat/src/core/assistant-client/ag-ui-transport.ts:58 (AcceptedAgUiRun, 3), Jini/packages/chat/src/core/durable-runs/run-contracts.ts:6 (RunRef, 3) |
| b7110e962b86b3c69034dad60a380da32532f84470bf0665bbcc994902cdd417 | 2 | Jini/packages/devops/src/source-control/contracts.ts:67 (LoadedSourceControlProvider, 3), Tovu/apps/website/src/features/source-control/provider-registry.ts:51 (LoadedSourceControlProvider, 3) |
| bed4bd3604d843f0e6f8e05ad134a7617f3d76a90ff90365c02a58fff2b3e443 | 2 | Jini/packages/daemon/src/http/research.ts:139 (ResearchProviderCredentials, 3), Jini/packages/integrations/src/media-providers/dispatch/types.ts:31 (ProviderCredentials, 3) |
| c3ea2df1c30895c8e010e0093668a1a16c0678b0c246a6b823a5e5aec895ea79 | 2 | Jini/packages/core/src/contracts/site/http-kit-rate-limit.ts:9 (RateLimitProfile, 3), Jini/packages/integrations/src/api-connections/budgets.ts:87 (ConnectionBudgetLimiterProfile, 3) |
| c7fd8c5dcb9cf48f16e00dddd757ddf9793be9d521d7e753936fe0f45fe0da98 | 2 | Jini/packages/cms/src/forms/capability-card.ts:4 (FormsCapabilityCardHost, 3), Jini/packages/cms/src/posts/capability-card.ts:4 (ContentCapabilityCardHost, 3) |
| c95d6c2960cb131ac9a1b72499c271ce2b1c1203dce4f23011344190b1effcfe | 2 | Jini/packages/agentic/src/core/page-navigation.ts:18 (ResolvedPageEntity, 3), Jini/packages/core/src/contracts/site/agentic.ts:23 (ResolvedPageEntity, 3) |
| c9d81fa892ad7b2d4a0c95967500ac83f048dedd90250bca339e8a1709d442e8 | 2 | Jini/packages/agent-plugins/src/lifecycle/ports.ts:14 (AgentPluginClockPort, 3), Jini/packages/node-adapters/src/agent-plugins.ts:16 (AgentPluginClockPort, 3) |
| ca21fe076bfb4be864546947b635c9f831de2977f37cd2dfe88a0b0dd9132f64 | 2 | Jini/packages/agent-runtime/src/providers/azure-chat.ts:96 (AzureToolCallParam, 3), Jini/packages/agent-runtime/src/providers/openai-chat-types.ts:15 (OpenAiToolCallParam, 3) |
| ca39b4be5c947e7c152a75d7479c0c0fccc0dbbd5356ed3c356b49d837455b25 | 2 | Jini/packages/admin/src/react/kit-ui-types.ts:112 (HtmlPreviewState, 3), Jini/packages/ui/src/features/admin-widgets/components/useDebouncedHtmlPreview.hooks.ts:4 (HtmlPreviewState, 3) |
| cc65fe6beb75f3d65a21ab1cd2b3877998e4c698921ec1694c7bb86ad094a584 | 2 | Jini/packages/core/src/contracts/site/platform-mail.ts:52 (MailActivityFilter, 3), Jini/packages/platform/src/mail/activity/ports.ts:40 (MailActivityFilter, 3) |
| cc6b7eb045c6b7a06a6f7da1aeb035ce94e1afcbbee690dbab861ac43eb86df8 | 2 | Jini/packages/core/src/contracts/site/platform-mail.ts:103 (MailPermissionIds, 3), Jini/packages/platform/src/mail/activity/activity.ts:25 (MailPermissionIds, 3) |
| d08be3277e59a04d6827b514b837f96c74f783bb93b700094ca32bfe63fe23b5 | 2 | Jini/packages/platform/src/mail/delivery-wrapper.ts:23 (MailPolicyWrapperOptions, 3), Tovu/apps/website/src/server/runtime/boot/mail-delivery-policy.ts:26 (MailPolicyWrapperOptions, 3) |
| d1ce5d56ee83438e8d6a6edf40a99456b09fa503e1d6d090b25cbb85f1381457 | 2 | Jini/packages/admin/src/screens/email/email-api.types.ts:48 (MailProviderCredentialInput, 3), Jini/packages/cms/src/admin-http/routes/system/mail-providers.ts:132 (MailProviderCredentialInput, 3) |
| d308bae2facc1e166be4e2a5627f25c4fb1ec963a41e8ba264cdee545525fc40 | 2 | Jini/packages/admin/src/react/kit-chat-types.ts:203 (ChatAttachmentValidatorOptions, 3), Jini/packages/chat/src/core/assistant-client/attachment-liveness.ts:29 (ChatAttachmentValidatorOptions, 3) |
| d54e811bf329f6c060202639af8b0498e4c258fd33c2bb20f7d4e793255c9483 | 2 | Jini/packages/cms/src/public-http/routes/members/complete-sign-in.ts:23 (MemberCompleteSignInResult, 3), Jini/packages/cms/src/public-http/routes/members/password-sign-in.ts:14 (MemberPasswordSignInResult, 3) |
| d789c9df0f799438cba7c82e0d796ba500e5e0ba46a29280b98127532f22d986 | 2 | Jini/packages/sandbox/src/core/ports.ts:69 (CommandResult, 3), Jini/packages/sandbox/src/e2b/e2b-sandbox-handle.ts:28 (E2bCommandResult, 3) |
| d940144fb775875b8f0aec467e12336126582fc5519245185fff6cfbf07d8096 | 2 | Jini/packages/devops/src/backup/site/backup-service.ts:162 (Refusal, 3), Jini/packages/devops/src/backup/upload.node.ts:26 (PushFailure, 3) |
| d9caff288437a23567f5afc0d572659d57896ddbf7b4486b599f37130334275f | 2 | Jini/packages/core/src/contracts/blob-gc.ts:14 (BlobIdentity, 3), Tovu/apps/website/src/server/runtime/composition/retention-policies/media-bytes.ts:15 (MediaBytesProbeInput, 3) |
| da3a7aaf311184688f6de1a9c803c2253e7ead79193e99a32ae742102062c969 | 2 | Jini/packages/cms/src/media/image-codec.ts:7 (EncodedImage, 3), Jini/packages/core/src/contracts/site/cms-media.ts:152 (EncodedImage, 3) |
| dc02ae9e51318b27f60be90d2cd6fc22a4bb41bdfb587f7ad8742695e1246580 | 2 | Jini/packages/admin/src/deployment/api/deployment-api.ts:5 (DeploymentApiDeps, 3), Jini/packages/admin/src/security/api/security-api.ts:5 (SecurityApiDeps, 3) |
| e0fd0dcf27770e808f09fe0dbfd400df6ce6cd60d342433f6194b2346ae87b62 | 2 | Jini/packages/memory/src/entry-frontmatter.ts:25 (EntryFrontmatter, 3), Jini/packages/memory/src/extract-facts.ts:280 (NoteDraft, 3) |
| e3c378970caf9d3ddd3ec428ef3f11e171ea4383e0222031143ea8afa565cc97 | 2 | Jini/packages/admin/src/screens/sites/sites-list-rules.ts:10 (SitesListRuleSite, 3), Jini/packages/admin/src/screens/sites/sites-screen-ports.ts:13 (SitesScreenSite, 3) |
| e87957c8279e086ac824f618be69c0229ef24d9359f2d5e0ca4be8b9a558b512 | 2 | Jini/packages/cms/src/settings/site/site-title-preservation.ts:18 (SiteTitlePreservationStorePort, 3), Jini/packages/cms/src/settings/site/site-title.ts:92 (SiteTitlePreservationStorePort, 3) |
| e9030a02535da7f1a68fcfcefd2b7a667ef0231a1649a62934f4676cde48e9e4 | 2 | Jini/packages/core/src/contracts/site/search.ts:127 (SearchRevisionState, 3), Jini/packages/search/src/contract.ts:148 (SearchRevisionState, 3) |
| ea5414021f28d59af4cd252de4d65ea53ad699f1be959254bd0dfa5a8da878be | 2 | Jini/packages/admin/src/shell/components/WidgetConfigFields/media-content-rules.ts:36 (MediaItem, 3), Jini/packages/cms/src/react/widgets/WidgetConfigFields/media-content-rules.ts:41 (MediaItem, 3) |
| ebf0427b25c3f11de3bff9d4e075382721d1416a3dad850dcbd89ba8e3dd21da | 2 | Jini/packages/agent-plugins/src/admin-surfaces/surface-capabilities.ts:71 (AdminSurfaceAuthorizationStart, 3), Jini/packages/core/src/contracts/site/agent-plugins-admin-surfaces.ts:154 (AdminSurfaceAuthorizationStart, 3) |
| ecb2aa8eb4ab0162247ca74a224a5d57d2994c7f49e1815a0f0fe3fd8524ff63 | 2 | Jini/packages/admin/src/security/controllers/access-tokens.controller.ts:118 (AccessTokensControllerOptions, 3), Jini/packages/admin/src/security/controllers/other-credentials.controller.ts:7 (OtherCredentialsControllerOptions, 3) |
| f12ac809d8bec4202f3f6ddd93cd6ed8d545622f820d5bf0a40a676f6b19553f | 2 | Jini/packages/agent-plugins/src/lifecycle/contribution-loader.ts:25 (PluginContributionPorts, 3), Jini/packages/plugins/src/host/ports.ts:70 (PluginContributionPorts, 3) |
| f4afdbfaca3f2ff2d7dfa0e5475850fc8cff2a089bb7c650a8ed646e941a2234 | 2 | Jini/packages/agent-plugins/src/ffmpeg-transcode/adapter.ts:21 (VideoBinaries, 3), Jini/packages/cms/src/media/video-frames.ffmpeg.ts:11 (VideoBinaries, 3) |
| f6c29f7833ee1ffe32fa30aa67ce4e8d54d7cdbefff30635f3530063b71536df | 2 | Jini/packages/admin/src/shell/components/WidgetConfigFields/media-content-rules.ts:53 (MediaContentState, 3), Jini/packages/cms/src/react/widgets/WidgetConfigFields/media-content-rules.ts:59 (MediaContentState, 3) |
| f75606cfad8e8c992a3d0ca4268d99ffe6f4b57c04f053ac62d8c6730b51406e | 2 | Jini/packages/cms/src/html/site/source-edits.ts:5 (Edit, 3), Jini/packages/devops/src/backup/site/static-download-html.ts:14 (Edit, 3) |

## Same name in multiple files

| Name | Count | Files |
| --- | ---: | --- |
| AgentToolDefinition | 23 | Jini/packages/cms/src/comments/agent-tools.ts, Jini/packages/cms/src/content-duplication/agent-tools.ts, Jini/packages/cms/src/forms/agent-tools.ts, Jini/packages/cms/src/fs-files/agent-tools.ts, Jini/packages/cms/src/media/site-generation/agent-tools.ts, Jini/packages/cms/src/media/site-import/agent-tools.ts, Jini/packages/cms/src/pages/agent-tools.ts, Jini/packages/cms/src/posts/agent-tools.ts, Jini/packages/cms/src/publish/content/agent-tools.ts, Jini/packages/cms/src/seo/agent-tools.ts, Jini/packages/cms/src/site-inspection/agent-tools.ts, Jini/packages/core/src/agent-tools.ts, Jini/packages/db/src/recovery/agent-tools.ts, Jini/packages/devops/src/deploy/site/agent-tools.ts, Jini/packages/diagnostics/src/web-evidence/agent-tools.ts, Jini/packages/diagnostics/src/web-evidence/web-screenshot/agent-tools.ts, Jini/packages/integrations/src/webhooks/tools/agent-tools.ts, Jini/packages/mcp/src/external/agent-tools.ts, Jini/packages/plugins/src/runtime/agent-tools.ts, Jini/packages/user-management/src/members/agent-tools.ts, Jini/packages/user-management/src/newsletter/agent-tools.ts, Tovu/apps/website/src/features/sites/agent-tools.ts, Tovu/apps/website/src/features/theme/agent-tools.ts |
| AgentToolSideEffect | 20 | Jini/packages/cms/src/comments/agent-tools.ts, Jini/packages/cms/src/content-duplication/agent-tools.ts, Jini/packages/cms/src/forms/agent-tools.ts, Jini/packages/cms/src/fs-files/agent-tools.ts, Jini/packages/cms/src/pages/agent-tools.ts, Jini/packages/cms/src/posts/agent-tools.ts, Jini/packages/cms/src/publish/content/agent-tools.ts, Jini/packages/cms/src/seo/agent-tools.ts, Jini/packages/cms/src/site-inspection/agent-tools.ts, Jini/packages/core/src/agent-tools.ts, Jini/packages/db/src/recovery/agent-tools.ts, Jini/packages/devops/src/deploy/site/agent-tools.ts, Jini/packages/diagnostics/src/web-evidence/agent-tools.ts, Jini/packages/integrations/src/webhooks/tools/agent-tools.ts, Jini/packages/mcp/src/external/agent-tools.ts, Jini/packages/plugins/src/runtime/agent-tools.ts, Jini/packages/user-management/src/members/agent-tools.ts, Jini/packages/user-management/src/newsletter/agent-tools.ts, Tovu/apps/website/src/features/sites/agent-tools.ts, Tovu/apps/website/src/features/theme/agent-tools.ts |
| IconProps | 5 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/admin/src/screens/observability/observability-visuals.tsx, Jini/packages/admin/src/screens/plugins/agent-plugins-visuals.tsx, Jini/packages/admin/src/screens/plugins/plugins-visuals.tsx, Jini/packages/ui/src/features/interactive-ui/providers/shadcn/icons.tsx |
| SecretInputProps | 5 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/admin/src/shell/components/SecretInput/SecretInput.tsx, Jini/packages/ui-kit/src/react/SecretInput.tsx, Jini/packages/ui/src/react/components/SecretInput.tsx, Jini/packages/user-management/src/react/kit.tsx |
| SelectOption | 5 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/core/src/contracts/cards.ts, Jini/packages/ui-kit/src/react/types.ts, Jini/packages/ui/src/features/admin-widgets/components/Select/Select.hooks.tsx, Jini/packages/ui/src/features/interactive-ui/providers/shadcn/select-field.tsx |
| SelectProps | 5 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui-kit/src/react/types.ts, Jini/packages/ui/src/features/admin-widgets/components/Select/Select.tsx, Jini/packages/ui/src/features/mcp-ui/surfaces/select.ts, Tovu/apps/admin/src/components/Select/Select.tsx |
| AgentToolActorClassRule | 4 | Jini/packages/cms/src/comments/agent-tools.ts, Jini/packages/cms/src/forms/agent-tools.ts, Jini/packages/core/src/agent-tools.ts, Jini/packages/devops/src/deploy/site/agent-tools.ts |
| AuthorizeFn | 4 | Jini/packages/cms/src/taxonomy/write-contracts.ts, Jini/packages/core/src/contracts/events/command.ts, Jini/packages/core/src/gated-mutations/ports.ts, Jini/packages/core/src/settings/write-service.ts |
| CommentStatus | 4 | Jini/packages/admin/src/core/ports/comments.ts, Jini/packages/admin/src/screens/comments/api/comments-api.types.ts, Jini/packages/cms/src/comments/types.ts, Jini/packages/core/src/contracts/site/comments-providers.ts |
| CommitSiteInput | 4 | Jini/packages/devops/src/source-control/contracts.ts, Jini/packages/devops/src/source-control/site/provider-module.ts, Jini/packages/devops/src/source-control/site/tool-registrations.ts, Tovu/apps/website/src/features/source-control/commit-site.ts |
| FilesystemPort | 4 | Jini/packages/agent-plugins/src/lifecycle/ports.ts, Jini/packages/agentic/src/skills/install/ports.ts, Jini/packages/devops/src/checks/ports.ts, Jini/packages/node-adapters/src/agent-plugins.ts |
| MediaKind | 4 | Jini/packages/admin/src/shell/components/WidgetConfigFields/media-content-rules.ts, Jini/packages/cms/src/media/types.ts, Jini/packages/cms/src/react/widgets/WidgetConfigFields/media-content-rules.ts, Jini/packages/core/src/contracts/site/cms-media.ts |
| OutboxPort | 4 | Jini/packages/cms/src/content-types/write-service.ts, Jini/packages/cms/src/entries/write-service.ts, Jini/packages/core/src/contracts/events/ports.ts, Jini/packages/infra/src/events/outbox/ports.ts |
| PrincipalKind | 4 | Jini/packages/core/src/contracts/site/user-management.ts, Jini/packages/core/src/gated-mutations/ports.ts, Jini/packages/db/src/recovery/recovery-orchestrator.ts, Jini/packages/user-management/src/core/types.ts |
| SaveState | 4 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/admin/src/screens/assistant-settings/visitor-credential-form-port.ts, Jini/packages/admin/src/screens/email/hooks/use-email-sender.hooks.ts, Jini/packages/ui/src/features/panel-kit/hooks/settings-slice.helpers.ts |
| SourceControlProviderDescriptor | 4 | Jini/packages/cms/src/admin-http/routes/system/source-control-credentials.ts, Jini/packages/devops/src/source-control/contracts.ts, Jini/packages/devops/src/source-control/site/store.ts, Tovu/apps/website/src/features/source-control/provider-registry.ts |
| SourceControlProviderRegistry | 4 | Jini/packages/cms/src/admin-http/routes/system/source-control-credentials.ts, Jini/packages/devops/src/source-control/contracts.ts, Jini/packages/devops/src/source-control/site/store.ts, Tovu/apps/website/src/features/source-control/provider-registry.ts |
| ToolCatalogEntry | 4 | Jini/packages/daemon/src/http/tool-catalog.ts, Jini/packages/registry/src/tool-catalog-builder/ports.ts, Jini/packages/registry/src/tool-catalog/index.ts, Tovu/apps/website/src/assistant/tool-catalog-query.ts |
| AdminFormDefinition | 3 | Jini/packages/admin/src/core/ports/forms.ts, Jini/packages/admin/src/forms/models.ts, Jini/packages/admin/src/screens/forms/api/forms-api.types.ts |
| AdminFormField | 3 | Jini/packages/admin/src/core/ports/forms.ts, Jini/packages/admin/src/forms/models.ts, Jini/packages/admin/src/screens/forms/api/forms-api.types.ts |
| AdminFormSubmission | 3 | Jini/packages/admin/src/core/ports/forms.ts, Jini/packages/admin/src/forms/models.ts, Jini/packages/admin/src/screens/forms/api/forms-api.types.ts |
| AdminMedia | 3 | Jini/packages/admin/src/core/ports/media.ts, Jini/packages/admin/src/seo/models.ts, Jini/packages/core/src/contracts/site/cms-admin-media.ts |
| AdminMember | 3 | Jini/packages/admin/src/core/ports/members.ts, Jini/packages/core/src/contracts/site/user-management-react.ts, Jini/packages/user-management/src/admin/models.ts |
| AdminPost | 3 | Jini/packages/admin/src/posts/api/posts-api.types.ts, Jini/packages/admin/src/seo/models.ts, Jini/packages/core/src/contracts/headless/contracts.ts |
| AgentDiagnostic | 3 | Jini/packages/core/src/contracts/execution.ts, Jini/packages/core/src/contracts/site/agent-runtime.ts, Jini/packages/protocol/src/agent-catalog.ts |
| AgentDiagnosticReason | 3 | Jini/packages/core/src/contracts/execution.ts, Jini/packages/core/src/contracts/site/agent-runtime.ts, Jini/packages/protocol/src/agent-catalog.ts |
| AgentDiagnosticSeverity | 3 | Jini/packages/core/src/contracts/execution.ts, Jini/packages/core/src/contracts/site/agent-runtime.ts, Jini/packages/protocol/src/agent-catalog.ts |
| AgentFixIntent | 3 | Jini/packages/core/src/contracts/execution.ts, Jini/packages/core/src/contracts/site/agent-runtime.ts, Jini/packages/protocol/src/agent-catalog.ts |
| AgentPluginLayout | 3 | Jini/packages/agent-plugins/src/connect/federate-mcp.ts, Jini/packages/core/src/contracts/headless/plugin-host.ts, Jini/packages/core/src/contracts/site/agent-plugins-lifecycle.ts |
| ArchiveReaderPort | 3 | Jini/packages/agentic/src/skills/install/ports.ts, Jini/packages/devops/src/packaging/electron/ports.ts, Jini/packages/plugins/src/host/ports.ts |
| ArtifactManifest | 3 | Jini/packages/artifacts/src/manifest.ts, Jini/packages/chat/src/core/util/types.ts, Jini/packages/ui/src/renderers/types.ts |
| ArtifactStatus | 3 | Jini/packages/artifacts/src/manifest.ts, Jini/packages/chat/src/core/util/types.ts, Jini/packages/ui/src/renderers/types.ts |
| ArtifactTextSuppressor | 3 | Jini/packages/agent-runtime/src/agent-protocol/acp/text-suppression.ts, Jini/packages/artifacts/src/text-suppression.ts, Jini/packages/core/src/text/tagged-text-suppression.ts |
| ArtifactTextSuppressorStats | 3 | Jini/packages/agent-runtime/src/agent-protocol/acp/text-suppression.ts, Jini/packages/artifacts/src/text-suppression.ts, Jini/packages/core/src/text/tagged-text-suppression.ts |
| AssistantChatsClient | 3 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/admin/src/shell/hooks/use-assistant-chats.hooks.ts, Jini/packages/chat/src/react/hooks/assistant-chats-contracts.ts |
| AssistantChatsPort | 3 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/admin/src/shell/hooks/assistant-chats-port.hooks.ts, Jini/packages/chat/src/react/hooks/assistant-chats-contracts.ts |
| AssistantConversation | 3 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/admin/src/shell/hooks/assistant-chats-port.hooks.ts, Jini/packages/chat/src/core/assistant-client/messages.ts |
| AssistantRuntimePreferences | 3 | Jini/packages/admin/src/shell/components/AssistantDock/assistant-runtime-preferences.ts, Jini/packages/admin/src/shell/components/AssistantDock/hooks/use-assistant-runtime-preferences.hooks.ts, Tovu/apps/website/src/assistant/runtime-preferences.ts |
| ButtonProps | 3 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui-kit/src/react/types.ts, Jini/packages/ui/src/features/interactive-ui/providers/shadcn/button.tsx |
| CanvasEmbedPlaceholderDescriptor | 3 | Jini/packages/admin/src/pages/lib/embed-placeholder.ts, Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/features/html-editor/canvas-embed-placeholders.ts |
| ChatDatabase | 3 | Jini/packages/chat/src/store/runtime/kernel.ts, Jini/packages/chat/src/store/sql/tables.ts, Tovu/apps/website/src/platform/db/chat-kernel.ts |
| CommentsSettings | 3 | Jini/packages/admin/src/core/ports/comments.ts, Jini/packages/admin/src/screens/comments/api/comments-api.types.ts, Jini/packages/cms/src/comments/types.ts |
| ComposerDiscoveryArgument | 3 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/admin/src/screens/plugins/composer-capabilities.ts, Jini/packages/chat/src/react/slots.ts |
| ComposerDiscoveryGroup | 3 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/admin/src/screens/plugins/composer-capabilities.ts, Jini/packages/chat/src/react/slots.ts |
| ComposerDiscoveryItem | 3 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/admin/src/screens/plugins/composer-capabilities.ts, Jini/packages/chat/src/react/slots.ts |
| ConfirmDialogProps | 3 | Jini/packages/admin/src/react/components/ConfirmDialog/ConfirmDialog.tsx, Jini/packages/ui-kit/src/react/types.ts, Jini/packages/user-management/src/react/kit.tsx |
| CredentialConnection | 3 | Jini/packages/core/src/contracts/site/secrets-credential-token.ts, Jini/packages/integrations/src/credentialed-http/ports.ts, Jini/packages/platform/src/secrets/credential-token.ts |
| DataTableColumn | 3 | Jini/packages/admin/src/react/components/DataTable.tsx, Jini/packages/ui/src/features/interactive-ui/providers/native/data-table.tsx, Jini/packages/ui/src/features/interactive-ui/providers/shadcn/data-table.tsx |
| DataTableProps | 3 | Jini/packages/admin/src/react/components/DataTable.tsx, Jini/packages/ui/src/features/interactive-ui/providers/native/data-table.tsx, Jini/packages/ui/src/features/interactive-ui/providers/shadcn/data-table.tsx |
| Deps | 3 | Jini/packages/user-management/src/identity/permission-list-tool.ts, Tovu/apps/website/src/features/publish-content/disconnect-tool.ts, Tovu/apps/website/src/features/theme/page-publish-tool.ts |
| DnsRecordType | 3 | Jini/packages/core/src/net/public-dns-vocabulary.ts, Jini/packages/core/src/provider-registry.ts, Jini/packages/devops/src/dns/contract.ts |
| ExecutionCredentialPort | 3 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/agent-runtime/src/providers/credentials.ts, Jini/packages/ui/src/features/execution/react/hooks/use-execution-credential.hooks.ts |
| ExportReport | 3 | Jini/packages/devops/src/backup/site/static-copy.ts, Jini/packages/devops/src/static-export/contracts.ts, Tovu/packages/contracts/src/export-report.ts |
| ExportSiteOptions | 3 | Jini/packages/devops/src/static-export/contracts.ts, Jini/packages/devops/src/static-export/site/site-exporter.ts, Tovu/apps/website/src/features/site-export/site-exporter.ts |
| FieldDescriptor | 3 | Jini/packages/cms/src/forms/types.ts, Jini/packages/core/src/agent-handles/field-descriptor.ts, Jini/packages/core/src/contracts/site/cms-forms.ts |
| FormDefinitionStatus | 3 | Jini/packages/admin/src/core/ports/forms.ts, Jini/packages/cms/src/forms/types.ts, Jini/packages/core/src/contracts/site/cms-forms.ts |
| HtmlAttributeRow | 3 | Jini/packages/admin/src/shell/components/WidgetConfigFields/HtmlAttributeRows.hooks.ts, Jini/packages/admin/src/shell/components/WidgetConfigFields/media-content-rules.ts, Jini/packages/cms/src/react/widgets/WidgetConfigFields/HtmlAttributeRows.tsx |
| HttpClientPort | 3 | Jini/packages/core/src/primitives/http.ts, Jini/packages/integrations/src/webhooks/site/delivery.ts, Tovu/apps/website/src/platform/http/ports.ts |
| I18nProviderProps | 3 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/features/i18n/context.tsx, Jini/packages/ui/src/renderers/react/i18n.tsx |
| InfoTipProps | 3 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/features/admin-widgets/components/InfoTip.tsx, Jini/packages/user-management/src/react/kit.tsx |
| JsonObject | 3 | Jini/packages/agent-runtime/src/json-event-stream-shared.ts, Jini/packages/core/src/primitives/json.ts, Jini/packages/db/src/core/row-values.ts |
| LastConversationStore | 3 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/admin/src/shell/hooks/use-assistant-chats.hooks.ts, Jini/packages/chat/src/react/hooks/last-conversation-store.ts |
| MailActivityFilter | 3 | Jini/packages/admin/src/screens/email/email-api.types.ts, Jini/packages/core/src/contracts/site/platform-mail.ts, Jini/packages/platform/src/mail/activity/ports.ts |
| MailAdapterCreateContext | 3 | Jini/packages/agent-plugins/src/lifecycle/mail/contribution.ts, Jini/packages/core/src/contracts/mail/adapter-module.ts, Tovu/apps/website/src/platform/mail/adapter-module.ts |
| MailAdapterModule | 3 | Jini/packages/agent-plugins/src/lifecycle/mail/contribution.ts, Jini/packages/core/src/contracts/mail/adapter-module.ts, Tovu/apps/website/src/platform/mail/adapter-module.ts |
| MailFeedbackRouteDeps | 3 | Jini/packages/cms/src/admin-http/routes/system/mail-activity.ts, Jini/packages/platform/src/mail/feedback-route.ts, Jini/packages/user-management/src/public-http/routes/mail/feedback.ts |
| MailProviderCredentialInput | 3 | Jini/packages/admin/src/screens/email/email-api.types.ts, Jini/packages/cms/src/admin-http/routes/system/mail-providers.ts, Jini/packages/user-management/src/mail/status/provider-operations.ts |
| MailSuppressionEntry | 3 | Jini/packages/admin/src/screens/email/email-api.types.ts, Jini/packages/core/src/contracts/site/platform-mail.ts, Jini/packages/platform/src/mail/activity/ports.ts |
| MailSuppressionRemovalPlan | 3 | Jini/packages/admin/src/screens/email/email-api.types.ts, Jini/packages/cms/src/admin-http/routes/system/mail-activity.ts, Jini/packages/platform/src/mail/activity/suppressions.ts |
| MediaPickerPort | 3 | Jini/packages/admin/src/contracts/media-picker.ts, Jini/packages/admin/src/shell/components/MediaPickerDialog/media-picker-port.hooks.ts, Jini/packages/cms/src/react/media/MediaPickerDialog/MediaPickerDialog.hooks.tsx |
| MediaProviderCredentials | 3 | Jini/packages/admin/src/react/kit-media-providers.ts, Jini/packages/core/src/contracts/site/media-provider-contribution.ts, Jini/packages/ui/src/features/media-providers/types.ts |
| MediaProvidersPort | 3 | Jini/packages/admin/src/media/ports.ts, Jini/packages/admin/src/react/kit-media-providers.ts, Jini/packages/ui/src/features/media-providers/ports.ts |
| MembersController | 3 | Jini/packages/user-management/src/admin/controllers/members.controller.ts, Jini/packages/user-management/src/react/members/hooks/use-members.hooks.ts, Tovu/apps/admin/src/features/members/hooks/members-controller.hooks.ts |
| NoticeProps | 3 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui-kit/src/react/types.ts, Jini/packages/ui/src/react/components/Notice.tsx |
| PluginHookFailure | 3 | Jini/packages/cms/src/admin-http/http/plugin-hook-error.ts, Jini/packages/cms/src/admin-http/routes/plugins/preview.ts, Jini/packages/cms/src/publish/content/apply-failure.ts |
| PluginInstallPreview | 3 | Jini/packages/admin/src/screens/plugins/hooks/plugin-install-port.hooks.ts, Jini/packages/core/src/contracts/site/host-node.ts, Jini/packages/plugins/src/host/node/install.ts |
| PluginManifest | 3 | Jini/packages/agent-plugins/src/manifest.ts, Jini/packages/core/src/contracts/site/host-node.ts, Jini/packages/plugins/src/host/manifest-types.ts |
| PluginPackageFiles | 3 | Jini/packages/admin/src/screens/plugins/PluginPackageFilesModal.tsx, Jini/packages/core/src/contracts/site/host-node.ts, Jini/packages/plugins/src/host/node/package-files.ts |
| PluginTier | 3 | Jini/packages/core/src/contracts/site/db-data-modules.ts, Jini/packages/core/src/contracts/site/host-node.ts, Jini/packages/plugins/src/host/manifest-types.ts |
| ProviderPreset | 3 | Jini/packages/admin/src/screens/assistant-settings/visitor-credential-form-port.ts, Jini/packages/core/src/contracts/execution.ts, Jini/packages/core/src/provider-catalog.ts |
| PublishContentDeps | 3 | Jini/packages/cms/src/posts/publish-content.ts, Jini/packages/cms/src/publish/content/type-registry.ts, Tovu/apps/website/src/features/publish-content/type-registry.ts |
| RemoveEntity | 3 | Jini/packages/cms/src/trash/ports.ts, Jini/packages/cms/src/trash/site/ports.ts, Jini/packages/core/src/contracts/site/plugins-host.ts |
| ReportedErrorDescription | 3 | Jini/packages/diagnostics/src/observability/errors.ts, Jini/packages/provider-plugins/src/observability-opentelemetry/contract.ts, Jini/packages/provider-plugins/src/observability-sentry/contract.ts |
| RequestEditHtml | 3 | Jini/packages/admin/src/pages/hooks/use-editor-html-jump.hooks.ts, Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/features/html-editor/editor-blocks.ts |
| RestorePointCostClass | 3 | Jini/packages/admin/src/core/ports/database.ts, Jini/packages/cms/src/admin-http/routes/database/restore-points.ts, Jini/packages/db/src/tools/restore-points.ts |
| Result | 3 | Jini/packages/core/src/contracts/server/result.ts, Jini/packages/core/src/primitives/result.ts, Jini/packages/db/src/recovery/recovery-orchestrator.ts |
| RouteRegistration | 3 | Jini/packages/daemon/src/http/route-manifest.ts, Jini/packages/http-kit/src/route-registration-guard.ts, Tovu/apps/website/src/server/runtime/composition/modules/types.ts |
| Scheduler | 3 | Jini/packages/chat/src/server/run-finalizer/ports.ts, Jini/packages/http-kit/src/settings/contracts.ts, Jini/packages/infra/src/events/outbox/ports.ts |
| SeoIssue | 3 | Jini/packages/admin/src/screens/seo/api/seo-api.types.ts, Jini/packages/admin/src/seo/models.ts, Jini/packages/cms/src/seo/types.ts |
| SeoIssueSeverity | 3 | Jini/packages/admin/src/core/ports/seo.ts, Jini/packages/admin/src/screens/seo/api/seo-api.types.ts, Jini/packages/cms/src/seo/types.ts |
| SeoSettings | 3 | Jini/packages/admin/src/screens/seo/api/seo-api.types.ts, Jini/packages/admin/src/seo/models.ts, Jini/packages/cms/src/seo/types.ts |
| SeoSettingsPatch | 3 | Jini/packages/admin/src/screens/seo/api/seo-api.types.ts, Jini/packages/admin/src/seo/models.ts, Jini/packages/cms/src/seo/site/settings.ts |
| SettingsRefreshScope | 3 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/admin/src/shell/lib/settings-refresh-bus.ts, Jini/packages/ui/src/features/panel-kit/hooks/settings-slice.helpers.ts |
| SettingsSliceOptions | 3 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/panel-kit/hooks/settings-slice.helpers.ts, Tovu/apps/admin/src/hooks/use-settings-slice.hooks.ts |
| SettingsToolDeps | 3 | Jini/packages/cms/src/settings/site/tool-deps.ts, Jini/packages/core/src/settings/tool-registrations.ts, Tovu/apps/website/src/features/settings/tool-registrations.ts |
| ShareDatabaseProjection | 3 | Jini/packages/devops/src/backup/site/share-database/projection.ts, Jini/packages/devops/src/backup/site/share-preparation-steps.ts, Tovu/apps/website/src/features/site-backup/share-policy.ts |
| SiteBackupPlan | 3 | Jini/packages/devops/src/backup/plan-store.node.ts, Jini/packages/devops/src/backup/site/backup-service.ts, Tovu/apps/website/src/features/site-backup/plan-content.ts |
| SiteBackupToolDeps | 3 | Jini/packages/devops/src/backup/site/backup-service.ts, Jini/packages/devops/src/backup/site/tool-registrations.ts, Tovu/apps/website/src/features/site-backup/backup-service.ts |
| SourceControlCommitOutcome | 3 | Jini/packages/devops/src/source-control/contracts.ts, Jini/packages/devops/src/source-control/site/tool-registrations.ts, Tovu/apps/website/src/features/source-control/commit-site.ts |
| SourceControlProvider | 3 | Jini/packages/admin/src/source-control/models.ts, Jini/packages/devops/src/source-control/contracts.ts, Jini/packages/devops/src/source-control/site/provider-module.ts |
| StandingDraftAutosavePort | 3 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/features/panel-kit/hooks/use-standing-draft-autosave.hooks.ts, Tovu/apps/admin/src/hooks/use-standing-draft-autosave.hooks.ts |
| StartRunInput | 3 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/core/transport.ts, Jini/packages/daemon/src/run-lifecycle.ts |
| TestContext | 3 | Tovu/apps/desktop/src/renderer/app-hooks.test-support.ts, Tovu/apps/desktop/src/renderer/app-render-harness.ts, Tovu/apps/desktop/src/renderer/app/component-harness.ts |
| ToastProps | 3 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui-kit/src/react/types.ts, Jini/packages/ui/src/react/components/Toast.tsx |
| ToolCatalogQuery | 3 | Jini/packages/daemon/src/http/tool-catalog.ts, Jini/packages/registry/src/tool-catalog-builder/ports.ts, Jini/packages/registry/src/tool-catalog/index.ts |
| ToolResultMediaBlock | 3 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/core/src/contracts/site/chat-core.ts, Jini/packages/daemon/src/tool-result-media.ts |
| TrustedPluginPackagesQuery | 3 | Jini/packages/agent-plugins/src/lifecycle/trusted-plugin-files.ts, Jini/packages/plugins/src/host/ports.ts, Tovu/apps/website/src/features/agent-plugins/lifecycle.ts |
| UninstallAgentPluginRequired | 3 | Jini/packages/agent-plugins/src/site/uninstall-tool.ts, Jini/packages/core/src/contracts/site/agent-plugins-lifecycle.ts, Tovu/apps/website/src/features/agent-plugins/lifecycle.ts |
| UnknownRecord | 3 | Jini/packages/agent-runtime/src/agent-protocol/acp/types.ts, Jini/packages/daemon/src/ports/agent-runtime-sessions.ts, Jini/packages/devops/src/core/deploy-types.ts |
| UseAssistantChats | 3 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/admin/src/shell/hooks/use-assistant-chats.hooks.ts, Jini/packages/chat/src/react/hooks/assistant-chats-contracts.ts |
| VendorCredentialSetRecord | 3 | Jini/packages/core/src/contracts/site/vendor-credentials.ts, Jini/packages/core/src/contracts/vault/vendor-credential-sets.ts, Jini/packages/devops/src/deploy/site/publish-credentials/store.ts |
| VendorCredentialSetRepoPort | 3 | Jini/packages/core/src/contracts/site/vendor-credentials.ts, Jini/packages/core/src/contracts/vault/vendor-credential-sets.ts, Jini/packages/devops/src/deploy/site/publish-credentials/store.ts |
| VisitorToolLimits | 3 | Jini/packages/admin/src/shell/lib/visitor-tools.ts, Jini/packages/core/src/contracts/site/api-ai-assistant-api-types.ts, Jini/packages/core/src/contracts/site/site-assistant-visitor-tools-management.ts |
| VisitorToolMode | 3 | Jini/packages/admin/src/shell/lib/visitor-tools.ts, Jini/packages/core/src/contracts/site/api-ai-assistant-api-types.ts, Jini/packages/core/src/contracts/site/site-assistant-visitor-tools-management.ts |
| VisitorToolsView | 3 | Jini/packages/admin/src/shell/lib/visitor-tools.ts, Jini/packages/core/src/contracts/site/api-ai-assistant-api-types.ts, Jini/packages/core/src/contracts/site/site-assistant-visitor-tools-management.ts |
| Weekday | 3 | Jini/packages/core/src/contracts/site/routines.ts, Jini/packages/daemon/src/routines/types.ts, Jini/packages/ui/src/features/schedule-picker/types.ts |
| A2uiActionsRouteDeps | 2 | Jini/packages/daemon/src/http/a2ui-actions.ts, Tovu/apps/website/src/assistant/a2ui-actions-route.ts |
| A2uiSurfaceCardProps | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/react/components/A2uiSurfaceCard.tsx |
| AIHubMixGeminiImageRequest | 2 | Jini/packages/agent-runtime/src/providers/aihubmix.ts, Jini/packages/integrations/src/media-providers/dispatch/providers/aihubmix-shared.ts |
| AIHubMixProtocol | 2 | Jini/packages/agent-runtime/src/providers/aihubmix.ts, Jini/packages/integrations/src/media-providers/dispatch/providers/aihubmix-shared.ts |
| AccessTokenFormFields | 2 | Jini/packages/admin/src/security/access-token-providers.ts, Jini/packages/admin/src/security/host/hooks/use-access-tokens.hooks.ts |
| AccountFailure | 2 | Jini/packages/agent-runtime/src/agent-protocol/acp/account-failure.ts, Jini/packages/daemon/src/ports/agent-runtime-sessions.ts |
| AccountFailureClassifier | 2 | Jini/packages/agent-runtime/src/agent-protocol/acp/account-failure.ts, Jini/packages/daemon/src/ports/agent-runtime-sessions.ts |
| AcpChildProcess | 2 | Jini/packages/agent-runtime/src/agent-protocol/acp/types.ts, Jini/packages/daemon/src/ports/agent-runtime-sessions.ts |
| AcpMcpServerInput | 2 | Jini/packages/agent-runtime/src/agent-protocol/acp/session-params.ts, Jini/packages/daemon/src/ports/agent-runtime-sessions.ts |
| AcpPermissionDecision | 2 | Jini/packages/agent-runtime/src/agent-protocol/acp/session-types.ts, Jini/packages/daemon/src/ports/agent-runtime-sessions.ts |
| AcpPermissionHandler | 2 | Jini/packages/agent-runtime/src/agent-protocol/acp/session-types.ts, Jini/packages/daemon/src/ports/agent-runtime-sessions.ts |
| AcpPermissionOption | 2 | Jini/packages/agent-runtime/src/agent-protocol/acp/session-types.ts, Jini/packages/daemon/src/ports/agent-runtime-sessions.ts |
| AcpPermissionRequest | 2 | Jini/packages/agent-runtime/src/agent-protocol/acp/session-types.ts, Jini/packages/daemon/src/ports/agent-runtime-sessions.ts |
| AcpSessionController | 2 | Jini/packages/agent-runtime/src/agent-protocol/acp/session-types.ts, Jini/packages/daemon/src/ports/agent-runtime-sessions.ts |
| ActorIdentityInput | 2 | Jini/packages/cms/src/content-types/types.ts, Jini/packages/cms/src/entries/types.ts |
| AddSourceInput | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/source-config-list/types.ts |
| AddSourceResult | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/source-config-list/types.ts |
| AdminAnalyticsHit | 2 | Jini/packages/admin/src/core/ports/analytics.ts, Jini/packages/admin/src/screens/analytics/api/analytics-api.types.ts |
| AdminBrowserTelemetryDeps | 2 | Jini/packages/cms/src/admin-http/routes/system/browser-telemetry.ts, Tovu/apps/website/src/server/runtime/composition/modules/system-telemetry.ts |
| AdminComment | 2 | Jini/packages/admin/src/core/ports/comments.ts, Jini/packages/admin/src/screens/comments/api/comments-api.types.ts |
| AdminCommentsQueuePage | 2 | Jini/packages/admin/src/core/ports/comments.ts, Jini/packages/admin/src/screens/comments/api/comments-api.types.ts |
| AdminCreatedSite | 2 | Jini/packages/core/src/contracts/site/admin-sites.ts, Jini/packages/core/src/contracts/site/hooks-sites-port-hooks.ts |
| AdminCreatedSiteAgentPluginTokens | 2 | Jini/packages/core/src/contracts/site/admin-sites.ts, Jini/packages/core/src/contracts/site/hooks-sites-port-hooks.ts |
| AdminCredentialCopyResult | 2 | Jini/packages/admin/src/security/api/security-api.types.ts, Jini/packages/core/src/contracts/site/api-security-api-types.ts |
| AdminCredentialCopySource | 2 | Jini/packages/admin/src/security/api/security-api.types.ts, Jini/packages/core/src/contracts/site/api-security-api-types.ts |
| AdminCustomConnectionInput | 2 | Jini/packages/admin/src/security/api/security-api.types.ts, Jini/packages/core/src/contracts/site/api-security-api-types.ts |
| AdminCustomCredentialCategoryId | 2 | Jini/packages/admin/src/security/api/security-api.types.ts, Jini/packages/core/src/contracts/site/api-security-api-types.ts |
| AdminCustomCredentialSummary | 2 | Jini/packages/admin/src/security/api/security-api.types.ts, Jini/packages/core/src/contracts/site/api-security-api-types.ts |
| AdminCustomCredentialsSnapshot | 2 | Jini/packages/admin/src/security/api/security-api.types.ts, Jini/packages/core/src/contracts/site/api-security-api-types.ts |
| AdminFormNotify | 2 | Jini/packages/admin/src/forms/models.ts, Jini/packages/admin/src/screens/forms/api/forms-api.types.ts |
| AdminIdentityUser | 2 | Jini/packages/admin/src/core/ports/identity.ts, Jini/packages/core/src/contracts/site/user-management-react.ts |
| AdminLocalSiteAction | 2 | Jini/packages/core/src/contracts/site/admin-sites.ts, Jini/packages/core/src/contracts/site/hooks-sites-port-hooks.ts |
| AdminLocalSiteState | 2 | Jini/packages/core/src/contracts/site/admin-sites.ts, Jini/packages/core/src/contracts/site/hooks-sites-port-hooks.ts |
| AdminMenu | 2 | Jini/packages/admin/src/core/ports/menus.ts, Jini/packages/admin/src/screens/menus/api/menus-api.types.ts |
| AdminMenuItem | 2 | Jini/packages/admin/src/core/ports/menus.ts, Jini/packages/admin/src/screens/menus/api/menus-api.types.ts |
| AdminMenuItemAttrs | 2 | Jini/packages/admin/src/core/ports/menus.ts, Jini/packages/admin/src/screens/menus/api/menus-api.types.ts |
| AdminMenuMode | 2 | Jini/packages/admin/src/screens/menus/api/menus-api.types.ts, Jini/packages/core/src/contracts/site/cms-menus.ts |
| AdminMenuTarget | 2 | Jini/packages/admin/src/core/ports/menus.ts, Jini/packages/admin/src/screens/menus/api/menus-api.types.ts |
| AdminNavEntry | 2 | Jini/packages/admin/src/core/manifest/types.ts, Jini/packages/core/src/contracts/site/nav.ts |
| AdminNavGroup | 2 | Jini/packages/admin/src/core/manifest/rules.ts, Jini/packages/core/src/contracts/site/nav.ts |
| AdminNavItem | 2 | Jini/packages/admin/src/core/manifest/rules.ts, Jini/packages/core/src/contracts/site/nav.ts |
| AdminPolicy | 2 | Jini/packages/admin/src/core/ports/identity.ts, Jini/packages/core/src/contracts/site/user-management-react.ts |
| AdminPublishConnectionInput | 2 | Jini/packages/admin/src/security/api/security-api.types.ts, Jini/packages/core/src/contracts/site/api-security-api-types.ts |
| AdminPublishCredentialProviderId | 2 | Jini/packages/admin/src/security/api/security-api.types.ts, Jini/packages/core/src/contracts/site/api-security-api-types.ts |
| AdminPublishCredentialSummary | 2 | Jini/packages/admin/src/security/api/security-api.types.ts, Jini/packages/core/src/contracts/site/api-security-api-types.ts |
| AdminPublishCredentialVerification | 2 | Jini/packages/admin/src/security/api/security-api.types.ts, Jini/packages/core/src/contracts/site/api-security-api-types.ts |
| AdminPublishCredentialsSnapshot | 2 | Jini/packages/admin/src/security/api/security-api.types.ts, Jini/packages/core/src/contracts/site/api-security-api-types.ts |
| AdminPublishExecutionMode | 2 | Jini/packages/admin/src/security/api/security-api.types.ts, Jini/packages/core/src/contracts/site/api-security-api-types.ts |
| AdminPublishRunSnapshot | 2 | Jini/packages/admin/src/deployment/api/deployment-api.types.ts, Jini/packages/devops/src/deploy/react/hooks/use-static-publish.hooks.ts |
| AdminPublishSiteDeps | 2 | Tovu/apps/website/src/server/inbound/admin-http/routes/system/publish-site.ts, Tovu/apps/website/src/server/runtime/composition/modules/system-deploy.ts |
| AdminPublishTargetCredentialSpec | 2 | Jini/packages/admin/src/deployment/api/deployment-api.types.ts, Jini/packages/devops/src/deploy/react/rules.ts |
| AdminPublishTargetDescriptor | 2 | Jini/packages/admin/src/deployment/api/deployment-api.types.ts, Jini/packages/devops/src/deploy/react/rules.ts |
| AdminPublishTargetField | 2 | Jini/packages/admin/src/deployment/api/deployment-api.types.ts, Jini/packages/devops/src/deploy/react/rules.ts |
| AdminRole | 2 | Jini/packages/admin/src/core/ports/identity.ts, Jini/packages/core/src/contracts/site/user-management-react.ts |
| AdminSiteActivation | 2 | Jini/packages/core/src/contracts/site/admin-sites.ts, Jini/packages/core/src/contracts/site/hooks-sites-port-hooks.ts |
| AdminSiteBinding | 2 | Jini/packages/core/src/contracts/site/admin-sites.ts, Jini/packages/core/src/contracts/site/hooks-sites-port-hooks.ts |
| AdminSiteListEntry | 2 | Jini/packages/core/src/contracts/site/admin-sites.ts, Jini/packages/core/src/contracts/site/hooks-sites-port-hooks.ts |
| AdminSitesSnapshot | 2 | Jini/packages/core/src/contracts/site/admin-sites.ts, Jini/packages/core/src/contracts/site/hooks-sites-port-hooks.ts |
| AdminSourceControlConnectionInput | 2 | Jini/packages/admin/src/source-control/api/source-control-api.types.ts, Jini/packages/devops/src/source-control/react/rules.ts |
| AdminSourceControlCredentialSummary | 2 | Jini/packages/admin/src/source-control/api/source-control-api.types.ts, Jini/packages/devops/src/source-control/react/rules.ts |
| AdminSourceControlProviderDescriptor | 2 | Jini/packages/admin/src/source-control/api/source-control-api.types.ts, Jini/packages/devops/src/source-control/react/rules.ts |
| AdminSourceControlProviderId | 2 | Jini/packages/admin/src/source-control/api/source-control-api.types.ts, Jini/packages/devops/src/source-control/react/rules.ts |
| AdminSourceControlProvidersSnapshot | 2 | Jini/packages/admin/src/source-control/api/source-control-api.types.ts, Jini/packages/devops/src/source-control/react/rules.ts |
| AdminStaticPublishConfig | 2 | Jini/packages/admin/src/deployment/api/deployment-api.types.ts, Jini/packages/devops/src/deploy/react/hooks/use-static-publish.hooks.ts |
| AdminStaticPublishPreview | 2 | Jini/packages/admin/src/deployment/api/deployment-api.types.ts, Jini/packages/devops/src/deploy/react/hooks/use-static-publish.hooks.ts |
| AdminSurfaceAction | 2 | Jini/packages/agent-plugins/src/admin-surfaces/descriptor.ts, Jini/packages/core/src/contracts/site/agent-plugins-admin-surfaces.ts |
| AdminSurfaceActionFailure | 2 | Jini/packages/agent-plugins/src/admin-surfaces/protocol.ts, Jini/packages/core/src/contracts/site/agent-plugins-admin-surfaces.ts |
| AdminSurfaceActionOutcome | 2 | Jini/packages/agent-plugins/src/admin-surfaces/protocol.ts, Jini/packages/core/src/contracts/site/agent-plugins-admin-surfaces.ts |
| AdminSurfaceActionRequest | 2 | Jini/packages/admin/src/react/kit-admin-surfaces.ts, Jini/packages/agent-plugins/src/admin-surfaces/protocol.ts |
| AdminSurfaceActionResponse | 2 | Jini/packages/admin/src/react/kit-admin-surfaces.ts, Jini/packages/agent-plugins/src/admin-surfaces/protocol.ts |
| AdminSurfaceActionSchema | 2 | Jini/packages/agent-plugins/src/contracts/admin-surface-action-schema.ts, Jini/packages/core/src/contracts/site/agent-plugins-admin-surfaces.ts |
| AdminSurfaceAuthorizationStart | 2 | Jini/packages/agent-plugins/src/admin-surfaces/surface-capabilities.ts, Jini/packages/core/src/contracts/site/agent-plugins-admin-surfaces.ts |
| AdminSurfaceBootstrap | 2 | Jini/packages/agent-plugins/src/admin-surfaces/protocol.ts, Jini/packages/core/src/contracts/site/agent-plugins-admin-surfaces.ts |
| AdminSurfaceConnectionAction | 2 | Jini/packages/agent-plugins/src/admin-surfaces/surface-capabilities.ts, Jini/packages/core/src/contracts/site/agent-plugins-admin-surfaces.ts |
| AdminSurfaceConnectionState | 2 | Jini/packages/agent-plugins/src/admin-surfaces/surface-capabilities.ts, Jini/packages/core/src/contracts/site/agent-plugins-admin-surfaces.ts |
| AdminSurfaceConnectionStatus | 2 | Jini/packages/agent-plugins/src/admin-surfaces/surface-capabilities.ts, Jini/packages/core/src/contracts/site/agent-plugins-admin-surfaces.ts |
| AdminSurfaceConnections | 2 | Jini/packages/agent-plugins/src/admin-surfaces/surface-capabilities.ts, Jini/packages/core/src/contracts/site/agent-plugins-admin-surfaces.ts |
| AdminSurfaceFilesRouteDeps | 2 | Jini/packages/cms/src/public-http/routes/agent-plugin-surfaces/files.ts, Tovu/apps/website/src/server/runtime/composition/modules/agent-plugin-surface-files-route.ts |
| AdminSurfaceLinkVerdict | 2 | Jini/packages/admin/src/react/kit-admin-surfaces.ts, Jini/packages/agent-plugins/src/admin-surfaces/external-links.ts |
| AdminSurfaceMessageEvent | 2 | Jini/packages/admin/src/react/kit-admin-surfaces.ts, Jini/packages/agent-plugins/src/admin-surfaces/host-validator.ts |
| AdminSurfaceMessageVerdict | 2 | Jini/packages/admin/src/react/kit-admin-surfaces.ts, Jini/packages/agent-plugins/src/admin-surfaces/host-validator.ts |
| AdminSurfaceMountRecord | 2 | Jini/packages/admin/src/react/kit-admin-surfaces.ts, Jini/packages/agent-plugins/src/admin-surfaces/host-validator.ts |
| AdminSurfaceOpenLinkPort | 2 | Jini/packages/admin/src/react/kit-admin-surfaces.ts, Jini/packages/agent-plugins/src/admin-surfaces/external-links.ts |
| AdminSurfacePluginStatePersistence | 2 | Jini/packages/agent-plugins/src/admin-surfaces/plugin-state-persistence.ts, Jini/packages/core/src/contracts/site/agent-plugins-admin-surfaces.ts |
| AdminSurfaceRevocationOutcome | 2 | Jini/packages/agent-plugins/src/admin-surfaces/surface-capabilities.ts, Jini/packages/core/src/contracts/site/agent-plugins-admin-surfaces.ts |
| AdminSurfaceSignInAttempt | 2 | Jini/packages/agent-plugins/src/admin-surfaces/surface-capabilities.ts, Jini/packages/core/src/contracts/site/agent-plugins-admin-surfaces.ts |
| AdminSurfaceState | 2 | Jini/packages/agent-plugins/src/admin-surfaces/surface-capabilities.ts, Jini/packages/core/src/contracts/site/agent-plugins-admin-surfaces.ts |
| AdminSurfaceStateValue | 2 | Jini/packages/agent-plugins/src/admin-surfaces/surface-capabilities.ts, Jini/packages/core/src/contracts/site/agent-plugins-admin-surfaces.ts |
| AdminSurfaceTheme | 2 | Jini/packages/admin/src/react/kit-admin-surfaces.ts, Jini/packages/agent-plugins/src/admin-surfaces/theme.ts |
| AdminSurfaceThemeToken | 2 | Jini/packages/admin/src/react/kit-admin-surfaces.ts, Jini/packages/agent-plugins/src/admin-surfaces/theme.ts |
| AdminTheme | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/core/theme/types.ts |
| AdminThemeColors | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/core/theme/types.ts |
| AdminThemeDocument | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/core/theme/types.ts |
| AdminThemeTarget | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/core/theme/types.ts |
| AdminTokenSignInPlugin | 2 | Jini/packages/core/src/contracts/site/admin-sites.ts, Jini/packages/core/src/contracts/site/hooks-sites-port-hooks.ts |
| AdminTrashedSite | 2 | Jini/packages/core/src/contracts/site/admin-sites.ts, Jini/packages/core/src/contracts/site/hooks-sites-port-hooks.ts |
| AdminUser | 2 | Jini/packages/core/src/contracts/site/user-management-react.ts, Jini/packages/user-management/src/react/models.ts |
| AdminWebhookDeliveryResponse | 2 | Jini/packages/cms/src/admin-http/http/integrations.ts, Jini/packages/core/src/contracts/site/cms-integrations.ts |
| AdminWebhookDeliverySummary | 2 | Jini/packages/cms/src/admin-http/http/integrations.ts, Jini/packages/core/src/contracts/site/cms-integrations.ts |
| AdminWebhookSubscriptionResponse | 2 | Jini/packages/cms/src/admin-http/http/integrations.ts, Jini/packages/core/src/contracts/site/cms-integrations.ts |
| AdminWidget | 2 | Jini/packages/admin/src/screens/widgets/api/widgets-api.types.ts, Jini/packages/admin/src/widgets/models.ts |
| AdminWidgetArea | 2 | Jini/packages/admin/src/screens/widgets/api/widgets-api.types.ts, Jini/packages/admin/src/widgets/models.ts |
| AdminWidgetPlacement | 2 | Jini/packages/admin/src/screens/widgets/api/widgets-api.types.ts, Jini/packages/admin/src/widgets/models.ts |
| AdminWidgetRegionBinding | 2 | Jini/packages/admin/src/screens/widgets/api/widgets-api.types.ts, Jini/packages/admin/src/widgets/models.ts |
| AdminWidgetType | 2 | Jini/packages/admin/src/screens/widgets/api/widgets-api.types.ts, Jini/packages/admin/src/widgets/models.ts |
| AdminWidgetWhereUsed | 2 | Jini/packages/admin/src/screens/widgets/api/widgets-api.types.ts, Jini/packages/admin/src/widgets/models.ts |
| AdminWidgetWhereUsedReference | 2 | Jini/packages/admin/src/screens/widgets/api/widgets-api.types.ts, Jini/packages/admin/src/widgets/models.ts |
| AdmissionDriftConnection | 2 | Jini/packages/admin/src/screens/settings/external-mcp-drift-types.ts, Jini/packages/mcp/src/react/external-mcp/hooks/use-external-mcp-admissions.hooks.ts |
| AdmissionDriftEntry | 2 | Jini/packages/admin/src/screens/settings/external-mcp-drift-types.ts, Jini/packages/mcp/src/react/external-mcp/hooks/use-external-mcp-admissions.hooks.ts |
| AgentAttrsPort | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui-kit/src/attrs.ts |
| AgentControlProps | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/react/hooks/useAgentHandle.ts |
| AgentEntityTarget | 2 | Jini/packages/agentic/src/core/page-navigation.ts, Jini/packages/core/src/contracts/site/agentic.ts |
| AgentEvent | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/core/src/contracts/site/chat-core.ts |
| AgentInventoryEntry | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/embed-widget/browser/agent-inventory.ts |
| AgentInventorySnapshot | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/embed-widget/browser/agent-inventory.ts |
| AgentInventorySnapshotArgs | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/embed-widget/browser/agent-inventory.ts |
| AgentModelContextLike | 2 | Jini/packages/agentic/src/core/dom/model-context.ts, Jini/packages/chat/src/react/surfaces.tsx |
| AgentModelContextToolRegistration | 2 | Jini/packages/agentic/src/core/dom/model-context.ts, Jini/packages/chat/src/react/surfaces.tsx |
| AgentNavigationScreen | 2 | Jini/packages/agentic/src/core/page-navigation.ts, Jini/packages/core/src/contracts/site/agentic.ts |
| AgentPluginAccessTokenToolDeps | 2 | Jini/packages/agent-plugins/src/connect/access-token-tool.ts, Tovu/apps/website/src/features/agent-plugins/access-token-tool.ts |
| AgentPluginArchiveEntry | 2 | Jini/packages/core/src/contracts/site/agent-plugins-lifecycle.ts, Tovu/apps/website/src/features/agent-plugins/lifecycle.ts |
| AgentPluginArchiveReaderPort | 2 | Jini/packages/core/src/contracts/site/agent-plugins-lifecycle.ts, Tovu/apps/website/src/features/agent-plugins/lifecycle.ts |
| AgentPluginClockPort | 2 | Jini/packages/agent-plugins/src/lifecycle/ports.ts, Jini/packages/node-adapters/src/agent-plugins.ts |
| AgentPluginGlyphKind | 2 | Jini/packages/admin/src/agent-plugins/rules.ts, Jini/packages/admin/src/screens/plugins/agent-plugins-visuals.tsx |
| AgentPluginIdsPort | 2 | Jini/packages/agent-plugins/src/lifecycle/ports.ts, Jini/packages/node-adapters/src/agent-plugins.ts |
| AgentPluginListRow | 2 | Jini/packages/admin/src/agent-plugins/models.ts, Jini/packages/agent-plugins/src/react/use-agent-plugins.hooks.ts |
| AgentPluginMcpPort | 2 | Jini/packages/agent-plugins/src/connect/ports.ts, Jini/packages/agent-plugins/src/site/service-ports.ts |
| AgentPluginMcpServicesPort | 2 | Jini/packages/agent-plugins/src/connect/ports.ts, Jini/packages/agent-plugins/src/site/service-ports.ts |
| AgentPluginProcessPort | 2 | Jini/packages/agent-plugins/src/lifecycle/ports.ts, Jini/packages/node-adapters/src/agent-plugins.ts |
| AgentPluginSearchToolDeps | 2 | Jini/packages/agent-plugins/src/lifecycle/host-tools/search-tool.ts, Tovu/apps/website/src/features/agent-plugins/tool-registrations.ts |
| AgentPluginStateReader | 2 | Jini/packages/agent-plugins/src/lifecycle/tools/capabilities.ts, Jini/packages/core/src/contracts/site/agent-plugins-admin-surfaces.ts |
| AgentPluginStateScope | 2 | Jini/packages/agent-plugins/src/admin-surfaces/plugin-state.ts, Jini/packages/core/src/contracts/site/agent-plugins-admin-surfaces.ts |
| AgentPluginStateStore | 2 | Jini/packages/agent-plugins/src/admin-surfaces/plugin-state.ts, Jini/packages/core/src/contracts/site/agent-plugins-admin-surfaces.ts |
| AgentPluginStateSummary | 2 | Jini/packages/agent-plugins/src/admin-surfaces/plugin-state.ts, Jini/packages/core/src/contracts/site/agent-plugins-admin-surfaces.ts |
| AgentPluginStateValue | 2 | Jini/packages/agent-plugins/src/lifecycle/tools/capabilities.ts, Jini/packages/core/src/contracts/site/agent-plugins-admin-surfaces.ts |
| AgentPluginTokenTargetDeps | 2 | Jini/packages/agent-plugins/src/connect/access-token-tool.ts, Tovu/apps/website/src/features/agent-plugins/access-token-tool.ts |
| AgentPluginToolEffect | 2 | Jini/packages/agent-plugins/src/lifecycle/tools/manifest.ts, Jini/packages/core/src/contracts/site/agent-plugins-admin-surfaces.ts |
| AgentPluginUninstallToolDeps | 2 | Jini/packages/agent-plugins/src/site/uninstall-tool.ts, Jini/packages/core/src/contracts/headless/plugin-host.ts |
| AgentPluginWorkspaceLayout | 2 | Jini/packages/core/src/contracts/headless/plugin-host.ts, Jini/packages/core/src/contracts/site/agent-plugins-lifecycle.ts |
| AgentPluginsController | 2 | Jini/packages/admin/src/screens/plugins/AgentPlugins.tsx, Jini/packages/agent-plugins/src/react/use-agent-plugins.hooks.ts |
| AgentPluginsDependencies | 2 | Jini/packages/agent-plugins/src/react/use-agent-plugins.hooks.ts, Tovu/apps/admin/src/features/plugins/hooks/use-agent-plugins.hooks.ts |
| AllSitesTabProps | 2 | Jini/packages/admin/src/screens/sites/AllSitesTab.tsx, Tovu/apps/admin/src/features/sites/sites-list-tabs.tsx |
| AnalyticsConfigPort | 2 | Jini/packages/analytics/src/ports.ts, Jini/packages/analytics/src/site/ports.ts |
| AnalyticsHooks | 2 | Jini/packages/analytics/src/ports.ts, Jini/packages/analytics/src/site/ports.ts |
| AnalyticsSinkCapabilities | 2 | Jini/packages/analytics/src/ports.ts, Jini/packages/analytics/src/site/ports.ts |
| AnalyticsSinkPort | 2 | Jini/packages/analytics/src/ports.ts, Jini/packages/analytics/src/site/ports.ts |
| AnyPack | 2 | Jini/packages/core/src/daemon.ts, Jini/packages/server/src/feature.ts |
| ApiConnectionConnectDeps | 2 | Jini/packages/integrations/src/api-connections/connect.ts, Tovu/apps/website/src/features/api-connections/connect.ts |
| ApiConnectionHost | 2 | Jini/packages/integrations/src/api-connections/host.ts, Tovu/apps/website/src/features/api-connections/host.ts |
| ApiConnectionOAuthCallbackRouteDeps | 2 | Jini/packages/cms/src/public-http/routes/api-connections/oauth-callback.ts, Tovu/apps/website/src/server/runtime/composition/public-oauth-callbacks.ts |
| ApiProtocol | 2 | Jini/packages/admin/src/screens/assistant-settings/visitor-credential-form-port.ts, Jini/packages/core/src/contracts/execution.ts |
| ApplyAgentPluginApproval | 2 | Jini/packages/agent-plugins/src/connect/executable/ports.ts, Tovu/apps/website/src/features/agent-plugins/executable-tools/host-bindings.ts |
| ApplyAgentPluginToolRenamesDeps | 2 | Jini/packages/agent-plugins/src/connect/apply-tool-renames.ts, Tovu/apps/website/src/features/agent-plugins/apply-tool-renames.ts |
| ApplyConnectDefaultsDeps | 2 | Jini/packages/agent-plugins/src/connect/apply-connect-defaults.ts, Tovu/apps/website/src/features/agent-plugins/apply-connect-defaults.ts |
| ArchiveMediaSource | 2 | Jini/packages/devops/src/backup/site/archive-media.ts, Tovu/apps/website/src/features/site-backup/share-policy.ts |
| ArtifactExportKind | 2 | Jini/packages/chat/src/core/util/types.ts, Jini/packages/ui/src/renderers/types.ts |
| ArtifactFile | 2 | Jini/packages/chat/src/react/artifact-types.ts, Jini/packages/ui/src/renderers/types.ts |
| ArtifactKind | 2 | Jini/packages/chat/src/core/util/types.ts, Jini/packages/ui/src/renderers/types.ts |
| ArtifactRenderMatch | 2 | Jini/packages/chat/src/react/artifact-types.ts, Jini/packages/ui/src/renderers/registry.ts |
| ArtifactRenderer | 2 | Jini/packages/chat/src/react/artifact-types.ts, Jini/packages/ui/src/renderers/registry.ts |
| ArtifactRendererId | 2 | Jini/packages/chat/src/core/util/types.ts, Jini/packages/ui/src/renderers/types.ts |
| ArtifactStorePort | 2 | Jini/packages/core/src/contracts/site/devops-deploy.ts, Jini/packages/devops/src/core/artifact-store.ts |
| ArtifactUpload | 2 | Jini/packages/core/src/contracts/site/devops-deploy.ts, Jini/packages/devops/src/core/artifact-store.ts |
| AskAgentPluginChoice | 2 | Jini/packages/agent-plugins/src/site/automatic-agent-plugins.ts, Tovu/apps/website/src/features/agent-plugins/automatic-agent-plugins.ts |
| AssistantChatsClientPorts | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/react/hooks/assistant-chats-contracts.ts |
| AssistantCliAgentPermissions | 2 | Jini/packages/admin/src/shell/lib/assistant-subagents.ts, Tovu/packages/contracts/src/assistant-subagents-policy.ts |
| AssistantRunFinalizer | 2 | Jini/packages/chat/src/server/run-finalizer/entry.ts, Tovu/apps/website/src/server/runtime/composition/modules/run-finalizer/entry.ts |
| AssistantRunFinalizerOptions | 2 | Jini/packages/chat/src/server/run-finalizer/entry.ts, Tovu/apps/website/src/server/runtime/composition/modules/run-finalizer/entry.ts |
| AssistantToolContributions | 2 | Tovu/apps/website/src/assistant/tool-contribution-registry.ts, Tovu/apps/website/src/assistant/tool-registrations.ts |
| AssistantToolExecutorDeps | 2 | Jini/packages/daemon/src/tool-recovery/stack.ts, Tovu/apps/website/src/assistant/tool-recovery-preset.ts |
| AssistantTransportOptions | 2 | Jini/packages/admin/src/shell/components/AssistantDock/hooks/assistant-transport.hooks.ts, Jini/packages/chat/src/core/assistant-client/transport.ts |
| AsyncActionState | 2 | Jini/packages/ui/src/features/panel-kit/hooks/use-async-action.hooks.ts, Jini/packages/user-management/src/react/kit.tsx |
| AttachAcpSessionOptions | 2 | Jini/packages/agent-runtime/src/agent-protocol/acp/session-types.ts, Jini/packages/daemon/src/ports/agent-runtime-sessions.ts |
| AttachFederatedMcpToolsParams | 2 | Jini/packages/mcp/src/federation/bootstrap.ts, Tovu/apps/website/src/assistant/mcp-federation/bootstrap.ts |
| AttemptResult | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/react/hooks/assistant-chats-contracts.ts |
| AuthCredentials | 2 | Jini/packages/capability-providers/src/auth.ts, Jini/packages/daemon/src/http/connectors.ts |
| AuthProvider | 2 | Jini/packages/capability-providers/src/auth.ts, Jini/packages/daemon/src/http/connectors.ts |
| AuthServiceDeps | 2 | Jini/packages/core/src/contracts/site/user-management-server.ts, Jini/packages/user-management/src/server/auth-service.ts |
| AuthSession | 2 | Jini/packages/capability-providers/src/auth.ts, Jini/packages/daemon/src/http/connectors.ts |
| AuthUser | 2 | Jini/packages/capability-providers/src/auth.ts, Jini/packages/daemon/src/http/connectors.ts |
| AuthorizationOptional | 2 | Jini/packages/cms/src/core/authorization.ts, Jini/packages/core/src/tool-permissions.ts |
| AuthorizationPort | 2 | Jini/packages/cms/src/core/authorization.ts, Jini/packages/core/src/tool-permissions.ts |
| AuthorizationRequired | 2 | Jini/packages/cms/src/core/authorization.ts, Jini/packages/core/src/tool-permissions.ts |
| AuthorizedTemplatePreviewInput | 2 | Jini/packages/cms/src/admin-http/routes/posts/template-preview.ts, Tovu/apps/website/src/server/inbound/admin-http/routes/posts/template-preview.ts |
| AutoUpdateControllerDeps | 2 | Jini/packages/desktop-host/src/electron/updates/auto-update-controller.ts, Jini/packages/desktop-host/src/shell/auto-update-controller.ts |
| AutomaticPluginDeps | 2 | Jini/packages/agent-plugins/src/site/automatic-agent-plugins.ts, Tovu/apps/website/src/features/agent-plugins/automatic-agent-plugins.ts |
| BadgeProps | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui-kit/src/react/types.ts |
| BaseUrlValidationResult | 2 | Jini/packages/agent-runtime/src/providers/connection-guard.ts, Jini/packages/core/src/contracts/agents/provider-ports.ts |
| BeaconFs | 2 | Tovu/apps/desktop/src/main/boot/routine-sites.ts, Tovu/apps/website/src/features/routines/routine-host.ts |
| BeforeSaveFilter | 2 | Jini/packages/core/src/contracts/plugin-sdk.ts, Tovu/packages/sdk/src/index.ts |
| BeforeSaveHookPort | 2 | Jini/packages/cms/src/posts/post-before-save.ts, Jini/packages/cms/src/widgets/host-ports.ts |
| BeforeSendHookContext | 2 | Jini/packages/user-management/src/newsletter/hooks.ts, Jini/packages/user-management/src/newsletter/types.ts |
| BlobPurgeReason | 2 | Jini/packages/core/src/contracts/blob-gc.ts, Tovu/apps/website/src/platform/db/repos/blob-gc-journal.ts |
| BodySizeLimitOptional | 2 | Jini/packages/http-kit/src/middleware.ts, Tovu/apps/website/src/server/inbound/shared/body-size-limit.ts |
| BodySizeLimitRequired | 2 | Jini/packages/http-kit/src/middleware.ts, Tovu/apps/website/src/server/inbound/shared/body-size-limit.ts |
| BootOptions | 2 | Jini/packages/cookie-consent/src/client/runtime.ts, Jini/packages/sandbox/src/core/ports.ts |
| BrowserProviderDeclaration | 2 | Jini/packages/core/src/contracts/site/host-node.ts, Jini/packages/plugins/src/host/manifest-types.ts |
| BuildMergeTermHooksInput | 2 | Jini/packages/cms/src/taxonomy/gated-hooks.ts, Tovu/apps/website/src/features/taxonomy/gated-hooks.ts |
| BuildMigrateForwardHooksInput | 2 | Jini/packages/db/src/recovery/migrate-forward-hooks.ts, Tovu/apps/website/src/features/database/gated-hooks.ts |
| BuildNodeToolchainEnvInput | 2 | Jini/packages/desktop-host/src/node-toolchain/index.ts, Jini/packages/desktop-host/src/shell/node-toolchain.ts |
| BuildNodeToolchainShimsInput | 2 | Jini/packages/desktop-host/src/node-toolchain/index.ts, Jini/packages/desktop-host/src/shell/node-toolchain.ts |
| BuildRestoreHooksInput | 2 | Jini/packages/db/src/recovery/restore-hooks.ts, Tovu/apps/website/src/features/recovery/gated-hooks.ts |
| BuildSourceControlProviderResult | 2 | Jini/packages/devops/src/source-control/registry.ts, Tovu/apps/website/src/features/source-control/provider-registry.ts |
| ByokConfig | 2 | Jini/packages/admin/src/screens/assistant-settings/visitor-credential-form-port.ts, Jini/packages/core/src/contracts/execution.ts |
| ByokProviderCredentials | 2 | Jini/packages/admin/src/screens/assistant-settings/visitor-credential-form-port.ts, Jini/packages/core/src/contracts/execution.ts |
| CanvasContentWrapperNode | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/features/html-editor/canvas-style.ts |
| CanvasStyling | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/features/html-editor/canvas-style.ts |
| CategoryCount | 2 | Jini/packages/admin/src/core/ports/recovery.ts, Jini/packages/db/src/recovery/disclosure.ts |
| CeremonyStep | 2 | Jini/packages/admin/src/recovery/hooks/use-restore-flow.hooks.ts, Jini/packages/admin/src/screens/database/hooks/use-migrate-forward-section.hooks.ts |
| ChartProviderEntry | 2 | Jini/packages/cms/src/admin-http/routes/plugins/chart-providers.ts, Jini/packages/core/src/contracts/charts.ts |
| ChatAgentPlugins | 2 | Jini/packages/admin/src/shell/components/AssistantDock/chat-agent-plugin-preferences.ts, Jini/packages/agent-plugins/src/lifecycle/automatic-use.ts |
| ChatAttachment | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/core/messages.ts |
| ChatAttachmentReadResult | 2 | Jini/packages/cms/src/admin-http/routes/assistant/get-chat-attachment.ts, Jini/packages/core/src/contracts/headless/chat-attachment.ts |
| ChatAttachmentValidatorInput | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/core/assistant-client/attachment-liveness.ts |
| ChatAttachmentValidatorOptions | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/core/assistant-client/attachment-liveness.ts |
| ChatCleanupCopy | 2 | Jini/packages/chat/src/react/chat-cleanup/chat-cleanup.hooks.ts, Tovu/apps/admin/src/components/AssistantDock/chat-cleanup-copy.ts |
| ChatCleanupKept | 2 | Jini/packages/chat/src/react/chat-cleanup/chat-cleanup.hooks.ts, Tovu/apps/admin/src/lib/assistant-chats.ts |
| ChatCleanupPreview | 2 | Jini/packages/chat/src/react/chat-cleanup/chat-cleanup.hooks.ts, Tovu/apps/admin/src/lib/assistant-chats.ts |
| ChatCleanupResult | 2 | Jini/packages/chat/src/react/chat-cleanup/chat-cleanup.hooks.ts, Tovu/apps/admin/src/lib/assistant-chats.ts |
| ChatKernel | 2 | Jini/packages/chat/src/store/runtime/kernel.ts, Tovu/apps/website/src/platform/db/chat-kernel.ts |
| ChatMessage | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/core/messages.ts |
| ChatPaneAgent | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/react/features/chat-pane/types.ts |
| ChatPaneAgentOption | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/react/features/chat-pane/types.ts |
| ChatPaneAgentSelection | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/react/features/chat-pane/types.ts |
| ChatPaneComposerHandle | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/react/features/chat-pane/types.ts |
| ChatPaneRuntimeAccess | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/react/features/chat-pane/types.ts |
| ChatPaneWorkingDirectoryAccess | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/react/features/chat-pane/types.ts |
| ChatRole | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/core/messages.ts |
| ChatRunLedger | 2 | Jini/packages/chat/src/core/durable-runs/ledger-contracts.ts, Tovu/apps/website/src/assistant/persistence/run-ledger.ts |
| ChatRunStatus | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/core/messages.ts |
| ChatStoreFactory | 2 | Jini/packages/chat/src/store/ports.ts, Jini/packages/chat/src/store/runtime/chat-principal.ts |
| ChatTransport | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/core/transport.ts |
| CheckStatus | 2 | Jini/packages/admin/src/screens/content-analysis/rules.ts, Jini/packages/cms/src/seo/content-analysis/analyze-content.ts |
| CheckboxProps | 2 | Jini/packages/ui-kit/src/react/types.ts, Jini/packages/ui/src/features/mcp-ui/surfaces/checkbox.ts |
| CheckpointState | 2 | Jini/packages/chat/src/core/durable-runs/ledger-contracts.ts, Tovu/apps/website/src/server/runtime/composition/modules/run-finalizer/watch-state.ts |
| ChosenThemeHeldBack | 2 | Tovu/apps/admin/src/features/themes/api/held-back-themes-api.ts, Tovu/apps/website/src/features/theme/held-back-choice.ts |
| ClaudeConfigDirSeams | 2 | Jini/packages/agent-runtime/src/defs/claude/config-dir.ts, Jini/packages/daemon/src/agent-executor/claude/contracts.ts |
| CliMode | 2 | Tovu/apps/desktop/src/startup-env.ts, Tovu/apps/desktop/src/tovu-server.ts |
| CodeWithLinesProps | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/features/viewer-shell/react/components/CodeWithLines.tsx |
| CodeWrapController | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/features/viewer-shell/react/hooks/useCodeWrap.ts |
| CodeWrapToggleProps | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/features/viewer-shell/react/components/CodeWrapToggle.tsx |
| CollectPageEvidenceDeps | 2 | Jini/packages/diagnostics/src/web-evidence/collect-page-evidence.ts, Tovu/apps/website/src/features/site-evidence/collect-page-evidence.ts |
| CollectionEntriesProps | 2 | Jini/packages/admin/src/screens/collections/CollectionEntries.tsx, Tovu/apps/admin/src/features/collections/CollectionEntriesScreen.tsx |
| CollectionEntryEditorController | 2 | Jini/packages/admin/src/screens/collections/hooks/use-collection-entry-editor.hooks.ts, Tovu/apps/admin/src/features/collections/hooks/use-collection-entry-editor.hooks.ts |
| CollectionEntryEditorProps | 2 | Jini/packages/admin/src/screens/collections/hooks/use-collection-entry-editor.hooks.ts, Jini/packages/cms/src/react/collections/CollectionEntryEditor.tsx |
| CollectionListLayout | 2 | Jini/packages/cms/src/entries/site/contracts.ts, Jini/packages/cms/src/widgets/resolvers/ports.ts |
| CollectionListQuery | 2 | Jini/packages/cms/src/entries/site/public-list.ts, Jini/packages/cms/src/widgets/resolvers/ports.ts |
| CollectionsProps | 2 | Jini/packages/admin/src/screens/collections/Collections.tsx, Tovu/apps/admin/src/features/collections/CollectionsScreen.tsx |
| ColorScheme | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/core/theme/types.ts |
| ColorSchemePreference | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/core/theme/types.ts |
| CommentModerationAction | 2 | Jini/packages/admin/src/core/ports/comments.ts, Jini/packages/admin/src/screens/comments/api/comments-api.types.ts |
| CommitBackupTreeInput | 2 | Jini/packages/devops/src/source-control/contracts.ts, Jini/packages/devops/src/source-control/site/provider-module.ts |
| CommitFile | 2 | Jini/packages/devops/src/source-control/contracts.ts, Jini/packages/devops/src/source-control/site/provider-module.ts |
| CommitFilesResult | 2 | Jini/packages/devops/src/source-control/contracts.ts, Jini/packages/devops/src/source-control/site/provider-module.ts |
| ComposePublishCredentialSourceInput | 2 | Jini/packages/devops/src/deploy/site/static-publish/credentials.ts, Tovu/apps/website/src/features/deployments/static-publish/credentials.ts |
| ComposerDiscoveryOutcome | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/react/slots.ts |
| ComposerDiscoverySelection | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/react/slots.ts |
| ConfiguredMailSender | 2 | Jini/packages/core/src/contracts/site/platform-mail.ts, Jini/packages/platform/src/mail/sender-identity.ts |
| ConfirmTone | 2 | Jini/packages/admin/src/react/types.ts, Jini/packages/ui-kit/src/confirm.ts |
| ConfirmationTokenRecord | 2 | Jini/packages/core/src/gated-mutations/token.ts, Jini/packages/user-management/src/newsletter/types.ts |
| ConnectDeps | 2 | Jini/packages/agent-plugins/src/connect/contracts.ts, Jini/packages/cms/src/publish/trust/connect.ts |
| ConnectionTestState | 2 | Jini/packages/admin/src/screens/assistant-settings/visitor-credential-form-port.ts, Jini/packages/core/src/contracts/execution.ts |
| ConsentAdapter | 2 | Jini/packages/cookie-consent/src/contract.ts, Jini/packages/provider-plugins/src/analytics-posthog/contract.ts |
| ConsentAppearanceView | 2 | Jini/packages/cookie-consent/src/react/ConsentSettingsPanel.tsx, Jini/packages/core/src/contracts/site/cookie-consent-react.ts |
| ConsentFieldProblem | 2 | Jini/packages/cookie-consent/src/react/ConsentSettingsPanel.tsx, Jini/packages/core/src/contracts/site/cookie-consent-react.ts |
| ConsentSettingsView | 2 | Jini/packages/cookie-consent/src/react/ConsentSettingsPanel.tsx, Jini/packages/core/src/contracts/site/cookie-consent-react.ts |
| ConsentState | 2 | Jini/packages/core/src/contracts/site/cookie-consent.ts, Jini/packages/provider-plugins/src/analytics-posthog/contract.ts |
| ContentAnalysisReport | 2 | Jini/packages/admin/src/screens/content-analysis/rules.ts, Jini/packages/cms/src/seo/content-analysis/analyze-content.ts |
| ContentCheck | 2 | Jini/packages/admin/src/screens/content-analysis/rules.ts, Jini/packages/cms/src/seo/content-analysis/analyze-content.ts |
| ContentEntryDraft | 2 | Jini/packages/core/src/contracts/plugin-sdk.ts, Tovu/packages/sdk/src/content-contracts.ts |
| ContentTypeFieldDef | 2 | Jini/packages/admin/src/screens/collections/api/collections-api.types.ts, Jini/packages/core/src/contracts/content-types.ts |
| ContentTypeFieldKind | 2 | Jini/packages/admin/src/screens/collections/api/collections-api.types.ts, Jini/packages/core/src/contracts/content-types.ts |
| ContentTypeLifecycleOp | 2 | Jini/packages/admin/src/screens/collections/api/collections-api.types.ts, Jini/packages/cms/src/content-types/lifecycle-dispatch.ts |
| ContentTypeStatus | 2 | Jini/packages/admin/src/screens/collections/api/collections-api.types.ts, Jini/packages/core/src/contracts/content-types.ts |
| ConversationStorePort | 2 | Jini/packages/chat/src/react/features/conversations/types.ts, Jini/packages/daemon/src/host/conversation-store.ts |
| ConversationToolApprovalKey | 2 | Jini/packages/core/src/contracts/site/assistant-mcp-services.ts, Jini/packages/mcp/src/federation/tool-approvals.ts |
| ConversationToolApprovalStore | 2 | Jini/packages/core/src/contracts/site/assistant-mcp-services.ts, Jini/packages/mcp/src/federation/tool-approvals.ts |
| CreateA2uiActionPosterOptions | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/core/assistant-client/a2ui-action-poster.ts |
| CreateExecutionPortOptions | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/execution/http-adapter.ts |
| CreateFormDefinitionRequired | 2 | Jini/packages/cms/src/forms/write-service.ts, Tovu/apps/website/src/features/forms/index.ts |
| CreateMailSenderIdentityResolverOptional | 2 | Jini/packages/platform/src/mail/sender-identity.ts, Tovu/apps/website/src/platform/mail/sender-identity.ts |
| CreateNodemailerSmtpTransportConfig | 2 | Jini/packages/platform/src/mail/smtp.ts, Tovu/apps/website/src/platform/mail/adapters/smtp.nodemailer.ts |
| CreateSiteInput | 2 | Tovu/apps/desktop/src/contracts/project.ts, Tovu/apps/desktop/src/project-ipc.types.ts |
| CreateSubscriptionInput | 2 | Jini/packages/integrations/src/webhooks/site/subscriptions.ts, Jini/packages/integrations/src/webhooks/subscriptions.ts |
| CreateSubscriptionRequired | 2 | Jini/packages/integrations/src/webhooks/site/subscriptions.ts, Jini/packages/integrations/src/webhooks/subscriptions.ts |
| CredentialResolverPort | 2 | Jini/packages/devops/src/source-control/contracts.ts, Jini/packages/integrations/src/credentialed-http/ports.ts |
| CredentialSaveAdapters | 2 | Jini/packages/agent-plugins/src/connect/credential-save-tool.ts, Jini/packages/core/src/contracts/site/agent-plugins-connect.ts |
| CredentialTokenHint | 2 | Jini/packages/core/src/contracts/site/secrets-credential-token.ts, Jini/packages/platform/src/secrets/credential-token.ts |
| CredentialWarning | 2 | Jini/packages/devops/src/backup/site/credential-warnings.ts, Tovu/apps/admin/src/features/sites/hooks/site-transfer-dependencies.hooks.ts |
| CredentialedRepositoryTarget | 2 | Jini/packages/devops/src/source-control/contracts.ts, Jini/packages/devops/src/source-control/site/provider-module.ts |
| CredentialedRequestAuditPort | 2 | Jini/packages/integrations/src/credentialed-http/credentialed-request.ts, Tovu/apps/website/src/features/custom-credentials/credentialed-request.ts |
| CredentialedRequestDeps | 2 | Jini/packages/integrations/src/credentialed-http/credentialed-request.ts, Tovu/apps/website/src/features/custom-credentials/credentialed-request.ts |
| CursorPage | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/panel-kit/fetch-query/use-cursor-pages.hooks.ts |
| CursorPages | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/panel-kit/fetch-query/use-cursor-pages.hooks.ts |
| CustomSelectProps | 2 | Jini/packages/ui/src/react/components/CustomSelect.tsx, Jini/packages/ui/src/react/components/CustomSelect.types.ts |
| DaemonDbStatusReport | 2 | Jini/packages/daemon/src/http/db-ops.ts, Jini/packages/db/src/sqlite/inspect.ts |
| DaemonDbTableInfo | 2 | Jini/packages/daemon/src/http/db-ops.ts, Jini/packages/db/src/sqlite/inspect.ts |
| DaemonSupervisor | 2 | Jini/packages/sidecar/src/supervision/supervisor.ts, Tovu/apps/website/src/server/runtime/lifecycle/daemon-supervisor.ts |
| DaemonSupervisorActionResult | 2 | Jini/packages/sidecar/src/supervision/supervisor.ts, Tovu/apps/website/src/server/runtime/lifecycle/daemon-supervisor.ts |
| DatabaseContextEnvelope | 2 | Jini/packages/admin/src/core/ports/recovery.ts, Jini/packages/db/src/recovery/deep-link.ts |
| DatabaseDestinationStorePort | 2 | Jini/packages/db/src/tools/destination-port.ts, Jini/packages/db/src/transfer/destination-store.ts |
| DatabaseProps | 2 | Jini/packages/admin/src/screens/database/Database.tsx, Tovu/apps/admin/src/features/database/Database.tsx |
| DatabaseToolDeps | 2 | Jini/packages/db/src/site/tool-registrations.ts, Tovu/apps/website/src/features/database/tool-registrations.ts |
| DatabaseTransferRunSummary | 2 | Jini/packages/db/src/tools/destination-port.ts, Jini/packages/db/src/transfer/destination-store.ts |
| DbIntegrityIssue | 2 | Jini/packages/daemon/src/http/db-ops.ts, Jini/packages/db/src/sqlite/inspect.ts |
| DbIntegrityIssueKind | 2 | Jini/packages/daemon/src/http/db-ops.ts, Jini/packages/db/src/sqlite/inspect.ts |
| DbIntegrityReport | 2 | Jini/packages/daemon/src/http/db-ops.ts, Jini/packages/db/src/sqlite/inspect.ts |
| DbOpsPort | 2 | Jini/packages/core/src/contracts/site/gated-mutations-ports.ts, Jini/packages/db/src/core/ports.ts |
| DbProvider | 2 | Jini/packages/capability-providers/src/db.ts, Jini/packages/daemon/src/http/connectors.ts |
| DbPublishCredentialSourceDeps | 2 | Jini/packages/devops/src/deploy/site/static-publish/credentials.ts, Tovu/apps/website/src/features/deployments/static-publish/credentials.ts |
| DbQuery | 2 | Jini/packages/capability-providers/src/db.ts, Jini/packages/daemon/src/http/connectors.ts |
| DbRecord | 2 | Jini/packages/capability-providers/src/db.ts, Jini/packages/daemon/src/http/connectors.ts |
| DeclaredContentType | 2 | Jini/packages/plugins/src/host/ports.ts, Tovu/apps/website/src/features/plugin-runtime/declarative-content-types.ts |
| DeclaredContentTypePlan | 2 | Jini/packages/plugins/src/host/ports.ts, Tovu/apps/website/src/features/plugin-runtime/declarative-content-types.ts |
| DeclaredContentTypePorts | 2 | Jini/packages/plugins/src/host/ports.ts, Tovu/apps/website/src/features/plugin-runtime/declarative-content-types.ts |
| DecodedSseFrame | 2 | Jini/packages/chat/src/embed-widget/transports/fetch-sse.ts, Jini/packages/core/src/primitives/sse.ts |
| DefinedFields | 2 | Jini/packages/core/src/records.ts, Jini/packages/daemon/src/http/resource-request.ts |
| DegradedBannerActionKind | 2 | Jini/packages/admin/src/core/ports/recovery.ts, Jini/packages/db/src/recovery/degraded-banners.ts |
| DegradedBannerKind | 2 | Jini/packages/admin/src/core/ports/recovery.ts, Jini/packages/db/src/recovery/degraded-banners.ts |
| DeleteSubscriptionRequired | 2 | Jini/packages/integrations/src/webhooks/site/subscriptions.ts, Jini/packages/integrations/src/webhooks/subscriptions.ts |
| DeliverTypedAnswer | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/react/features/chat-pane/types.ts |
| DeployTargetCredential | 2 | Jini/packages/core/src/contracts/site/devops-deploy.ts, Jini/packages/devops/src/deploy/host-kit.ts |
| DeployTargetInspection | 2 | Jini/packages/devops/src/deploy/site/deploy-targets/types.ts, Jini/packages/devops/src/deploy/target-contracts.ts |
| DeployTargetModule | 2 | Jini/packages/devops/src/deploy/host-kit.ts, Jini/packages/devops/src/deploy/site/deploy-targets/types.ts |
| DeployTargetRegistry | 2 | Jini/packages/devops/src/deploy/site/deploy-targets/types.ts, Jini/packages/devops/src/deploy/target-contracts.ts |
| DeploymentEnvVarStatus | 2 | Jini/packages/core/src/contracts/site/cms-system-deploy.ts, Tovu/apps/website/src/server/runtime/composition/modules/system-deploy.ts |
| DeploymentOverviewController | 2 | Jini/packages/devops/src/deploy/react/use-deployment-overview.hooks.ts, Tovu/apps/admin/src/features/deployment/hooks/use-deployment-overview.hooks.ts |
| DeploymentOverviewSnapshot | 2 | Jini/packages/core/src/contracts/site/cms-system-deploy.ts, Tovu/apps/website/src/server/runtime/composition/modules/system-deploy.ts |
| DeploymentsToolDeps | 2 | Jini/packages/devops/src/deploy/site/tool-registrations.ts, Tovu/apps/website/src/features/deployments/tool-registrations.ts |
| DeriveDuplicateName | 2 | Jini/packages/cms/src/forms/tool-handlers.types.ts, Jini/packages/cms/src/media/site/duplicate-asset.ts |
| DerivedToolContributor | 2 | Jini/packages/core/src/contribution-registry.ts, Tovu/apps/website/src/assistant/tool-registrations.ts |
| DescribedTransportError | 2 | Jini/packages/devops/src/source-control/contracts.ts, Jini/packages/devops/src/source-control/site/provider-module.ts |
| DesktopUpdaterPorts | 2 | Jini/packages/desktop-host/src/electron/updates/desktop-updater.ts, Tovu/apps/desktop/src/main/updates/desktop-updater.ts |
| DetectedAgent | 2 | Jini/packages/agent-runtime/src/types.ts, Jini/packages/core/src/contracts/site/agent-runtime.ts |
| DeviceClass | 2 | Jini/packages/analytics/src/types.ts, Jini/packages/core/src/contracts/site/analytics.ts |
| DialogProps | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui-kit/src/react/types.ts |
| DirtyGuard | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/features/panel-kit/hooks/use-dirty-guard.hooks.ts |
| DirtyGuardHostPort | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/features/panel-kit/hooks/use-dirty-guard.hooks.ts |
| DnsLookupAddress | 2 | Jini/packages/core/src/contracts/agents/model-catalog.ts, Jini/packages/integrations/src/media-providers/dispatch/ssrf-guard.ts |
| DnsLookupFn | 2 | Jini/packages/core/src/contracts/agents/model-catalog.ts, Jini/packages/integrations/src/media-providers/dispatch/ssrf-guard.ts |
| DockerfileSourceSnapshot | 2 | Jini/packages/cms/src/admin-http/routes/system/dockerfile-source.ts, Jini/packages/devops/src/deploy/site/dockerfile.ts |
| DockerfileWriteResult | 2 | Jini/packages/cms/src/admin-http/routes/system/dockerfile-source.ts, Jini/packages/devops/src/deploy/site/dockerfile.ts |
| DuplicateResourceHandlerContributor | 2 | Jini/packages/core/src/contracts/site/assistant-tool-contributions.ts, Tovu/apps/website/src/assistant/tool-registrations.ts |
| DurableRunBinding | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/core/assistant-client/durable-run-subscription.ts |
| DurableSubscriptionPorts | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/core/assistant-client/durable-run-subscription.ts |
| Edit | 2 | Jini/packages/cms/src/html/site/source-edits.ts, Jini/packages/devops/src/backup/site/static-download-html.ts |
| EditorHtmlTarget | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/features/html-editor/editor-blocks.ts |
| Element | 2 | Jini/packages/cms/src/html/site/source-edits.ts, Jini/packages/devops/src/backup/site/static-download-html.ts |
| EmailAddress | 2 | Jini/packages/cms/src/forms/ports.ts, Jini/packages/core/src/contracts/mail.ts |
| EmailStatusView | 2 | Jini/packages/admin/src/screens/email/hooks/use-email.hooks.ts, Jini/packages/user-management/src/react/mail/email-view.types.ts |
| EmailSummary | 2 | Jini/packages/admin/src/screens/email/hooks/use-email.hooks.ts, Jini/packages/user-management/src/react/mail/email-view.types.ts |
| EmailTemplateDetail | 2 | Jini/packages/admin/src/screens/email/email-api.types.ts, Jini/packages/platform/src/mail/email-template-operations.ts |
| EmailTemplateField | 2 | Jini/packages/admin/src/screens/email/email-api.types.ts, Jini/packages/platform/src/mail/email-template.ts |
| EmailTemplatePreview | 2 | Jini/packages/admin/src/screens/email/email-api.types.ts, Jini/packages/platform/src/mail/email-template-operations.ts |
| EmailTemplateSummary | 2 | Jini/packages/admin/src/screens/email/email-api.types.ts, Jini/packages/platform/src/mail/email-template-operations.ts |
| EmailTemplateTab | 2 | Jini/packages/admin/src/screens/email/hooks/use-email-template-view.hooks.ts, Jini/packages/user-management/src/react/mail/EmailTemplateEditor.tsx |
| EmailTemplatesToolDeps | 2 | Jini/packages/platform/src/mail/email-template-tool-registrations.ts, Tovu/apps/website/src/features/email-templates/tool-registrations.ts |
| EmbedInsertControlProps | 2 | Jini/packages/cms/src/react/widgets/EmbedInsertControl/EmbedInsertControl.tsx, Tovu/apps/admin/src/components/EmbedInsertControl/EmbedInsertControl.tsx |
| EmbedMarkerTarget | 2 | Jini/packages/admin/src/pages/lib/embed-placeholder.ts, Jini/packages/cms/src/widgets/markers/marker.ts |
| EncodedImage | 2 | Jini/packages/cms/src/media/image-codec.ts, Jini/packages/core/src/contracts/site/cms-media.ts |
| EnqueueDeliveryDeps | 2 | Jini/packages/integrations/src/webhooks/delivery.ts, Jini/packages/integrations/src/webhooks/site/delivery.ts |
| EnqueueDeliveryRequired | 2 | Jini/packages/integrations/src/webhooks/delivery.ts, Jini/packages/integrations/src/webhooks/site/delivery.ts |
| EntryDisplayListPort | 2 | Jini/packages/cms/src/entries/site/public-list.ts, Jini/packages/cms/src/widgets/resolvers/ports.ts |
| EntryStatus | 2 | Jini/packages/admin/src/screens/collections/api/collections-api.types.ts, Jini/packages/cms/src/entries/types.ts |
| EnvOrFileKeyringOptions | 2 | Jini/packages/platform/src/secrets/keyring.env.ts, Tovu/apps/website/src/features/webhooks/keyring.env.ts |
| ErrorNoticeProps | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/features/panel-kit/ErrorNotice.tsx |
| EventEnvelope | 2 | Jini/packages/core/src/contracts/site/events-outbox.ts, Jini/packages/infra/src/events/outbox/ports.ts |
| EventSink | 2 | Jini/packages/agent-runtime/src/claude-stream-frames.ts, Tovu/apps/desktop/src/workspace-chat-ipc.ts |
| ExecutionCredentialController | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/execution/react/hooks/use-execution-credential.hooks.ts |
| ExecutionCredentialEffects | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/execution/react/hooks/use-execution-credential.hooks.ts |
| ExecutionCredentialPatch | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/execution/react/hooks/use-execution-credential.hooks.ts |
| ExecutionCredentialSaveState | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/execution/react/hooks/use-execution-credential.hooks.ts |
| ExecutionCredentialView | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/execution/react/hooks/use-execution-credential.hooks.ts |
| ExecutionPort | 2 | Jini/packages/admin/src/screens/assistant-settings/visitor-credential-form-port.ts, Jini/packages/core/src/contracts/execution.ts |
| ExecutionProbeTransport | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/execution/http-adapter.ts |
| ExecutionProfile | 2 | Jini/packages/agent-runtime/src/agent-protocol/acp/types.ts, Jini/packages/daemon/src/ports/agent-runtime-sessions.ts |
| ExportSiteBoundFn | 2 | Jini/packages/devops/src/deploy/site/static-publish/adapter.ts, Tovu/apps/website/src/features/source-control/commit-site.ts |
| ExportSiteRouteDeps | 2 | Jini/packages/devops/src/static-export/site/site-exporter.ts, Tovu/apps/website/src/features/site-export/site-exporter.ts |
| ExtEventCall | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/react/ext-event-renderer-registry.ts |
| ExtEventRenderProps | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/react/ext-event-renderer-registry.ts |
| ExtEventRenderer | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/react/ext-event-renderer-registry.ts |
| ExtEventRendererOptions | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/react/ext-event-renderer-registry.ts |
| ExtEventRendererRegistry | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/react/ext-event-renderer-registry.ts |
| ExtEventSlotKey | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/react/ext-event-renderer-registry.ts |
| ExtPatch | 2 | Jini/packages/core/src/contracts/plugin-sdk.ts, Tovu/packages/sdk/src/content-contracts.ts |
| ExternalMcpAddFormController | 2 | Jini/packages/mcp/src/react/external-mcp/ExternalMcpSettingsPanel.hooks.tsx, Tovu/apps/admin/src/features/settings/ExternalMcpSettingsPanel.hooks.tsx |
| ExternalMcpOAuthCallbackRouteDeps | 2 | Jini/packages/cms/src/public-http/routes/external-mcp/oauth-callback.ts, Tovu/apps/website/src/server/runtime/composition/public-oauth-callbacks.ts |
| ExternalMcpOAuthDeps | 2 | Jini/packages/core/src/contracts/site/api-connections-hosted-mcp.ts, Tovu/apps/website/src/features/external-mcp/contracts.ts |
| ExternalMcpRevocationReason | 2 | Jini/packages/core/src/contracts/hosted-mcp/vocabulary.ts, Jini/packages/mcp/src/federation/approvals/revocation.ts |
| ExternalMcpServerView | 2 | Jini/packages/core/src/contracts/hosted-mcp/config.ts, Tovu/apps/website/src/features/external-mcp/contracts.ts |
| ExternalMcpToolApprovalRecord | 2 | Jini/packages/mcp/src/federation/tool-approvals.ts, Tovu/apps/website/src/assistant/external-mcp-tool-approval-ports.ts |
| ExternalMcpToolApprovalRepoPort | 2 | Jini/packages/mcp/src/federation/tool-approvals.ts, Tovu/apps/website/src/assistant/external-mcp-tool-approval-ports.ts |
| ExternalMcpToolDeps | 2 | Jini/packages/core/src/contracts/site/external-mcp-tool-ports.ts, Jini/packages/mcp/src/external/tool-registrations.ts |
| FabPositionInput | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/react/hooks/fab-position.ts |
| FabPositionResult | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/react/hooks/fab-position.ts |
| FailureChannel | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/features/panel-kit/failure-channel.ts |
| FederatedApprovalDeps | 2 | Jini/packages/mcp/src/federation/approvals/ports.ts, Tovu/apps/website/src/assistant/external-mcp-call-confirmation.ts |
| FederatedRegistrationResult | 2 | Jini/packages/mcp/src/federation/registrations.ts, Tovu/apps/website/src/assistant/mcp-federation/registrations.ts |
| FederationDeps | 2 | Jini/packages/mcp/src/federation/registrations.ts, Tovu/apps/website/src/assistant/mcp-federation/registrations.ts |
| FederationReloadCoordinatorDeps | 2 | Jini/packages/mcp/src/federation/reload.ts, Tovu/apps/website/src/assistant/mcp-federation/reload-adapter.ts |
| FeedbackChange | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/core/transport.ts |
| FieldType | 2 | Jini/packages/cms/src/forms/types.ts, Jini/packages/core/src/contracts/site/cms-forms.ts |
| FileDropzoneProps | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/file-dropzone/react/components/FileDropzone.tsx |
| FileLockOptions | 2 | Jini/packages/core/src/contracts/site/fs-durable-json.ts, Jini/packages/platform/src/fs/file-lock.ts |
| FileWritePlan | 2 | Jini/packages/devops/src/source-control/contracts.ts, Jini/packages/devops/src/source-control/site/provider-module.ts |
| FileWritePlanResult | 2 | Jini/packages/devops/src/source-control/contracts.ts, Jini/packages/devops/src/source-control/site/provider-module.ts |
| FileWriteState | 2 | Jini/packages/devops/src/source-control/contracts.ts, Jini/packages/devops/src/source-control/site/provider-module.ts |
| FindWindowLookup | 2 | Jini/packages/desktop-host/src/electron/usability/find-in-page-ipc.ts, Tovu/apps/desktop/src/find-in-page-ipc.ts |
| FolderPathDropPort | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/folder-path-drop/ports.ts |
| ForgetRemovedPostFn | 2 | Jini/packages/cms/src/widgets/host-ports.ts, Tovu/apps/website/src/platform/publish-contracts.ts |
| FormDefinitionRecord | 2 | Jini/packages/cms/src/forms/types.ts, Jini/packages/core/src/contracts/site/cms-forms.ts |
| FormDefinitionRepoPort | 2 | Jini/packages/cms/src/forms/ports.ts, Jini/packages/core/src/contracts/site/cms-forms.ts |
| FormWriteServiceDeps | 2 | Jini/packages/cms/src/forms/write-service.ts, Tovu/apps/website/src/features/forms/index.ts |
| FrontendHookInput | 2 | Jini/packages/core/src/contracts/site/daemon-http.ts, Jini/packages/daemon/src/http/frontend-hook-input.ts |
| FrontendSessionBridge | 2 | Jini/packages/admin/src/react/kit-chat-component-types.ts, Jini/packages/chat/src/embed-widget/browser/frontend-session-bridge.ts |
| FsFilesToolDeps | 2 | Jini/packages/cms/src/fs-files/tool-registrations.ts, Tovu/apps/website/src/features/fs-files/tool-registrations.ts |
| GatedConfirmResult | 2 | Jini/packages/admin/src/core/gated/types.ts, Jini/packages/core/src/contracts/site/gated-results.ts |
| GatedPlanResult | 2 | Jini/packages/admin/src/core/gated/types.ts, Jini/packages/core/src/contracts/site/gated-results.ts |
| GatewayDeps | 2 | Jini/packages/core/src/gated-mutations/gateway.ts, Tovu/apps/website/src/contracts/core/gated-mutations/gateway.ts |
| GrantInput | 2 | Jini/packages/cookie-consent/src/contract.ts, Jini/packages/provider-plugins/src/analytics-posthog/contract.ts |
| GrantOption | 2 | Jini/packages/user-management/src/react/users/Users.tsx, Jini/packages/user-management/src/react/users/UsersTable.tsx |
| GrantSelectController | 2 | Jini/packages/user-management/src/react/users/Users.tsx, Jini/packages/user-management/src/react/users/UsersTable.tsx |
| GrantSignedInDefaultsDeps | 2 | Jini/packages/agent-plugins/src/connect/grant-signed-in-defaults.ts, Tovu/apps/website/src/features/agent-plugins/grant-signed-in-defaults.ts |
| GuidePointer | 2 | Jini/packages/agentic/src/core/site-guide/types.ts, Jini/packages/core/src/contracts/site/agentic-core.ts |
| GuideTopic | 2 | Jini/packages/agentic/src/core/site-guide/types.ts, Jini/packages/core/src/contracts/site/agentic-core.ts |
| GuideWorkflow | 2 | Jini/packages/agentic/src/core/site-guide/types.ts, Jini/packages/core/src/contracts/site/agentic-core.ts |
| HeldBackCheckResult | 2 | Jini/packages/cms/src/admin-http/routes/themes/held-back.ts, Tovu/apps/admin/src/features/themes/api/held-back-themes-api.ts |
| HeldBackErrorCode | 2 | Jini/packages/cms/src/admin-http/routes/themes/held-back.ts, Tovu/apps/website/src/features/theme/held-back-choice.ts |
| HeldBackTheme | 2 | Tovu/apps/admin/src/features/themes/api/held-back-themes-api.ts, Tovu/apps/website/src/features/theme/held-back-themes.ts |
| HitKind | 2 | Jini/packages/analytics/src/types.ts, Jini/packages/core/src/contracts/site/analytics.ts |
| HookContext | 2 | Jini/packages/core/src/contracts/plugin-sdk.ts, Tovu/packages/sdk/src/index.ts |
| HookRegistry | 2 | Jini/packages/plugins/src/host/hook-registry.ts, Jini/packages/user-management/src/newsletter/hooks.ts |
| HostSignInLink | 2 | Jini/packages/admin/src/screens/plugins/hooks/agent-plugin-surfaces-port.hooks.ts, Jini/packages/agent-plugins/src/admin-surfaces/node.ts |
| HtmlAttributeRowsController | 2 | Jini/packages/admin/src/shell/components/WidgetConfigFields/HtmlAttributeRows.hooks.ts, Jini/packages/cms/src/react/widgets/WidgetConfigFields/HtmlAttributeRows.tsx |
| HtmlAttributeRowsProps | 2 | Jini/packages/cms/src/react/widgets/WidgetConfigFields/HtmlAttributeRows.tsx, Tovu/apps/admin/src/components/WidgetConfigFields/HtmlAttributeRows.tsx |
| HtmlPreviewPort | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/admin-widgets/components/useDebouncedHtmlPreview.hooks.ts |
| HtmlPreviewState | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/admin-widgets/components/useDebouncedHtmlPreview.hooks.ts |
| I18nAdapter | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/react/slots.ts |
| I18nContextValue | 2 | Jini/packages/ui/src/features/i18n/context.tsx, Jini/packages/ui/src/renderers/react/i18n.tsx |
| IconButtonProps | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui-kit/src/react/types.ts |
| IconName | 2 | Jini/packages/chat/src/react/components/Icon.tsx, Jini/packages/ui/src/icon-name.ts |
| IdentityRepos | 2 | Jini/packages/core/src/contracts/site/user-management.ts, Jini/packages/user-management/src/core/ports.ts |
| IdentityToolDeps | 2 | Jini/packages/user-management/src/identity/tool-registrations.ts, Jini/packages/user-management/src/server/agent-tool-registrations.ts |
| IdentityTransactionPort | 2 | Jini/packages/core/src/contracts/site/user-management.ts, Jini/packages/user-management/src/core/ports.ts |
| ImageCodecLimits | 2 | Jini/packages/cms/src/media/image-codec.ts, Jini/packages/core/src/contracts/site/cms-media.ts |
| ImageCodecPort | 2 | Jini/packages/cms/src/media/image-codec.ts, Jini/packages/core/src/contracts/site/cms-media.ts |
| ImageEncodeInput | 2 | Jini/packages/cms/src/media/image-codec.ts, Jini/packages/core/src/contracts/site/cms-media.ts |
| ImageGeometry | 2 | Jini/packages/cms/src/media/image-codec.ts, Jini/packages/core/src/contracts/site/cms-media.ts |
| ImageMetadata | 2 | Jini/packages/cms/src/media/image-codec.ts, Jini/packages/core/src/contracts/site/cms-media.ts |
| ImageTileInput | 2 | Jini/packages/cms/src/media/image-codec.ts, Jini/packages/core/src/contracts/site/cms-media.ts |
| ImportAgentPluginAccessTokenDeps | 2 | Jini/packages/agent-plugins/src/connect/import-access-token.ts, Tovu/apps/website/src/features/agent-plugins/import-access-token.ts |
| ImportAgentPluginAccessTokensFromEnvDeps | 2 | Jini/packages/agent-plugins/src/connect/import-access-token.ts, Tovu/apps/website/src/features/agent-plugins/import-access-token.ts |
| ImportExportProps | 2 | Jini/packages/admin/src/screens/import-export/ImportExport.tsx, Tovu/apps/admin/src/features/import-export/ImportExport.tsx |
| ImportExportTabId | 2 | Jini/packages/admin/src/screens/import-export/import-export-tabs.tsx, Tovu/apps/admin/src/features/import-export/import-export-tabs.tsx |
| InfoTipController | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/features/admin-widgets/components/InfoTip.hooks.tsx |
| IngestBeacon | 2 | Jini/packages/analytics/src/types.ts, Jini/packages/core/src/contracts/site/analytics.ts |
| IngestContext | 2 | Jini/packages/analytics/src/types.ts, Jini/packages/core/src/contracts/site/analytics.ts |
| IngestDeps | 2 | Jini/packages/analytics/src/ports.ts, Jini/packages/analytics/src/site/ports.ts |
| InspectBackupRepositoryFailureCode | 2 | Jini/packages/devops/src/source-control/contracts.ts, Jini/packages/devops/src/source-control/site/provider-module.ts |
| InspectBackupRepositoryResult | 2 | Jini/packages/devops/src/source-control/contracts.ts, Jini/packages/devops/src/source-control/site/provider-module.ts |
| InspectSiteKeyMaterialOptions | 2 | Jini/packages/platform/src/secrets/root-key/material.ts, Tovu/apps/website/src/features/webhooks/keyring.env.ts |
| InstallAgentPluginRequired | 2 | Jini/packages/agent-plugins/src/lifecycle/install.ts, Tovu/apps/website/src/features/agent-plugins/lifecycle.ts |
| InstallRefusal | 2 | Jini/packages/cms/src/admin-http/routes/agent-plugins/install-response.ts, Jini/packages/cms/src/admin-http/routes/plugins/install.ts |
| InstallSiteKeyInput | 2 | Jini/packages/platform/src/secrets/root-key/ensure.ts, Jini/packages/platform/src/secrets/root-key/files.ts |
| InstallSiteKeyResult | 2 | Jini/packages/platform/src/secrets/root-key/ensure.ts, Jini/packages/platform/src/secrets/root-key/files.ts |
| InstalledSkill | 2 | Jini/packages/cms/src/admin-http/routes/skills/install.ts, Jini/packages/core/src/contracts/site/installed-skill.ts |
| IntegrationDeliveriesPort | 2 | Jini/packages/admin/src/screens/integrations/integrations-ports.ts, Jini/packages/integrations/src/react/webhooks/hooks/use-integration-deliveries.hooks.ts |
| IntegrationsPort | 2 | Jini/packages/admin/src/screens/integrations/integrations-ports.ts, Jini/packages/integrations/src/react/webhooks/hooks/use-integrations.hooks.ts |
| InteractiveHtmlEditorHandle | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/features/html-editor/react/components/InteractiveHtmlEditor.tsx |
| InteractiveHtmlEditorProps | 2 | Jini/packages/admin/src/react/components/InteractiveHtmlEditor/InteractiveHtmlEditor.tsx, Jini/packages/ui/src/features/html-editor/react/components/InteractiveHtmlEditor.tsx |
| InterfacePreferencesPort | 2 | Jini/packages/admin/src/shell/hooks/use-interface-preferences.hooks.ts, Tovu/apps/admin/src/hooks/use-interface-preferences.hooks.ts |
| JournalEntry | 2 | Jini/packages/db/src/data-modules/migration-journal.ts, Jini/packages/protocol/src/journal.ts |
| JsonPrimitive | 2 | Jini/packages/core/src/primitives/json.ts, Jini/packages/protocol/src/json.ts |
| JsonRecord | 2 | Jini/packages/agent-runtime/src/agent-protocol/pi-rpc/internal.ts, Jini/packages/daemon/src/ports/agent-runtime-sessions.ts |
| JsonRoutePorts | 2 | Jini/packages/core/src/contracts/server/json-route.ts, Jini/packages/http-kit/src/types.ts |
| JsonRouteSpec | 2 | Jini/packages/core/src/contracts/server/json-route.ts, Jini/packages/http-kit/src/types.ts |
| JsonRpcId | 2 | Jini/packages/agent-runtime/src/agent-protocol/acp/types.ts, Jini/packages/daemon/src/ports/agent-runtime-sessions.ts |
| JsonRpcResponse | 2 | Jini/packages/mcp/src/federation/mcp-protocol.ts, Jini/packages/protocol/src/mcp-ui.ts |
| JsonValue | 2 | Jini/packages/core/src/primitives/json.ts, Jini/packages/protocol/src/json.ts |
| KeyringPort | 2 | Jini/packages/core/src/contracts/vault/ports.ts, Jini/packages/integrations/src/secrets/ports.ts |
| KitAttrs | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui-kit/src/attrs.ts |
| LastConversationStorage | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/react/hooks/last-conversation-store.ts |
| LazyAdapter | 2 | Jini/packages/cookie-consent/src/contract.ts, Jini/packages/provider-plugins/src/analytics-posthog/contract.ts |
| LedgerRow | 2 | Jini/packages/db/src/migrate/ledger-contracts.ts, Jini/packages/db/src/tools/timeline.ts |
| LegacyImportItem | 2 | Tovu/apps/desktop/src/contracts/owner-store.ts, Tovu/apps/website/src/cli/commands/owner-store-import.ts |
| LegacyImportPending | 2 | Tovu/apps/desktop/src/contracts/owner-store.ts, Tovu/apps/website/src/cli/commands/owner-store-import.ts |
| LegacyImportReport | 2 | Tovu/apps/desktop/src/contracts/owner-store.ts, Tovu/apps/website/src/cli/commands/owner-store-import.ts |
| LibraryProps | 2 | Jini/packages/admin/src/screens/library/Library.tsx, Tovu/apps/admin/src/features/library/Library.tsx |
| LightboxProps | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/features/admin-widgets/components/Lightbox/Lightbox.tsx |
| LoadPluginCredentialCards | 2 | Jini/packages/agent-plugins/src/connect/plugin-credential-card.ts, Jini/packages/core/src/contracts/site/agent-plugins-connect.ts |
| LoadSourceControlProviders | 2 | Jini/packages/devops/src/source-control/site/store.ts, Tovu/apps/website/src/features/source-control/provider-registry.ts |
| LoadedDeployTarget | 2 | Jini/packages/devops/src/deploy/site/deploy-targets/types.ts, Jini/packages/devops/src/deploy/target-contracts.ts |
| LoadedSourceControlProvider | 2 | Jini/packages/devops/src/source-control/contracts.ts, Tovu/apps/website/src/features/source-control/provider-registry.ts |
| Locale | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/features/i18n/types.ts |
| LoginController | 2 | Jini/packages/admin/src/screens/auth/hooks/use-login.hooks.ts, Jini/packages/user-management/src/react/auth/hooks/use-login.hooks.ts |
| LoginHookProps | 2 | Jini/packages/admin/src/screens/auth/hooks/use-login.hooks.ts, Jini/packages/user-management/src/react/auth/hooks/use-login.hooks.ts |
| LoginPort | 2 | Jini/packages/admin/src/screens/auth/hooks/login-port.hooks.ts, Jini/packages/user-management/src/react/ports.ts |
| LoginProps | 2 | Jini/packages/admin/src/screens/auth/Login.tsx, Jini/packages/user-management/src/react/auth/Login.tsx |
| LoginProvider | 2 | Jini/packages/core/src/contracts/site/user-management-server.ts, Jini/packages/user-management/src/server/login-types.ts |
| LoginProviderPreset | 2 | Jini/packages/core/src/contracts/site/user-management-server.ts, Jini/packages/user-management/src/server/login-types.ts |
| MailActivityDeps | 2 | Jini/packages/core/src/contracts/site/platform-mail.ts, Jini/packages/platform/src/mail/activity/activity.ts |
| MailActivityDetail | 2 | Jini/packages/admin/src/screens/email/email-api.types.ts, Jini/packages/platform/src/mail/activity/activity.ts |
| MailActivityItem | 2 | Jini/packages/admin/src/screens/email/email-api.types.ts, Jini/packages/platform/src/mail/activity/activity.ts |
| MailActivityOutcome | 2 | Jini/packages/core/src/contracts/site/platform-mail.ts, Jini/packages/platform/src/mail/activity/vocabulary.ts |
| MailActivityPage | 2 | Jini/packages/admin/src/screens/email/email-api.types.ts, Jini/packages/platform/src/mail/activity/activity.ts |
| MailActivityPosition | 2 | Jini/packages/core/src/contracts/site/platform-mail.ts, Jini/packages/platform/src/mail/activity/ports.ts |
| MailActivityRecord | 2 | Jini/packages/core/src/contracts/site/platform-mail.ts, Jini/packages/platform/src/mail/activity/ports.ts |
| MailActivityRepo | 2 | Jini/packages/core/src/contracts/site/platform-mail.ts, Jini/packages/platform/src/mail/activity/ports.ts |
| MailActivityUse | 2 | Jini/packages/core/src/contracts/site/platform-mail.ts, Jini/packages/platform/src/mail/activity/vocabulary.ts |
| MailAdapterKit | 2 | Jini/packages/core/src/contracts/mail/adapter-module.ts, Tovu/apps/website/src/platform/mail/adapter-module.ts |
| MailCaptureClearBinding | 2 | Jini/packages/cms/src/admin-http/routes/system/mail-activity.ts, Jini/packages/user-management/src/mail/site/capture-clear.ts |
| MailCaptureClearPlanner | 2 | Jini/packages/user-management/src/mail/status/delivery-tool-registrations.ts, Tovu/apps/website/src/features/mail-status/delivery-tool-registrations.ts |
| MailDeliveryToolCollaborators | 2 | Jini/packages/user-management/src/mail/status/delivery-tool-registrations.ts, Tovu/apps/website/src/features/mail-status/delivery-tool-registrations.ts |
| MailDeliveryToolDeps | 2 | Jini/packages/user-management/src/mail/status/delivery-tool-registrations.ts, Tovu/apps/website/src/features/mail-status/delivery-tool-registrations.ts |
| MailDnsRecordStatus | 2 | Jini/packages/admin/src/screens/email/email-api.types.ts, Jini/packages/devops/src/dns/site/mail-dns-status.ts |
| MailDnsRecordView | 2 | Jini/packages/admin/src/screens/email/email-api.types.ts, Jini/packages/devops/src/dns/site/mail-dns-status.ts |
| MailDnsStatus | 2 | Jini/packages/admin/src/screens/email/email-api.types.ts, Jini/packages/devops/src/dns/site/mail-dns-status.ts |
| MailFeedbackInboxPort | 2 | Jini/packages/core/src/contracts/site/platform-mail.ts, Jini/packages/platform/src/mail/feedback.ts |
| MailFeedbackRecord | 2 | Jini/packages/core/src/contracts/site/platform-mail.ts, Jini/packages/platform/src/mail/activity/ports.ts |
| MailPermissionIds | 2 | Jini/packages/core/src/contracts/site/platform-mail.ts, Jini/packages/platform/src/mail/activity/activity.ts |
| MailPolicyWrapperDeps | 2 | Jini/packages/platform/src/mail/delivery-wrapper.ts, Tovu/apps/website/src/server/runtime/boot/mail-delivery-policy.ts |
| MailPolicyWrapperOptions | 2 | Jini/packages/platform/src/mail/delivery-wrapper.ts, Tovu/apps/website/src/server/runtime/boot/mail-delivery-policy.ts |
| MailProviderCatalog | 2 | Jini/packages/agent-plugins/src/lifecycle/mail/catalog.ts, Jini/packages/core/src/contracts/mail/engine-contracts.ts |
| MailProviderConfiguration | 2 | Jini/packages/admin/src/screens/email/email-api.types.ts, Jini/packages/core/src/contracts/mail/engine-contracts.ts |
| MailProviderConfigurationReport | 2 | Jini/packages/admin/src/screens/email/email-api.types.ts, Jini/packages/core/src/contracts/mail/engine-contracts.ts |
| MailProviderControl | 2 | Jini/packages/platform/src/mail/mail-status.ts, Jini/packages/user-management/src/mail/status/provider-operations.ts |
| MailProviderField | 2 | Jini/packages/admin/src/screens/email/email-api.types.ts, Jini/packages/core/src/contracts/mail/engine-contracts.ts |
| MailProviderOperationCode | 2 | Jini/packages/cms/src/admin-http/routes/system/mail-providers.ts, Jini/packages/user-management/src/mail/status/provider-operations.ts |
| MailProviderSetting | 2 | Jini/packages/cms/src/settings/site/mail-provider.ts, Jini/packages/core/src/contracts/mail/provider.ts |
| MailProviderSettingPort | 2 | Jini/packages/core/src/contracts/mail/engine-contracts.ts, Tovu/apps/website/src/server/runtime/boot/resolve-mailer.ts |
| MailProviderToolDeps | 2 | Jini/packages/user-management/src/mail/status/provider-tool-registrations.ts, Tovu/apps/website/src/features/mail-status/provider-tool-registrations.ts |
| MailSenderIdentityPort | 2 | Jini/packages/core/src/contracts/site/platform-mail.ts, Jini/packages/platform/src/mail/sender-identity.ts |
| MailStatusToolDeps | 2 | Jini/packages/user-management/src/mail/status/tool-registrations.ts, Tovu/apps/website/src/features/mail-status/tool-registrations.ts |
| MailSuppressionAdminRepo | 2 | Jini/packages/core/src/contracts/site/platform-mail.ts, Jini/packages/platform/src/mail/activity/ports.ts |
| MailSuppressionDeps | 2 | Jini/packages/core/src/contracts/site/platform-mail.ts, Jini/packages/platform/src/mail/activity/suppressions.ts |
| MailSuppressionListFilter | 2 | Jini/packages/core/src/contracts/site/platform-mail.ts, Jini/packages/platform/src/mail/activity/ports.ts |
| MailSuppressionPage | 2 | Jini/packages/admin/src/screens/email/email-api.types.ts, Jini/packages/platform/src/mail/activity/suppressions.ts |
| MailSuppressionReason | 2 | Jini/packages/core/src/contracts/site/platform-mail.ts, Jini/packages/platform/src/mail/activity/ports.ts |
| MailSuppressionRemoval | 2 | Jini/packages/core/src/contracts/site/platform-mail.ts, Jini/packages/platform/src/mail/activity/ports.ts |
| MailSuppressionScope | 2 | Jini/packages/admin/src/screens/email/email-api.types.ts, Jini/packages/core/src/contracts/mail/ports.ts |
| MailTestSendResult | 2 | Jini/packages/admin/src/screens/email/email-api.types.ts, Jini/packages/platform/src/mail/test-send.ts |
| MailUseRow | 2 | Jini/packages/admin/src/screens/email/email-api.types.ts, Jini/packages/platform/src/mail/use-readiness.ts |
| MailUseState | 2 | Jini/packages/admin/src/screens/email/email-api.types.ts, Jini/packages/platform/src/mail/use-readiness.ts |
| MailerPort | 2 | Jini/packages/cms/src/forms/ports.ts, Jini/packages/core/src/contracts/mail/ports.ts |
| MailerSendOptions | 2 | Jini/packages/cms/src/forms/ports.ts, Jini/packages/core/src/contracts/mail.ts |
| MailerSendResult | 2 | Jini/packages/cms/src/forms/ports.ts, Jini/packages/core/src/contracts/mail.ts |
| MakeCredentialedRequestInput | 2 | Jini/packages/integrations/src/credentialed-http/credentialed-request.ts, Tovu/apps/website/src/features/custom-credentials/credentialed-request.ts |
| ManifestActiveTheme | 2 | Jini/packages/devops/src/static-export/contracts.ts, Jini/packages/devops/src/static-export/site/ports.ts |
| ManifestRoute | 2 | Jini/packages/devops/src/static-export/contracts.ts, Jini/packages/devops/src/static-export/site/ports.ts |
| ManifestSkip | 2 | Jini/packages/devops/src/static-export/contracts.ts, Jini/packages/devops/src/static-export/site/ports.ts |
| MatchMediaPort | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/core/theme/types.ts |
| McpLaunchSpec | 2 | Jini/packages/mcp/src/agent-install/install.ts, Jini/packages/mcp/src/federation/ports.ts |
| McpServerConfig | 2 | Jini/packages/agent-plugins/src/lifecycle/manifest.ts, Jini/packages/mcp/src/core/config.ts |
| McpUiHostProps | 2 | Jini/packages/chat/src/react/surfaces.tsx, Jini/packages/ui/src/react/mcp-ui/McpUiHost.tsx |
| MediaAsset | 2 | Jini/packages/admin/src/contracts/media-picker.ts, Jini/packages/admin/src/media/models.ts |
| MediaContentMode | 2 | Jini/packages/admin/src/shell/components/WidgetConfigFields/media-content-rules.ts, Jini/packages/cms/src/react/widgets/WidgetConfigFields/media-content-rules.ts |
| MediaContentStash | 2 | Jini/packages/admin/src/shell/components/WidgetConfigFields/media-content-rules.ts, Jini/packages/cms/src/react/widgets/WidgetConfigFields/media-content-rules.ts |
| MediaContentState | 2 | Jini/packages/admin/src/shell/components/WidgetConfigFields/media-content-rules.ts, Jini/packages/cms/src/react/widgets/WidgetConfigFields/media-content-rules.ts |
| MediaContentTabId | 2 | Jini/packages/admin/src/media/models.ts, Jini/packages/admin/src/screens/media/hooks/use-media-tabs.hooks.ts |
| MediaContentTypeStorePort | 2 | Jini/packages/cms/src/media/site/content-type-store.ts, Jini/packages/cms/src/widgets/host-ports.ts |
| MediaDraft | 2 | Jini/packages/admin/src/shell/components/WidgetConfigFields/media-content-rules.ts, Jini/packages/cms/src/react/widgets/WidgetConfigFields/media-content-rules.ts |
| MediaGenerationToolDeps | 2 | Jini/packages/cms/src/media/site-generation/tool-registrations.ts, Tovu/apps/website/src/features/media-generation/tool-registrations.ts |
| MediaHtmlAttributeError | 2 | Jini/packages/admin/src/media/html-attributes.ts, Jini/packages/cms/src/media/html-attributes.ts |
| MediaHtmlAttributeRejectionReason | 2 | Jini/packages/admin/src/media/html-attributes.ts, Jini/packages/cms/src/media/html-attributes.ts |
| MediaImportToolDeps | 2 | Jini/packages/cms/src/media/site-import/bindings.ts, Jini/packages/cms/src/media/site-import/tool-registrations.ts |
| MediaImportUrlRouteDeps | 2 | Jini/packages/cms/src/admin-http/routes/media/import-url.ts, Tovu/apps/website/src/server/runtime/composition/modules/media.ts |
| MediaItem | 2 | Jini/packages/admin/src/shell/components/WidgetConfigFields/media-content-rules.ts, Jini/packages/cms/src/react/widgets/WidgetConfigFields/media-content-rules.ts |
| MediaLayout | 2 | Jini/packages/admin/src/shell/components/WidgetConfigFields/media-content-rules.ts, Jini/packages/cms/src/react/widgets/WidgetConfigFields/media-content-rules.ts |
| MediaMetadataPatch | 2 | Jini/packages/admin/src/media/models.ts, Jini/packages/admin/src/screens/media/rules.ts |
| MediaObjectStorePorts | 2 | Jini/packages/cms/src/media/blob-store.selection.ts, Tovu/apps/website/src/features/object-storage/media-store.ts |
| MediaOrderBy | 2 | Jini/packages/admin/src/media/models.ts, Jini/packages/admin/src/screens/media/rules.ts |
| MediaPickerDialogProps | 2 | Jini/packages/cms/src/react/media/MediaPickerDialog/MediaPickerDialog.tsx, Tovu/apps/admin/src/components/MediaPickerDialog/media-picker-host.tsx |
| MediaProvenance | 2 | Jini/packages/cms/src/media/types.ts, Jini/packages/core/src/contracts/site/cms-media.ts |
| MediaProvider | 2 | Jini/packages/admin/src/media/models.ts, Jini/packages/core/src/contracts/site/media-providers-catalog.ts |
| MediaProviderContribution | 2 | Jini/packages/core/src/contracts/site/media-provider-contribution.ts, Jini/packages/integrations/src/media-providers/dispatch/media-provider-registry.ts |
| MediaProviderEditPatch | 2 | Jini/packages/admin/src/react/kit-media-providers.ts, Jini/packages/ui/src/features/media-providers/react/hooks/useMediaProvidersTab.ts |
| MediaProviderMap | 2 | Jini/packages/admin/src/react/kit-media-providers.ts, Jini/packages/ui/src/features/media-providers/types.ts |
| MediaProviderOption | 2 | Jini/packages/admin/src/media/models.ts, Jini/packages/core/src/provider-catalog.ts |
| MediaProviderRowsPort | 2 | Jini/packages/admin/src/react/kit-media-providers.ts, Jini/packages/ui/src/features/media-providers/ports.ts |
| MediaProvidersLoadState | 2 | Jini/packages/admin/src/react/kit-media-providers.ts, Jini/packages/ui/src/features/media-providers/types.ts |
| MediaProvidersSaveState | 2 | Jini/packages/admin/src/react/kit-media-providers.ts, Jini/packages/ui/src/features/media-providers/types.ts |
| MediaRecord | 2 | Jini/packages/cms/src/media/types.ts, Jini/packages/core/src/contracts/site/cms-media.ts |
| MediaRepoPort | 2 | Jini/packages/cms/src/media/ports.ts, Jini/packages/core/src/contracts/site/cms-media.ts |
| MediaSlugProblem | 2 | Jini/packages/admin/src/shell/components/WidgetConfigFields/media-content-rules.ts, Jini/packages/cms/src/react/widgets/WidgetConfigFields/media-content-rules.ts |
| MediaSource | 2 | Jini/packages/cms/src/media/types.ts, Jini/packages/core/src/contracts/site/cms-media.ts |
| MediaStatus | 2 | Jini/packages/cms/src/media/types.ts, Jini/packages/core/src/contracts/site/cms-media.ts |
| MediaTabId | 2 | Jini/packages/admin/src/media/models.ts, Jini/packages/admin/src/screens/media/hooks/use-media-tabs.hooks.ts |
| MembersDependencies | 2 | Jini/packages/user-management/src/react/members/hooks/use-members.hooks.ts, Tovu/apps/admin/src/features/members/hooks/members-controller.hooks.ts |
| MembersToolDeps | 2 | Jini/packages/user-management/src/members/tool-registrations.ts, Tovu/apps/website/src/features/members/tool-registrations.ts |
| MemoryConfigFlagKey | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/memory/rules.ts |
| MemoryEntrySummary | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/memory/types.ts |
| MemoryExtractionPhase | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/memory/types.ts |
| MemoryExtractionProvider | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/memory/types.ts |
| MemoryExtractionRecord | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/memory/types.ts |
| MemoryExtractionSkipReason | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/memory/types.ts |
| MemoryExtractionsResponse | 2 | Jini/packages/daemon/src/http/memory.ts, Jini/packages/ui/src/features/memory/types.ts |
| MemoryRouteDeps | 2 | Jini/packages/daemon/src/http/memory.ts, Tovu/apps/website/src/server/runtime/composition/memory-deps/route-deps/context.ts |
| MemoryTreeNode | 2 | Jini/packages/daemon/src/http/memory.ts, Jini/packages/ui/src/features/memory/types.ts |
| MemoryType | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/memory/types.ts |
| MenuBuilder | 2 | Jini/packages/desktop-host/src/electron/usability/spellcheck-menu.ts, Jini/packages/desktop-host/src/shell/spellcheck-menu.ts |
| MenuEditorProps | 2 | Jini/packages/admin/src/screens/menus/MenuEditor.tsx, Tovu/apps/admin/src/features/menus/menu-editor-panel.tsx |
| MenuItem | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui-kit/src/react/types.ts |
| MenuProps | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui-kit/src/react/types.ts |
| MenuStatus | 2 | Jini/packages/admin/src/core/ports/menus.ts, Jini/packages/cms/src/navigation/types.ts |
| MenusPort | 2 | Jini/packages/admin/src/screens/menus/hooks/menus-port.hooks.ts, Jini/packages/cms/src/widgets/resolvers/ports.ts |
| MergeTermPlanDetails | 2 | Jini/packages/admin/src/screens/taxonomy/api/taxonomy-api.types.ts, Jini/packages/cms/src/taxonomy/merge-term.ts |
| MfaFactor | 2 | Jini/packages/core/src/contracts/site/user-management-server.ts, Jini/packages/user-management/src/server/mfa/ports.ts |
| MfaPending | 2 | Jini/packages/core/src/contracts/site/user-management-server.ts, Jini/packages/user-management/src/server/mfa/ports.ts |
| MfaScope | 2 | Jini/packages/core/src/contracts/site/user-management-server.ts, Jini/packages/user-management/src/server/mfa/ports.ts |
| MfaStore | 2 | Jini/packages/core/src/contracts/site/user-management-server.ts, Jini/packages/user-management/src/server/mfa/ports.ts |
| MigrationOptions | 2 | Jini/packages/db/src/migrate/runner.ts, Tovu/apps/website/src/platform/db/migrations/runner.ts |
| ModelDiscoveryState | 2 | Jini/packages/admin/src/screens/assistant-settings/visitor-credential-form-port.ts, Jini/packages/core/src/contracts/execution.ts |
| NavTargetKind | 2 | Jini/packages/admin/src/core/ports/menus.ts, Jini/packages/cms/src/navigation/types.ts |
| NavigateToRoute | 2 | Jini/packages/admin/src/deployment/Deployment.hooks.ts, Jini/packages/admin/src/source-control/host/SourceControl.hooks.ts |
| NewsletterDeliveryToolDeps | 2 | Jini/packages/user-management/src/newsletter/delivery/tool-registrations.ts, Tovu/apps/website/src/features/newsletter/delivery/tool-registrations.ts |
| NewsletterToolDeps | 2 | Jini/packages/user-management/src/newsletter/tool-registrations.ts, Tovu/apps/website/src/features/newsletter/tool-registrations.ts |
| NormalizedHit | 2 | Jini/packages/analytics/src/types.ts, Jini/packages/core/src/contracts/site/analytics.ts |
| NormalizedTarget | 2 | Jini/packages/core/src/contracts/server/verified-origin/origin.ts, Jini/packages/platform/src/download-types.ts |
| NotificationsPreferences | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/features/notifications/types.ts |
| NotifyConfig | 2 | Jini/packages/cms/src/forms/types.ts, Jini/packages/core/src/contracts/site/cms-forms.ts |
| OAuthCallbackListener | 2 | Jini/packages/agent-runtime/src/providers/oauth-callback-server.ts, Jini/packages/provider-plugins/src/xai/oauth-port.ts |
| OAuthCallbackOutcome | 2 | Jini/packages/agent-runtime/src/providers/oauth-callback-server.ts, Jini/packages/provider-plugins/src/xai/oauth-port.ts |
| OAuthPkceProviderConfig | 2 | Jini/packages/agent-runtime/src/providers/oauth-provider.ts, Jini/packages/provider-plugins/src/xai/oauth-port.ts |
| OAuthTokenResponse | 2 | Jini/packages/agent-runtime/src/providers/pkce.ts, Jini/packages/provider-plugins/src/xai/oauth-port.ts |
| ObservabilityConfig | 2 | Jini/packages/diagnostics/src/observability/config.ts, Jini/packages/provider-plugins/src/observability-opentelemetry/contract.ts |
| ObservabilityConfigEnabled | 2 | Jini/packages/diagnostics/src/observability/config.ts, Jini/packages/provider-plugins/src/observability-opentelemetry/contract.ts |
| OpenSiteSurfaceInput | 2 | Tovu/apps/desktop/src/contracts/project.ts, Tovu/apps/desktop/src/project-ipc.types.ts |
| OtelAdapterOptions | 2 | Jini/packages/provider-plugins/src/observability-opentelemetry/opentelemetry.ts, Jini/packages/provider-plugins/src/observability-opentelemetry/otel-port.ts |
| OtherCredentialRowState | 2 | Jini/packages/admin/src/security/host/hooks/use-other-credentials.hooks.ts, Jini/packages/integrations/src/react/credentials/OtherCredentialsSection.hooks.tsx |
| OtherCredentialStoreInfo | 2 | Jini/packages/admin/src/security/host/hooks/use-other-credentials.hooks.ts, Jini/packages/integrations/src/react/credentials/other-credential-stores.ts |
| OtherCredentialsPort | 2 | Jini/packages/admin/src/security/host/hooks/other-credentials-port.hooks.ts, Jini/packages/admin/src/security/ports.ts |
| OutboundEmail | 2 | Jini/packages/cms/src/forms/ports.ts, Jini/packages/core/src/contracts/mail.ts |
| OutboxDrainer | 2 | Jini/packages/core/src/contracts/site/events-outbox.ts, Jini/packages/infra/src/events/outbox/drainer.ts |
| OutboxFailureCodes | 2 | Jini/packages/core/src/contracts/site/events-outbox.ts, Jini/packages/infra/src/events/outbox/ports.ts |
| OutboxRecord | 2 | Jini/packages/core/src/contracts/events/ports.ts, Jini/packages/infra/src/events/outbox/ports.ts |
| OutboxRetryPolicy | 2 | Jini/packages/core/src/contracts/site/events-outbox.ts, Jini/packages/infra/src/events/outbox/ports.ts |
| OutboxRetryPolicyResolver | 2 | Jini/packages/core/src/contracts/site/events-outbox.ts, Jini/packages/infra/src/events/outbox/ports.ts |
| OwnedTempRootScope | 2 | Jini/packages/devops/src/backup/site/owned-temp-root.ts, Tovu/apps/website/src/platform/temp/site-temp-roots.ts |
| OwnerMfaRouteDeps | 2 | Jini/packages/user-management/src/admin-http/owner/mfa-routes.ts, Tovu/apps/website/src/server/runtime/composition/modules/owner-auth.ts |
| OwnerRecoveryPort | 2 | Jini/packages/user-management/src/react/auth/RecoveryCodesCard.hooks.ts, Jini/packages/user-management/src/react/auth/owner-recovery-api.ts |
| OwnerRecoveryStatus | 2 | Jini/packages/user-management/src/react/auth/RecoveryCodesCard.hooks.ts, Jini/packages/user-management/src/react/auth/owner-recovery-api.ts |
| OwnerStoreAction | 2 | Tovu/apps/desktop/src/contracts/owner-store.ts, Tovu/apps/website/src/cli/commands/owner-store.ts |
| OwnerStoreEntry | 2 | Tovu/apps/desktop/src/contracts/owner-store.ts, Tovu/apps/website/src/cli/commands/owner-store.ts |
| OwnerStoreReply | 2 | Tovu/apps/desktop/src/contracts/owner-store.ts, Tovu/apps/website/src/cli/commands/owner-store.ts |
| Pad | 2 | Jini/packages/daemon/src/host/ports.ts, Jini/packages/daemon/src/host/store/sqlite-types.ts |
| PageEditorPort | 2 | Jini/packages/core/src/contracts/site/content-editor-ports.ts, Tovu/apps/admin/src/features/pages/hooks/page-editor-dependencies.hooks.ts |
| PageEditorView | 2 | Jini/packages/admin/src/pages/page-editor-rules.ts, Jini/packages/cms/src/react/pages/page-editor-rules.ts |
| PageEntityLookup | 2 | Jini/packages/agentic/src/core/page-navigation.ts, Jini/packages/core/src/contracts/site/agentic.ts |
| PagePublication | 2 | Jini/packages/agentic/src/core/page-publication.ts, Jini/packages/core/src/contracts/site/agentic-core.ts |
| PageSavePlan | 2 | Jini/packages/admin/src/pages/page-editor-rules.ts, Jini/packages/cms/src/react/pages/hooks/page-editor-save.ts |
| PagesProps | 2 | Jini/packages/admin/src/pages/Pages.tsx, Tovu/apps/admin/src/features/pages/Pages.tsx |
| PagesToolDeps | 2 | Jini/packages/cms/src/pages/tool-registrations.ts, Tovu/apps/website/src/features/pages/tool-host.ts |
| PanelPosition | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/features/admin-widgets/components/Select/Select.hooks.tsx |
| ParsedMediaHtmlAttributes | 2 | Jini/packages/admin/src/media/html-attributes.ts, Jini/packages/cms/src/media/html-attributes.ts |
| PasswordHasherPort | 2 | Jini/packages/core/src/contracts/site/user-management.ts, Jini/packages/user-management/src/core/ports.ts |
| PauseSubscriptionRequired | 2 | Jini/packages/integrations/src/webhooks/site/subscriptions.ts, Jini/packages/integrations/src/webhooks/subscriptions.ts |
| PeerBlobSource | 2 | Jini/packages/cms/src/publish/content/composite-blob-source.ts, Jini/packages/cms/src/publish/content/peer-transport.ts |
| PeerSiteReads | 2 | Tovu/apps/website/src/assistant/host-contracts.ts, Tovu/apps/website/src/assistant/tool-registrations.ts |
| PendingAttachmentSummary | 2 | Jini/packages/core/src/contracts/site/daemon-http.ts, Jini/packages/daemon/src/http/attachment-records.ts |
| PermanentDeleteToolDeps | 2 | Jini/packages/cms/src/trash/permanent/tool-registrations.ts, Tovu/apps/website/src/features/permanent-delete/tool-registrations.ts |
| PersistedDisclosure | 2 | Jini/packages/admin/src/screens/dashboard/Dashboard.tsx, Jini/packages/ui/src/react/hooks/usePersistedDisclosure.ts |
| PiRpcSession | 2 | Jini/packages/agent-runtime/src/agent-protocol/pi-rpc/session.ts, Jini/packages/daemon/src/ports/agent-runtime-sessions.ts |
| PiRpcSessionOptions | 2 | Jini/packages/agent-runtime/src/agent-protocol/pi-rpc/session.ts, Jini/packages/daemon/src/ports/agent-runtime-sessions.ts |
| PinnedFetch | 2 | Jini/packages/agent-runtime/src/providers/connection-guard.ts, Jini/packages/core/src/contracts/agents/provider-ports.ts |
| PinnedFetchInit | 2 | Jini/packages/agent-runtime/src/providers/connection-guard.ts, Jini/packages/core/src/contracts/agents/provider-ports.ts |
| PinnedFetchResponse | 2 | Jini/packages/agent-runtime/src/providers/connection-guard.ts, Jini/packages/core/src/contracts/agents/provider-ports.ts |
| PluginCapabilityToolDeps | 2 | Jini/packages/plugins/src/host/capability-tools.ts, Tovu/apps/website/src/features/plugin-runtime/capability-tool-registrations.ts |
| PluginContributionPorts | 2 | Jini/packages/agent-plugins/src/lifecycle/contribution-loader.ts, Jini/packages/plugins/src/host/ports.ts |
| PluginContributions | 2 | Jini/packages/core/src/contracts/site/host-node.ts, Jini/packages/plugins/src/host/manifest-types.ts |
| PluginDiscoveryRecord | 2 | Jini/packages/core/src/contracts/site/host-node.ts, Jini/packages/plugins/src/host/discovery-types.ts |
| PluginFamily | 2 | Jini/packages/plugins/src/host/tools/contract.ts, Jini/packages/plugins/src/runtime/agent-tools.ts |
| PluginInstallInput | 2 | Jini/packages/core/src/contracts/site/host-node.ts, Jini/packages/plugins/src/host/node/install.ts |
| PluginInstallOptions | 2 | Jini/packages/core/src/contracts/site/host-node.ts, Jini/packages/plugins/src/host/node/install.ts |
| PluginInstallerPort | 2 | Jini/packages/core/src/contracts/site/host-node.ts, Jini/packages/plugins/src/host/node/install.ts |
| PluginManifestFieldDecl | 2 | Jini/packages/core/src/contracts/site/host-node.ts, Jini/packages/plugins/src/host/manifest-types.ts |
| PluginMaturity | 2 | Jini/packages/agent-plugins/src/lifecycle/host-tools/identity.ts, Jini/packages/core/src/contracts/site/lifecycle-host-tools.ts |
| PluginModuleImportPort | 2 | Jini/packages/agent-plugins/src/lifecycle/contribution-loader.ts, Jini/packages/plugins/src/host/ports.ts |
| PluginPackageFile | 2 | Jini/packages/core/src/contracts/site/host-node.ts, Jini/packages/plugins/src/host/node/package-files.ts |
| PluginPackageFileOmission | 2 | Jini/packages/core/src/contracts/site/host-node.ts, Jini/packages/plugins/src/host/node/package-files.ts |
| PluginRouteAuthPorts | 2 | Jini/packages/cms/src/public-http/routes/plugin-contributions.ts, Tovu/apps/website/src/server/inbound/public-http/routes/plugin-contributions.ts |
| PluginSdk | 2 | Jini/packages/core/src/contracts/plugin-sdk.ts, Tovu/packages/sdk/src/index.ts |
| PluginToolGuidance | 2 | Jini/packages/agent-plugins/src/lifecycle/host-tools/ports.ts, Jini/packages/agent-plugins/src/site/host-plugin-guidance.ts |
| PluginValidationError | 2 | Jini/packages/core/src/contracts/site/host-node.ts, Jini/packages/plugins/src/host/manifest-types.ts |
| Point | 2 | Jini/packages/ui/src/renderers/annotation-canvas/types.ts, Jini/packages/ui/src/utils/polygon-selection.ts |
| PolicyPermissionRecord | 2 | Jini/packages/core/src/contracts/site/user-management.ts, Jini/packages/user-management/src/core/types.ts |
| PolicyPermissionRepoPort | 2 | Jini/packages/core/src/contracts/site/user-management.ts, Jini/packages/user-management/src/core/ports.ts |
| PolicyRecord | 2 | Jini/packages/core/src/contracts/site/user-management.ts, Jini/packages/user-management/src/core/types.ts |
| PolicyRepoPort | 2 | Jini/packages/core/src/contracts/site/user-management.ts, Jini/packages/user-management/src/core/ports.ts |
| PostAutosaveSnapshot | 2 | Jini/packages/cms/src/admin-http/routes/posts/autosave.ts, Jini/packages/cms/src/posts/post.ts |
| PostEditorPort | 2 | Jini/packages/core/src/contracts/site/content-editor-ports.ts, Tovu/apps/admin/src/features/posts/hooks/post-editor-dependencies.hooks.ts |
| PostPreviewRenderer | 2 | Jini/packages/cms/src/posts/preview-tool.ts, Tovu/apps/website/src/features/post/preview-tool.ts |
| PostPreviewToolDeps | 2 | Jini/packages/cms/src/posts/preview-tool.ts, Tovu/apps/website/src/features/post/preview-tool.ts |
| PostRecord | 2 | Jini/packages/cms/src/posts/post.ts, Jini/packages/cms/src/widgets/host-ports.ts |
| PostRepoPort | 2 | Jini/packages/cms/src/posts/post.ts, Jini/packages/cms/src/widgets/host-ports.ts |
| PostToolDeps | 2 | Jini/packages/cms/src/posts/post-tool-deps.ts, Tovu/apps/website/src/features/post/tool-registrations.ts |
| PreparedClaudeConfigDir | 2 | Jini/packages/agent-runtime/src/defs/claude/config-dir.ts, Jini/packages/daemon/src/agent-executor/claude/contracts.ts |
| PreviewModalShellProps | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/renderers/preview-modal-shell/react/components/PreviewModalShell.tsx |
| PreviewModalSidebar | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/renderers/preview-modal-shell/react/components/PreviewModalShell.tsx |
| PreviewModalView | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/renderers/preview-modal-shell/react/components/PreviewModalShell.tsx |
| PreviewTarget | 2 | Jini/packages/sandbox/src/core/ports.ts, Tovu/apps/desktop/src/main/boot/site-preview.ts |
| PrincipalPolicyRecord | 2 | Jini/packages/core/src/contracts/site/user-management.ts, Jini/packages/user-management/src/core/types.ts |
| PrincipalPolicyRepoPort | 2 | Jini/packages/core/src/contracts/site/user-management.ts, Jini/packages/user-management/src/core/ports.ts |
| PrincipalRecord | 2 | Jini/packages/core/src/contracts/site/user-management.ts, Jini/packages/user-management/src/core/types.ts |
| PrincipalRepoPort | 2 | Jini/packages/core/src/contracts/site/user-management.ts, Jini/packages/user-management/src/core/ports.ts |
| PrincipalRoleRecord | 2 | Jini/packages/core/src/contracts/site/user-management.ts, Jini/packages/user-management/src/core/types.ts |
| PrincipalRoleRepoPort | 2 | Jini/packages/core/src/contracts/site/user-management.ts, Jini/packages/user-management/src/core/ports.ts |
| PrincipalStatus | 2 | Jini/packages/core/src/contracts/site/user-management.ts, Jini/packages/user-management/src/core/types.ts |
| PrivacyConsentState | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/privacy/types.ts |
| ProbeCredentialRejection | 2 | Jini/packages/cms/src/admin-http/routes/assistant/execution-shared.ts, Jini/packages/cms/src/admin-http/routes/assistant/stored-credential-probe.ts |
| ProbeCredentialResolution | 2 | Jini/packages/cms/src/admin-http/routes/assistant/execution-shared.ts, Jini/packages/cms/src/admin-http/routes/assistant/stored-credential-probe.ts |
| ProcessDueDeliveriesDeps | 2 | Jini/packages/integrations/src/webhooks/delivery.ts, Jini/packages/integrations/src/webhooks/site/delivery.ts |
| ProcessDueDeliveriesRequired | 2 | Jini/packages/integrations/src/webhooks/delivery.ts, Jini/packages/integrations/src/webhooks/site/delivery.ts |
| ProcessRunnerPort | 2 | Jini/packages/devops/src/checks/ports.ts, Jini/packages/devops/src/packaging/electron/ports.ts |
| ProjectStore | 2 | Jini/packages/vibecoding/src/node/store.ts, Tovu/apps/website/src/server/runtime/composition/project-store.ts |
| ProviderCallFailure | 2 | Jini/packages/devops/src/source-control/contracts.ts, Jini/packages/devops/src/source-control/site/provider-module.ts |
| ProviderContext | 2 | Jini/packages/core/src/provider-registry.ts, Jini/packages/provider-plugins/src/payments-stripe/contract.ts |
| ProviderSettingFieldProjection | 2 | Jini/packages/agent-plugins/src/lifecycle/host-tools/provider-status-tool.ts, Jini/packages/core/src/contracts/site/lifecycle-host-tools.ts |
| ProviderSettingsCard | 2 | Jini/packages/cms/src/admin-http/routes/plugins/provider-settings.ts, Jini/packages/plugins/src/react/PluginProviderSettingsDialog.tsx |
| ProviderSettingsRouteDeps | 2 | Jini/packages/cms/src/admin-http/routes/plugins/provider-settings.ts, Tovu/apps/website/src/server/runtime/composition/modules/plugins.ts |
| ProviderSettingsSaveResult | 2 | Jini/packages/cms/src/admin-http/routes/plugins/provider-settings.ts, Jini/packages/integrations/src/custom-credentials/provider-settings-card.ts |
| ProviderStatusPorts | 2 | Jini/packages/agent-plugins/src/lifecycle/host-tools/provider-status-tool.ts, Jini/packages/core/src/contracts/site/lifecycle-host-tools.ts |
| ProviderStatusRow | 2 | Jini/packages/agent-plugins/src/lifecycle/host-tools/provider-status-tool.ts, Jini/packages/core/src/contracts/site/lifecycle-host-tools.ts |
| ProviderTelemetryReport | 2 | Jini/packages/diagnostics/src/observability/delivery.ts, Jini/packages/provider-plugins/src/telemetry-reporter.ts |
| ProviderToolTurnResult | 2 | Jini/packages/agent-runtime/src/providers/tool-turn-types.ts, Jini/packages/core/src/contracts/agents/provider-ports.ts |
| ProvisionAgentPluginMcpServersInput | 2 | Jini/packages/agent-plugins/src/connect/federate-mcp.ts, Tovu/apps/website/src/features/agent-plugins/federate-mcp.ts |
| PublicAssistantSettings | 2 | Jini/packages/core/src/contracts/site/api-ai-assistant-api-types.ts, Tovu/apps/website/src/assistant/public-assistant-settings.ts |
| PublicPostKind | 2 | Jini/packages/cms/src/core/post-vocabulary.ts, Jini/packages/core/src/contracts/site/cms-core.ts |
| PublishContentContributor | 2 | Jini/packages/cms/src/publish/content/type-registry.ts, Tovu/apps/website/src/features/publish-content/type-registry.ts |
| PublishContentOutcomeKind | 2 | Jini/packages/cms/src/publish/content/plan-rows.ts, Jini/packages/cms/src/publish/content/ui/contract.ts |
| PublishContentOutcomeRow | 2 | Jini/packages/cms/src/publish/content/plan-rows.ts, Jini/packages/cms/src/publish/content/ui/contract.ts |
| PublishContentPullDeps | 2 | Jini/packages/cms/src/publish/content/pull.ts, Tovu/apps/website/src/features/publish-content/pull.ts |
| PublishContentReport | 2 | Jini/packages/cms/src/publish/content/plan-rows.ts, Jini/packages/cms/src/publish/content/ui/contract.ts |
| PublishContentToolDeps | 2 | Jini/packages/cms/src/publish/content/tool-registrations.ts, Tovu/apps/website/src/features/publish-content/tool-deps.ts |
| PublishCredentialReadDeps | 2 | Jini/packages/devops/src/deploy/site/publish-credentials/store.ts, Tovu/apps/website/src/features/deployments/publish-credentials/store.ts |
| PublishCredentialResolveDeps | 2 | Jini/packages/devops/src/deploy/site/publish-credentials/store-resolution.ts, Tovu/apps/website/src/features/deployments/publish-credentials/store.ts |
| PublishCredentialWriteDeps | 2 | Jini/packages/devops/src/deploy/site/publish-credentials/store.ts, Tovu/apps/website/src/features/deployments/publish-credentials/store.ts |
| PublishCredentialsPort | 2 | Jini/packages/admin/src/deployment/host/hooks/publish-credentials-port.hooks.ts, Jini/packages/admin/src/security/ports.ts |
| PublishSection | 2 | Jini/packages/cms/src/publish/content/ui/sections.ts, Jini/packages/core/src/contracts/site/ui-sections.ts |
| PublishSectionButtonProps | 2 | Jini/packages/cms/src/react/publish-content/PublishSectionButton.tsx, Tovu/apps/admin/src/features/publish-content/publish-section-button-binding.tsx |
| PublishedPageAction | 2 | Jini/packages/agentic/src/core/page-publication.ts, Jini/packages/core/src/contracts/site/agentic-core.ts |
| PublishedPageElement | 2 | Jini/packages/agentic/src/core/page-publication.ts, Jini/packages/core/src/contracts/site/agentic-core.ts |
| PurgeStorage | 2 | Jini/packages/cookie-consent/src/contract.ts, Jini/packages/provider-plugins/src/analytics-posthog/contract.ts |
| RateLimiter | 2 | Jini/packages/core/src/contracts/server/rate-limit.ts, Tovu/apps/website/src/contracts/core/rate-limit/rate-limit.ts |
| RawContribution | 2 | Jini/packages/core/src/contracts/site/cookie-consent.ts, Jini/packages/provider-plugins/src/analytics-posthog/contract.ts |
| ReadabilityBand | 2 | Jini/packages/admin/src/screens/content-analysis/rules.ts, Jini/packages/cms/src/seo/content-analysis/analyze-content.ts |
| RealtimeProvider | 2 | Jini/packages/capability-providers/src/realtime.ts, Jini/packages/daemon/src/http/connectors.ts |
| ReattachRunOptions | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/core/transport.ts |
| RebuildImportDatabaseOptions | 2 | Jini/packages/devops/src/backup/site/import-database.ts, Tovu/apps/website/src/server/runtime/composition/site-portability.ts |
| RecipientFilterContext | 2 | Jini/packages/user-management/src/newsletter/hooks.ts, Jini/packages/user-management/src/newsletter/types.ts |
| RecoveryResult | 2 | Jini/packages/chat/src/core/durable-runs/ports.ts, Jini/packages/db/src/data-modules/migration-recovery.ts |
| RecoveryToolDeps | 2 | Jini/packages/db/src/recovery/tool-registrations.ts, Tovu/apps/website/src/features/recovery/tool-registrations.ts |
| Rect | 2 | Jini/packages/ui/src/renderers/annotation-canvas/types.ts, Jini/packages/ui/src/utils/polygon-selection.ts |
| RedactedToolFailuresDeps | 2 | Jini/packages/daemon/src/tool-recovery/redaction.ts, Tovu/apps/website/src/assistant/tool-recovery-preset.ts |
| RedirectMatchType | 2 | Jini/packages/admin/src/core/ports/redirects.ts, Jini/packages/cms/src/redirects/types.ts |
| RedirectSource | 2 | Jini/packages/admin/src/core/ports/redirects.ts, Jini/packages/cms/src/redirects/types.ts |
| RedirectStatus | 2 | Jini/packages/admin/src/core/ports/redirects.ts, Jini/packages/cms/src/redirects/types.ts |
| RedirectStatusCode | 2 | Jini/packages/admin/src/core/ports/redirects.ts, Jini/packages/cms/src/redirects/types.ts |
| ReferenceHolder | 2 | Jini/packages/cms/src/navigation/site/repoint-menu-refs.ts, Jini/packages/cms/src/publish/content/type-registry.ts |
| RemovePostFn | 2 | Jini/packages/cms/src/posts/post-trash.ts, Tovu/apps/website/src/platform/publish-contracts.ts |
| RenameSiteInput | 2 | Tovu/apps/desktop/src/contracts/project.ts, Tovu/apps/desktop/src/project-ipc.types.ts |
| RenderContext | 2 | Jini/packages/diagnostics/src/web-evidence/render-page.ts, Jini/packages/integrations/src/media-providers/dispatch/types.ts |
| RenderSiteRequired | 2 | Jini/packages/cms/src/public-http/http/site/render-site.ts, Tovu/apps/website/src/server/inbound/public-http/http/site/render-site.ts |
| RepositoryTarget | 2 | Jini/packages/devops/src/source-control/contracts.ts, Jini/packages/devops/src/source-control/site/provider-module.ts |
| RepositoryTargetValidator | 2 | Jini/packages/devops/src/source-control/contracts.ts, Jini/packages/devops/src/source-control/site/provider-module.ts |
| ResolveMailerDeps | 2 | Jini/packages/platform/src/mail/resolve-mailer.ts, Tovu/apps/website/src/server/runtime/boot/resolve-mailer.ts |
| ResolvedMailer | 2 | Jini/packages/platform/src/mail/resolve-mailer.ts, Tovu/apps/website/src/server/runtime/boot/resolve-mailer.ts |
| ResolvedOAuthCredential | 2 | Jini/packages/agent-runtime/src/providers/oauth-credentials.ts, Jini/packages/provider-plugins/src/xai/oauth-port.ts |
| ResolvedPageEntity | 2 | Jini/packages/agentic/src/core/page-navigation.ts, Jini/packages/core/src/contracts/site/agentic.ts |
| RespawnPolicyOptions | 2 | Jini/packages/sidecar/src/supervision/respawn-policy.ts, Tovu/apps/website/src/assistant/daemon-respawn-policy.ts |
| RestartAssistantDaemonResult | 2 | Jini/packages/cms/src/admin-http/routes/system/assistant-daemon.ts, Tovu/apps/website/src/server/runtime/lifecycle/daemon-supervisor.ts |
| RestoreCapability | 2 | Jini/packages/core/src/contracts/site/gated-mutations-ports.ts, Jini/packages/db/src/core/ports.ts |
| RestoreOutcome | 2 | Jini/packages/cms/src/trash/ports.ts, Tovu/apps/website/src/features/storage/compaction-recovery.types.ts |
| RetentionMeasurement | 2 | Jini/packages/admin/src/screens/storage/api/storage-api.ts, Jini/packages/platform/src/retention/runner.ts |
| RetentionPassResult | 2 | Jini/packages/admin/src/screens/storage/api/storage-api.ts, Jini/packages/platform/src/retention/runner.ts |
| RetentionPolicyKind | 2 | Jini/packages/admin/src/screens/storage/api/storage-api.ts, Jini/packages/platform/src/retention/runner.ts |
| RetentionPolicyOutcome | 2 | Jini/packages/admin/src/screens/storage/api/storage-api.ts, Jini/packages/platform/src/retention/runner.ts |
| RetentionSweepResult | 2 | Jini/packages/admin/src/screens/storage/api/storage-api.ts, Jini/packages/platform/src/retention/runner.ts |
| RetireBundledAgentPluginsRequired | 2 | Jini/packages/agent-plugins/src/lifecycle/retire-bundled.ts, Tovu/apps/website/src/features/agent-plugins/lifecycle.ts |
| ReviewedFile | 2 | Jini/packages/devops/src/backup/site/sources.ts, Jini/packages/platform/src/fs/reviewed-file.ts |
| ReviewedFileHandle | 2 | Jini/packages/devops/src/backup/site/sources.ts, Jini/packages/platform/src/fs/reviewed-file.ts |
| ReviewedFileSystem | 2 | Jini/packages/devops/src/backup/site/sources.ts, Jini/packages/platform/src/fs/reviewed-file.ts |
| Revoker | 2 | Jini/packages/cookie-consent/src/contract.ts, Jini/packages/provider-plugins/src/analytics-posthog/contract.ts |
| RobotsRule | 2 | Jini/packages/admin/src/screens/seo/api/seo-api.types.ts, Jini/packages/cms/src/seo/types.ts |
| RolePolicyRecord | 2 | Jini/packages/core/src/contracts/site/user-management.ts, Jini/packages/user-management/src/core/types.ts |
| RolePolicyRepoPort | 2 | Jini/packages/core/src/contracts/site/user-management.ts, Jini/packages/user-management/src/core/ports.ts |
| RoleRecord | 2 | Jini/packages/core/src/contracts/site/user-management.ts, Jini/packages/user-management/src/core/types.ts |
| RoleRepoPort | 2 | Jini/packages/core/src/contracts/site/user-management.ts, Jini/packages/user-management/src/core/ports.ts |
| RolesController | 2 | Jini/packages/admin/src/roles/hooks/use-roles.hooks.ts, Jini/packages/user-management/src/admin/controllers/roles.controller.ts |
| RootKeyHandle | 2 | Jini/packages/core/src/contracts/vault/ports.ts, Jini/packages/integrations/src/secrets/ports.ts |
| RootKeyReveal | 2 | Jini/packages/admin/src/security/models.ts, Jini/packages/platform/src/secrets/keyring.env.ts |
| RootKeyStatus | 2 | Jini/packages/admin/src/security/models.ts, Jini/packages/platform/src/secrets/keyring.env.ts |
| RouteManifest | 2 | Jini/packages/devops/src/static-export/contracts.ts, Jini/packages/devops/src/static-export/site/ports.ts |
| RouteResolveContext | 2 | Jini/packages/cms/src/redirects/ports.ts, Jini/packages/cms/src/routing/types.ts |
| RouteResolvePhaseOutcome | 2 | Jini/packages/cms/src/redirects/ports.ts, Jini/packages/cms/src/routing/types.ts |
| RoutineAvailability | 2 | Jini/packages/core/src/contracts/site/routines.ts, Tovu/packages/contracts/src/routines.ts |
| RoutineDraft | 2 | Jini/packages/admin/src/screens/routines/routines-api.ts, Tovu/apps/website/src/features/routines/routine-commands.ts |
| RoutineSchedule | 2 | Jini/packages/core/src/contracts/site/routines.ts, Jini/packages/daemon/src/routines/types.ts |
| RoutinesT | 2 | Jini/packages/admin/src/screens/routines/Routines.tsx, Tovu/apps/admin/src/features/routines/routines-i18n.ts |
| RowActionState | 2 | Jini/packages/admin/src/comments/rules.ts, Jini/packages/user-management/src/react/members/rules.ts |
| RowMenuItem | 2 | Jini/packages/admin/src/react/components/RowMenu/RowMenu.tsx, Jini/packages/user-management/src/react/kit.tsx |
| RowMenuProps | 2 | Jini/packages/admin/src/react/components/RowMenu/RowMenu.tsx, Jini/packages/user-management/src/react/kit.tsx |
| RunAcceptancePorts | 2 | Jini/packages/chat/src/server/durable-runs/accept.ts, Tovu/apps/website/src/assistant/durable-runs/accept.ts |
| RunAgentPayload | 2 | Jini/packages/core/src/contracts/site/core-run-events.ts, Jini/packages/protocol/src/events.ts |
| RunDaemonClient | 2 | Jini/packages/chat/src/server/run-finalizer/ports.ts, Tovu/apps/website/src/server/runtime/composition/modules/run-daemon-http-client.ts |
| RunHandlers | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/core/transport.ts |
| RunOptions | 2 | Jini/packages/daemon/src/agent-executor/launch-run.ts, Jini/packages/daemon/src/host/ports.ts |
| RunProgress | 2 | Jini/packages/chat/src/core/durable-runs/run-contracts.ts, Jini/packages/cms/src/publish/content/apply-run.ts |
| RunRef | 2 | Jini/packages/chat/src/core/durable-runs/run-contracts.ts, Jini/packages/core/src/tool-registry.ts |
| RunRow | 2 | Jini/packages/chat/src/store/runtime/durable-run-queries.ts, Jini/packages/daemon/src/store/event-log/sqlite-policy.ts |
| SandboxRenderResult | 2 | Jini/packages/core/src/contracts/site/sandbox-node-worker.ts, Jini/packages/sandbox/src/node-worker.ts |
| SaveConflict | 2 | Jini/packages/admin/src/shell/lib/version-conflict.ts, Jini/packages/core/src/optimistic-concurrency.ts |
| SaveFailureInput | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/react/hooks/assistant-chats-contracts.ts |
| SaveOutcome | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/react/hooks/assistant-chats-contracts.ts |
| SavedConnectionIntent | 2 | Jini/packages/admin/src/screens/settings/external-mcp-drift-types.ts, Jini/packages/mcp/src/react/external-mcp/hooks/use-external-mcp-admissions.hooks.ts |
| SavedDatabaseDestination | 2 | Jini/packages/db/src/tools/destination-port.ts, Jini/packages/db/src/transfer/destination-store.ts |
| SealedSecret | 2 | Jini/packages/core/src/contracts/vault.ts, Jini/packages/integrations/src/secrets/types.ts |
| SearchCapabilities | 2 | Jini/packages/core/src/contracts/site/search.ts, Jini/packages/search/src/contract.ts |
| SearchDocument | 2 | Jini/packages/core/src/contracts/site/search.ts, Jini/packages/search/src/contract.ts |
| SearchDocumentKey | 2 | Jini/packages/core/src/contracts/site/search.ts, Jini/packages/search/src/contract.ts |
| SearchFieldValue | 2 | Jini/packages/core/src/contracts/site/search.ts, Jini/packages/search/src/contract.ts |
| SearchHighlight | 2 | Jini/packages/core/src/contracts/site/search.ts, Jini/packages/search/src/contract.ts |
| SearchHit | 2 | Jini/packages/core/src/contracts/site/search.ts, Jini/packages/search/src/contract.ts |
| SearchPage | 2 | Jini/packages/core/src/contracts/site/search.ts, Jini/packages/search/src/contract.ts |
| SearchProvider | 2 | Jini/packages/core/src/contracts/site/search.ts, Jini/packages/search/src/contract.ts |
| SearchProviderContext | 2 | Jini/packages/core/src/contracts/site/search.ts, Jini/packages/search/src/contract.ts |
| SearchQuery | 2 | Jini/packages/core/src/contracts/site/search.ts, Jini/packages/search/src/contract.ts |
| SearchRevisionState | 2 | Jini/packages/core/src/contracts/site/search.ts, Jini/packages/search/src/contract.ts |
| SearchServiceResult | 2 | Jini/packages/core/src/contracts/site/search.ts, Jini/packages/search/src/api.ts |
| SearchTaskState | 2 | Jini/packages/core/src/contracts/site/search.ts, Jini/packages/search/src/contract.ts |
| SearchTombstone | 2 | Jini/packages/core/src/contracts/site/search.ts, Jini/packages/search/src/contract.ts |
| SearchUnavailableReason | 2 | Jini/packages/core/src/contracts/site/search.ts, Jini/packages/search/src/api.ts |
| SearchVisibility | 2 | Jini/packages/core/src/contracts/site/search.ts, Jini/packages/search/src/contract.ts |
| SearchWriteOutcome | 2 | Jini/packages/core/src/contracts/site/search.ts, Jini/packages/search/src/contract.ts |
| SearchWriteResult | 2 | Jini/packages/core/src/contracts/site/search.ts, Jini/packages/search/src/contract.ts |
| SearchWriteStatus | 2 | Jini/packages/core/src/contracts/site/search.ts, Jini/packages/search/src/contract.ts |
| SearchableModelSelectProps | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/execution/react/components/SearchableModelSelect.tsx |
| SecretRedactionSignal | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/core/messages.ts |
| SecretRevealOptional | 2 | Jini/packages/ui-kit/src/react/secret-reveal.hooks.ts, Jini/packages/ui/src/react/kit.tsx |
| SecretRevealRequired | 2 | Jini/packages/ui-kit/src/react/secret-reveal.hooks.ts, Jini/packages/ui/src/react/kit.tsx |
| SecretSealerPort | 2 | Jini/packages/core/src/contracts/vault/ports.ts, Jini/packages/integrations/src/secrets/ports.ts |
| SeeMoreProps | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/admin-widgets/components/SeeMore/SeeMore.tsx |
| SeedBundledAgentPluginsRequired | 2 | Jini/packages/agent-plugins/src/lifecycle/seed-bundled.ts, Tovu/apps/website/src/features/agent-plugins/lifecycle.ts |
| SendAgentEvent | 2 | Jini/packages/agent-runtime/src/agent-protocol/pi-rpc/internal.ts, Jini/packages/daemon/src/ports/agent-runtime-sessions.ts |
| SenderDomainVerificationDeps | 2 | Jini/packages/platform/src/mail/sender-domain-verification.ts, Tovu/apps/website/src/server/runtime/boot/sender-domain-verification.ts |
| SeoEntryAnalysis | 2 | Jini/packages/admin/src/screens/seo/api/seo-api.types.ts, Jini/packages/admin/src/seo/models.ts |
| SeoEntryMeta | 2 | Jini/packages/admin/src/screens/seo/api/seo-api.types.ts, Jini/packages/admin/src/seo/models.ts |
| SeoEntryOverridesPatch | 2 | Jini/packages/admin/src/screens/seo/api/seo-api.types.ts, Jini/packages/admin/src/seo/models.ts |
| SeoOpenGraphType | 2 | Jini/packages/admin/src/core/ports/seo.ts, Jini/packages/admin/src/screens/seo/api/seo-api.types.ts |
| SeoTwitterCardKind | 2 | Jini/packages/admin/src/core/ports/seo.ts, Jini/packages/admin/src/screens/seo/api/seo-api.types.ts |
| SerialWrites | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/features/panel-kit/hooks/use-serial-writes.hooks.ts |
| ServerConnectionStatus | 2 | Jini/packages/admin/src/browser/server-reconnect.ts, Jini/packages/admin/src/shell/components/ServerRestartingBanner/hooks/use-server-connection-status.hooks.ts |
| SessionRecord | 2 | Jini/packages/core/src/contracts/site/user-management.ts, Jini/packages/user-management/src/core/types.ts |
| SessionRepoPort | 2 | Jini/packages/core/src/contracts/site/user-management.ts, Jini/packages/user-management/src/core/ports.ts |
| SessionTokenPort | 2 | Jini/packages/core/src/contracts/site/user-management-server.ts, Jini/packages/user-management/src/core/runtime-ports.ts |
| SetActiveThemeRequired | 2 | Jini/packages/cms/src/presentation/presentation.ts, Tovu/apps/website/src/features/presentation/set-active-theme.ts |
| SetAgentPluginEnabledInput | 2 | Jini/packages/core/src/contracts/headless/plugin-host.ts, Jini/packages/core/src/contracts/site/agent-plugins-lifecycle.ts |
| SetFormDefinitionStatusRequired | 2 | Jini/packages/cms/src/forms/write-service.ts, Tovu/apps/website/src/features/forms/index.ts |
| SettingResetResponse | 2 | Jini/packages/admin/src/core/ports/settings.ts, Jini/packages/admin/src/shell/lib/admin-http/settings-api.types.ts |
| SettingResolvedValue | 2 | Jini/packages/admin/src/core/ports/settings.ts, Jini/packages/admin/src/shell/lib/settings-effective-reads.ts |
| SettingScope | 2 | Jini/packages/admin/src/core/ports/settings.ts, Jini/packages/core/src/settings/types.ts |
| SettingValueResponse | 2 | Jini/packages/admin/src/core/ports/settings.ts, Jini/packages/admin/src/shell/lib/admin-http/settings-api.types.ts |
| SettingsDialogShellProps | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/features/settings/dialog/react/components/SettingsDialogShell.tsx |
| SettingsDialogTab | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/features/settings/dialog/react/components/SettingsDialogShell.tsx |
| SettingsErrorMapping | 2 | Jini/packages/core/src/contracts/site/http-kit-settings.ts, Jini/packages/http-kit/src/settings/shared.ts |
| SettingsSlice | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/panel-kit/hooks/settings-slice.helpers.ts |
| SettingsSliceRefreshPort | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/panel-kit/hooks/settings-slice.helpers.ts |
| SettingsThemeChoice | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/features/appearance/types.ts |
| SettlementGeneration | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/features/panel-kit/hooks/use-settlement-generation.hooks.ts |
| ShareDatabaseSanitizer | 2 | Jini/packages/devops/src/backup/site/share-preparation-steps.ts, Tovu/apps/website/src/features/site-backup/share-policy.ts |
| ShareExpiryDays | 2 | Tovu/apps/admin/src/features/sites/hooks/site-transfer-dependencies.hooks.ts, Tovu/apps/website/src/features/site-backup/share-expiry.ts |
| SharedOAuthDisconnectReport | 2 | Jini/packages/integrations/src/api-connections/shared-oauth-disconnect.ts, Tovu/apps/desktop/src/contracts/owner-store.ts |
| SignPayloadInput | 2 | Jini/packages/integrations/src/webhooks/signing.ts, Jini/packages/integrations/src/webhooks/site/signing.ts |
| SiteAdminRefusal | 2 | Jini/packages/cms/src/admin-http/routes/system/sites.ts, Tovu/apps/website/src/features/sites/site-admin.ts |
| SiteBackupSources | 2 | Jini/packages/devops/src/backup/site/sources.ts, Tovu/apps/website/src/features/site-backup/sources.ts |
| SiteKeyKeyCheck | 2 | Tovu/apps/website/src/server/inbound/admin-http/routes/system/site-key.ts, Tovu/apps/website/src/server/runtime/composition/site-key-recovery.ts |
| SiteKeySource | 2 | Jini/packages/platform/src/secrets/root-key/material.ts, Jini/packages/user-management/src/project-keys/service.ts |
| SitePathCheck | 2 | Jini/packages/cms/src/routing/site/reserved-paths.ts, Jini/packages/core/src/contracts/server/verified-origin/site-path.ts |
| SitePreviewRouteDeps | 2 | Jini/packages/cms/src/admin-http/routes/sites/site-previews.ts, Tovu/apps/website/src/server/runtime/composition/modules/site-previews-route.ts |
| SitePreviewTarget | 2 | Jini/packages/cms/src/admin-http/routes/sites/site-previews.ts, Tovu/apps/website/src/features/sites/site-preview/site-preview-service.ts |
| SiteRegistration | 2 | Tovu/apps/admin/src/features/sites/rules.ts, Tovu/apps/website/src/platform/site-dir/site-registry.ts |
| SiteRelativeTargetCheck | 2 | Jini/packages/cms/src/routing/site/reserved-paths.ts, Jini/packages/core/src/contracts/server/verified-origin/site-path.ts |
| SiteSearchRouteDeps | 2 | Jini/packages/search/src/public-http/routes/site/search.ts, Tovu/apps/website/src/server/inbound/public-http/routes/site/search.ts |
| SiteShareRecord | 2 | Jini/packages/devops/src/backup/site/share-backend.ts, Jini/packages/devops/src/backup/site/share-registry.ts |
| SiteTitlePreservationStorePort | 2 | Jini/packages/cms/src/settings/site/site-title-preservation.ts, Jini/packages/cms/src/settings/site/site-title.ts |
| SitesPort | 2 | Jini/packages/admin/src/screens/sites/sites-port.hooks.ts, Jini/packages/core/src/contracts/site/hooks-sites-port-hooks.ts |
| SitesWorkspace | 2 | Tovu/apps/desktop/src/shared-sites.ts, Tovu/apps/website/src/platform/site-dir/sites-home.ts |
| SkillFiles | 2 | Jini/packages/agentic/src/react/skills/api.ts, Tovu/apps/admin/src/features/skills/api.ts |
| SkillInstallInput | 2 | Jini/packages/agentic/src/skills/site/install-service.ts, Jini/packages/core/src/contracts/site/skills-install.ts |
| SkillUploadFile | 2 | Jini/packages/cms/src/admin-http/routes/skills/install.ts, Jini/packages/core/src/contracts/site/skills-install.ts |
| SkillsRefreshRegistry | 2 | Jini/packages/agentic/src/skills/install/live-registration.ts, Jini/packages/agentic/src/skills/site/live-registration.ts |
| SlugChangeCapture | 2 | Jini/packages/cms/src/redirects/ports.ts, Jini/packages/cms/src/routing/types.ts |
| SlugChangeCaptureInput | 2 | Jini/packages/cms/src/redirects/ports.ts, Jini/packages/cms/src/routing/types.ts |
| SmtpTransport | 2 | Jini/packages/core/src/contracts/mail/smtp-payload.ts, Tovu/apps/website/src/platform/mail/adapters/smtp.nodemailer.ts |
| SourceClassifier | 2 | Jini/packages/devops/src/checks/coverage/lcov.ts, Jini/packages/registry/src/tool-catalog-builder/ports.ts |
| SourceConfigDependencies | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/source-config-list/ports.ts |
| SourceConfigItem | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/source-config-list/types.ts |
| SourceConfigPort | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/source-config-list/ports.ts |
| SourceConnectionStatus | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/source-config-list/types.ts |
| SourceControlCommitAdapter | 2 | Jini/packages/devops/src/source-control/site/tool-registrations.ts, Tovu/apps/website/src/features/source-control/commit-site.ts |
| SourceControlCommitResult | 2 | Jini/packages/devops/src/source-control/contracts.ts, Jini/packages/devops/src/source-control/site/provider-module.ts |
| SourceControlCredentialPatch | 2 | Jini/packages/admin/src/source-control/models.ts, Jini/packages/core/src/contracts/site/source-control-credentials.ts |
| SourceControlCredentialSetupDeps | 2 | Jini/packages/devops/src/source-control/site/credential-setup.ts, Tovu/apps/website/src/features/source-control/credential-setup.ts |
| SourceControlCredentialWriteDeps | 2 | Jini/packages/devops/src/source-control/site/store.ts, Tovu/apps/website/src/features/source-control/store.ts |
| SourceControlHostFacts | 2 | Jini/packages/devops/src/source-control/contracts.ts, Jini/packages/devops/src/source-control/site/provider-module.ts |
| SourceControlProps | 2 | Jini/packages/devops/src/source-control/react/SourceControl.tsx, Tovu/apps/admin/src/features/source-control/source-control-panel.tsx |
| SourceControlProviderInfo | 2 | Jini/packages/admin/src/source-control/models.ts, Jini/packages/devops/src/source-control/react/rules.ts |
| SourceControlProviderKit | 2 | Jini/packages/devops/src/source-control/contracts.ts, Jini/packages/devops/src/source-control/site/provider-module.ts |
| SourceControlProviderModule | 2 | Jini/packages/devops/src/source-control/contracts.ts, Jini/packages/devops/src/source-control/site/provider-module.ts |
| SourceControlProviderOperations | 2 | Jini/packages/devops/src/source-control/contracts.ts, Jini/packages/devops/src/source-control/site/provider-module.ts |
| SourceControlToolDeps | 2 | Jini/packages/devops/src/source-control/site/tool-registrations.ts, Tovu/apps/website/src/features/source-control/tool-registrations.ts |
| SourceFieldKind | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/source-config-list/types.ts |
| SourceFieldOption | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/source-config-list/types.ts |
| SourceFieldSpec | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/source-config-list/types.ts |
| SourceFieldValues | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/source-config-list/types.ts |
| SourceTestResult | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/source-config-list/types.ts |
| SourceUpdateInput | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/source-config-list/types.ts |
| SpanScopePort | 2 | Jini/packages/diagnostics/src/observability/ports.ts, Jini/packages/provider-plugins/src/observability-opentelemetry/contract.ts |
| SpawnedDaemonProcess | 2 | Jini/packages/sidecar/src/supervision/supervisor.ts, Tovu/apps/website/src/server/runtime/lifecycle/daemon-supervisor.ts |
| SpellCheckMenuHandlers | 2 | Jini/packages/desktop-host/src/electron/usability/spellcheck-menu.ts, Jini/packages/desktop-host/src/shell/spellcheck-menu.ts |
| SpellCheckWebContents | 2 | Jini/packages/desktop-host/src/electron/usability/spellcheck-menu.ts, Jini/packages/desktop-host/src/shell/spellcheck-menu.ts |
| SpinnerProps | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui-kit/src/react/types.ts |
| SqliteConnectionSource | 2 | Jini/packages/db/src/kernel/sqlite/driver.ts, Tovu/apps/website/src/platform/db/kernel/drivers/sqlite.ts |
| StandingDraftAutosaveController | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/features/panel-kit/hooks/use-standing-draft-autosave.hooks.ts |
| StandingDraftAutosaveInput | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/core/src/contracts/standing-draft.ts |
| StandingDraftAutosaveOptions | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/features/panel-kit/hooks/use-standing-draft-autosave.hooks.ts |
| StandingDraftAutosaveSnapshot | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/core/src/contracts/standing-draft.ts |
| StandingDraftStaleBasis | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/core/src/contracts/standing-draft.ts |
| StaticExportOptions | 2 | Jini/packages/devops/src/backup/site/static-export-selection.ts, Tovu/apps/admin/src/features/sites/hooks/site-transfer-dependencies.hooks.ts |
| StaticMenuContent | 2 | Jini/packages/cms/src/public-http/routes/site/pages/render-context/static-menus.ts, Tovu/apps/website/src/features/theme/static-render-menus.ts |
| StaticPublishDeps | 2 | Jini/packages/devops/src/deploy/site/static-publish/adapter.ts, Tovu/apps/website/src/features/deployments/static-publish/adapter.ts |
| StaticPublishToolDeps | 2 | Jini/packages/devops/src/deploy/site/publish-tool-deps.ts, Tovu/apps/website/src/features/deployments/publish-tool-deps.ts |
| StorageCapabilities | 2 | Jini/packages/core/src/contracts/storage/kernel.ts, Tovu/apps/desktop/src/storage/storage-report-cli.ts |
| StorageObjectMeta | 2 | Jini/packages/capability-providers/src/storage.ts, Jini/packages/daemon/src/http/connectors.ts |
| StoragePrefixes | 2 | Jini/packages/cookie-consent/src/contract.ts, Jini/packages/provider-plugins/src/analytics-posthog/contract.ts |
| StorageProvider | 2 | Jini/packages/capability-providers/src/storage.ts, Jini/packages/daemon/src/http/connectors.ts |
| StoragePutOptions | 2 | Jini/packages/capability-providers/src/storage.ts, Jini/packages/daemon/src/http/connectors.ts |
| StorageTarget | 2 | Jini/packages/platform/src/retention/measure-tree.ts, Tovu/apps/desktop/src/storage/storage-sheet-ipc.ts |
| StoredAttachment | 2 | Jini/packages/core/src/contracts/site/daemon-http.ts, Jini/packages/daemon/src/http/attachment-types.ts |
| StoredOAuthToken | 2 | Jini/packages/agent-runtime/src/providers/oauth-tokens.ts, Jini/packages/provider-plugins/src/xai/oauth-port.ts |
| StreamEventSink | 2 | Jini/packages/artifacts/src/text-suppression.ts, Jini/packages/core/src/text/tagged-text-suppression.ts |
| StreamTextEvent | 2 | Jini/packages/artifacts/src/text-suppression.ts, Jini/packages/core/src/text/tagged-text-suppression.ts |
| SubmitFormDeps | 2 | Jini/packages/cms/src/forms/submit-service.ts, Tovu/apps/website/src/features/forms/index.ts |
| SubmitFormRequired | 2 | Jini/packages/cms/src/forms/submit-service.ts, Tovu/apps/website/src/features/forms/index.ts |
| SwitchOnSavedTokenDeps | 2 | Jini/packages/agent-plugins/src/connect/switch-on-saved-token.ts, Tovu/apps/website/src/features/agent-plugins/switch-on-saved-token.ts |
| SwitchProps | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui-kit/src/react/types.ts |
| TabBarKeyboardHandlers | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/features/tab-strip/react/components/TabBar.hooks.tsx |
| TabBarProps | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/features/tab-strip/react/components/TabBar.tsx |
| TabBarTab | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/features/tab-strip/react/components/TabBar.tsx |
| TabItem | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui-kit/src/react/types.ts |
| TabsProps | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui-kit/src/react/types.ts |
| TaxonomyProps | 2 | Jini/packages/admin/src/screens/taxonomy/Taxonomy.tsx, Tovu/apps/admin/src/features/taxonomy/TaxonomyScreen.tsx |
| TelemetryPreferences | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/privacy/types.ts |
| TextAreaProps | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui-kit/src/react/types.ts |
| TextFieldProps | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui-kit/src/react/types.ts |
| ThemeExploreDetail | 2 | Jini/packages/cms/src/admin-http/routes/themes/explore-detail.ts, Tovu/apps/admin/src/features/themes/hooks/use-theme-explore.hooks.ts |
| ThemeExploreFileEntry | 2 | Jini/packages/cms/src/admin-http/routes/themes/explore-detail.ts, Tovu/apps/admin/src/features/themes/hooks/theme-explore-port.hooks.ts |
| ThemeFileGroup | 2 | Tovu/apps/admin/src/features/themes/api/themes-api.types.ts, Tovu/apps/website/src/features/theme/file-identity-lock.ts |
| ThemePreviewRefresh | 2 | Jini/packages/cms/src/themes/preview/refresh.node.ts, Tovu/apps/admin/src/features/themes/theme-preview-refresh.ts |
| ThemePreviewRouteDeps | 2 | Jini/packages/cms/src/admin-http/routes/themes/preview.ts, Tovu/apps/website/src/server/inbound/admin-http/routes/themes/preview.ts |
| ThemeTier | 2 | Tovu/apps/admin/src/features/themes/api/themes-api.types.ts, Tovu/apps/website/src/features/theme/render-contract.ts |
| ThemeTokens | 2 | Jini/packages/admin/src/pages/hooks/theme-canvas-port.hooks.ts, Tovu/apps/website/src/features/theme/theme.ts |
| TocEntry | 2 | Jini/packages/admin/src/screens/content-analysis/rules.ts, Jini/packages/cms/src/seo/content-analysis/analyze-content.ts |
| TokenSignInPlugin | 2 | Jini/packages/agent-plugins/src/connect/token-sign-in.ts, Tovu/apps/desktop/src/contracts/project.ts |
| TokenStorePort | 2 | Jini/packages/core/src/gated-mutations/token.ts, Tovu/apps/website/src/contracts/core/gated-mutations/token.ts |
| ToolAttemptAuditSink | 2 | Jini/packages/core/src/contracts/site/daemon-tool-audit.ts, Jini/packages/daemon/src/core/tool-audit.ts |
| ToolAttemptEvent | 2 | Jini/packages/core/src/contracts/site/daemon-tool-audit.ts, Jini/packages/daemon/src/core/tool-audit.ts |
| ToolAttemptPhase | 2 | Jini/packages/core/src/contracts/site/daemon-tool-audit.ts, Jini/packages/daemon/src/core/tool-audit.ts |
| ToolCatalogSearchHit | 2 | Jini/packages/daemon/src/http/tool-catalog.ts, Jini/packages/registry/src/tool-catalog/index.ts |
| ToolContributor | 2 | Jini/packages/core/src/contribution-registry.ts, Tovu/apps/website/src/assistant/tool-registrations.ts |
| ToolDescriptor | 2 | Jini/packages/core/src/tool-registry.ts, Jini/packages/registry/src/tool-catalog-builder/ports.ts |
| ToolExecutionPhase | 2 | Jini/packages/core/src/contracts/site/daemon-tool-audit.ts, Jini/packages/daemon/src/tool-executor-types.ts |
| ToolExecutionStatus | 2 | Jini/packages/core/src/contracts/site/daemon-tool-audit.ts, Jini/packages/daemon/src/tool-executor-types.ts |
| ToolGapEntry | 2 | Jini/packages/core/src/contracts/site/daemon-tool-audit.ts, Jini/packages/daemon/src/core/tool-gaps.ts |
| TraceSpanPort | 2 | Jini/packages/diagnostics/src/observability/ports.ts, Jini/packages/provider-plugins/src/observability-opentelemetry/contract.ts |
| TransactionRunner | 2 | Jini/packages/cms/src/trash/ports.ts, Jini/packages/cms/src/trash/site/ports.ts |
| Translate | 2 | Jini/packages/admin/src/screens/taxonomy/taxonomy-screen-parts.ts, Jini/packages/core/src/text/dictionary-translator.ts |
| TranslationDict | 2 | Jini/packages/ui/src/features/i18n/types.ts, Jini/packages/ui/src/renderers/react/i18n.tsx |
| TranslationVars | 2 | Jini/packages/ui/src/features/i18n/types.ts, Jini/packages/ui/src/renderers/react/i18n.tsx |
| TrashItemDelegate | 2 | Jini/packages/cms/src/trash/trash-item-tool.ts, Tovu/apps/website/src/features/trash/trash-item-tool.ts |
| TrashItemToolDeps | 2 | Jini/packages/cms/src/trash/trash-item-tool.ts, Tovu/apps/website/src/features/trash/trash-item-tool.ts |
| TrashPort | 2 | Jini/packages/admin/src/screens/trash/hooks/trash-port.hooks.ts, Jini/packages/cms/src/trash/ports.ts |
| TrustedPluginPackage | 2 | Jini/packages/agent-plugins/src/lifecycle/trusted-plugin-files.ts, Jini/packages/plugins/src/host/ports.ts |
| TrustedPluginVerdict | 2 | Jini/packages/agent-plugins/src/lifecycle/trusted-plugin-files.ts, Jini/packages/plugins/src/host/ports.ts |
| UIResource | 2 | Jini/packages/core/src/contracts/site/protocol-mcp-ui.ts, Jini/packages/protocol/src/mcp-ui-resource.ts |
| UIResourceContent | 2 | Jini/packages/core/src/contracts/site/protocol-mcp-ui.ts, Jini/packages/protocol/src/mcp-ui-resource.ts |
| UIResourceMimeType | 2 | Jini/packages/core/src/contracts/site/protocol-mcp-ui.ts, Jini/packages/protocol/src/mcp-ui-resource.ts |
| UIResourceUri | 2 | Jini/packages/core/src/contracts/site/protocol-mcp-ui.ts, Jini/packages/protocol/src/mcp-ui-resource.ts |
| UIToolResult | 2 | Jini/packages/protocol/src/mcp-ui-resource.ts, Tovu/apps/website/src/assistant/mcp-ui.ts |
| Unsubscribe | 2 | Jini/packages/daemon/src/run-lifecycle.ts, Jini/packages/sandbox/src/core/ports.ts |
| UnsubscribeTokenClaims | 2 | Jini/packages/user-management/src/newsletter/types.ts, Jini/packages/user-management/src/newsletter/unsubscribe.ts |
| UpdateFormDefinitionRequired | 2 | Jini/packages/cms/src/forms/write-service.ts, Tovu/apps/website/src/features/forms/index.ts |
| UpdateSubscriptionRequired | 2 | Jini/packages/integrations/src/webhooks/site/subscriptions.ts, Jini/packages/integrations/src/webhooks/subscriptions.ts |
| UpdaterEnvironment | 2 | Jini/packages/desktop-host/src/electron/updates/update-policy.ts, Jini/packages/ui/src/features/about/types.ts |
| UploadedBackupBlob | 2 | Jini/packages/devops/src/source-control/contracts.ts, Jini/packages/devops/src/source-control/site/provider-module.ts |
| UseCopyToClipboardResult | 2 | Jini/packages/chat/src/react/hooks/useCopyToClipboard.ts, Jini/packages/ui/src/features/viewer-shell/react/hooks/useCopyToClipboard.ts |
| UseCustomSelectParams | 2 | Jini/packages/ui/src/react/components/CustomSelect.tsx, Jini/packages/ui/src/react/components/CustomSelect.types.ts |
| UseCustomSelectResult | 2 | Jini/packages/ui/src/react/components/CustomSelect.tsx, Jini/packages/ui/src/react/components/CustomSelect.types.ts |
| UseExecutionCredentialInput | 2 | Jini/packages/admin/src/react/kit-ui-types.ts, Jini/packages/ui/src/features/execution/react/hooks/use-execution-credential.hooks.ts |
| UseMediaProvidersTabOptions | 2 | Jini/packages/admin/src/react/kit-media-providers.ts, Jini/packages/ui/src/features/media-providers/react/hooks/useMediaProvidersTab.ts |
| UseMediaProvidersTabResult | 2 | Jini/packages/admin/src/react/kit-media-providers.ts, Jini/packages/ui/src/features/media-providers/react/hooks/useMediaProvidersTab.ts |
| UserManageController | 2 | Jini/packages/user-management/src/react/users/Users.tsx, Jini/packages/user-management/src/react/users/UsersTable.tsx |
| UserManagePanelProps | 2 | Jini/packages/user-management/src/react/users/Users.tsx, Jini/packages/user-management/src/react/users/UsersTable.tsx |
| UserRecord | 2 | Jini/packages/core/src/contracts/site/user-management.ts, Jini/packages/user-management/src/core/types.ts |
| UserRepoPort | 2 | Jini/packages/core/src/contracts/site/user-management.ts, Jini/packages/user-management/src/core/ports.ts |
| UserRowActionsController | 2 | Jini/packages/user-management/src/react/users/Users.tsx, Jini/packages/user-management/src/react/users/UsersTable.tsx |
| UserRowProps | 2 | Jini/packages/user-management/src/react/users/Users.tsx, Jini/packages/user-management/src/react/users/UsersTable.tsx |
| UserTextRedactionOptions | 2 | Jini/packages/admin/src/react/kit-chat-types.ts, Jini/packages/chat/src/core/user-text-redaction.ts |
| UserTrashAdapterDeps | 2 | Jini/packages/user-management/src/identity/sql/user-trash-adapter.ts, Tovu/apps/website/src/features/trash/adapters/user.ts |
| UsernameChangePort | 2 | Jini/packages/core/src/contracts/site/user-management-server.ts, Jini/packages/user-management/src/core/runtime-ports.ts |
| UsersController | 2 | Jini/packages/user-management/src/admin/controllers/users.controller.ts, Jini/packages/user-management/src/react/users/hooks/use-users.hooks.ts |
| UsersProps | 2 | Jini/packages/user-management/src/react/users/Users.tsx, Tovu/apps/admin/src/features/users/index.tsx |
| UsersTableProps | 2 | Jini/packages/user-management/src/react/users/Users.tsx, Jini/packages/user-management/src/react/users/UsersTable.tsx |
| UtmParams | 2 | Jini/packages/analytics/src/types.ts, Jini/packages/core/src/contracts/site/analytics.ts |
| VaultCopyInput | 2 | Jini/packages/core/src/contracts/site/secrets-credential-sets.ts, Jini/packages/platform/src/secrets/credential-sets/vault.service.ts |
| VaultPutInput | 2 | Jini/packages/core/src/contracts/site/secrets-credential-sets.ts, Jini/packages/platform/src/secrets/credential-sets/vault.service.ts |
| VaultRotateOptions | 2 | Jini/packages/core/src/contracts/site/secrets-credential-sets.ts, Jini/packages/platform/src/secrets/credential-sets/vault.service.ts |
| VerifiedOrigin | 2 | Jini/packages/core/src/contracts/server/verified-origin/types.ts, Jini/packages/diagnostics/src/web-evidence/same-origin.ts |
| VerifyPublishCredentialByIdDeps | 2 | Jini/packages/devops/src/deploy/site/static-publish/verify.ts, Tovu/apps/website/src/features/deployments/static-publish/verify.ts |
| VerifyPublishCredentialDeps | 2 | Jini/packages/devops/src/deploy/site/static-publish/verify.ts, Tovu/apps/website/src/features/deployments/static-publish/verify.ts |
| VerifySignatureInput | 2 | Jini/packages/integrations/src/webhooks/signing.ts, Jini/packages/integrations/src/webhooks/site/signing.ts |
| VideoBinaries | 2 | Jini/packages/agent-plugins/src/ffmpeg-transcode/adapter.ts, Jini/packages/cms/src/media/video-frames.ffmpeg.ts |
| VideoBinaryFinder | 2 | Jini/packages/agent-plugins/src/ffmpeg-transcode/adapter.ts, Jini/packages/cms/src/media/video-frames.ffmpeg.ts |
| VideoExtractionLock | 2 | Jini/packages/agent-plugins/src/ffmpeg-transcode/adapter.ts, Jini/packages/cms/src/media/video-frames.ffmpeg.ts |
| VideoImportOptions | 2 | Jini/packages/cms/src/media/site/import-video-conversion.ts, Tovu/apps/website/src/features/media/import-video-conversion.ts |
| VideoProcessRunner | 2 | Jini/packages/agent-plugins/src/ffmpeg-transcode/adapter.ts, Jini/packages/cms/src/media/video-frames.ffmpeg.ts |
| ViewportPreset | 2 | Jini/packages/integrations/src/web-screenshot/web-screenshot.ts, Jini/packages/ui/src/features/viewer-shell/types.ts |
| VisibilitySource | 2 | Jini/packages/admin/src/react/kit.tsx, Jini/packages/ui/src/utils/visible-interval.ts |
| VisitorToolConfigureInput | 2 | Jini/packages/admin/src/shell/lib/visitor-tools.ts, Jini/packages/core/src/contracts/site/api-ai-assistant-api-types.ts |
| VisitorToolView | 2 | Jini/packages/admin/src/shell/lib/visitor-tools.ts, Jini/packages/core/src/contracts/site/api-ai-assistant-api-types.ts |
| VisitorToolsPort | 2 | Jini/packages/admin/src/shell/lib/visitor-tools.ts, Jini/packages/core/src/contracts/site/api-ai-assistant-api-types.ts |
| WatermarkPort | 2 | Jini/packages/cms/src/content-types/write-service.ts, Jini/packages/cms/src/entries/write-service.ts |
| WebFetchPorts | 2 | Jini/packages/platform/src/web/web-page.ts, Tovu/apps/website/src/features/web/web-page.ts |
| WebhookSubscriptionDeps | 2 | Jini/packages/integrations/src/webhooks/site/subscriptions.ts, Jini/packages/integrations/src/webhooks/subscriptions.ts |
| WidgetAddControlProps | 2 | Jini/packages/cms/src/react/widgets/WidgetPickerDialog/WidgetPickerDialog.tsx, Tovu/apps/admin/src/components/WidgetPickerDialog/WidgetPickerDialog.tsx |
| WidgetPickerDialogProps | 2 | Jini/packages/cms/src/react/widgets/WidgetPickerDialog/WidgetPickerDialog.tsx, Tovu/apps/admin/src/components/WidgetPickerDialog/WidgetPickerDialog.tsx |
| WorkspaceProps | 2 | Jini/packages/admin/src/screens/workspace/Workspace.tsx, Tovu/apps/admin/src/features/workspace/Workspace.tsx |
| WriteFile | 2 | Jini/packages/devops/src/source-control/contracts.ts, Jini/packages/devops/src/source-control/site/provider-module.ts |
| WriteNodeToolchainInput | 2 | Jini/packages/desktop-host/src/node-toolchain/index.ts, Jini/packages/desktop-host/src/shell/node-toolchain.ts |
| ZoomCommandWindow | 2 | Jini/packages/desktop-host/src/electron/usability/zoom-menu.ts, Tovu/apps/desktop/src/zoom-menu.ts |
| ZoomMenuItem | 2 | Jini/packages/desktop-host/src/electron/usability/zoom-menu.ts, Tovu/apps/desktop/src/zoom-menu.ts |
