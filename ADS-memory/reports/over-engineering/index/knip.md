# Knip findings

Each table shows counts and up to five examples per package and category, ordered by path and then symbol.

The Tovu import cross-check found no matches for Jini’s unused export or exported type candidates.
The cross-check examined 2,555 package specifiers and resolved 2,534 distinct Jini source entry points.

## Jini

| Package | Unused files | Unused exports | Unused exported types | Unused dependencies | Unused devDependencies |
| --- | ---: | ---: | ---: | ---: | ---: |
| **Total** | 53 | 265 | 498 | 9 | 71 |
| `.` (jini) | 2 | 4 | 6 | 0 | 2 |
| `examples/cookie-consent-standalone` (@jini-example/cookie-consent-standalone) | 1 | 0 | 0 | 0 | 0 |
| `examples/minimal-host` (@jini-example/minimal-host) | 0 | 0 | 0 | 5 | 0 |
| `examples/neutral-host` (@jini-example/neutral-host) | 1 | 2 | 0 | 0 | 0 |
| `examples/nlweb-demo` (@jini-app/nlweb-demo) | 0 | 0 | 4 | 0 | 0 |
| `examples/notes-app` (@jini-example/notes-app) | 0 | 4 | 6 | 0 | 0 |
| `examples/reference-desktop` (@jini-app/reference-desktop) | 0 | 0 | 1 | 0 | 0 |
| `examples/reference-web` (@jini-app/reference-web) | 1 | 3 | 20 | 2 | 2 |
| `packages/admin` (@jini-ai/admin) | 5 | 41 | 79 | 0 | 0 |
| `packages/agent-plugins` (@jini-ai/agent-plugins) | 0 | 5 | 5 | 0 | 0 |
| `packages/agent-runtime` (@jini-ai/agent-runtime) | 1 | 33 | 20 | 0 | 3 |
| `packages/agent-runtime/src/skills/chat-motion-overlay/assets/remotion-template` (chat-motion-overlay-template) | 6 | 0 | 0 | 0 | 0 |
| `packages/agentic` (@jini-ai/agentic) | 0 | 0 | 0 | 0 | 1 |
| `packages/artifacts` (@jini-ai/artifacts) | 0 | 0 | 0 | 0 | 2 |
| `packages/capability-providers` (@jini-ai/capability-providers) | 0 | 0 | 0 | 0 | 1 |
| `packages/chat` (@jini-ai/chat) | 2 | 19 | 44 | 0 | 5 |
| `packages/cli` (@jini-ai/cli) | 0 | 0 | 0 | 0 | 2 |
| `packages/cms` (@jini-ai/cms) | 3 | 33 | 65 | 2 | 4 |
| `packages/cms/forms` (@jini-ai/cms-forms) | 0 | 0 | 1 | 0 | 0 |
| `packages/commerce` (@jini-ai/commerce) | 1 | 5 | 9 | 0 | 1 |
| `packages/cookie-consent` (@jini-ai/cookie-consent) | 1 | 1 | 0 | 0 | 0 |
| `packages/core` (@jini-ai/core) | 8 | 2 | 5 | 0 | 2 |
| `packages/daemon` (@jini-ai/daemon) | 0 | 7 | 52 | 0 | 6 |
| `packages/db` (@jini-ai/db) | 2 | 0 | 7 | 0 | 2 |
| `packages/desktop-host` (@jini-ai/desktop-host) | 0 | 0 | 2 | 0 | 1 |
| `packages/devops` (@jini-ai/devops) | 0 | 4 | 5 | 0 | 1 |
| `packages/diagnostics` (@jini-ai/diagnostics) | 2 | 2 | 3 | 0 | 2 |
| `packages/http-kit` (@jini-ai/http-kit) | 1 | 1 | 0 | 0 | 2 |
| `packages/infra` (@jini-ai/infra) | 0 | 1 | 0 | 0 | 1 |
| `packages/integrations` (@jini-ai/integrations) | 0 | 6 | 10 | 0 | 1 |
| `packages/mcp` (@jini-ai/mcp) | 0 | 4 | 3 | 0 | 3 |
| `packages/node-adapters` (@jini-ai/node-adapters) | 1 | 0 | 0 | 0 | 0 |
| `packages/oauth` (@jini-ai/oauth) | 0 | 0 | 8 | 0 | 1 |
| `packages/platform` (@jini-ai/platform) | 4 | 2 | 2 | 0 | 1 |
| `packages/plugin-fixture-provider` (@jini-ai/plugin-fixture-provider) | 0 | 0 | 0 | 0 | 1 |
| `packages/plugins` (@jini-ai/plugins) | 0 | 4 | 8 | 0 | 1 |
| `packages/protocol` (@jini-ai/protocol) | 0 | 17 | 0 | 0 | 0 |
| `packages/provider-plugins` (@jini-ai/provider-plugins) | 3 | 9 | 28 | 0 | 3 |
| `packages/registry` (@jini-ai/registry) | 0 | 0 | 0 | 0 | 3 |
| `packages/search` (@jini-ai/search) | 0 | 2 | 4 | 0 | 0 |
| `packages/server` (@jini-ai/server) | 3 | 2 | 2 | 0 | 7 |
| `packages/sidecar` (@jini-ai/sidecar) | 0 | 0 | 1 | 0 | 1 |
| `packages/ui` (@jini-ai/ui) | 3 | 44 | 67 | 0 | 5 |
| `packages/ui-kit` (@jini-ai/ui-kit) | 1 | 0 | 3 | 0 | 1 |
| `packages/user-management` (@jini-ai/user-management) | 1 | 6 | 26 | 0 | 2 |
| `packages/vibecoding` (@jini-ai/vibecoding) | 0 | 2 | 2 | 0 | 1 |

### `.` (jini)

- Unused files (2) — `scripts/lib/npm-pack-json.d.ts`, `scripts/testing/packed-fixture.d.ts`
- Unused exports (4) — `extractSymbols (scripts/lib/api-surface.ts:91)`, `resolveTypesFile (scripts/lib/api-surface.ts:60)`, `tarballFileName (scripts/lib/pack-jini-packages.ts:58)`, `workspacePackageGlobs (scripts/lib/pack-jini-packages.ts:67)`
- Unused exported types (6) — `SurfaceDiff (scripts/lib/api-surface.ts:25)`, `ImportSite (scripts/lib/import-sites.ts:14)`, `SiteKind (scripts/lib/import-sites.ts:13)`, `PeerPackageJson (scripts/lib/peer-range-compatibility.ts:10)`, `NeutralityException (scripts/lib/source-neutrality.ts:20)`
- Unused devDependencies (2) — `@jini-ai/provider-plugins (package.json:47)`, `dependency-cruiser (package.json:60)`

### `examples/cookie-consent-standalone` (@jini-example/cookie-consent-standalone)

- Unused files (1) — `examples/cookie-consent-standalone/fake-vendor.js`

### `examples/minimal-host` (@jini-example/minimal-host)

- Unused dependencies (5) — `@jini-ai/db (examples/minimal-host/package.json:14)`, `@jini-ai/http-kit (examples/minimal-host/package.json:15)`, `@jini-ai/oauth (examples/minimal-host/package.json:16)`, `@jini-ai/registry (examples/minimal-host/package.json:19)`, `@jini-ai/sidecar (examples/minimal-host/package.json:21)`

### `examples/neutral-host` (@jini-example/neutral-host)

- Unused files (1) — `examples/neutral-host/src/neutral-host/support/self-check.ts`
- Unused exports (2) — `NEUTRAL_EXTENSION_NAMESPACE (examples/neutral-host/src/neutral-host/support/host.ts:18)`, `NEUTRAL_WORKSPACE_ID (examples/neutral-host/src/neutral-host/support/host.ts:19)`

### `examples/nlweb-demo` (@jini-app/nlweb-demo)

- Unused exported types (4) — `AskOptions (examples/nlweb-demo/src/ask.ts:62)`, `AskResponse (examples/nlweb-demo/src/ask.ts:35)`, `AskResultItem (examples/nlweb-demo/src/ask.ts:25)`, `Summarizer (examples/nlweb-demo/src/ask.ts:22)`

### `examples/notes-app` (@jini-example/notes-app)

- Unused exports (4) — `assertObject (examples/notes-app/src/note-input.ts:31)`, `discardOutbox (examples/notes-app/src/ports.ts:24)`, `noopDispatcher (examples/notes-app/src/ports.ts:27)`, `NOTE_ENTITY_PATH (examples/notes-app/src/routes/entities.ts:9)`
- Unused exported types (6) — `GapProblem (examples/notes-app/scripts/gap-problems.ts:6)`, `NotesTables (examples/notes-app/src/db.ts:26)`, `NodeServerOptions (examples/notes-app/src/node-server.ts:120)`, `UnmatchedHook (examples/notes-app/src/node-server.ts:118)`, `NoteCreateInput (examples/notes-app/src/note-input.ts:7)`

### `examples/reference-desktop` (@jini-app/reference-desktop)

- Unused exported types (1) — `RendererFrameIdentity (examples/reference-desktop/src/security.ts:3)`

### `examples/reference-web` (@jini-app/reference-web)

- Unused files (1) — `examples/reference-web/src/verify-mcpui-swap.tsx`
- Unused exports (3) — `MCPUI_LAB_VIEW_ORIGIN (examples/reference-web/src/McpUiLabHost.tsx:301)`, `MCPUI_LAB_VIEW_PATH (examples/reference-web/src/McpUiLabHost.tsx:302)`, `isMcpUiLabViewMode (examples/reference-web/src/mcpui-lab-view.ts:31)`
- Unused exported types (20) — `ExpenseClaim (examples/reference-web/src/LabExpense.tsx:24)`, `LabExpenseFormProps (examples/reference-web/src/LabExpense.tsx:139)`, `LabExpenseQueueProps (examples/reference-web/src/LabExpense.tsx:85)`, `LabExpenseReceiptProps (examples/reference-web/src/LabExpense.tsx:325)`, `LabNavItem (examples/reference-web/src/LabNav.tsx:12)`
- Unused dependencies (2) — `@jini-ai/http-kit (examples/reference-web/package.json:21)`, `@jini-ai/mcp (examples/reference-web/package.json:22)`
- Unused devDependencies (2) — `@modelcontextprotocol/ext-apps (examples/reference-web/package.json:37)`, `@modelcontextprotocol/sdk (examples/reference-web/package.json:38)`

### `packages/admin` (@jini-ai/admin)

- Unused files (5) — `packages/admin/src/agent-plugins/__tests__/installed-plugin-fit.typecheck.ts`, `packages/admin/src/comments/react/__tests__/comments-required-hooks.typecheck.tsx`, `packages/admin/src/core/module/__tests__/composition.typecheck.ts`, `packages/admin/src/media/react/__tests__/media-required-hooks.typecheck.tsx`, `packages/admin/src/screens/seo/api/seo-api.types.ts`
- Unused exports (41) — `fakeCommentRepo (packages/admin/src/comments/__tests__/fakes/comment-repo.ts:28)`, `fakeCommentRepoFactory (packages/admin/src/comments/__tests__/fakes/comment-repo.ts:55)`, `fixtureTranslator (packages/admin/src/comments/react/__tests__/support.ts:36)`, `queueColumns (packages/admin/src/comments/react/hooks/QueueSection.hooks.ts:31)`, `default (packages/admin/src/comments/react/pages/CommentsPage.tsx:44)`
- Unused exported types (79) — `AgentPluginsPorts (packages/admin/src/agent-plugins/react/hooks/AgentPluginsPorts.hooks.ts:5)`, `CommentsPorts (packages/admin/src/comments/react/hooks/CommentsPorts.hooks.ts:8)`, `CommentsController (packages/admin/src/comments/react/hooks/use-comments.hooks.ts:10)`, `GatedConfirmResult (packages/admin/src/core/ports/database.ts:129)`, `GatedPlanResult (packages/admin/src/core/ports/database.ts:129)`

### `packages/agent-plugins` (@jini-ai/agent-plugins)

- Unused exports (5) — `DELIVERY_BINDING_WITHHELD_MESSAGE (packages/agent-plugins/src/admin-surfaces/delivery-bindings.ts:51)`, `ADMIN_SURFACE_CSP_DIRECTIVES (packages/agent-plugins/src/admin-surfaces/descriptor.ts:19)`, `isAllowedAdminSurfaceCspSource (packages/agent-plugins/src/admin-surfaces/descriptor.ts:83)`, `GUIDANCE_REPLAY_REFUSAL (packages/agent-plugins/src/lifecycle/automatic-use-offer.ts:22)`, `AgentPluginInstallError (packages/agent-plugins/src/lifecycle/install.ts:78)`
- Unused exported types (5) — `FakeSurfaceHostLog (packages/agent-plugins/src/admin-surfaces/__tests__/surface-support.ts:18)`, `AgentPluginProjectionRegistry (packages/agent-plugins/src/connect/executable/ports.ts:50)`, `AgentPluginInstallErrorCode (packages/agent-plugins/src/lifecycle/install.ts:79)`, `InstalledPackageRoot (packages/agent-plugins/src/lifecycle/installed-package-roots.ts:10)`, `PluginIdentityExtension (packages/agent-plugins/src/manifest.ts:24)`

### `packages/agent-runtime` (@jini-ai/agent-runtime)

- Unused files (1) — `packages/agent-runtime/src/defs/__tests__/claude-filesystem.live.canary.ts`
- Unused exports (33) — `failWithPayload (packages/agent-runtime/src/agent-protocol/acp/session-run.ts:190)`, `writeRpc (packages/agent-runtime/src/agent-protocol/acp/session-run.ts:241)`, `ALLOWED_IMAGE_EXTENSIONS (packages/agent-runtime/src/agent-protocol/pi-rpc/session.ts:49)`, `FIRE_AND_FORGET_METHODS (packages/agent-runtime/src/agent-protocol/pi-rpc/session.ts:51)`, `normalizeClaudePickerModelId (packages/agent-runtime/src/claude-code-models.ts:81)`
- Unused exported types (20) — `AcpModelConfigOption (packages/agent-runtime/src/agent-protocol/acp/models.ts:23)`, `DetectAcpModelsOptions (packages/agent-runtime/src/agent-protocol/acp/models.ts:29)`, `FormattedUsage (packages/agent-runtime/src/agent-protocol/acp/rpc.ts:129)`, `AcpSessionOptions (packages/agent-runtime/src/agent-protocol/acp/session-params.ts:25)`, `JsonScanStepResult (packages/agent-runtime/src/agent-protocol/core/json-line-stream.ts:170)`
- Unused devDependencies (3) — `@jini-ai/core (packages/agent-runtime/package.json:175)`, `@jini-ai/integrations (packages/agent-runtime/package.json:172)`, `@jini-ai/platform (packages/agent-runtime/package.json:174)`

### `packages/agent-runtime/src/skills/chat-motion-overlay/assets/remotion-template` (chat-motion-overlay-template)

- Unused files (6) — `packages/agent-runtime/src/skills/chat-motion-overlay/assets/remotion-template/remotion.config.ts`, `packages/agent-runtime/src/skills/chat-motion-overlay/assets/remotion-template/src/Root.tsx`, `packages/agent-runtime/src/skills/chat-motion-overlay/assets/remotion-template/src/chatSpec.ts`, `packages/agent-runtime/src/skills/chat-motion-overlay/assets/remotion-template/src/components/ChatMotionOverlay.tsx`, `packages/agent-runtime/src/skills/chat-motion-overlay/assets/remotion-template/src/components/DeviceFrame.tsx`

### `packages/agentic` (@jini-ai/agentic)

- Unused devDependencies (1) — `zod (packages/agentic/package.json:156)`

### `packages/artifacts` (@jini-ai/artifacts)

- Unused devDependencies (2) — `@jini-ai/core (packages/artifacts/package.json:60)`, `@vitest/coverage-v8 (packages/artifacts/package.json:59)`

### `packages/capability-providers` (@jini-ai/capability-providers)

- Unused devDependencies (1) — `@jini-ai/core (packages/capability-providers/package.json:119)`

### `packages/chat` (@jini-ai/chat)

- Unused files (2) — `packages/chat/src/core/__tests__/agents-port.typecheck.ts`, `packages/chat/src/store/__tests__/types.fixture.ts`
- Unused exports (19) — `FENCE_CLOSE_RE (packages/chat/src/core/util/markdown-context.ts:23)`, `INLINE_CODE_RE (packages/chat/src/core/util/markdown-context.ts:26)`, `useEmbedChatSurface (packages/chat/src/embed-widget/react/dialog.hooks.ts:49)`, `testUiKit (packages/chat/src/react/__tests__/ui-kit-render-support.tsx:10)`, `defaultA2uiSurfaceCardHooks (packages/chat/src/react/components/A2uiSurfaceCard.tsx:177)`
- Unused exported types (44) — `FixturePayload (packages/chat/src/core/ag-ui/__tests__/wire-fixture.ts:3)`, `FencedCodeRange (packages/chat/src/core/util/markdown-context.ts:154)`, `InvocationDeps (packages/chat/src/embed-widget/browser/frontend-invocation-handler.ts:22)`, `InvocationHandler (packages/chat/src/embed-widget/browser/frontend-invocation-handler.ts:148)`, `A2uiSurfaceCardHooks (packages/chat/src/react/components/A2uiSurfaceCard.tsx:178)`
- Unused devDependencies (5) — `@jini-ai/core (packages/chat/package.json:401)`, `@jini-ai/db (packages/chat/package.json:391)`, `@jini-ai/diagnostics (packages/chat/package.json:402)`, `@jini-ai/protocol (packages/chat/package.json:399)`, `kysely (packages/chat/package.json:392)`

### `packages/cli` (@jini-ai/cli)

- Unused devDependencies (2) — `@jini-ai/core (packages/cli/package.json:63)`, `@jini-ai/sidecar (packages/cli/package.json:64)`

### `packages/cms` (@jini-ai/cms)

- Unused files (3) — `packages/cms/src/content-types/__tests__/contracts.typecheck.ts`, `packages/cms/src/core/__tests__/execute-command-fn.typecheck.ts`, `packages/cms/src/trash/__tests__/retention-required.typecheck.ts`
- Unused exports (33) — `CodedTestError (packages/cms/src/admin-http/routes/agent-plugins/__tests__/helpers.ts:51)`, `refusalOf (packages/cms/src/admin-http/routes/commerce/__tests__/helpers.ts:19)`, `WORKSPACE_ID (packages/cms/src/admin-http/routes/content-types/__tests__/helpers.ts:7)`, `EXTERNAL_MCP_PERMISSION (packages/cms/src/admin-http/routes/external-mcp/shared.ts:29)`, `outwardErrorMessage (packages/cms/src/admin-http/routes/menus/__tests__/helpers.ts:16)`
- Unused exported types (65) — `NodeMockCall (packages/cms/src/__tests__/support/node-test.fixture.ts:7)`, `NodeMockFunction (packages/cms/src/__tests__/support/node-test.fixture.ts:8)`, `NodeTestContext (packages/cms/src/__tests__/support/node-test.fixture.ts:11)`, `RecordedAuthorize (packages/cms/src/admin-http/routes/agent-plugins/__tests__/helpers.ts:22)`, `AgentPluginSetEnabledHostFault (packages/cms/src/admin-http/routes/agent-plugins/shared.ts:76)`
- Unused dependencies (2) — `mammoth (packages/cms/package.json:5826)`, `unpdf (packages/cms/package.json:5825)`
- Unused devDependencies (4) — `@jini-ai/core (packages/cms/package.json:5792)`, `mammoth (packages/cms/package.json:5814)`, `parse5 (packages/cms/package.json:5815)`, `unpdf (packages/cms/package.json:5818)`

### `packages/cms/forms` (@jini-ai/cms-forms)

- Unused exported types (1) — `StoredFormSubmission (packages/cms/forms/src/__tests__/repo.fixture.ts:102)`

### `packages/commerce` (@jini-ai/commerce)

- Unused files (1) — `packages/commerce/src/payments/ledger/migrations/__tests__/migrations.options.typecheck.ts`
- Unused exports (5) — `newPayment (packages/commerce/src/payments/ingest/__tests__/harness.ts:36)`, `openLedger (packages/commerce/src/payments/ingest/__tests__/harness.ts:25)`, `recordingAlerts (packages/commerce/src/payments/ingest/__tests__/harness.ts:46)`, `scriptedProvider (packages/commerce/src/payments/ops/__tests__/harness.ts:32)`, `MAX_ID_LENGTH (packages/commerce/src/payments/tools/catalog.ts:41)`
- Unused exported types (9) — `LedgerHarness (packages/commerce/src/payments/ledger/__tests__/ledger-contract.ts:14)`, `CaptureRequired (packages/commerce/src/payments/ops/capture-void.ts:33)`, `VoidRequired (packages/commerce/src/payments/ops/capture-void.ts:41)`, `IntentDispatchSnapshot (packages/commerce/src/payments/ops/intent-recovery.ts:9)`, `IntentOptional (packages/commerce/src/payments/ops/intent.ts:36)`
- Unused devDependencies (1) — `@jini-ai/core (packages/commerce/package.json:157)`

### `packages/cookie-consent` (@jini-ai/cookie-consent)

- Unused files (1) — `packages/cookie-consent/src/client/entry.ts`
- Unused exports (1) — `BRIDGE_SLOT (packages/cookie-consent/src/client/bridges.ts:3)`

### `packages/core` (@jini-ai/core)

- Unused files (8) — `packages/core/src/__tests__/admin-agent-plugin-row.typecheck.ts`, `packages/core/src/__tests__/admin-module-contract.typecheck.ts`, `packages/core/src/args-convention.typecheck.ts`, `packages/core/src/compose.typecheck.ts`, `packages/core/src/contracts/agents/__tests__/agents-contract.typecheck.ts`
- Unused exports (2) — `PEM_PATTERN_NAME (packages/core/src/__tests__/fixtures/legacy-secret-shapes.ts:10)`, `MAX_RAW_INCIDENT_TEXT (packages/core/src/errors/incident-text.ts:16)`
- Unused exported types (5) — `FakeApprovalScheduler (packages/core/src/__tests__/approval-fakes.ts:6)`, `SecretPattern (packages/core/src/__tests__/fixtures/legacy-secret-shapes.ts:3)`, `OpenTransactionHandle (packages/core/src/contracts/site/gated-mutations/watermark.ts:23)`, `Coerced (packages/core/src/env/coercers.ts:6)`, `DescribeThrownValueOptions (packages/core/src/errors/incident-text.ts:21)`
- Unused devDependencies (2) — `@types/express (packages/core/package.json:1894)`, `express (packages/core/package.json:1893)`

### `packages/daemon` (@jini-ai/daemon)

- Unused exports (7) — `acceptsArgvPromptVariants (packages/daemon/src/agent-executor/argv-prompt-variants.ts:94)`, `selectArgvPromptVariant (packages/daemon/src/agent-executor/argv-prompt-variants.ts:69)`, `fakeApp (packages/daemon/src/host/__tests__/fixture.ts:40)`, `throwingDeps (packages/daemon/src/http/__tests__/characterization/harness.ts:94)`, `FRONTEND_SESSION_BEGIN_ROUTE_PATH (packages/daemon/src/http/frontend-sessions.ts:42)`
- Unused exported types (52) — `Rig (packages/daemon/src/agent-executor/__tests__/r8a-rig.ts:60)`, `AgentRuntimeScript (packages/daemon/src/agent-executor/__tests__/runtime-fixture.ts:60)`, `ArgvPromptBudget (packages/daemon/src/agent-executor/argv-prompt-variants.ts:21)`, `SelectedArgvPrompt (packages/daemon/src/agent-executor/argv-prompt-variants.ts:49)`, `ArgvPromptVariant (packages/daemon/src/agent-executor/index.ts:100)`
- Unused devDependencies (6) — `@jini-ai/agent-runtime (packages/daemon/package.json:270)`, `@jini-ai/core (packages/daemon/package.json:272)`, `@jini-ai/db (packages/daemon/package.json:259)`, `@jini-ai/platform (packages/daemon/package.json:274)`, `@jini-ai/protocol (packages/daemon/package.json:275)`

### `packages/db` (@jini-ai/db)

- Unused files (2) — `packages/db/src/__tests__/fixtures/owner-lock-race-child.ts`, `packages/db/src/__tests__/fixtures/pglite-owner-child.ts`
- Unused exported types (7) — `SettingsCasPair (packages/db/src/__tests__/settings-revision.fixture.ts:104)`, `OwnedTransactionControl (packages/db/src/kernel/owned-transaction.ts:4)`, `Ledger (packages/db/src/migrate/runner.ts:11)`, `LedgerRow (packages/db/src/migrate/runner.ts:11)`, `OwnerPorts (packages/db/src/pglite/owner.ts:127)`
- Unused devDependencies (2) — `@jini-ai/core (packages/db/package.json:362)`, `kysely (packages/db/package.json:360)`

### `packages/desktop-host` (@jini-ai/desktop-host)

- Unused exported types (2) — `Store (packages/desktop-host/src/app-version/store.ts:7)`, `FaultHook (packages/desktop-host/src/electron/partitions/__tests__/pass-fakes.ts:10)`
- Unused devDependencies (1) — `@jini-ai/core (packages/desktop-host/package.json:286)`

### `packages/devops` (@jini-ai/devops)

- Unused exports (4) — `nodePayloadFs (packages/devops/src/backup/site/__tests__/node-payload.fixture.ts:9)`, `blankRowFormState (packages/devops/src/deploy/react/hooks/publish-credential-draft.ts:6)`, `checkPreview (packages/devops/src/deploy/react/hooks/static-publish-form.hooks.ts:66)`, `bindingStore (packages/devops/src/dns/site/__tests__/site-dns.fixture.ts:23)`
- Unused exported types (5) — `RuntimeImport (packages/devops/src/checks/hardwiring.ts:12)`, `FakeAnswer (packages/devops/src/dns/__tests__/fakes.ts:6)`, `MemoryCall (packages/devops/src/packaging/electron/__tests__/memory-fs.ts:5)`, `MemoryFs (packages/devops/src/packaging/electron/__tests__/memory-fs.ts:10)`, `CssUrlToken (packages/devops/src/static-export/css-urls.ts:2)`
- Unused devDependencies (1) — `@jini-ai/core (packages/devops/package.json:1088)`

### `packages/diagnostics` (@jini-ai/diagnostics)

- Unused files (2) — `packages/diagnostics/src/web-evidence/__tests__/web-evidence-playwright.port-check.ts`, `packages/diagnostics/vitest.port.config.ts`
- Unused exports (2) — `sleepOn (packages/diagnostics/src/web-evidence/__tests__/capture-deadlines-fixture.ts:50)`, `CAPTURE_LIMITS (packages/diagnostics/src/web-evidence/__tests__/page-capture-test-deps.ts:41)`
- Unused exported types (3) — `SqlHarness (packages/diagnostics/src/tool-audit/__tests__/sql-harness.ts:16)`, `Outcome (packages/diagnostics/src/web-evidence/__tests__/capture-deadlines-fixture.ts:103)`, `UnmatchedJsonResponse (packages/diagnostics/src/web-evidence/public-page.ts:11)`
- Unused devDependencies (2) — `@jini-ai/core (packages/diagnostics/package.json:232)`, `jszip (packages/diagnostics/package.json:234)`

### `packages/http-kit` (@jini-ai/http-kit)

- Unused files (1) — `packages/http-kit/src/__tests__/core-server-contract.typecheck.ts`
- Unused exports (1) — `permissions (packages/http-kit/src/settings/__tests__/settings-fixture.ts:7)`
- Unused devDependencies (2) — `@jini-ai/core (packages/http-kit/package.json:109)`, `@jini-ai/protocol (packages/http-kit/package.json:110)`

### `packages/infra` (@jini-ai/infra)

- Unused exports (1) — `scheduler (packages/infra/src/events/outbox/__tests__/fixtures.ts:6)`
- Unused devDependencies (1) — `@jini-ai/core (packages/infra/package.json:86)`

### `packages/integrations` (@jini-ai/integrations)

- Unused exports (6) — `memoryVault (packages/integrations/src/api-connections/__tests__/fixtures/harness.ts:118)`, `NOW (packages/integrations/src/api-connections/__tests__/fixtures/unit-deps.ts:17)`, `WS (packages/integrations/src/api-connections/hosted-mcp/__tests__/sign-in-harness.ts:9)`, `makeOperations (packages/integrations/src/credentialed-http/tools/__tests__/tool-registrations.fixture.ts:33)`, `makePorts (packages/integrations/src/credentialed-http/tools/__tests__/tool-registrations.fixture.ts:54)`
- Unused exported types (10) — `RecordPatch (packages/integrations/src/api-connections/records.ts:14)`, `CheckedCallback (packages/integrations/src/api-connections/request-checks.ts:60)`, `MediaTaskStorePinsArgs (packages/integrations/src/media-providers/__tests__/task-store-pins.ts:11)`, `AIHubMixGeminiImageRequest (packages/integrations/src/media-providers/dispatch/providers/aihubmix-shared.ts:86)`, `AIHubMixProtocol (packages/integrations/src/media-providers/dispatch/providers/aihubmix-shared.ts:53)`
- Unused devDependencies (1) — `@jini-ai/core (packages/integrations/package.json:644)`

### `packages/mcp` (@jini-ai/mcp)

- Unused exports (4) — `ANTIGRAVITY_MCP_CONFIG_SEGMENTS (packages/mcp/src/agent-install/antigravity/install.ts:16)`, `ANTIGRAVITY_MCP_CONFIG_SEGMENTS (packages/mcp/src/agent-install/install.ts:50)`, `ExternalMcpConnectionCard (packages/mcp/src/react/external-mcp/ExternalMcpSourceRow.tsx:15)`, `DEFAULT_CALL_PROGRESS_INTERVAL_MS (packages/mcp/src/server/call-progress.ts:22)`
- Unused exported types (3) — `ApprovalContext (packages/mcp/src/federation/approvals/remembered-approval.ts:12)`, `Warning (packages/mcp/src/server/__tests__/call-progress.fixture.ts:5)`, `ToolResultPages (packages/mcp/src/server/tool-result-pages.ts:10)`
- Unused devDependencies (3) — `@cfworker/json-schema (packages/mcp/package.json:199)`, `@jini-ai/core (packages/mcp/package.json:200)`, `@modelcontextprotocol/sdk (packages/mcp/package.json:203)`

### `packages/node-adapters` (@jini-ai/node-adapters)

- Unused files (1) — `packages/node-adapters/src/__tests__/runtime-ports.typecheck.ts`

### `packages/oauth` (@jini-ai/oauth)

- Unused exported types (8) — `LoopbackRoute (packages/oauth/src/loopback-callback.ts:26)`, `TokenRefreshPort (packages/oauth/src/refresh.ts:13)`, `DiscoveryFixture (packages/oauth/tests/helpers.ts:204)`, `FetchDouble (packages/oauth/tests/helpers.ts:29)`, `LoopbackServer (packages/oauth/tests/helpers.ts:135)`
- Unused devDependencies (1) — `@jini-ai/core (packages/oauth/package.json:80)`

### `packages/platform` (@jini-ai/platform)

- Unused files (4) — `packages/platform/src/__tests__/core-contracts.typecheck.ts`, `packages/platform/src/secrets/__tests__/vault-contracts.typecheck.ts`, `packages/platform/src/secrets/credential-sets/types.ts`, `packages/platform/src/secrets/ports.ts`
- Unused exports (2) — `digest (packages/platform/src/download-target.ts:8)`, `memorySetting (packages/platform/src/mail/__tests__/resolver-fixtures.ts:29)`
- Unused exported types (2) — `NativeHttpTransportOptions (packages/platform/src/http/guarded/transport.fetch.ts:19)`, `CapturedMailReview (packages/platform/src/mail/sql/capture.repo.ts:45)`
- Unused devDependencies (1) — `undici (packages/platform/package.json:391)`

### `packages/plugin-fixture-provider` (@jini-ai/plugin-fixture-provider)

- Unused devDependencies (1) — `@jini-ai/cookie-consent (packages/plugin-fixture-provider/package.json:33)`

### `packages/plugins` (@jini-ai/plugins)

- Unused exports (4) — `CONTENT_EXTEND (packages/plugins/src/host/__tests__/support/fixture-sdk.ts:38)`, `CONTENT_READ (packages/plugins/src/host/__tests__/support/fixture-sdk.ts:37)`, `HOOKS_ATTACH (packages/plugins/src/host/__tests__/support/fixture-sdk.ts:39)`, `HOOK_POINTS (packages/plugins/src/host/__tests__/support/fixture-sdk.ts:67)`
- Unused exported types (8) — `CapabilityToken (packages/plugins/src/host/__tests__/support/fixture-sdk.ts:44)`, `HookKind (packages/plugins/src/host/__tests__/support/fixture-sdk.ts:68)`, `HookPointDescriptor (packages/plugins/src/host/__tests__/support/fixture-sdk.ts:69)`, `HookPointName (packages/plugins/src/host/__tests__/support/fixture-sdk.ts:70)`, `HookSignatures (packages/plugins/src/host/__tests__/support/fixture-sdk.ts:71)`
- Unused devDependencies (1) — `@jini-ai/core (packages/plugins/package.json:241)`

### `packages/protocol` (@jini-ai/protocol)

- Unused exports (17) — `ActionResponseMessageSchema (packages/protocol/src/a2ui/agent-to-renderer.ts:133)`, `CallFunctionMessageSchema (packages/protocol/src/a2ui/agent-to-renderer.ts:123)`, `CreateSurfaceMessageSchema (packages/protocol/src/a2ui/agent-to-renderer.ts:49)`, `DeleteSurfaceMessageSchema (packages/protocol/src/a2ui/agent-to-renderer.ts:115)`, `UpdateComponentsMessageSchema (packages/protocol/src/a2ui/agent-to-renderer.ts:66)`

### `packages/provider-plugins` (@jini-ai/provider-plugins)

- Unused files (3) — `packages/provider-plugins/src/__tests__/consent-contract-drift.typecheck.ts`, `packages/provider-plugins/src/__tests__/observability-contract-drift.typecheck.ts`, `packages/provider-plugins/src/payments-stripe/__tests__/contract-drift.typecheck.ts`
- Unused exports (9) — `injectedDnsLookup (packages/provider-plugins/src/__tests__/model-proxy-harness.ts:19)`, `validatePostHogBrowserConfig (packages/provider-plugins/src/analytics-posthog/browser.ts:8)`, `isEChartsKind (packages/provider-plugins/src/charts-echarts/descriptor.ts:9)`, `UnsupportedChartSpecError (packages/provider-plugins/src/charts-recharts/client/provider.ts:2)`, `UnsupportedChartSpecError (packages/provider-plugins/src/charts-recharts/mount.tsx:15)`
- Unused exported types (28) — `BuiltChartDom (packages/provider-plugins/src/__tests__/browser-provider-dom.ts:12)`, `FinishedSpan (packages/provider-plugins/src/__tests__/otel-fakes.ts:9)`, `LangfuseSinkConfig (packages/provider-plugins/src/ai-trace-langfuse/langfuse.ts:107)`, `PostHogConsentPorts (packages/provider-plugins/src/analytics-posthog/consent-adapter.ts:39)`, `PostHogConfigEnabled (packages/provider-plugins/src/analytics-posthog/posthog.ts:29)`
- Unused devDependencies (3) — `@jini-ai/capability-providers (packages/provider-plugins/package.json:138)`, `@jini-ai/cms (packages/provider-plugins/package.json:139)`, `posthog-js (packages/provider-plugins/package.json:166)`

### `packages/registry` (@jini-ai/registry)

- Unused devDependencies (3) — `@jini-ai/core (packages/registry/package.json:93)`, `@jini-ai/db (packages/registry/package.json:94)`, `@jini-ai/protocol (packages/registry/package.json:96)`

### `packages/search` (@jini-ai/search)

- Unused exports (2) — `doc (packages/search/src/__tests__/fakes/index.ts:15)`, `httpClient (packages/search/src/__tests__/fakes/index.ts:199)`
- Unused exported types (4) — `FakeSource (packages/search/src/__tests__/fakes/index.ts:169)`, `FakeState (packages/search/src/__tests__/fakes/index.ts:91)`, `FakeTargets (packages/search/src/__tests__/fakes/index.ts:141)`, `DialectCase (packages/search/src/site/__tests__/support/dialects.ts:47)`

### `packages/server` (@jini-ai/server)

- Unused files (3) — `packages/server/src/__tests__/fixtures/graceful-shutdown-child.ts`, `packages/server/src/__tests__/runtime-port-bindings.typecheck.ts`, `packages/server/src/create-local-node-daemon.typecheck.ts`
- Unused exports (2) — `isExecutableDetectedAgent (packages/server/src/builtin-features.ts:193)`, `copyPackage (packages/server/tests/fixtures/packed-fixture.ts:2)`
- Unused exported types (2) — `Pack (packages/server/src/compose-jini-kernel.ts:455)`, `KernelAgentRuntimeOptions (packages/server/src/kernel-base.ts:85)`
- Unused devDependencies (7) — `@jini-ai/agent-runtime (packages/server/package.json:105)`, `@jini-ai/core (packages/server/package.json:106)`, `@jini-ai/daemon (packages/server/package.json:107)`, `@jini-ai/db (packages/server/package.json:111)`, `@jini-ai/http-kit (packages/server/package.json:108)`

### `packages/sidecar` (@jini-ai/sidecar)

- Unused exported types (1) — `RemoveDaemonRegistryRecordOptions (packages/sidecar/src/daemon-registry.ts:72)`
- Unused devDependencies (1) — `@jini-ai/core (packages/sidecar/package.json:90)`

### `packages/ui` (@jini-ai/ui)

- Unused files (3) — `packages/ui/src/features/mcp-ui/__tests__/cards-contracts.typecheck.ts`, `packages/ui/src/features/mcp-ui/__tests__/pinned-cards.typecheck.ts`, `packages/ui/src/features/panel-kit/hooks/__tests__/focus-trap.test-helpers.ts`
- Unused exports (44) — `testUiKit (packages/ui/src/__tests__/ui-kit-render-support.tsx:10)`, `SCROLL_JUMP_EDGE_SLACK_PX (packages/ui/src/features/admin-widgets/components/ScrollJump/ScrollJump.rules.ts:5)`, `SCROLL_JUMP_MIN_VIEWPORTS (packages/ui/src/features/admin-widgets/components/ScrollJump/ScrollJump.rules.ts:2)`, `protectedElementHtml (packages/ui/src/features/html-editor/protected-elements.ts:17)`, `detectInitialLocale (packages/ui/src/features/i18n/context.tsx:29)`
- Unused exported types (67) — `SelectHooks (packages/ui/src/features/admin-widgets/components/Select/Select.tsx:204)`, `SuggestInputHooks (packages/ui/src/features/admin-widgets/components/SuggestInput/SuggestInput.tsx:41)`, `AssetTreeBrowserBodyProps (packages/ui/src/features/asset-tree-browser/react/components/AssetTreeBrowserParts.tsx:65)`, `AssetTreeBrowserPreviewProps (packages/ui/src/features/asset-tree-browser/react/components/AssetTreeBrowserParts.tsx:232)`, `AssetTreeBrowserRowMenuProps (packages/ui/src/features/asset-tree-browser/react/components/AssetTreeBrowserParts.tsx:274)`
- Unused devDependencies (5) — `@jini-ai/core (packages/ui/package.json:338)`, `@radix-ui/react-slot (packages/ui/package.json:346)`, `micromark (packages/ui/package.json:359)`, `micromark-extension-gfm (packages/ui/package.json:360)`, `tailwindcss (packages/ui/package.json:366)`

### `packages/ui-kit` (@jini-ai/ui-kit)

- Unused files (1) — `packages/ui-kit/src/react/__tests__/binding.typecheck.ts`
- Unused exported types (3) — `KitComponentSpec (packages/ui-kit/src/kit-contract.ts:3)`, `NativeConfirmDialogHooks (packages/ui-kit/src/react/native/Dialog.tsx:17)`, `NativeDialogHooks (packages/ui-kit/src/react/native/Dialog.tsx:8)`
- Unused devDependencies (1) — `vue (packages/ui-kit/package.json:87)`

### `packages/user-management` (@jini-ai/user-management)

- Unused files (1) — `packages/user-management/src/admin/__tests__/composition.typecheck.ts`
- Unused exports (6) — `USER_PASSWORD (packages/user-management/src/admin-http/routes/users/__tests__/helpers.ts:25)`, `toSendLogToolView (packages/user-management/src/newsletter/tool-registrations.read.ts:60)`, `toCampaignWriteServiceDeps (packages/user-management/src/newsletter/tool-registrations.write.ts:39)`, `toListsDeps (packages/user-management/src/newsletter/tool-registrations.write.ts:49)`, `toUnsubscribeSubscriptionDeps (packages/user-management/src/newsletter/tool-registrations.write.ts:55)`
- Unused exported types (26) — `AccessErrorMapping (packages/user-management/src/admin-http/routes/users/access-shared.ts:40)`, `AuthScope (packages/user-management/src/admin/react/hooks/AuthBinding.hooks.ts:3)`, `AuthView (packages/user-management/src/admin/react/hooks/LoginPage.hooks.ts:9)`, `MembersScope (packages/user-management/src/admin/react/hooks/MembersBinding.hooks.ts:3)`, `RolesScope (packages/user-management/src/admin/react/hooks/RolesBinding.hooks.ts:3)`
- Unused devDependencies (2) — `@jini-ai/core (packages/user-management/package.json:1017)`, `argon2 (packages/user-management/package.json:1027)`

### `packages/vibecoding` (@jini-ai/vibecoding)

- Unused exports (2) — `DEFAULT_PROJECT_LIMITS (packages/vibecoding/src/node/paths.ts:8)`, `digest (packages/vibecoding/src/node/store.ts:43)`
- Unused exported types (2) — `Manifest (packages/vibecoding/src/node/store.ts:9)`, `ManifestFile (packages/vibecoding/src/node/store.ts:8)`
- Unused devDependencies (1) — `@jini-ai/core (packages/vibecoding/package.json:98)`

### Import resolution gaps

Unresolved package specifiers

- `@jini-ai/ui/remixicon.css?inline`

## Tovu

| Package | Unused files | Unused exports | Unused exported types | Unused dependencies | Unused devDependencies |
| --- | ---: | ---: | ---: | ---: | ---: |
| **Total** | 93 | 636 | 893 | 121 | 16 |
| `.` (tovu) | 87 | 548 | 663 | 43 | 4 |
| `apps/admin` (tovu-admin-shell) | 3 | 59 | 123 | 27 | 0 |
| `apps/desktop` (tovu-desktop) | 3 | 27 | 104 | 28 | 12 |
| `apps/site-chat` (tovu-site-chat) | 0 | 2 | 3 | 15 | 0 |
| `packages/contracts` (@tovu/contracts) | 0 | 0 | 0 | 7 | 0 |
| `packages/sdk` (@tovu/sdk) | 0 | 0 | 0 | 1 | 0 |

### `.` (tovu)

- Unused files (87) — `apps/website/src/__tests__/lane-su-pins/p6-p7-table-and-kind-shapes.typecheck.ts`, `apps/website/src/contracts/core/__tests__/plugin-credential-card.typecheck.ts`, `apps/website/src/contracts/core/__tests__/provider-setting-field.typecheck.ts`, `apps/website/src/features/agent-plugins/__tests__/fixtures/pre-rename-0.7.2/cloudflare/form-destinations/cloudflare-d1.mjs`, `apps/website/src/features/agent-plugins/__tests__/fixtures/pre-rename-0.7.2/cloudflare/lib/api.mjs`
- Unused exports (548) — `withConfirmingSurface (apps/website/src/assistant/__tests__/fixtures/confirmed-registrations.ts:60)`, `EXECUTION_NAMESPACE (apps/website/src/assistant/execution-mode-settings.ts:62)`, `TOOL_EXEC_TOKEN_ENV_VAR (apps/website/src/assistant/index.ts:142)`, `currentToolExecToken (apps/website/src/assistant/index.ts:142)`, `isMcpUiToolCallAllowed (apps/website/src/assistant/index.ts:147)`
- Unused exported types (663) — `RecordingKernel (apps/website/src/__tests__/lane-su-pins/support/recording-kernel.ts:10)`, `McpUiToolCallReply (apps/website/src/assistant/__tests__/support/mcp-ui-tool-calls-server.ts:21)`, `AdminApprovalCheckpoint (apps/website/src/assistant/admin-ag-ui-approvals.ts:28)`, `AdminScreenLinkEnv (apps/website/src/assistant/admin-screen-link-tool.ts:128)`, `AdminScreenLinkToolDeps (apps/website/src/assistant/admin-screen-link-tool.ts:132)`
- Unused dependencies (43) — `@jini-ai/agent-plugins (package.json:138)`, `@jini-ai/agent-runtime (package.json:139)`, `@jini-ai/agentic (package.json:140)`, `@jini-ai/analytics (package.json:141)`, `@jini-ai/capability-providers (package.json:142)`
- Unused devDependencies (4) — `@opentelemetry/exporter-trace-otlp-http (package.json:211)`, `@types/js-yaml (package.json:220)`, `astro (package.json:226)`, `drizzle-kit (package.json:228)`

### `apps/admin` (tovu-admin-shell)

- Unused files (3) — `apps/admin/__tests__/fixtures/dev-proxy-server.mjs`, `apps/admin/src/features/media/__tests__/media-required-hooks.typecheck.tsx`, `apps/admin/src/features/media/index.ts`
- Unused exports (59) — `translateAssistantDockLabel (apps/admin/src/App.hooks.ts:435)`, `refreshSignedInSession (apps/admin/src/App.session.ts:60)`, `withChatSurfaces (apps/admin/src/__tests__/chat-surfaces-render.tsx:7)`, `defaultAdminThemePort (apps/admin/src/admin-themes/use-admin-theme.hooks.ts:41)`, `paintAdminTheme (apps/admin/src/admin-themes/use-admin-theme.hooks.ts:90)`
- Unused exported types (123) — `UseAgentPageBridge (apps/admin/src/App.hooks.ts:636)`, `UseScreenshotAnnouncement (apps/admin/src/App.hooks.ts:946)`, `UseSidebarDrawer (apps/admin/src/App.hooks.ts:373)`, `SessionRefs (apps/admin/src/App.session.ts:74)`, `SessionSetters (apps/admin/src/App.session.ts:27)`
- Unused dependencies (27) — `@jini-ai/admin (apps/admin/package.json:23)`, `@jini-ai/agent-plugins (apps/admin/package.json:24)`, `@jini-ai/agent-runtime (apps/admin/package.json:25)`, `@jini-ai/agentic (apps/admin/package.json:26)`, `@jini-ai/chat (apps/admin/package.json:27)`

### `apps/desktop` (tovu-desktop)

- Unused files (3) — `apps/desktop/scripts/measure-partition-cache/electron-host.ts`, `apps/desktop/scripts/measure-partition-cache/packaged-entry.ts`, `apps/desktop/src/renderer/electron-webview.d.ts`
- Unused exports (27) — `ROOT_MARKER (apps/desktop/scripts/measure-partition-cache/probe-step.ts:21)`, `RUNNER_NAVIGATE_TOOL (apps/desktop/src/contracts/sections.ts:229)`, `BOOT_SESSION_PATH (apps/desktop/src/desktop-auth.ts:307)`, `LOGOUT_PATH (apps/desktop/src/desktop-auth.ts:308)`, `SitePartitionOpenError (apps/desktop/src/desktop-partition-lock.ts:83)`
- Unused exported types (104) — `EvidenceWriter (apps/desktop/scripts/measure-partition-cache/main.ts:65)`, `ProbeAppPaths (apps/desktop/scripts/measure-partition-cache/main.ts:44)`, `ProbeDeps (apps/desktop/scripts/measure-partition-cache/main.ts:66)`, `ProbeElectron (apps/desktop/scripts/measure-partition-cache/main.ts:36)`, `ProbeLoopback (apps/desktop/scripts/measure-partition-cache/main.ts:43)`
- Unused dependencies (28) — `@cfworker/json-schema (apps/desktop/package.json:32)`, `@jini-ai/agent-plugins (apps/desktop/package.json:33)`, `@jini-ai/agent-runtime (apps/desktop/package.json:34)`, `@jini-ai/analytics (apps/desktop/package.json:35)`, `@jini-ai/chat (apps/desktop/package.json:36)`
- Unused devDependencies (12) — `@jini-ai/agentic (apps/desktop/package.json:70)`, `@jini-ai/devops (apps/desktop/package.json:71)`, `@jini-ai/protocol (apps/desktop/package.json:72)`, `@jini-ai/ui-kit (apps/desktop/package.json:73)`, `class-variance-authority (apps/desktop/package.json:78)`

### `apps/site-chat` (tovu-site-chat)

- Unused exports (2) — `buildVisitorRunInput (apps/site-chat/src/site-assistant-transport.ts:101)`, `resolvePageHeadersForTurn (apps/site-chat/src/site-assistant-transport.ts:145)`
- Unused exported types (3) — `SiteAssistantHeaderProps (apps/site-chat/src/SiteAssistantHeader.tsx:4)`, `PersistedSiteAssistantState (apps/site-chat/src/session-store.ts:42)`, `SessionStore (apps/site-chat/src/session-store.ts:25)`
- Unused dependencies (15) — `@jini-ai/agentic (apps/site-chat/package.json:19)`, `@jini-ai/chat (apps/site-chat/package.json:20)`, `@jini-ai/core (apps/site-chat/package.json:21)`, `@jini-ai/protocol (apps/site-chat/package.json:22)`, `@jini-ai/ui (apps/site-chat/package.json:23)`

### `packages/contracts` (@tovu/contracts)

- Unused dependencies (7) — `@jini-ai/agent-runtime (packages/contracts/package.json:21)`, `@jini-ai/analytics (packages/contracts/package.json:22)`, `@jini-ai/chat (packages/contracts/package.json:23)`, `@jini-ai/core (packages/contracts/package.json:24)`, `@jini-ai/devops (packages/contracts/package.json:25)`

### `packages/sdk` (@tovu/sdk)

- Unused dependencies (1) — `@jini-ai/core (packages/sdk/package.json:20)`
