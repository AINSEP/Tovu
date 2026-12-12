# Row 37 Jini-bucket evidence (CI run 48914943026, d1e689a26a)

## Bucket B

### fqfix-actions.unit (9 failing cases in log)
- **fq action completion > clears a failed recovery action on retry and remains creating until the refreshed list settles** — `src/__tests__/fqfix-actions.unit.test.tsx`
  - assertion: AssertionError: expected 'Failed to create restore point' to be 'Capture refused' // Object.is equality
  - expected: ``
  - actual: ``
- **fq action completion > clears a failed skill action on retry and holds busy until the authoritative list arrives** — `src/__tests__/fqfix-actions.unit.test.tsx`
  - assertion: AssertionError: expected 'Could not change skill.' to be 'Skill refused' // Object.is equality
  - expected: ``
  - actual: ``
- **accepted writes with failed refreshes > keeps recovery read errors in the query and clears them without duplicating the restore point** — `src/__tests__/fqfix-actions.unit.test.tsx`
  - assertion: AssertionError: expected 'failed to load Recovery' to be 'Recovery refresh failed' // Object.is equality
  - expected: ``
  - actual: ``
- **accepted writes with failed refreshes > reports a failed plugin toggle refresh separately from the accepted write** — `src/__tests__/fqfix-actions.unit.test.tsx`
  - assertion: 
  - expected: ``
  - actual: ``
- **accepted writes with failed refreshes > reports a failed plugin remove refresh separately from the accepted write** — `src/__tests__/fqfix-actions.unit.test.tsx`
  - assertion: AssertionError: expected 'failed to load plugins' to be 'Plugin roster refresh failed' // Object.is equality
  - expected: ``
  - actual: ``
- **accepted writes with failed refreshes > preserves a successful skill toggle and lets the query recover independently** — `src/__tests__/fqfix-actions.unit.test.tsx`
  - assertion: 
  - expected: ``
  - actual: ``
- **accepted writes with failed refreshes > preserves a successful skill remove and lets the query recover independently** — `src/__tests__/fqfix-actions.unit.test.tsx`
  - assertion: AssertionError: expected 'Could not load skills.' to be 'Skill roster refresh failed' // Object.is equality
  - expected: ``
  - actual: ``
- **accepted writes with failed refreshes > announces an accepted plugin install even when refreshing the roster fails** — `src/__tests__/fqfix-actions.unit.test.tsx`
  - assertion: AssertionError: expected 'failed to load plugins' to be 'Installed plugin roster refresh failed' // Object.is equality
  - expected: ``
  - actual: ``
- **accepted writes with failed refreshes > settles an accepted skill install on Skills even when its roster refresh fails** — `src/__tests__/fqfix-actions.unit.test.tsx`
  - assertion: AssertionError: expected 'Could not load skills.' to be 'Installed skill roster refresh failed' // Object.is equality
  - expected: ``
  - actual: ``

### app-hooks-admin-webmcp.unit (8 failing cases in log)
- **registerAdminWebMcpTool > a retained publish callback refuses execution after its registration closes** — `src/__tests__/unit/app-hooks-admin-webmcp.unit.test.tsx`
  - assertion: AssertionError: expected [Function] to throw error including 'WebMCP admin access is disabled or cl…' but got 'Page action cancelled'
  - expected: ``
  - actual: ``
- **registerAdminWebMcpTool > projects an unexpected publish failure and leaves schema refusals incident-free** — `src/__tests__/unit/app-hooks-admin-webmcp.unit.test.tsx`
  - assertion: AssertionError: expected [Function] to throw error matching /^Tovu could not prepare the Publish d…/ but got 'The browser action could not finish. …'
  - expected: ``
  - actual: ``
- **registerAdminWebMcpTool > the real bridge registers on mount and aborts its registered signal on unmount** — `src/__tests__/unit/app-hooks-admin-webmcp.unit.test.tsx`
  - assertion: AssertionError: expected "vi.fn()" to be called 19 times, but got 17 times
  - expected: ``
  - actual: ``
- **registerAdminWebMcpTool > opt-out aborts every browser tool without tearing down the assistant bridge** — `src/__tests__/unit/app-hooks-admin-webmcp.unit.test.tsx`
  - assertion: AssertionError: expected "vi.fn()" to be called 38 times, but got 34 times
  - expected: ``
  - actual: ``
- **registerAdminWebMcpTool > stale publish callbacks cannot bypass an opt-out** — `src/__tests__/unit/app-hooks-admin-webmcp.unit.test.tsx`
  - assertion: AssertionError: expected [Function] to throw error matching /disabled/ but got 'The browser action could not finish. …'
  - expected: ``
  - actual: ``
- **aborts a protected WebMCP request on disabled while keeping the assistant bridge** — `src/__tests__/unit/app-hooks-admin-webmcp.unit.test.tsx`
  - assertion: 
  - expected: ``
  - actual: ``
- **aborts a protected WebMCP request on navigation while keeping the assistant bridge** — `src/__tests__/unit/app-hooks-admin-webmcp.unit.test.tsx`
  - assertion: AssertionError: expected [Function] to throw error including 'Page request cancelled' but got 'Page action cancelled'
  - expected: ``
  - actual: ``
- **records the failing page capability once and keeps sibling registrations** — `src/__tests__/unit/app-hooks-admin-webmcp.unit.test.tsx`
  - assertion: AssertionError: expected Set{ 'admin.publish_content', …(15) } to deeply equal Set{ 'admin.publish_content', …(17) }
  - expected: `-   "page.screenshot", -   "page.upload_file",`
  - actual: ``

### EmbedInsertControl.hooks.unit (1 failing cases in log)
- **useEmbedInsertControl — formControl / menuControl are independent pinned useWidgetAddControl instances > an editor that rejects the widget command surfaces 'not placed' in that control's error slot, not a silent success** — `src/components/__tests__/EmbedInsertControl.hooks.unit.test.tsx`
  - assertion: AssertionError: expected 'failed to place widget' to be 'the editor could not place the widget…' // Object.is equality
  - expected: ``
  - actual: ``

### WidgetConfigFields.unit (8 failing cases in log)
- **RecentEntriesConfigFields > shows an error notice when api.listContentTypes rejects with an Error** — `src/components/__tests__/WidgetConfigFields.unit.test.tsx`
  - assertion: TestingLibraryElementError: Unable to find an element with the text: collections down. This could be because the text is broken up by multiple elements. In this case, you can provide a function for your text matcher to make your matcher more flexible.
  - expected: ``
  - actual: ``
- **MenuConfigFields > shows an error notice when api.listMenus rejects with an Error** — `src/components/__tests__/WidgetConfigFields.unit.test.tsx`
  - assertion: TestingLibraryElementError: Unable to find an element with the text: network down. This could be because the text is broken up by multiple elements. In this case, you can provide a function for your text matcher to make your matcher more flexible.
  - expected: ``
  - actual: ``
- **MenuConfigFields > shows the generic fallback message when the rejection is not an Error instance** — `src/components/__tests__/WidgetConfigFields.unit.test.tsx`
  - assertion: TestingLibraryElementError: Unable to find an element with the text: failed to load menus. This could be because the text is broken up by multiple elements. In this case, you can provide a function for your text matcher to make your matcher more flexible.
  - expected: ``
  - actual: ``
- **ContactFormConfigFields > shows an error notice when api.listForms rejects with an Error** — `src/components/__tests__/WidgetConfigFields.unit.test.tsx`
  - assertion: TestingLibraryElementError: Unable to find an element with the text: forms endpoint down. This could be because the text is broken up by multiple elements. In this case, you can provide a function for your text matcher to make your matcher more flexible.
  - expected: ``
  - actual: ``
- **ContactFormConfigFields > shows the generic fallback message when the rejection is not an Error instance** — `src/components/__tests__/WidgetConfigFields.unit.test.tsx`
  - assertion: TestingLibraryElementError: Unable to find an element with the text: failed to load forms. This could be because the text is broken up by multiple elements. In this case, you can provide a function for your text matcher to make your matcher more flexible.
  - expected: ``
  - actual: ``
- **WidgetConfigFields — translated copy (t injection) > RecentEntriesConfigFields: translates collection, sort, layout, fields, filter and fallback copy** — `src/components/__tests__/WidgetConfigFields.unit.test.tsx`
  - assertion: TestingLibraryElementError: Unable to find an element with the text: failed to load collections-FAKE. This could be because the text is broken up by multiple elements. In this case, you can provide a function for your text matcher to make your matcher more flexible.
  - expected: ``
  - actual: ``
- **WidgetConfigFields — translated copy (t injection) > MenuConfigFields: translates the generic error fallback (rejection is not an Error instance)** — `src/components/__tests__/WidgetConfigFields.unit.test.tsx`
  - assertion: TestingLibraryElementError: Unable to find an element with the text: fallo-FAKE. This could be because the text is broken up by multiple elements. In this case, you can provide a function for your text matcher to make your matcher more flexible.
  - expected: ``
  - actual: ``
- **WidgetConfigFields — translated copy (t injection) > ContactFormConfigFields: translates the generic error fallback (rejection is not an Error instance)** — `src/components/__tests__/WidgetConfigFields.unit.test.tsx`
  - assertion: TestingLibraryElementError: Unable to find an element with the text: fallo-formulario-FAKE. This could be because the text is broken up by multiple elements. In this case, you can provide a function for your text matcher to make your matcher more flexible.
  - expected: ``
  - actual: ``

### AdminSubagents.unit (1 failing cases in log)
- **owner subagent setting > a failed save reports the real error and leaves both checkbox and dock at server truth** — `src/features/ai-assistant/__tests__/AdminSubagents.unit.test.tsx`
  - assertion: Error: expect(element).toHaveTextContent()
  - expected: ``
  - actual: ``

### ai-assistant/rules.unit (1 failing cases in log)
- **assistant error copy > delegates unrelated API, ordinary Error and non-Error failures** — `src/features/ai-assistant/__tests__/rules.unit.test.ts`
  - assertion: AssertionError: expected 'fallback' to be 'offline' // Object.is equality
  - expected: ``
  - actual: ``

### StaticSiteTab.unit (1 failing cases in log)
- **StaticSiteTab — Publish waits for a credential switch to land (terra #1) > a promotion the server refused says so in the row, and the picker goes back to the token that still publishes** — `src/features/deployment/__tests__/StaticSiteTab.unit.test.tsx`
  - assertion: Error: expect(element).toHaveTextContent()
  - expected: ``
  - actual: ``

### use-deployment-overview.unit (1 failing cases in log)
- **useDeploymentOverview — injected port > surfaces a rejected port as a translated, formatted error message rather than throwing** — `src/features/deployment/hooks/__tests__/use-deployment-overview.unit.test.tsx`
  - assertion: AssertionError: expected 'Could not load deployment status (unk…' to contain 'boom'
  - expected: ``
  - actual: ``

### email-hooks-host.unit (2 failing cases in log)
- **email hooks host bindings > binds this app's ApiError: a 403 from the client reads as forbidden** — `src/features/email/__tests__/email-hooks-host.unit.test.ts`
  - assertion: AssertionError: expected { kind: 'error', …(1) } to deeply equal { kind: 'error', …(1) }
  - expected: `-   "message": "Server says no",`
  - actual: `+   "message": "Email settings could not load. Try loading them again.",`
- **email hooks host bindings > binds this app's ApiError into the Activity tab: a 403 reads as forbidden, other refusals keep the server's message** — `src/features/email/__tests__/email-hooks-host.unit.test.ts`
  - assertion: AssertionError: expected { kind: 'error', …(1) } to deeply equal { kind: 'error', …(1) }
  - expected: `-   "message": "Server says no",`
  - actual: `+   "message": "Email settings could not load. Try loading them again.",`

### GitBackupCard.unit (1 failing cases in log)
- **GitBackupCard > reports a push that throws** — `src/features/import-export/__tests__/GitBackupCard.unit.test.tsx`
  - assertion: AssertionError: expected 'Git backup failed.' to be 'socket closed' // Object.is equality
  - expected: ``
  - actual: ``

### Plugins.unit (1 failing cases in log)
- **REQ-15/AC-23: loading and error states > shows an error notice instead of any tab when the initial fetch rejects, with no partial/stale data** — `src/features/plugins/__tests__/Plugins.unit.test.tsx`
  - assertion: TestingLibraryElementError: Unable to find an element with the text: network down. This could be because the text is broken up by multiple elements. In this case, you can provide a function for your text matcher to make your matcher more flexible.
  - expected: ``
  - actual: ``

### use-plugin-package-files.hooks.unit (2 failing cases in log)
- **usePluginPackageFiles > turns a refusal into an alert using the screen's own error text** — `src/features/plugins/__tests__/use-plugin-package-files.hooks.unit.test.ts`
  - assertion: AssertionError: expected { …(2) } to deeply equal { …(2) }
  - expected: `-   "text": "This plugin's id is invalid.",`
  - actual: `+   "text": "failed to load package files (error ERR-0000-0000-0000-0000)",`
- **usePluginPackageFiles > a failed load sets no caps notice** — `src/features/plugins/__tests__/use-plugin-package-files.hooks.unit.test.ts`
  - assertion: AssertionError: expected { …(2) } to deeply equal { …(2) }
  - expected: `-   "text": "failed to load package files",`
  - actual: `+   "text": "failed to load package files (error ERR-0000-0000-0000-0000)",`

### Roles.unit (1 failing cases in log)
- **permission removal is confirmed first (real hook, fake port) > reports the current policy's failed permission load and allows a later open to retry** — `src/features/roles/__tests__/Roles.unit.test.tsx`
  - assertion: AssertionError: expected 'failed to load permissions' to be 'policy store unavailable' // Object.is equality
  - expected: ``
  - actual: ``

### use-external-mcp.unit (1 failing cases in log)
- **useExternalMcp — saved-server verification > keeps a successful remote save when its post-save probe fails** — `src/features/settings/hooks/__tests__/use-external-mcp.unit.test.ts`
  - assertion: AssertionError: expected { id: 'remote', …(4) } to match object { id: 'remote', …(2) }
  - expected: `-   "statusMessage": "write failed",`
  - actual: `+   "statusMessage": "That server could not be saved.",`

### SiteExportTab.static.unit (1 failing cases in log)
- **disables export during roster loading or failure and explains the problem inside the picker** — `src/features/sites/__tests__/SiteExportTab.static.unit.test.tsx`
  - assertion: AssertionError: expected 'Couldn\'t load sites to export.' to contain 'Roster unavailable'
  - expected: ``
  - actual: ``

### Sites.unit (1 failing cases in log)
- **Sites — load and error states > renders the read failure rather than an empty grid** — `src/features/sites/__tests__/Sites.unit.test.tsx`
  - assertion: TestingLibraryElementError: Unable to find an element with the text: server down. This could be because the text is broken up by multiple elements. In this case, you can provide a function for your text matcher to make your matcher more flexible.
  - expected: ``
  - actual: ``

### chat-drop.unit (2 failing cases in log)
- **reports a safe folder-read failure for Error: directory unreadable** — `src/features/skills/__tests__/chat-drop.unit.test.tsx`
  - assertion: AssertionError: expected "vi.fn()" to be called once with arguments: [ 'directory unreadable' ]
  - expected: ``
  - actual: ``
- **reports a safe folder-read failure for private driver payload** — `src/features/skills/__tests__/chat-drop.unit.test.tsx`
  - assertion: AssertionError: expected "vi.fn()" to be called once with arguments: [ 'Could not read skill folder.' ]
  - expected: ``
  - actual: ``

### skill-dialogs-and-row.unit (1 failing cases in log)
- **SkillInstallConfirmation > a failed skill drop is a compact alert that keyboard users can dismiss** — `src/features/skills/__tests__/skill-dialogs-and-row.unit.test.tsx`
  - assertion: TestingLibraryElementError: Unable to find role="alert"
  - expected: ``
  - actual: ``

### use-skill-files.hooks.unit (3 failing cases in log)
- **useSkillFiles > translates loading and non-Error fallbacks and exposes copyable file-read details** — `src/features/skills/__tests__/use-skill-files.hooks.unit.test.ts`
  - assertion: AssertionError: expected 'failed to load package files (error E…' to be 'No se pudieron cargar los archivos de…' // Object.is equality
  - expected: ``
  - actual: ``
- **useSkillFiles > shows failures with no files or selected content** — `src/features/skills/__tests__/use-skill-files.hooks.unit.test.ts`
  - assertion: AssertionError: expected { …(2) } to deeply equal { text: 'Permission denied', …(1) }
  - expected: `-   "text": "Permission denied",`
  - actual: `+   "text": "failed to load package files (error ERR-0000-0000-0000-0000)",`
- **useSkillFiles > shows a readable fallback when the file reader rejects without an Error** — `src/features/skills/__tests__/use-skill-files.hooks.unit.test.ts`
  - assertion: AssertionError: expected { …(2) } to deeply equal { …(2) }
  - expected: `-   "text": "Could not load skill files.",`
  - actual: `+   "text": "failed to load package files (error ERR-0000-0000-0000-0000)",`

### Storage.unit (1 failing cases in log)
- **reports a failed storage read with safe copy and diagnostic class rather than the raw message** — `src/features/storage/__tests__/Storage.unit.test.tsx`
  - assertion: TestingLibraryElementError: Unable to find an element with the text: The storage request could not finish. Try again.. This could be because the text is broken up by multiple elements. In this case, you can provide a function for your text matcher to make your matcher more flexible.
  - expected: ``
  - actual: ``

### workspace/rules.unit (1 failing cases in log)
- **describeApiError > a non-ApiError value falls through to the shared default** — `src/features/workspace/__tests__/rules.unit.test.ts`
  - assertion: AssertionError: expected 'fallback' to be 'plain' // Object.is equality
  - expected: ``
  - actual: ``

### assistant-transport.ag-ui.approvals.unit (1 failing cases in log)
- **admin AG-UI approvals (P6-T2.T step 4, P6-T4.T Approvals gate) > an expired resume shows the plain refusal once** — `src/lib/__tests__/assistant-transport.ag-ui.approvals.unit.test.ts`
  - assertion: AssertionError: expected [ { isError: true, …(1) }, …(1) ] to deeply equal [ { isError: true, …(1) }, …(1) ]
  - expected: `-         "text": "Answer not sent.", -         "text": "Answer not sent.",`
  - actual: `+         "text": "This request expired. Ask again.", +         "text": "This request expired. Ask again.",`

### assistant-transport.ag-ui.unit (6 failing cases in log)
- **startAgUiRun — request shape > a non-ok response throws in @ag-ui/client's own 'HTTP <status>: <body>' format** — `src/lib/__tests__/assistant-transport.ag-ui.unit.test.ts`
  - assertion: AssertionError: expected Error: The assistant connection stopped. … { status: … } to have property "message" with value StringMatching{…}
  - expected: ``
  - actual: ``
- **startAgUiRun — request shape > a network-level fetch rejection is rethrown as an Error** — `src/lib/__tests__/assistant-transport.ag-ui.unit.test.ts`
  - assertion: AssertionError: expected Error: The assistant connection stopped. … to have property "message" with value StringMatching{…}
  - expected: ``
  - actual: ``
- **startAgUiRun — request shape > a network-level fetch rejection with a non-Error value is wrapped in a real Error** — `src/lib/__tests__/assistant-transport.ag-ui.unit.test.ts`
  - assertion: AssertionError: expected Error: The assistant connection stopped. … to have property "message" with value StringMatching{…}
  - expected: ``
  - actual: ``
- **startAgUiRun — request shape > a non-ok response with an empty body still carries the 'HTTP <status>: ' prefix with an empty detail** — `src/lib/__tests__/assistant-transport.ag-ui.unit.test.ts`
  - assertion: AssertionError: expected Error: The assistant connection stopped. … { status: … } to have property "message" with value StringMatching{…}
  - expected: ``
  - actual: ``
- **startAgUiRun — request shape > a non-ok response whose body stream errors while reading detail surfaces the raw read error unwrapped — @ag-ui/client does not status-wrap it** — `src/lib/__tests__/assistant-transport.ag-ui.unit.test.ts`
  - assertion: AssertionError: expected Error: The assistant connection stopped. … to have property "message" with value StringMatching{…}
  - expected: ``
  - actual: ``
- **startAgUiRun — SSE frame streaming end to end > a transport failure after the run started reports the error AND still hands onDone the events collected before it** — `src/lib/__tests__/assistant-transport.ag-ui.unit.test.ts`
  - assertion: AssertionError: expected [ Array(1) ] to deeply equal [ StringMatching{…} ]
  - expected: `-   StringMatching /^The agent run stream stopped with an error \(/,`
  - actual: `+   "The assistant connection stopped. Send the message again. (error ERR-0000-0000-0000-0000)",`

### assistant-transport.run-death.unit (3 failing cases in log)
- **terminalOutcomeNotice > a failed end payload names the status and the real exit code** — `src/lib/__tests__/assistant-transport.run-death.unit.test.ts`
  - assertion: AssertionError: expected 'Check what finished before trying aga…' to contain 'exit code 1'
  - expected: ``
  - actual: ``
- **terminalOutcomeNotice > a canceled end payload is labelled as a cancellation, not a failure** — `src/lib/__tests__/assistant-transport.run-death.unit.test.ts`
  - assertion: AssertionError: expected 'Any changes already made are still in…' to contain 'signal SIGTERM'
  - expected: ``
  - actual: ``
- **terminalOutcomeNotice > a resumable failure says so, so the operator knows a retry can recover the session** — `src/lib/__tests__/assistant-transport.run-death.unit.test.ts`
  - assertion: AssertionError: expected 'Check what finished before asking the…' to contain 'resumable yes'
  - expected: ``
  - actual: ``

### assistant-transport.run-status.unit (2 failing cases in log)
- **subscribeToRun — saved terminal state owns settlement > a failed end frame reads the saved failure and reports onError BEFORE settling legacy handlers** — `src/lib/__tests__/assistant-transport.run-status.unit.test.ts`
  - assertion: AssertionError: expected '[{"kind":"status","label":"Run failed…' to contain 'exit code 1'
  - expected: ``
  - actual: ``
- **what the server's saved outcome displays (real useConversation, no mocks on the status path) > the saved failure's own diagnostic survives checkpoint and completion, so the row explains itself** — `src/lib/__tests__/assistant-transport.run-status.unit.test.ts`
  - assertion: AssertionError: expected '[{"kind":"status","label":"Run failed…' to contain 'exit code 1'
  - expected: ``
  - actual: ``

### settings-events.unit (1 failing cases in log)
- **subscribeToSettingsChanges > an EventSource constructor failure (e.g. an unsupported host) returns a no-op disposer instead of throwing** — `src/lib/__tests__/settings-events.unit.test.ts`
  - assertion: AssertionError: expected "warn" to be called with arguments: [ …(2) ]
  - expected: `-   "[admin] settings change feed unavailable", -   Any<DOMException>,`
  - actual: `+   "[admin] Could not start the settings change feed. (error ERR-0000-0000-0000-0000)",`

### widget-embed-extension.hooks.unit (1 failing cases in log)
- **useWidgetEmbedNodeView — Change dialog and Remove > a failed onCreateNew alerts the describable error and leaves the node and dialog untouched** — `src/lib/__tests__/widget-embed-extension.hooks.unit.test.ts`
  - assertion: AssertionError: expected "bound " to be called with arguments: [ 'title already taken' ]
  - expected: `-   "title already taken",`
  - actual: `+   "failed to create widget",`

### widget-embed-extension.unit (1 failing cases in log)
- **WidgetEmbedNodeView > a failed create-new in the Change dialog alerts the describable error rather than updating anything** — `src/lib/__tests__/widget-embed-extension.unit.test.tsx`
  - assertion: AssertionError: expected "bound " to be called with arguments: [ 'title already taken' ]
  - expected: `-   "title already taken",`
  - actual: `+   "failed to create widget",`

### site-assistant-transport.ag-ui (2 failing cases in log)
- **React transport: malformed envelopes and body I/O settle once with private evidence** — `apps/site-chat/src/__tests__/site-assistant-transport.ag-ui.test.ts:326:25`
  - assertion: 'match',
  - expected: `/HTTP 504/,`
  - actual: `"Couldn't get an answer: Could not start the assistant response. Send the message again. (error ERR-0000-0000-0000-0000). Try again.",`
- **vanilla host: malformed envelopes and body I/O settle once with private evidence** — `apps/site-chat/src/__tests__/site-assistant-transport.ag-ui.test.ts:326:25`
  - assertion: 'match',
  - expected: `/HTTP 504/,`
  - actual: `"Couldn't get an answer: Could not start the assistant response. Send the message again. (error ERR-0000-0000-0000-0000). Try again.",`

### site-assistant-transport (3 failing cases in log)
- **words a fetch network failure as an unreachable site** — `apps/site-chat/src/__tests__/site-assistant-transport.test.ts:840:14`
  - assertion: 'deepStrictEqual',
  - expected: `[ "Couldn't get an answer: couldn't reach the site. Try again." ],`
  - actual: `[ "Couldn't get an answer: Could not start the assistant response. Send the message again. (error ERR-0000-0000-0000-0000). Try again." ],`
- **React transport: malformed envelopes and body I/O settle once with private evidence** — `apps/site-chat/src/__tests__/site-assistant-transport.test.ts:957:21`
  - assertion: 'match',
  - expected: `/HTTP 504/,`
  - actual: `"Couldn't get an answer: Could not start the assistant response. Send the message again. (error ERR-0000-0000-0000-0000). Try again.",`
- **vanilla host: malformed envelopes and body I/O settle once with private evidence** — `apps/site-chat/src/__tests__/site-assistant-transport.test.ts:957:21`
  - assertion: 'match',
  - expected: `/HTTP 504/,`
  - actual: `"Couldn't get an answer: Could not start the assistant response. Send the message again. (error ERR-0000-0000-0000-0000). Try again.",`

### ask-choice-typed-input.integration (1 failing cases in log)
- **typed MCP passes declared aliases but the gate refuses conflicting IDs and mixed select shapes** — `apps/website/src/assistant/__tests__/ask-choice-typed-input.integration.test.ts:183:12`
  - assertion: 'match',
  - expected: `/Conflicting.*id.*value/,`
  - actual: `'[{"type":"text","text":"The tool could not finish. Share the error reference with support. (error ERR-0000-0000-0000-0000)"}]',`

### batch-tool-inputs (1 failing cases in log)
- **local theme asset plans report a refused item in its own result, keep the other items' effects and accept a valid retry** — `apps/website/src/assistant/__tests__/batch-tool-inputs.test.ts:341:10`
  - assertion: 'match',
  - expected: `/matches a denied filename pattern/,`
  - actual: `'This change could not be applied. Check the file and try again. (error ERR-0000-0000-0000-0000)',`

### delegated-tool-error-disclosure (1 failing cases in log)
- **ROUTE: a failure the redaction layer already ID-tagged keeps its 422 TOOL_EXECUTION_FAILED** — `apps/website/src/assistant/__tests__/delegated-tool-error-disclosure.test.ts:162:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ ok: false, error: { code: 'TOOL_EXECUTION_FAILED', message: 'Error ERR-AAAA-1111-BBBB-2222: upstream returned 502' } },`
  - actual: `{ ok: false, error: { code: 'TOOL_EXECUTION_FAILED', message: 'Error ERR-AAAA-1111-BBBB-2222: upstream returned 502', requestId: 'ERR-AAAA-1111-BBBB-2222' } },`

### theme-list-files-malformed-input-status.integration (3 failing cases in log)
- **theme_list_files called with themeId missing entirely is also a 400 BAD_REQUEST, not a 500** — `apps/website/src/assistant/__tests__/theme-list-files-malformed-input-status.integration.test.ts:98:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ ok: false, error: { code: 'BAD_REQUEST', message: "'themeId' (non-empty string) is required" } },`
  - actual: `{ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid command arguments. Resend the corrected input shown in the command contract.', details: [Object] } },`
- **the mounted HTTP adapter returns 200 for a repaired alias and 400 for malformed, missing and unknown theme ids** — `apps/website/src/assistant/__tests__/theme-list-files-malformed-input-status.integration.test.ts:185:21`
  - assertion: 'strictEqual',
  - expected: `"'themeId' (non-empty string) is required",`
  - actual: `'Invalid command arguments. Resend the corrected input shown in the command contract.',`
- **theme_list_files without themeId, through the gateway that holds the registry, says which tool lists themes** — `apps/website/src/assistant/__tests__/theme-list-files-malformed-input-status.integration.test.ts:205:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ ok: false, error: { code: 'BAD_REQUEST', message: "'themeId' (non-empty string) is required List valid values for `themeId` with content_read.theme." } },`
  - actual: `{ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid command arguments. Resend the corrected input shown in the command contract.', details: [Object] } },`

### serve-export-teardown.integration (2 failing cases in log)
- **export: a composition failure after the boot closes the store** — `apps/website/src/cli/__tests__/integration/serve-export-teardown.integration.test.ts:126:3`
  - assertion: 'rejects',
  - expected: `/publish_trust_revocations/,`
  - actual: `Error: Publish trust revocations could not be read during startup. (error ERR-0000-0000-0000-0000)`
- **serve: a composition failure after the boot closes the store** — `apps/website/src/cli/__tests__/integration/serve-export-teardown.integration.test.ts:138:3`
  - assertion: 'rejects',
  - expected: `/publish_trust_revocations/,`
  - actual: `Error: Publish trust revocations could not be read during startup. (error ERR-0000-0000-0000-0000)`

### layout-b-memory.integration (2 failing cases in log)
- **a failed sibling migration logs its workspace, redacts the cause and continues with healthy siblings** — `apps/website/src/features/agent-plugins/__tests__/integration/layout-b-memory.integration.test.ts:323:10`
  - assertion: 'strictEqual',
  - expected: `1,`
  - actual: `0,`
- **invalid legacy workspace diagnostics are redacted without blocking active migration** — `apps/website/src/features/agent-plugins/__tests__/integration/layout-b-memory.integration.test.ts:368:12`
  - assertion: 'match',
  - expected: `/invalid legacy workspace folder legacy-bad.*workspace context/,`
  - actual: `'[agent-plugins:migration-failed] A legacy workspace folder could not be opened. (error ERR-0000-0000-0000-0000) [agent-plugins:migration-complete] /tmp/plugin-layout-b-JKCmt8/ws/workspace-local',`

### federate-mcp.unit (4 failing cases in log)
- **provisionAgentPluginMcpServers: a per-server existence-read rejection is reported and does not abort the remaining servers** — `apps/website/src/features/agent-plugins/__tests__/unit/federate-mcp.unit.test.ts:528:10`
  - assertion: 'match',
  - expected: `/transient lookup failure/,`
  - actual: `'the MCP server row could not be saved (Error)',`
- **provisioning reports created, recognized, adopted, refused, and failed servers independently** — `apps/website/src/features/agent-plugins/__tests__/unit/federate-mcp.unit.test.ts:556:10`
  - assertion: 'strictEqual',
  - expected: `'write unavailable',`
  - actual: `'the MCP server row could not be saved (Error)',`
- **provisioning isolates adoption write failure (object) and continues** — `apps/website/src/features/agent-plugins/__tests__/unit/federate-mcp.unit.test.ts:560:24`
  - assertion: 'deepStrictEqual',
  - expected: `[`
  - actual: `[ { serverKey: 'existing', reason: 'the MCP server row could not be saved (Error)' } ],`
- **provisioning isolates adoption write failure (string) and continues** — `apps/website/src/features/agent-plugins/__tests__/unit/federate-mcp.unit.test.ts:573:12`
  - assertion: 'deepStrictEqual',
  - expected: `[ { serverKey: 'existing', reason: 'adoption unavailable', error: 'adoption unavailable' } ],`
  - actual: `[ { serverKey: 'existing', reason: 'the MCP server row could not be saved (string)' } ],`

### publish-agent-tools.unit (2 failing cases in log)
- **provider rejection: an actionable message is returned, never a raw response body or the credential** — `apps/website/src/features/deployments/__tests__/publish-agent-tools.unit.test.ts:1039:10`
  - assertion: 'match',
  - expected: `/403/,`
  - actual: `'The hosting provider could not publish the site. Check its dashboard before publishing again. (error ERR-0000-0000-0000-0000)',`
- **provider rejection ALSO emits a failed-state outcome surface carrying the SAME actionable message the model got, never the credential** — `apps/website/src/features/deployments/__tests__/publish-agent-tools.unit.test.ts:1168:10`
  - assertion: 'match',
  - expected: `/insufficient scope/,`
  - actual: ``<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'">\n<title>Publish failed</title>\n<style>\n:root {\n  --jini-mcpui-b`

### adapter.provider-errors.unit (3 failing cases in log)
- **provider Error messages redact the resolved token before crossing the publish boundary** — `apps/website/src/features/deployments/static-publish/__tests__/adapter.provider-errors.unit.test.ts:52:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ ok: false, code: 'PROVIDER_ERROR', message: 'provider refused ***; retry [REDACTED:exact_secret]' },`
  - actual: `{ ok: false, code: 'PROVIDER_ERROR', message: 'The hosting provider could not publish the site. Check its dashboard before publishing again. (error ERR-0000-0000-0000-0000)' },`
- **provider DeployError messages redact the resolved token before crossing the publish boundary** — `apps/website/src/features/deployments/static-publish/__tests__/adapter.provider-errors.unit.test.ts:52:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ ok: false, code: 'PROVIDER_ERROR', message: 'provider refused ***; retry [REDACTED:exact_secret]' },`
  - actual: `{ ok: false, code: 'PROVIDER_ERROR', message: 'The hosting provider could not publish the site. Check its dashboard before publishing again. (error ERR-0000-0000-0000-0000)' },`
- **provider errors redact both declared credential secrets, including repeated occurrences** — `apps/website/src/features/deployments/static-publish/__tests__/adapter.provider-errors.unit.test.ts:89:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ ok: false, code: 'PROVIDER_ERROR', message: 'provider refused [REDACTED:exact_secret]; secondary [REDACTED:exact_secret]; retry [REDACTED:exact_secret]' },`
  - actual: `{ ok: false, code: 'PROVIDER_ERROR', message: 'The hosting provider could not publish the site. Check its dashboard before publishing again. (error ERR-0000-0000-0000-0000)' },`

### adapter.unit (3 failing cases in log)
- **publishStaticSite: a credentialSource.resolve() that THROWS (a genuine decrypt failure, not merely 'not configured') is caught, not left to escape as an uncaught exception** — `apps/website/src/features/deployments/static-publish/__tests__/adapter.unit.test.ts:628:10`
  - assertion: 'match',
  - expected: `/bad AAD/,`
  - actual: `"The saved publishing credential could not be read. (error ERR-0000-0000-0000-0000) If no key is saved for this site, call credential_copy_from_project FIRST to choose from Shared Keys or keys saved on other sites; the picker includes 'Enter a new key'. Call credential_save directly only if credential_copy_from_project is unavailable. Never ask the person to create a token before showing the picke`
- **publishStaticSite: a form receiver that cannot be prepared stops the publish; a prepared one saves its key at the published URL, and a failed save only warns** — `apps/website/src/features/deployments/static-publish/__tests__/adapter.unit.test.ts:875:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ ok: false, code: 'EXPORT_FAILED', message: "form submissions could not be prepared: relay is offline. Check the site's forms, then publish again." },`
  - actual: `{ ok: false, code: 'EXPORT_FAILED', message: "Could not prepare form submissions. Check the site's forms, then publish again. (error ERR-0000-0000-0000-0000)" },`
- **publishStaticSite: a provider's failed status is refused, never a published outcome** — `apps/website/src/features/deployments/static-publish/__tests__/adapter.unit.test.ts:927:10`
  - assertion: 'match',
  - expected: `/Build failed/,`
  - actual: `'Publishing to s3-compatible failed. Check the provider dashboard before publishing again. Deployment ID: dpl_failed. (error ERR-0000-0000-0000-0000)',`

### domain-publish-tool.unit (1 failing cases in log)
- **a provider failure after approval reports published:false with the failure outcome** — `apps/website/src/features/deployments/static-publish/__tests__/domain-publish-tool.unit.test.ts:199:12`
  - assertion: 'match',
  - expected: `/provider refused the upload/,`
  - actual: `'The hosting provider could not publish the site. Check its dashboard before publishing again. (error ERR-0000-0000-0000-0000)',`

### publish-operation.unit (1 failing cases in log)
- **a refused publish is one site.publish operation labelled by target and failure code** — `apps/website/src/features/deployments/static-publish/__tests__/publish-operation.unit.test.ts:23:10`
  - assertion: 'deepStrictEqual',
  - expected: `[ 'start:site.publish:{"publish.target":"cloudflare-pages"}', 'end:INVALID_CONFIG:true' ],`
  - actual: `[ 'start:site.publish:{"publish.target":"unknown"}', 'end:INVALID_CONFIG:true' ],`

### publish-run.unit (6 failing cases in log)
- **a registry reload failure logs a sanitized warning and preserves outcome-only history** — `apps/website/src/features/deployments/static-publish/__tests__/publish-run.unit.test.ts:278:10`
  - assertion: 'deepStrictEqual',
  - expected: `[ [ '[static-publish] destination registry reload failed; recording outcome only' ] ],`
  - actual: `[ [ "[plugin-runtime] Could not initialize bundled plugin 'charts-recharts'. (error ERR-0000-0000-0000-0000)" ], [ '[static-publish] destination registry reload failed; recording outcome only' ] ],`
- **an unexpected publish failure settles the run with its error and permits the next run** — `apps/website/src/features/deployments/static-publish/__tests__/publish-run.unit.test.ts:310:5`
  - assertion: 'rejects',
  - expected: `{ message: 'run ID generation failed' },`
  - actual: `Error: The publish job could not finish. Check the site before publishing again. (error ERR-0000-0000-0000-0000)`
- **an unexpected non-Error publish failure settles the run with its string form and is reported through the snapshot** — `apps/website/src/features/deployments/static-publish/__tests__/publish-run.unit.test.ts:385:3`
  - assertion: 'rejects',
  - expected: `{ message: 'opaque failure value' },`
  - actual: `Error: The publish job could not finish. Check the site before publishing again. (error ERR-0000-0000-0000-0000)`
- **a returned provider build failure leaves the job failed and writes no publish history** — `apps/website/src/features/deployments/static-publish/__tests__/publish-run.unit.test.ts:421:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ ok: false, code: 'PROVIDER_ERROR', message: 'Vercel build failed. Deployment ID: dpl_failed; provider status: ERROR. Check the Vercel dashboard before publishing again.' },`
  - actual: `{ ok: false, code: 'PROVIDER_ERROR', message: 'Publishing to vercel failed. Check the provider dashboard before publishing again. Deployment ID: dpl_failed. (error ERR-0000-0000-0000-0000)' },`
- **a thrown provider build failure leaves the job failed and writes no publish history** — `apps/website/src/features/deployments/static-publish/__tests__/publish-run.unit.test.ts:421:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ ok: false, code: 'PROVIDER_ERROR', message: 'Vercel build failed. Deployment ID: dpl_failed; provider status: ERROR. Check the Vercel dashboard before publishing again.' },`
  - actual: `{ ok: false, code: 'PROVIDER_ERROR', message: 'The hosting provider could not publish the site. Check its dashboard before publishing again. (error ERR-0000-0000-0000-0000)' },`
- **an unexpected manual publish failure never exposes secret shapes in its polled snapshot** — `apps/website/src/features/deployments/static-publish/__tests__/publish-run.unit.test.ts:435:12`
  - assertion: 'match',
  - expected: `/operation id failed/,`
  - actual: `'The publish job could not finish. Check the site before publishing again. (error ERR-0000-0000-0000-0000)',`

### copy-tool (1 failing cases in log)
- **safe fetch refusals propagate in caller-safe form without writing** — `apps/website/src/features/fs-files/__tests__/copy-tool.test.ts:106:10`
  - assertion: '==',
  - expected: `true,`
  - actual: `false,`

### import-video-conversion-wiring (1 failing cases in log)
- **the production note sink logs the plain sentence and hands the raw cause over separately** — `apps/website/src/features/media-import/__tests__/import-video-conversion-wiring.test.ts:117:17`
  - assertion: 'deepStrictEqual',
  - expected: `[`
  - actual: `[ { line: '[media-import] The video was saved as uploaded, but a web-playable copy could not be made. (error ERR-0000-0000-0000-0000)', cause: 'Error' } ],`

### navigation/publish-content.characterization (1 failing cases in log)
- **apply(): exact blocked text, stale version is a conflict, unwired throws naming the port** — `apps/website/src/features/navigation/__tests__/publish-content.characterization.test.ts:116:3`
  - assertion: 'rejects',
  - expected: ``
  - actual: `PublishContentApplyRowError: This item could not be applied. Check its requirements on the destination.`

### http-error-responses.cutover (3 failing cases in log)
- **a host-used version conflict keeps its flat 409 shape** — `apps/website/src/features/newsletter/__tests__/http-error-responses.cutover.test.ts:31:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 409, body: { error: 'stale campaign', code: 'NEWSLETTER_CONFLICT', details: [Object] } },`
  - actual: `{ status: 409, body: { error: 'The newsletter record changed. Refresh it before trying again. (error ERR-0000-0000-0000-0000)', code: 'NEWSLETTER_CONFLICT', details: [Object] } },`
- **host-used validation, not-editable and forbidden errors keep their status and code** — `apps/website/src/features/newsletter/__tests__/http-error-responses.cutover.test.ts:38:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 400, body: { error: 'bad subject', code: 'NEWSLETTER_VALIDATION_ERROR', details: [Object] } },`
  - actual: `{ status: 400, body: { error: 'Check the newsletter settings and try again. (error ERR-0000-0000-0000-0000)', code: 'NEWSLETTER_VALIDATION_ERROR', details: [Object] } },`
- **unknown failure is left to the route failure reporter** — `apps/website/src/features/newsletter/__tests__/http-error-responses.cutover.test.ts:78:10`
  - assertion: 'strictEqual',
  - expected: `1,`
  - actual: `2,`

### html-undo.integration (1 failing cases in log)
- **mounted admin revert: force on a stale page-html change is 403 with plain recovery words and keeps the newer HTML** — `apps/website/src/features/pages/__tests__/html-undo.integration.test.ts:407:10`
  - assertion: 'match',
  - expected: `/can't be forced back over a newer version/,`
  - actual: `'You cannot force this revert. Keep the newer version and edit it again if needed. (error ERR-7E57-0000-0000-0000)',`

### tool-registrations.optimistic-concurrency (1 failing cases in log)
- **a malformed expectedVersion reaches the model as a DIFFERENT, shape-flavoured BAD_REQUEST — the two are tellable apart** — `apps/website/src/features/post/__tests__/tool-registrations.optimistic-concurrency.test.ts:309:10`
  - assertion: '==',
  - expected: `true,`
  - actual: `false,`

### apply-loop.characterization (6 failing cases in log)
- **a failure that is not an Error is recorded with the fixed summary and rethrown as it was** — `apps/website/src/features/publish-content/__tests__/apply-loop.characterization.test.ts:152:10`
  - assertion: 'strictEqual',
  - expected: `'unknown apply failure',`
  - actual: `'The publish run stopped. Check which items were saved before trying again. (error ERR-0000-0000-0000-0000)',`
- **a post-style conflict named by the handler downgrades the row with the prefixed reason** — `apps/website/src/features/publish-content/__tests__/apply-loop.characterization.test.ts:169:10`
  - assertion: 'deepStrictEqual',
  - expected: `[ 'conflict', false, "thing 'a' changed on the destination during apply: version moved" ],`
  - actual: `[ 'conflict', false, 'The destination item changed during publishing. Refresh the plan before applying again. (error ERR-0000-0000-0000-0000)' ],`
- **repointing skips every id this run wrote, reports a whole-handler failure in words, and leaves rows that never retired alone** — `apps/website/src/features/publish-content/__tests__/apply-loop.characterization.test.ts:255:10`
  - assertion: 'deepStrictEqual',
  - expected: `[ 'Thing links were not updated: port not wired' ],`
  - actual: `[ 'Thing links were not updated. (error ERR-0000-0000-0000-0000)' ],`
- **verification skips rows that ended blocked or conflict and words a failing check** — `apps/website/src/features/publish-content/__tests__/apply-loop.characterization.test.ts:265:10`
  - assertion: 'deepStrictEqual',
  - expected: `[ 'Thing could not be checked after publishing: not servable' ],`
  - actual: `[ 'Thing could not be checked after publishing. (error ERR-0000-0000-0000-0000)' ],`
- **send by hand: a failure rolls back files last first, keeps the raw error, and records what may remain** — `apps/website/src/features/publish-content/__tests__/apply-loop.characterization.test.ts:365:12`
  - assertion: 'deepStrictEqual',
  - expected: `[ [ 'raw-file', 'blocked', false, 'row write failed' ], [ 'raw-row', 'blocked', false, 'row write failed' ] ],`
  - actual: `[ [ 'raw-file', 'blocked', false, 'This send was rolled back. Review the current content before publishing again. (error ERR-0000-0000-0000-0000)' ], [ 'raw-row', 'blocked', false, 'This send was rolled back. Review the current content before publishing again. (error ERR-0000-0000-0000-0000)' ] ],`
- **send by hand: a file rollback that throws a non-Error is recorded with the fixed words** — `apps/website/src/features/publish-content/__tests__/apply-loop.characterization.test.ts:382:10`
  - assertion: 'deepStrictEqual',
  - expected: `[ 'A file could not be rolled back.' ],`
  - actual: `[ 'A file could not be rolled back. Check the destination file before publishing again. (error ERR-0000-0000-0000-0000)' ],`

### apply-loop (4 failing cases in log)
- **a baseline failure after the content command durably records the landed item and exact retry key** — `apps/website/src/features/publish-content/__tests__/apply-loop.test.ts:926:10`
  - assertion: 'match',
  - expected: `/simulated baseline write failure/,`
  - actual: `'The publish run stopped. Check which items were saved before trying again. (error ERR-0000-0000-0000-0000)',`
- **a media row blocked at apply time downgrades that ONE row and the rest of the run still applies** — `apps/website/src/features/publish-content/__tests__/apply-loop.test.ts:1113:10`
  - assertion: 'strictEqual',
  - expected: `"media 'vanishing-photo' cannot be applied — required blob '86d9075d85c1cce55da0605a557dceaea6c27f18df8702ce86accccce8a41aa9' was never received by this destination",`
  - actual: `'This item could not be applied. Check its requirements on the destination. (error ERR-0000-0000-0000-0000)',`
- **a write refused permission blocks that ONE row with the refusal as its reason; the rest of the run applies** — `apps/website/src/features/publish-content/__tests__/apply-loop.test.ts:1315:10`
  - assertion: 'deepStrictEqual',
  - expected: `[ [ 'media', 'blocked', "principal 'operator-principal-executing' is not authorized for 'content.write' (this publishing grant does not cover 'media')" ], [ 'post', 'created', null ] ],`
  - actual: `[ [ 'media', 'blocked', 'The publishing account does not have permission to write this item. (error ERR-0000-0000-0000-0000)' ], [ 'post', 'created', null ] ],`
- **R5: a whole-handler repoint failure is reported in menuLinksNotUpdated and never fails the run** — `apps/website/src/features/publish-content/__tests__/apply-loop.test.ts:1635:10`
  - assertion: 'strictEqual',
  - expected: `'Menu links were not updated: publish-content: menu.repointReferences() requires PublishContentDeps.ports.menu.repo, .changeSets, .authorize and .outbox — wire them from the real apply-loop composition root (features/publish-content/apply-loop.ts).',`
  - actual: `'Menu links were not updated. (error ERR-0000-0000-0000-0000)',`

### peer-transport (1 failing cases in log)
- **a throwing history store preserves the successful remote apply and logs no error payload** — `apps/website/src/features/publish-content/__tests__/peer-transport.test.ts:762:10`
  - assertion: 'strictEqual',
  - expected: `'[publish-content] destination history write failed after remote apply',`
  - actual: `'[publish-content] Content was published, but destination history could not be saved. (error ERR-0000-0000-0000-0000)',`

### repo-handler.characterization (1 failing cases in log)
- **conflictError builds the CAS conflict and the mapped conflict class's conflict** — `apps/website/src/features/publish-content/__tests__/repo-handler.characterization.test.ts:184:3`
  - assertion: 'rejects',
  - expected: ``
  - actual: `PublishContentApplyRowError: widget 'w1' changed on the destination during apply: refresh the plan before applying again`

### redirects/publish-content.characterization (1 failing cases in log)
- **apply(): exact blocked text; unwired throws naming the port** — `apps/website/src/features/redirects/__tests__/publish-content.characterization.test.ts:172:3`
  - assertion: 'rejects',
  - expected: ``
  - actual: `PublishContentApplyRowError: This item could not be applied. Check its requirements on the destination.`

### redirects/publish-content (1 failing cases in log)
- **apply() accepts an allowlisted external destination and refuses lookalike hosts without writing** — `apps/website/src/features/redirects/__tests__/publish-content.test.ts:321:14`
  - assertion: 'strictEqual',
  - expected: `"toTarget 'https://evil-partner.example/landing' is not an allowed redirect destination",`
  - actual: `'This item could not be applied. Check its requirements on the destination.',`

### import-failures.integration (1 failing cases in log)
- **in-flight import rejects another operation, then releases its lane on verification failure** — `apps/website/src/features/site-backup/__tests__/import-failures.integration.test.ts:103:10`
  - assertion: 'strictEqual',
  - expected: `'Archive verification failed. No site was created.',`
  - actual: `'Archive verification failed. No site was created. (error ERR-0000-0000-0000-0000)',`

### import-registry.unit (1 failing cases in log)
- **expiry keeps sweeping when one entry cannot be removed, names it in the log, and deletes nothing extra** — `apps/website/src/features/site-backup/__tests__/import-registry.unit.test.ts:229:10`
  - assertion: 'strictEqual',
  - expected: `'[site-backup] expire-import-payload',`
  - actual: `'Could not clear an expired import payload. (error ERR-0000-0000-0000-0000)',`

### share-snapshot-location.integration (3 failing cases in log)
- **the private snapshot folder is removed even when the capture fails** — `apps/website/src/features/site-backup/__tests__/share-snapshot-location.integration.test.ts:74:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ ok: false, message: 'the database snapshot failed; nothing was backed up' },`
  - actual: `{ ok: false, message: 'the database snapshot failed; nothing was backed up (error ERR-0000-0000-0000-0000)' },`
- **a missing snapshot root refuses with the caller-safe message and captures nothing** — `apps/website/src/features/site-backup/__tests__/share-snapshot-location.integration.test.ts:82:10`
  - assertion: 'strictEqual',
  - expected: `'the database snapshot failed; nothing was backed up',`
  - actual: `'the database snapshot failed; nothing was backed up (error ERR-0000-0000-0000-0000)',`
- **an injected owned snapshot scope removes partial files when capture fails** — `apps/website/src/features/site-backup/__tests__/share-snapshot-location.integration.test.ts:127:10`
  - assertion: 'strictEqual',
  - expected: `'the database snapshot failed; nothing was backed up',`
  - actual: `'the database snapshot failed; nothing was backed up (error ERR-0000-0000-0000-0000)',`

### sources.unit (2 failing cases in log)
- **a snapshot capture failure returns a safe message and a separate diagnostic code** — `apps/website/src/features/site-backup/__tests__/sources.unit.test.ts:325:12`
  - assertion: 'strictEqual',
  - expected: `'the database snapshot failed; nothing was backed up',`
  - actual: `'the database snapshot failed; nothing was backed up (error ERR-0000-0000-0000-0000)',`
- **an unreadable snapshot artifact is removed even on failure; failed cleanup stays caller-safe** — `apps/website/src/features/site-backup/__tests__/sources.unit.test.ts:342:12`
  - assertion: 'strictEqual',
  - expected: `'the database snapshot could not be read back; nothing was backed up',`
  - actual: `'the database snapshot could not be read back; nothing was backed up (error ERR-0000-0000-0000-0000)',`

### static-copy.unit (1 failing cases in log)
- **no renderable server omits static_site and records why without blocking backup** — `apps/website/src/features/site-backup/__tests__/static-copy.unit.test.ts:114:10`
  - assertion: 'match',
  - expected: `/Server unavailable/,`
  - actual: `'Could not render the complete static copy. (error ERR-0000-0000-0000-0000)',`

### site-exporter (2 failing cases in log)
- **exportSite: network failures are isolated to affected routes/assets and close the server** — `apps/website/src/features/site-export/__tests__/site-exporter.test.ts:1473:56`
  - assertion: 'match',
  - expected: `/transport canary/,`
  - actual: `'GET http://127.0.0.1:43210/welcome failed: Could not read or write an export resource. Check the site and the output directory, then try the export again.',`
- **exportSite: body failures are isolated to affected routes/assets and close the server** — `apps/website/src/features/site-export/__tests__/site-exporter.test.ts:1473:56`
  - assertion: 'match',
  - expected: `/body canary/,`
  - actual: `'GET http://127.0.0.1:43210/welcome failed: Could not read or write an export resource. Check the site and the output directory, then try the export again.',`

### apply-tool (2 failing cases in log)
- **a partially landed deployment is rolled back by the supervisor without claiming a successful update** — `apps/website/src/features/site-update/__tests__/apply-tool.test.ts:180:10`
  - assertion: 'strictEqual',
  - expected: `'ERR-FAKE-0000-0000-0001: The deploy failed (The new version did not land.), so the site was rolled back to 1.2.0.',`
  - actual: `'ERR-FAKE-0000-0000-0001: The deploy failed, so the site was rolled back to 1.2.0.',`
- **a blocked migration check is reported and the deploy is never started** — `apps/website/src/features/site-update/__tests__/apply-tool.test.ts:206:10`
  - assertion: 'match',
  - expected: `/Two database changes are still pending/,`
  - actual: `'ERR-FAKE-0000-0000-0001: The database is not ready for this update. Check migration readiness before trying again.',`

### theme-edit-batch-same-file (3 failing cases in log)
- **a foreign write right after item 1 committed: item 2 is refused as stale, item 1 stays applied, the foreign bytes survive** — `apps/website/src/features/theme/__tests__/theme-edit-batch-same-file.test.ts:72:10`
  - assertion: 'deepStrictEqual',
  - expected: `[ { index: 0, ok: true, result: [Object] }, { index: 1, ok: false, error: 'This theme file changed after it was read. Read it again and retry; this change was not applied.' } ],`
  - actual: `[ { index: 0, ok: true, result: [Object] }, { index: 1, ok: false, error: 'This change could not be applied. Check the file and try again. (error ERR-0000-0000-0000-0000)' } ],`
- **a foreign write after item 2 was pinned and before its write: item 2 is refused, nothing of the foreign write is lost** — `apps/website/src/features/theme/__tests__/theme-edit-batch-same-file.test.ts:80:10`
  - assertion: 'deepStrictEqual',
  - expected: `[ [ true, undefined ], [ false, 'This theme file changed after it was read. Read it again and retry; this change was not applied.' ] ],`
  - actual: `[ [ true, undefined ], [ false, 'This change could not be applied. Check the file and try again. (error ERR-0000-0000-0000-0000)' ] ],`
- **a foreign write while item 2 prepares: item 1 refuses with the same sentence, item 2 is skipped, nothing is written** — `apps/website/src/features/theme/__tests__/theme-edit-batch-same-file.test.ts:90:10`
  - assertion: 'deepStrictEqual',
  - expected: `[ [ false, 'This theme file changed after it was read. Read it again and retry; this change was not applied.' ], [ false, 'Skipped: an earlier change to this file in the same call failed.' ] ],`
  - actual: `[ [ false, 'This change could not be applied. Check the file and try again. (error ERR-0000-0000-0000-0000)' ], [ false, 'Skipped: an earlier change to this file in the same call failed.' ] ],`

### directory-adapter (3 failing cases in log)
- **unhideIfRemoveThrows reports the rollback error once and preserves the remove error** — `apps/website/src/features/trash/__tests__/directory-adapter.test.ts:305:10`
  - assertion: 'deepStrictEqual',
  - expected: `[ '[trash] Could not unhide the directory after a failed removal', 'Error' ],`
  - actual: `[ '[trash] Could not unhide the directory after a failed removal. (error ERR-0000-0000-0000-0000)', 'string' ],`
- **cross-filesystem refusal retains cause and restores the original directory mode** — ``
  - assertion: [Error: EACCES: permission denied, unlink '/tmp/tovu-directory-trash-VHlOkT/plugins/plugin-a/plugin.json'] { errno: -13, code: 'EACCES', syscall: 'unlink', path: '/tmp/tovu-directory-trash-VHlOkT/plugins/plugin-a/plugin.json' }
  - expected: ``
  - actual: ``
- **the host rollback reporter logs the unhide failure with the error redacted, never the raw object** — `apps/website/src/features/trash/__tests__/directory-adapter.test.ts:448:10`
  - assertion: 'strictEqual',
  - expected: `'[trash] Could not unhide the directory after a failed removal',`
  - actual: `'[trash] Could not unhide the directory after a failed removal. (error ERR-0000-0000-0000-0000)',`

### import-database.unit (3 failing cases in log)
- **the isolated worker's redacted diagnostic reaches server stderr without entering the public refusal** — `apps/website/src/platform/db/sqlite/__tests__/import-database.unit.test.ts:26:10`
  - assertion: 'match',
  - expected: `/Portable schema diagnostic \[REDACTED\]/,`
  - actual: `'[site-import] The database import helper reported a problem. (error ERR-0000-0000-0000-0000)\n[site-import] The database import helper reported a problem. (error ERR-0000-0000-0000-0000)\n[site-import] The database import helper reported a problem. (error ERR-0000-0000-0000-0000)\n[site-import] The database import helper reported a problem. (error ERR-0000-0000-0000-0000)\n',`
- **an uncaught import worker error is redacted before reaching server logs** — `apps/website/src/platform/db/sqlite/__tests__/import-database.unit.test.ts:36:10`
  - assertion: 'match',
  - expected: `/Archive failure \[REDACTED/,`
  - actual: `'[site-import] The database import helper reported a problem. (error ERR-0000-0000-0000-0000)\n[site-import] The database import helper reported a problem. (error ERR-0000-0000-0000-0000)\n[site-import] The database import helper reported a problem. (error ERR-0000-0000-0000-0000)\n[site-import] The database import helper reported a problem. (error ERR-0000-0000-0000-0000)\n[site-import] The datab`
- **worker stderr sanitizes complete lines across writes and flushes a bounded final line** — `apps/website/src/platform/db/sqlite/__tests__/import-database.unit.test.ts:43:10`
  - assertion: 'match',
  - expected: `/Warning: \[REDACTED/,`
  - actual: `'[site-import] The database import helper reported a problem. (error ERR-0000-0000-0000-0000)\n[site-import] The database import helper reported a problem. (error ERR-0000-0000-0000-0000)\n[site-import] The database import helper reported a problem. (error ERR-0000-0000-0000-0000)\n[site-import] The database import helper reported a problem. (error ERR-0000-0000-0000-0000)\n',`

### share-database.integration (2 failing cases in log)
- **plugin tables: a rejected declaration keeps a specific refusal without echoing its inner error** — `apps/website/src/platform/db/sqlite/__tests__/share-database.integration.test.ts:62:12`
  - assertion: 'strictEqual',
  - expected: `"Cannot build portable plugin schema for 'fixture': the bundled portable-data declaration could not be installed.",`
  - actual: `'Cannot build portable plugin schema. The bundled portable-data declaration could not be installed. (error ERR-0000-0000-0000-0000)',`
- **plugin schema failures keep kernel diagnostics private and log them with secrets redacted** — `apps/website/src/platform/db/sqlite/__tests__/share-database.integration.test.ts:62:12`
  - assertion: 'strictEqual',
  - expected: `"Cannot build portable plugin schema for 'fixture': the bundled portable-data declaration could not be installed.",`
  - actual: `'Cannot build portable plugin schema. The bundled portable-data declaration could not be installed. (error ERR-0000-0000-0000-0000)',`

### admin-external-mcp-oauth-routes (1 failing cases in log)
- **connecting a server that is not OAuth-authenticated is a 400 naming the field, not a 500** — `apps/website/src/server/__tests__/admin-external-mcp-oauth-routes.test.ts:520:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "external MCP server 'plain' is not configured to use OAuth", code: 'INVALID_MCP_SERVER', details: { field: 'authMode' } },`
  - actual: `{ error: 'Check the highlighted server field and try again. (error ERR-0000-0000-0000-0000)', code: 'INVALID_MCP_SERVER', details: { field: 'authMode' } },`

### admin-external-mcp-routes (1 failing cases in log)
- **a plaintext non-loopback URL is refused — it would carry the bearer token in the clear** — `apps/website/src/server/__tests__/admin-external-mcp-routes.test.ts:343:10`
  - assertion: 'match',
  - expected: `/must use https/,`
  - actual: `'{"error":"Check the highlighted server field and try again. (error ERR-7E57-0000-0000-0000)","code":"INVALID_MCP_SERVER","details":{"field":"url"}}',`

### admin-integrations-routes (3 failing cases in log)
- **integrations routes: create rejects a private-IP target via the real OriginRegistry oracle (ADR-PIPE-015 GAP-06)** — `apps/website/src/server/__tests__/admin-integrations-routes.test.ts:197:10`
  - assertion: 'match',
  - expected: `/not an allowed egress target/,`
  - actual: `'Check the webhook label and destination before saving. (error ERR-7E57-0000-0000-0000)',`
- **integrations routes: pause's workspaceId/subscriptionId params can never actually be undefined through real routing (Express only invokes a matched `:param` handler with populated segments) -- their `?? ""` fallbacks are reached by calling the real handler directly, the same type-bypass technique a `default: throw` exhaustiveness guard would need** — `apps/website/src/server/__tests__/admin-integrations-routes.test.ts:298:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "webhook subscription '' was not found" },`
  - actual: `{ error: 'This webhook subscription could not be found. Refresh the list. (error ERR-7E57-0000-0000-0001)' },`
- **integrations routes: delete's `req.params.subscriptionId ?? ""` fallback -- forced via a direct handler call with subscriptionId omitted -- falls through to deleteSubscription with id:"", which 404s with the not-found message for an empty id** — `apps/website/src/server/__tests__/admin-integrations-routes.test.ts:440:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "webhook subscription '' was not found" },`
  - actual: `{ error: 'This webhook subscription could not be found. Refresh the list. (error ERR-7E57-0000-0000-0000)' },`

### admin-page-html-route (2 failing cases in log)
- **S7b: HTML route refuses a stale client basis on a doc page** — `apps/website/src/server/__tests__/admin-page-html-route.test.ts:196:14`
  - assertion: 'strictEqual',
  - expected: `200,`
  - actual: `400,`
- **S7b: HTML route refuses a stale client basis on a HTML page** — `apps/website/src/server/__tests__/admin-page-html-route.test.ts:206:12`
  - assertion: 'match',
  - expected: `/version 4, not the expected version 3/,`
  - actual: `'The page changed while you were editing. Reload it before saving again. (error ERR-DA29-1D59-5235-0358)',`

### api-key-routes (2 failing cases in log)
- **APIKEY_ISSUE returns the raw key once and persists only a hash of it** — `apps/website/src/server/__tests__/api-key-routes.test.ts:216:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'cannot write a permission onto a built-in or frozen policy', code: 'VALIDATION_ERROR' },`
  - actual: `{ error: 'Check the account or permission settings and try again. (error ERR-263E-226E-35EF-12A5)', code: 'VALIDATION_ERROR' },`
- **APIKEY_ISSUE refuses a wildcard source policy, a non-api_key target, and a non-grantless target** — `apps/website/src/server/__tests__/api-key-routes.test.ts:474:10`
  - assertion: 'strictEqual',
  - expected: `"policy '25bd746b-3d5a-4b2b-9d47-944a612262bd' carries the owner wildcard '*'; an API-key snapshot may never carry it",`
  - actual: `'Check the account or permission settings and try again. (error ERR-480C-418A-7C31-1448)',`

### assistant-run-finalizer.reporting.unit (1 failing cases in log)
- **a rejected checkpoint is logged once, with the run id in the line and the storage error as given** — `apps/website/src/server/__tests__/assistant-run-finalizer.reporting.unit.test.ts:22:24`
  - assertion: 'deepStrictEqual',
  - expected: `[`
  - actual: `[ '[assistant-run-finalizer] checkpoint of run run-1 failed', 'Could not save the run checkpoint. The next checkpoint can still save the pending progress. (error ERR-0000-0000-0000-0000)' ],`

### b07-workspace-handler-gaps (2 failing cases in log)
- **workspace PATCH with no writable fields is an exact validation error and preserves stored metadata** — `apps/website/src/server/__tests__/b07-workspace-handler-gaps.test.ts:88:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ statusCode: 400, jsonBody: { error: 'at least one of name or slug is required', code: 'VALIDATION_ERROR' } },`
  - actual: `{ statusCode: 400, jsonBody: { error: 'Check the workspace name and URL name and try again. (error ERR-7E57-0000-0000-0000)', code: 'VALIDATION_ERROR' } },`
- **workspace PATCH maps a missing target and a colliding slug to distinct exact error envelopes** — `apps/website/src/server/__tests__/b07-workspace-handler-gaps.test.ts:97:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ statusCode: 409, jsonBody: { error: "slug 'foreign-journal' already exists", code: 'RESOURCE_CONFLICT', details: [Object] } },`
  - actual: `{ statusCode: 409, jsonBody: { error: 'A workspace already uses this URL name. Choose a different one. (error ERR-7E57-0000-0000-0000)', code: 'RESOURCE_CONFLICT', details: [Object] } },`

### composed-reporter-bound-sites.unit (6 failing cases in log)
- **mounted sign-in: an unexpected member failure is one composed incident** — `apps/website/src/server/__tests__/helpers/composed-reporter-probe.ts:63:14`
  - assertion: 'strictEqual',
  - expected: `1,`
  - actual: `2,`
- **mounted complete: an unexpected member failure is one composed incident** — `apps/website/src/server/__tests__/helpers/composed-reporter-probe.ts:63:14`
  - assertion: 'strictEqual',
  - expected: `1,`
  - actual: `2,`
- **/newsletter/confirm: a dependency failure is one composed incident** — `apps/website/src/server/__tests__/helpers/composed-reporter-probe.ts:63:14`
  - assertion: 'strictEqual',
  - expected: `1,`
  - actual: `2,`
- **/newsletter/unsubscribe: a dependency failure is one composed incident** — `apps/website/src/server/__tests__/helpers/composed-reporter-probe.ts:63:14`
  - assertion: 'strictEqual',
  - expected: `1,`
  - actual: `2,`
- **peers: a mounted failure records through the injected reporter** — `apps/website/src/server/__tests__/helpers/composed-reporter-probe.ts:63:14`
  - assertion: 'strictEqual',
  - expected: `1,`
  - actual: `2,`
- **site shares: a failure is one composed incident** — `apps/website/src/server/__tests__/helpers/composed-reporter-probe.ts:63:14`
  - assertion: 'strictEqual',
  - expected: `1,`
  - actual: `2,`

### identity-policy-permission-removal (3 failing cases in log)
- **removing an unknown permission id is a 404 with exact RESOURCE_NOT_FOUND text** — `apps/website/src/server/__tests__/identity-policy-permission-removal.test.ts:129:10`
  - assertion: 'strictEqual',
  - expected: `"policy permission 'no-such-permission-row' was not found on policy '160216db-ada1-49ef-a091-1dba6a2d9aa2'",`
  - actual: `'This account or access record could not be found. Refresh the list. (error ERR-3835-C745-42A8-72C7)',`
- **a permission id belonging to a DIFFERENT policy is refused, not silently removed** — `apps/website/src/server/__tests__/identity-policy-permission-removal.test.ts:149:10`
  - assertion: 'strictEqual',
  - expected: `"policy permission 'af6bbc8d-553e-4484-8ce1-f456067d8a46' was not found on policy '9c2c0557-f93f-4f4e-8489-24e5ed033e63'",`
  - actual: `'This account or access record could not be found. Refresh the list. (error ERR-1C62-BCA6-DEE9-0790)',`
- **a built-in policy refuses permission removal with exact VALIDATION_ERROR text** — `apps/website/src/server/__tests__/identity-policy-permission-removal.test.ts:186:10`
  - assertion: 'strictEqual',
  - expected: `'cannot remove a permission from a built-in or frozen policy',`
  - actual: `'Check the account or permission settings and try again. (error ERR-1710-9C6B-45A3-D679)',`

### credentials-real-composition.unrun.integration (4 failing cases in log)
- **[unrun] publish credentials [sqlite]: a duplicate (provider, label) is the mapped 409 DUPLICATE_LABEL with the exact detail, and one row remains** — `apps/website/src/server/__tests__/integration/credentials-real-composition.unrun.integration.test.ts:117:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'DUPLICATE_LABEL', detail: "a 'netlify' credential labeled 'Shared' already exists in this workspace" },`
  - actual: `{ error: 'DUPLICATE_LABEL', detail: 'Choose a label that is not already used by another credential. (error ERR-4D18-6D06-74CF-CB42)' },`
- **[unrun] source-control credentials [sqlite]: create → rename keeps the sealed token → a duplicate label is 409 → delete** — `apps/website/src/server/__tests__/integration/credentials-real-composition.unrun.integration.test.ts:143:12`
  - assertion: 'deepStrictEqual',
  - expected: `[ { url: 'https://api.github.com/user', authorization: '***' } ],`
  - actual: `[],`
- **[unrun] publish credentials [pglite]: a duplicate (provider, label) is the mapped 409 DUPLICATE_LABEL with the exact detail, and one row remains** — `apps/website/src/server/__tests__/integration/credentials-real-composition.unrun.integration.test.ts:117:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'DUPLICATE_LABEL', detail: "a 'netlify' credential labeled 'Shared' already exists in this workspace" },`
  - actual: `{ error: 'DUPLICATE_LABEL', detail: 'Choose a label that is not already used by another credential. (error ERR-BA42-DE6A-D77E-94F0)' },`
- **[unrun] source-control credentials [pglite]: create → rename keeps the sealed token → a duplicate label is 409 → delete** — `apps/website/src/server/__tests__/integration/credentials-real-composition.unrun.integration.test.ts:143:12`
  - assertion: 'deepStrictEqual',
  - expected: `[ { url: 'https://api.github.com/user', authorization: '***' } ],`
  - actual: `[],`

### forms-real-composition.unrun.integration (4 failing cases in log)
- **[unrun] forms [sqlite]: validation failures are 400 with field errors and store nothing; the honeypot is accepted silently and stores nothing** — `apps/website/src/server/__tests__/integration/forms-real-composition.unrun.integration.test.ts:135:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'submission failed field validation', code: 'FORMS_SUBMISSION_VALIDATION_ERROR', details: { fieldErrors: [Array] } },`
  - actual: `{ error: 'Please check the form fields and try again.', code: 'FORMS_SUBMISSION_VALIDATION_ERROR', details: { fieldErrors: [Array] } },`
- **[unrun] forms [sqlite]: a disabled form refuses public submissions as not found; re-enabling accepts again; deleting a submission removes it from the list** — `apps/website/src/server/__tests__/integration/forms-real-composition.unrun.integration.test.ts:163:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "form 'unrun-toggle' was not found", code: 'FORMS_DEFINITION_NOT_FOUND' },`
  - actual: `{ error: 'Form was not found.', code: 'FORMS_DEFINITION_NOT_FOUND' },`
- **[unrun] forms [pglite]: validation failures are 400 with field errors and store nothing; the honeypot is accepted silently and stores nothing** — `apps/website/src/server/__tests__/integration/forms-real-composition.unrun.integration.test.ts:135:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'submission failed field validation', code: 'FORMS_SUBMISSION_VALIDATION_ERROR', details: { fieldErrors: [Array] } },`
  - actual: `{ error: 'Please check the form fields and try again.', code: 'FORMS_SUBMISSION_VALIDATION_ERROR', details: { fieldErrors: [Array] } },`
- **[unrun] forms [pglite]: a disabled form refuses public submissions as not found; re-enabling accepts again; deleting a submission removes it from the list** — `apps/website/src/server/__tests__/integration/forms-real-composition.unrun.integration.test.ts:163:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "form 'unrun-toggle' was not found", code: 'FORMS_DEFINITION_NOT_FOUND' },`
  - actual: `{ error: 'Form was not found.', code: 'FORMS_DEFINITION_NOT_FOUND' },`

### gated-mutations-real-composition.unrun.integration (1 failing cases in log)
- **[unrun] migrate-forward [pglite]: plan reports costClass 'unavailable' and execute refuses 409 RESTORE_POINT_UNAVAILABLE without redeeming the token or saving a restore point** — `apps/website/src/server/__tests__/integration/gated-mutations-real-composition.unrun.integration.test.ts:189:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "site 'workspace-local' has costClass 'unavailable' — the in-product forward migrate is refused with no attestation override", code: 'RESTORE_POINT_UNAVAILABLE' },`
  - actual: `{ error: 'Create a restore point before migrating the database. (error ERR-E85E-B795-17C7-C770)', code: 'RESTORE_POINT_UNAVAILABLE' },`

### member-magic-link-real-composition.unrun.integration (2 failing cases in log)
- **[unrun] member magic link [sqlite]: invalid input and a foreign workspace are refused before any token or mail** — `apps/website/src/server/__tests__/integration/member-magic-link-real-composition.unrun.integration.test.ts:207:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "'not-an-email' is not a valid email address" },`
  - actual: `{ error: 'Check your sign-in details and try again. (error ERR-0000-0000-0000-0000)' },`
- **[unrun] member magic link [pglite]: invalid input and a foreign workspace are refused before any token or mail** — `apps/website/src/server/__tests__/integration/member-magic-link-real-composition.unrun.integration.test.ts:207:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "'not-an-email' is not a valid email address" },`
  - actual: `{ error: 'Check your sign-in details and try again. (error ERR-0000-0000-0000-0000)' },`

### recovery-restore-real-composition.unrun.integration (1 failing cases in log)
- **[unrun] recovery restore [pglite]: capturing a restore point is 409 RESTORE_POINT_UNAVAILABLE and restore plan is 409 COST_CLASS_UNAVAILABLE** — `apps/website/src/server/__tests__/integration/recovery-restore-real-composition.unrun.integration.test.ts:132:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'no restore-point mechanism is available for the source; migration is refused with no attestation override', code: 'RESTORE_POINT_UNAVAILABLE' },`
  - actual: `{ error: 'This site cannot create a restore point right now. Check the backup settings. (error ERR-249C-9E9C-4C2C-11F9)', code: 'RESTORE_POINT_UNAVAILABLE' },`

### redirects-real-composition.unrun.integration (2 failing cases in log)
- **[unrun] redirects [sqlite]: PATCH changes the served status code; a second exact rule for the same path is 409 REDIRECT_CONFLICT** — `apps/website/src/server/__tests__/integration/redirects-real-composition.unrun.integration.test.ts:73:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ code: 'REDIRECT_CONFLICT', error: "an active exact rule for '/unrun-old-path' already exists" },`
  - actual: `{ error: 'A redirect with this source already exists. Edit that rule or choose a different source. (error ERR-206F-F150-4474-D374)', code: 'REDIRECT_CONFLICT' },`
- **[unrun] redirects [pglite]: PATCH changes the served status code; a second exact rule for the same path is 409 REDIRECT_CONFLICT** — `apps/website/src/server/__tests__/integration/redirects-real-composition.unrun.integration.test.ts:73:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ code: 'REDIRECT_CONFLICT', error: "an active exact rule for '/unrun-old-path' already exists" },`
  - actual: `{ error: 'A redirect with this source already exists. Edit that rule or choose a different source. (error ERR-0143-07D5-9511-0328)', code: 'REDIRECT_CONFLICT' },`

### settings-real-composition.unrun.integration (2 failing cases in log)
- **[unrun] settings [sqlite]: an out-of-bounds title, a missing value, an unknown key and a foreign workspace are refused and store nothing** — `apps/website/src/server/__tests__/integration/settings-real-composition.unrun.integration.test.ts:88:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "value for 'core.site.title' must be 1..200 characters after trimming", code: 'VALUE_VALIDATION_FAILED' },`
  - actual: `{ error: 'Check that the value matches the setting type and allowed values. (error ERR-9500-35CD-A2E6-8EB1)', code: 'VALUE_VALIDATION_FAILED' },`
- **[unrun] settings [pglite]: an out-of-bounds title, a missing value, an unknown key and a foreign workspace are refused and store nothing** — `apps/website/src/server/__tests__/integration/settings-real-composition.unrun.integration.test.ts:88:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "value for 'core.site.title' must be 1..200 characters after trimming", code: 'VALUE_VALIDATION_FAILED' },`
  - actual: `{ error: 'Check that the value matches the setting type and allowed values. (error ERR-85E4-769E-8261-864F)', code: 'VALUE_VALIDATION_FAILED' },`

### themes-activation-real-composition.unrun.integration (2 failing cases in log)
- **[unrun] themes [sqlite]: an unknown theme id and a body with no id are 400 and leave the active theme untouched** — `apps/website/src/server/__tests__/integration/themes-activation-real-composition.unrun.integration.test.ts:110:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "theme 'unrun-nope' is not supported" },`
  - actual: `{ error: 'Choose a valid theme and check its presentation settings. (error ERR-5D80-4075-E0AA-2236)' },`
- **[unrun] themes [pglite]: an unknown theme id and a body with no id are 400 and leave the active theme untouched** — `apps/website/src/server/__tests__/integration/themes-activation-real-composition.unrun.integration.test.ts:110:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "theme 'unrun-nope' is not supported" },`
  - actual: `{ error: 'Choose a valid theme and check its presentation settings. (error ERR-9698-BB87-D162-A8A9)' },`

### media-rendition-route (1 failing cases in log)
- **media rendition route: the pixel-operation adapter being unavailable is a 503 no-store, never an opaque 500** — `apps/website/src/server/__tests__/media-rendition-route.test.ts:305:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'sharp is not installed in this environment' },`
  - actual: `{ error: 'Image resizing is unavailable on this server. Try the original image. (error ERR-0000-0000-0000-0000)' },`

### change-sets-revert (2 failing cases in log)
- **change-sets revert: an unknown change set id is 404 CHANGE_SET_NOT_FOUND** — `apps/website/src/server/__tests__/routes/change-sets-revert.test.ts:121:10`
  - assertion: 'match',
  - expected: `/'does-not-exist' was not found/,`
  - actual: `'This change set could not be found. Refresh the change history. (error ERR-7E57-0000-0000-0000)',`
- **change-sets revert: without force, a real conflict names the newer version and the actor in the 409 details** — `apps/website/src/server/__tests__/routes/change-sets-revert.test.ts:359:10`
  - assertion: 'match',
  - expected: `/last changed by principal 'principal-77'/,`
  - actual: `'A newer edit conflicts with this revert. Review the current version before trying again. (error ERR-7E57-0000-0000-0000)',`

### content-post-get-by-slug (4 failing cases in log)
- **GET content post by slug: an unexpected repo error surfaces as a generic 500** — `apps/website/src/server/__tests__/routes/content-post-get-by-slug.test.ts:164:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'internal error' },`
  - actual: `{ error: 'The site couldn’t load the post. Reload this page and report this error ID if it keeps happening.', errorId: 'ERR-7E57-0000-0000-0000' },`
- **GET content post by slug: an anonymous caller is 404'd for a members-only post, and the gated title/body never appear in the response** — `apps/website/src/server/__tests__/routes/content-post-get-by-slug.test.ts:189:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "post 'members-only-post' was not found" },`
  - actual: `{ error: 'Could not find the published post. (error ERR-7E57-0000-0000-0000)' },`
- **GET content post by slug: paid content requires a valid entitled session** — `apps/website/src/server/__tests__/routes/content-post-get-by-slug.test.ts:252:14`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "post 'paid-post' was not found" },`
  - actual: `{ error: 'Could not find the published post. (error ERR-7E57-0000-0000-0000)' },`
- **GET content post by slug: tiers content requires a valid entitled session** — `apps/website/src/server/__tests__/routes/content-post-get-by-slug.test.ts:252:14`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "post 'tiers-post' was not found" },`
  - actual: `{ error: 'Could not find the published post. (error ERR-7E57-0000-0000-0000)' },`

### database-migrate-forward-routes (1 failing cases in log)
- **migration refuses an unavailable restore capability before any capture** — `apps/website/src/server/__tests__/routes/database-migrate-forward-routes.test.ts:392:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "site 'workspace-local' has costClass 'unavailable' — the in-product forward migrate is refused with no attestation override", code: 'RESTORE_POINT_UNAVAILABLE' },`
  - actual: `{ error: 'Create a restore point before migrating the database. (error ERR-7E57-0000-0000-0000)', code: 'RESTORE_POINT_UNAVAILABLE' },`

### database-restore-points-routes (1 failing cases in log)
- **database restore-points routes: POST 400s (ValidationError) for an 'expensive' site without costAck, and 201s once acknowledged** — `apps/website/src/server/__tests__/routes/database-restore-points-routes.test.ts:256:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "an 'expensive' restore point requires an explicit costAck; the confirmer must acknowledge the cost/disk estimate first", code: 'VALIDATION_ERROR' },`
  - actual: `{ error: 'Check the restore point options and acknowledge any backup costs. (error ERR-7E57-0000-0000-0000)', code: 'VALIDATION_ERROR' },`

### members-auth (1 failing cases in log)
- **POST request-magic-link returns 400 for invalid email** — `apps/website/src/server/__tests__/routes/members-auth.test.ts:265:10`
  - assertion: '==',
  - expected: `true,`
  - actual: `false,`

### members-public-sign-in (3 failing cases in log)
- **a malformed email is rejected 400 with the MemberValidationError message, below any rate limit** — `apps/website/src/server/__tests__/routes/members-public-sign-in.test.ts:173:10`
  - assertion: 'match',
  - expected: `/is not a valid email address|expected email/,`
  - actual: `'Check your sign-in details and try again. (error ERR-0000-0000-0000-0000)',`
- **step 1: console returns a clear identical site-level 503 for known, missing and disabled addresses** — `apps/website/src/server/__tests__/routes/members-public-sign-in.test.ts:328:14`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'Member sign-in is unavailable: email is not set up for this site.', code: 'MEMBER_SIGN_IN_UNAVAILABLE' },`
  - actual: `{ error: 'The site could not send the sign-in link. Ask the site owner to check mail settings. (error ERR-0000-0000-0000-0000)', code: 'MEMBER_SIGN_IN_UNAVAILABLE' },`
- **step 1: missing_credential returns a clear identical site-level 503 for known, missing and disabled addresses** — `apps/website/src/server/__tests__/routes/members-public-sign-in.test.ts:328:14`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'Member sign-in is unavailable: email is not set up for this site.', code: 'MEMBER_SIGN_IN_UNAVAILABLE' },`
  - actual: `{ error: 'The site could not send the sign-in link. Ask the site owner to check mail settings. (error ERR-0000-0000-0000-0000)', code: 'MEMBER_SIGN_IN_UNAVAILABLE' },`

### pages-update-html-auth (2 failing cases in log)
- **PUT /pages/:id/html reports a concurrent store refusal as 409 without reporting a successful save** — `apps/website/src/server/__tests__/routes/pages-update-html-auth.test.ts:447:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'page changed since read', code: 'CONCURRENT_EDIT' },`
  - actual: `{ error: 'The page changed while you were editing. Reload it before saving again. (error ERR-7E57-0000-0000-0000)', code: 'CONCURRENT_EDIT' },`
- **PUT /pages/:id/html on a trashed page answers the 409 entity-not-live envelope, not a 500** — `apps/website/src/server/__tests__/routes/pages-update-html-auth.test.ts:469:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "ENTITY_IN_TRASH: post 'page-1' is in the Trash. Restore it from the Trash before changing it.", code: 'ENTITY_IN_TRASH' },`
  - actual: `{ error: 'Restore this page from the trash before editing it. (error ERR-7E57-0000-0000-0000)', code: 'ENTITY_IN_TRASH' },`

### publish-content-pull-blobs.integration (1 failing cases in log)
- **a pull whose peer serves bytes that do not hash to the requested sha fails 502 and stores NOTHING** — `apps/website/src/server/__tests__/routes/publish-content-pull-blobs.integration.test.ts:278:10`
  - assertion: 'strictEqual',
  - expected: `"the peer's bytes for blob '7015acfc8aefc66cdf8e3ef5b91ba70df10453be03d34177a9b6fe5e52376ff1' do not hash to it — refusing to store them under that sha256, because the hash IS the identity this feature addresses content by",`
  - actual: `'Could not complete the request to the destination. Check the destination and connection. (error ERR-0000-0000-0000-0000)',`

### publish-content-types-round-trip (1 failing cases in log)
- **overwrite live: ticks sent through the relay to an OLD-build live are refused before anything is staged** — `apps/website/src/server/__tests__/routes/publish-content-types-round-trip.test.ts:415:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "https://peer.example.com is on an older Tovu, so it can't overwrite these yet. Update https://peer.example.com, then publish again.", code: 'PEER_CANNOT_OVERWRITE' },`
  - actual: `{ error: 'Could not complete the request to the destination. Check the destination and connection. (error ERR-0000-0000-0000-0000)', code: 'PEER_CANNOT_OVERWRITE' },`

### publish-credentials-route (1 failing cases in log)
- **publish-credentials: POST with no body at all still 400s with VALIDATION (pins real behavior; does NOT kill the (req.body ?? {}) mutant — see note above)** — `apps/website/src/server/__tests__/routes/publish-credentials-route.test.ts:180:10`
  - assertion: 'match',
  - expected: `/label/,`
  - actual: `'Check the credential settings and try again. (error ERR-C3CF-5D56-49F1-F45B)',`

### publish-trust-revocation-gate (1 failing cases in log)
- **the SQLite deny store fails loudly at boot when its migration table is unavailable** — `apps/website/src/server/__tests__/routes/publish-trust-revocation-gate.test.ts:216:5`
  - assertion: 'rejects',
  - expected: `/publish trust revocation store is unavailable at boot/i,`
  - actual: `Error: Publish trust revocations could not be read during startup. (error ERR-0000-0000-0000-0000)`

### redirects-create (4 failing cases in log)
- **admin redirects create route: matchType 'regex' is a valid request shape but is always rejected write-side (REQ-22)** — `apps/website/src/server/__tests__/routes/redirects-create.test.ts:126:10`
  - assertion: 'match',
  - expected: `/regex.*not enabled/,`
  - actual: `'Check the redirect source, destination and status code. (error ERR-7E57-0000-0000-0000)',`
- **SECURITY: a self-redirect (fromPattern === toTarget) is rejected as a loop, not created** — `apps/website/src/server/__tests__/routes/redirects-create.test.ts:165:10`
  - assertion: 'match',
  - expected: `/cycle/,`
  - actual: `'Choose a destination that does not redirect back to the source. (error ERR-7E57-0000-0000-0000)',`
- **SECURITY: creating B->A when A->B already exists collapses the chain and rejects it as a loop (never a live two-hop cycle)** — `apps/website/src/server/__tests__/routes/redirects-create.test.ts:180:10`
  - assertion: 'match',
  - expected: `/cycle/,`
  - actual: `'Choose a destination that does not redirect back to the source. (error ERR-7E57-0000-0000-0000)',`
- **admin redirects create route: a body-less request (no req.body at all, direct invoke) is a 400 VALIDATION_ERROR, not a TypeError** — `apps/website/src/server/__tests__/routes/redirects-create.test.ts:225:10`
  - assertion: 'strictEqual',
  - expected: `400,`
  - actual: `500,`

### source-control-credentials-route (1 failing cases in log)
- **source-control-credentials: POST with an invalid connection shape 400s with VALIDATION, and example-paired needs a username** — `apps/website/src/server/__tests__/routes/source-control-credentials-route.test.ts:219:10`
  - assertion: 'strictEqual',
  - expected: `"'username' (non-empty string) is required for provider 'example-paired'",`
  - actual: `'Check the credential settings and try again. (error ERR-2251-180A-1574-93C8)',`

### system-routes-gap-fill (2 failing cases in log)
- **custom-credentials: POST with a secret store that cannot seal is 503 SECRET_STORE_UNCONFIGURED and stores no row** — `apps/website/src/server/__tests__/routes/system-routes-gap-fill.test.ts:59:12`
  - assertion: 'strictEqual',
  - expected: `'The credential could not be saved or unlocked. Check the site credential store.',`
  - actual: `'Set up or restore the site key before changing credentials. (error ERR-5C0E-F842-BC4F-7370)',`
- **source-control-credentials: POST with a secret store that cannot seal is 503 SECRET_STORE_UNCONFIGURED and stores no row** — `apps/website/src/server/__tests__/routes/system-routes-gap-fill.test.ts:59:12`
  - assertion: 'strictEqual',
  - expected: `'The credential could not be saved or unlocked. Check the site credential store.',`
  - actual: `'Set up or restore the site key before changing credentials. (error ERR-2FEF-A21F-FE0D-A616)',`

### forms-module-sender.unit (1 failing cases in log)
- **a provider's { ok: false } result is logged as a fixed-word line plus the provider's own error** — `apps/website/src/server/__tests__/unit/forms-module-sender.unit.test.ts:87:10`
  - assertion: 'strictEqual',
  - expected: `"[forms:notify] mail send failed for submission 'submission-1' recipient 'ops@example.com'",`
  - actual: `"[forms:notify] mail send failed for submission 'submission-1' (recipient address withheld from logs)",`

### visitor-assistant-readiness.integration (5 failing cases in log)
- **visitorai: both admin write APIs refuse enabling with key and persist neither field** — `apps/website/src/server/__tests__/visitor-assistant-readiness.integration.test.ts:128:12`
  - assertion: 'match',
  - expected: `/usable provider key and a model/,`
  - actual: `'Check that the value matches the setting type and allowed values. (error ERR-7E57-0000-0000-0000)',`
- **visitorai: both admin write APIs refuse enabling with model and persist neither field** — `apps/website/src/server/__tests__/visitor-assistant-readiness.integration.test.ts:128:12`
  - assertion: 'match',
  - expected: `/usable provider key and a model/,`
  - actual: `'Check that the value matches the setting type and allowed values. (error ERR-7E57-0000-0000-0000)',`
- **visitorai: both admin write APIs refuse enabling with unreadable-key and persist neither field** — `apps/website/src/server/__tests__/visitor-assistant-readiness.integration.test.ts:128:12`
  - assertion: 'match',
  - expected: `/usable provider key and a model/,`
  - actual: `'Check that the value matches the setting type and allowed values. (error ERR-7E57-0000-0000-0000)',`
- **visitorai: both admin write APIs refuse enabling with unsupported-provider and persist neither field** — `apps/website/src/server/__tests__/visitor-assistant-readiness.integration.test.ts:128:12`
  - assertion: 'match',
  - expected: `/usable provider key and a model/,`
  - actual: `'Check that the value matches the setting type and allowed values. (error ERR-7E57-0000-0000-0000)',`
- **visitorai: an alias cannot bypass credential validation on the generic write API** — `apps/website/src/server/__tests__/visitor-assistant-readiness.integration.test.ts:215:10`
  - assertion: 'match',
  - expected: `/usable provider key and a model/,`
  - actual: `'Check that the value matches the setting type and allowed values. (error ERR-7E57-0000-0000-0000)',`

### admin-raw-route-ports (1 failing cases in log)
- **raw custom failure text is preserved with exactly one site incident** — `apps/website/src/server/inbound/admin-http/__tests__/admin-raw-route-ports.test.ts:223:10`
  - assertion: 'strictEqual',
  - expected: `1,`
  - actual: `2,`

### owner-passkey-ceremony-http.integration (1 failing cases in log)
- **owner passkey removal, login refusal and storage incidents over real HTTP with sqlite identity** — `apps/website/src/server/inbound/admin-http/__tests__/owner-passkey-ceremony-http.integration.test.ts:67:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'This passkey attempt was not accepted or has expired. Start a new attempt, or use your authenticator app or recovery code.', code: 'PASSKEY_REFUSED', details: { operation: 'owner-passkey' } },`
  - actual: `{ error: 'The passkey request could not be verified. Start the passkey action again. (error ERR-0000-0000-0000-0000)', code: 'PASSKEY_REFUSED', details: { operation: 'owner-passkey' } },`

### owner-passkey-routes.unit (1 failing cases in log)
- **host-bound helpers retain trusted origin admission and map owner refusal** — `apps/website/src/server/inbound/admin-http/__tests__/owner-passkey-routes.unit.test.ts:92:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 403, body: { error: 'Sign in as the site owner to manage passkeys.', code: 'PASSKEY_REFUSED', details: [Object] } },`
  - actual: `{ status: 403, body: { error: 'Sign in as the site owner to manage passkeys. (error ERR-0000-0000-0000-0000)', code: 'PASSKEY_REFUSED', details: [Object] } },`

### owner-recovery-routes (6 failing cases in log)
- **desktop recovery refuses a local owner when no launch-proof verifier is configured** — `apps/website/src/server/inbound/admin-http/__tests__/owner-recovery-routes.test.ts:36:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'Sign in as the site owner to use this recovery action. On desktop, reopen the site to restore your owner session.', code: 'RECOVERY_REFUSED', details: { operation: 'owner-recovery-reset' } },`
  - actual: `{ error: 'Sign in as the site owner to use this recovery action. On desktop, reopen the site to restore your owner session. (error ERR-7E57-0000-0000-0000)', code: 'RECOVERY_REFUSED', details: { operation: 'owner-recovery-reset' } },`
- **status exposes no codes and hides owner actions from staff; unavailable storage gives safe details** — `apps/website/src/server/inbound/admin-http/__tests__/owner-recovery-routes.test.ts:145:10`
  - assertion: 'strictEqual',
  - expected: `503,`
  - actual: `500,`
- **a copied owner cookie cannot reset without this request’s local launch capability** — `apps/website/src/server/inbound/admin-http/__tests__/owner-recovery-routes.test.ts:159:10`
  - assertion: 'strictEqual',
  - expected: `503,`
  - actual: `500,`
- **TLS forwarded by a same-origin host passes origin admission without trust proxy** — `apps/website/src/server/inbound/admin-http/__tests__/owner-recovery-routes.test.ts:164:10`
  - assertion: 'strictEqual',
  - expected: `503,`
  - actual: `500,`
- **the signed-in owner receives a scoped no-store recovery kit; public recovery replaces the password and consumes the kit** — `apps/website/src/server/inbound/admin-http/__tests__/owner-recovery-routes.test.ts:98:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'The recovery code was not accepted. Use an unused code from your latest download.', code: 'RECOVERY_REFUSED', details: { operation: 'owner-recovery-recover' } },`
  - actual: `{ error: 'The recovery code was not accepted. Check the code and the new password, then try again. (error ERR-7E57-0000-0000-0000)', code: 'RECOVERY_REFUSED', details: { operation: 'owner-recovery-recover' } },`
- **an owner with an enrolled authenticator has the kit request verified through the site authenticator ports, not refused as unavailable** — `apps/website/src/server/inbound/admin-http/__tests__/owner-recovery-routes.test.ts:222:10`
  - assertion: 'strictEqual',
  - expected: `503,`
  - actual: `500,`

### plugin-hook-error.redaction.unit (1 failing cases in log)
- **hook failures redact credentials before logging while preserving the public envelope** — `apps/website/src/server/inbound/admin-http/http/__tests__/plugin-hook-error.redaction.unit.test.ts:14:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'a site plugin (example) refused this save; the content was not saved', code: 'PLUGIN_HOOK_FAILED', pluginId: 'example' },`
  - actual: `{ error: 'a site plugin (example) refused this save; the content was not saved (error ERR-0000-0000-0000-0000)', code: 'PLUGIN_HOOK_FAILED', pluginId: 'example' },`

### plugin-hook-error (3 failing cases in log)
- **pluginHookFailedBody keeps the plugin id and fixed refusal copy** — `apps/website/src/server/inbound/admin-http/http/__tests__/plugin-hook-error.test.ts:20:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'a site plugin (word-count) refused this save; the content was not saved', code: 'PLUGIN_HOOK_FAILED', pluginId: 'word-count' },`
  - actual: `{ error: 'a site plugin (word-count) refused this save; the content was not saved (error ERR-0000-0000-0000-0000)', code: 'PLUGIN_HOOK_FAILED', pluginId: 'word-count' },`
- **HTTP: updating a post through a throwing beforeSave filter returns PLUGIN_HOOK_FAILED and leaves the stored post unchanged** — `apps/website/src/server/inbound/admin-http/http/__tests__/plugin-hook-error.test.ts:73:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'a site plugin (throwing-plugin) refused this save; the content was not saved', code: 'PLUGIN_HOOK_FAILED', pluginId: 'throwing-plugin' },`
  - actual: `{ error: 'a site plugin (throwing-plugin) refused this save; the content was not saved (error ERR-0000-0000-0000-0000)', code: 'PLUGIN_HOOK_FAILED', pluginId: 'throwing-plugin' },`
- **widgetErrorToResponse: a hook refusal behind a widget embed/tool route is PLUGIN_HOOK_FAILED naming the plugin, not a bare 500** — `apps/website/src/server/inbound/admin-http/http/__tests__/plugin-hook-error.test.ts:78:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 500, body: { error: 'a site plugin (seo) refused this save; the content was not saved', code: 'PLUGIN_HOOK_FAILED', pluginId: 'seo' } },`
  - actual: `{ status: 500, body: { error: 'a site plugin (seo) refused this save; the content was not saved (error ERR-0000-0000-0000-0000)', code: 'PLUGIN_HOOK_FAILED', pluginId: 'seo' } },`

### unexpected-route-errors (2 failing cases in log)
- **the recorded duplicate-skill-name refusal remains actionable while unexpected discovery errors stay private** — `apps/website/src/server/inbound/admin-http/http/__tests__/unexpected-route-errors.test.ts:129:10`
  - assertion: '==',
  - expected: `true,`
  - actual: `false,`
- **peers: the mapping fallback reports Error and non-Error exceptions without leaking details** — `apps/website/src/server/inbound/admin-http/http/__tests__/unexpected-route-errors.test.ts:174:14`
  - assertion: '==',
  - expected: `true,`
  - actual: `false,`

### agent-plugin-install-zip.integration (7 failing cases in log)
- **AGENT_PLUGIN_INSTALL_ZIP: a different package under an installed name is refused** — `apps/website/src/server/inbound/admin-http/routes/agent-plugins/__tests__/integration/agent-plugin-install-zip.integration.test.ts:108:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ code: 'AGENT_PLUGIN_PLUGIN_ID_TAKEN', error: 'This plugin ID is already installed. Choose Replace existing version to upgrade it.' },`
  - actual: `{ code: 'AGENT_PLUGIN_PLUGIN_ID_TAKEN', error: 'This plugin ID is already installed. Choose Replace existing version to upgrade it. (error ERR-0000-0000-0000-0000)' },`
- **AGENT_PLUGIN_INSTALL_ZIP: an enabled plugin cannot be replaced** — `apps/website/src/server/inbound/admin-http/routes/agent-plugins/__tests__/integration/agent-plugin-install-zip.integration.test.ts:276:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ code: 'AGENT_PLUGIN_PLUGIN_ENABLED', error: 'Switch off the installed plugin before replacing its version.' },`
  - actual: `{ code: 'AGENT_PLUGIN_PLUGIN_ENABLED', error: 'Could not save the plugin upload. Check the package and try again. (error ERR-0000-0000-0000-0000)' },`
- **AGENT_PLUGIN_INSTALL_ZIP: an unreadable activation record refuses installation without rewriting it** — `apps/website/src/server/inbound/admin-http/routes/agent-plugins/__tests__/integration/agent-plugin-install-zip.integration.test.ts:293:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ code: 'AGENT_PLUGIN_ACTIVATIONS_BUSY', error: 'Could not install the plugin. Try again.' },`
  - actual: `{ code: 'AGENT_PLUGIN_ACTIVATIONS_BUSY', error: 'Could not install the plugin. Try again. (error ERR-0000-0000-0000-0000)' },`
- **AGENT_PLUGIN_INSTALL_ZIP: expanded file limit has an actionable refusal** — `apps/website/src/server/inbound/admin-http/routes/agent-plugins/__tests__/integration/agent-plugin-install-zip.integration.test.ts:329:14`
  - assertion: 'deepStrictEqual',
  - expected: `{ code: 'AGENT_PLUGIN_FILE_TOO_LARGE', error: 'The .zip is too big once unpacked: at most 4096 files, 16 MiB per file, 64 MiB in all.' },`
  - actual: `{ code: 'AGENT_PLUGIN_FILE_TOO_LARGE', error: 'The .zip is too big once unpacked: at most 4096 files, 16 MiB per file, 64 MiB in all. (error ERR-0000-0000-0000-0000)' },`
- **AGENT_PLUGIN_INSTALL_ZIP: expanded entries limit has an actionable refusal** — `apps/website/src/server/inbound/admin-http/routes/agent-plugins/__tests__/integration/agent-plugin-install-zip.integration.test.ts:329:14`
  - assertion: 'deepStrictEqual',
  - expected: `{ code: 'AGENT_PLUGIN_TOO_MANY_ENTRIES', error: 'The .zip is too big once unpacked: at most 4096 files, 16 MiB per file, 64 MiB in all.' },`
  - actual: `{ code: 'AGENT_PLUGIN_TOO_MANY_ENTRIES', error: 'The .zip is too big once unpacked: at most 4096 files, 16 MiB per file, 64 MiB in all. (error ERR-0000-0000-0000-0000)' },`
- **AGENT_PLUGIN_INSTALL_ZIP: a blocked publish destination is an internal install failure with no path leak** — `apps/website/src/server/inbound/admin-http/routes/agent-plugins/__tests__/integration/agent-plugin-install-zip.integration.test.ts:351:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ code: 'AGENT_PLUGIN_PUBLISH_FAILED', error: 'This .zip contains files or links that plugins may not include.' },`
  - actual: `{ error: { code: 'INTERNAL_ERROR', message: 'The server could not finish this request. Check whether your change was saved, then try again. If it keeps failing, report the error ID. (error ERR-06AE-95C8-A394-C4FC)', requestId: 'ERR-06AE-95C8-A394-C4FC' } },`
- **AGENT_PLUGIN_INSTALL_ZIP: replace=false keeps refusing a different package under an installed name** — `apps/website/src/server/inbound/admin-http/routes/agent-plugins/__tests__/integration/agent-plugin-install-zip.integration.test.ts:431:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ code: 'AGENT_PLUGIN_PLUGIN_ID_TAKEN', error: 'This plugin ID is already installed. Choose Replace existing version to upgrade it.' },`
  - actual: `{ code: 'AGENT_PLUGIN_PLUGIN_ID_TAKEN', error: 'This plugin ID is already installed. Choose Replace existing version to upgrade it. (error ERR-0000-0000-0000-0000)' },`

### agent-plugin-install-zip.wire.integration (1 failing cases in log)
- **AGENT_PLUGIN_INSTALL_ZIP wire: input refusals, oversize, malformed zip and success** — `apps/website/src/server/inbound/admin-http/routes/agent-plugins/__tests__/integration/agent-plugin-install-zip.wire.integration.test.ts:117:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 400, type: 'application/json; charset=utf-8', body: { code: 'AGENT_PLUGIN_ARCHIVE_UNREADABLE', error: 'This file is not a readable .zip.' } },`
  - actual: `{ status: 400, type: 'application/json; charset=utf-8', body: { code: 'AGENT_PLUGIN_ARCHIVE_UNREADABLE', error: 'This file is not a readable .zip. (error ERR-0000-0000-0000-0000)' } },`

### agent-plugin-set-enabled.integration (7 failing cases in log)
- **AGENT_PLUGIN_SET_ENABLED: a corrupt activations file is 409 AGENT_PLUGIN_ACTIVATIONS_UNREADABLE — nothing is written, no host path leaks** — `apps/website/src/server/inbound/admin-http/routes/agent-plugins/__tests__/integration/agent-plugin-set-enabled.integration.test.ts:293:12`
  - assertion: '==',
  - expected: `true,`
  - actual: `false,`
- **AGENT_PLUGIN_SET_ENABLED: a package removed after discovery is still a 404** — `apps/website/src/server/inbound/admin-http/routes/agent-plugins/__tests__/integration/agent-plugin-set-enabled.integration.test.ts:673:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "agent plugin 'site-compliance' is not installed in this workspace", code: 'AGENT_PLUGIN_NOT_FOUND' },`
  - actual: `{ error: 'This plugin is no longer installed. Refresh the plugin list. (error ERR-7E57-0000-0000-0000)', code: 'AGENT_PLUGIN_NOT_FOUND' },`
- **AGENT_PLUGIN_SET_ENABLED: post-activation discovery failure preserves the successful toggle (object)** — `apps/website/src/server/inbound/admin-http/routes/agent-plugins/__tests__/integration/agent-plugin-set-enabled.integration.test.ts:696:14`
  - assertion: 'deepStrictEqual',
  - expected: `[ [ "[agent-plugins] 'site-compliance': MCP provisioning could not run — Error" ] ],`
  - actual: `[ [ "[plugin-runtime] Could not initialize bundled plugin 'charts-recharts'. (error ERR-0000-0000-0000-0000)" ], [ "[agent-plugins] 'site-compliance': MCP provisioning could not run — Error" ] ],`
- **AGENT_PLUGIN_SET_ENABLED: post-activation discovery failure preserves the successful toggle (string)** — `apps/website/src/server/inbound/admin-http/routes/agent-plugins/__tests__/integration/agent-plugin-set-enabled.integration.test.ts:696:14`
  - assertion: 'deepStrictEqual',
  - expected: `[ [ "[agent-plugins] 'site-compliance': MCP provisioning could not run — string" ] ],`
  - actual: `[ [ "[plugin-runtime] Could not initialize bundled plugin 'charts-recharts'. (error ERR-0000-0000-0000-0000)" ], [ "[agent-plugins] 'site-compliance': MCP provisioning could not run — string" ] ],`
- **AGENT_PLUGIN_SET_ENABLED: a lifecycle not-ready refusal is actionable and changes no activation or MCP row** — `apps/website/src/server/inbound/admin-http/routes/agent-plugins/__tests__/integration/agent-plugin-set-enabled.integration.test.ts:734:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ code: 'AGENT_PLUGIN_NOT_READY', error: "Soon Fixture isn't ready yet, so it can't be turned on. You can still view its files." },`
  - actual: `{ code: 'AGENT_PLUGIN_NOT_READY', error: 'The plugin is still being prepared. Wait for setup to finish. (error ERR-7E57-0000-0000-0000)' },`
- **AGENT_PLUGIN_SET_ENABLED: an interrupted update waiting for boot recovery is 409 PLUGIN_UPDATE_PENDING, not a 500** — `apps/website/src/server/inbound/admin-http/routes/agent-plugins/__tests__/integration/agent-plugin-set-enabled.integration.test.ts:798:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ code: 'PLUGIN_UPDATE_PENDING', error: 'Restart the host to recover the interrupted update.' },`
  - actual: `{ code: 'PLUGIN_UPDATE_PENDING', error: 'The plugin state changed or an update is pending. Refresh the plugin list. (error ERR-7E57-0000-0000-0000)' },`
- **AGENT_PLUGIN_SET_ENABLED: a provider plugin's assistant face has no switch of its own (409, nothing written)** — `apps/website/src/server/inbound/admin-http/routes/agent-plugins/__tests__/integration/agent-plugin-set-enabled.integration.test.ts:855:14`
  - assertion: 'match',
  - expected: `/'metrics' is part of the 'metrics-provider' plugin/,`
  - actual: `'Change this linked plugin from its provider plugin. (error ERR-7E57-0000-0000-0000)',`

### memory.errors.unit (1 failing cases in log)
- **note validation is a refusal while filesystem errors report a redacted incident** — `apps/website/src/server/inbound/admin-http/routes/agent-plugins/__tests__/memory.errors.unit.test.ts:37:10`
  - assertion: 'strictEqual',
  - expected: `0,`
  - actual: `1,`

### install-response.unit (13 failing cases in log)
- **knownInstallRefusal: an unreadable archive upload is 400 with plain text** — `apps/website/src/server/inbound/admin-http/routes/agent-plugins/__tests__/unit/install-response.unit.test.ts:36:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 400, body: { code: 'AGENT_PLUGIN_ARCHIVE_UNREADABLE', error: 'This file is not a readable .zip.' } },`
  - actual: `{ status: 400, body: { code: 'AGENT_PLUGIN_ARCHIVE_UNREADABLE', error: 'This file is not a readable .zip. (error ERR-0000-0000-0000-0000)' } },`
- **knownInstallRefusal: a taken plugin id is 409 pointing at Replace** — `apps/website/src/server/inbound/admin-http/routes/agent-plugins/__tests__/unit/install-response.unit.test.ts:42:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 409, body: { code: 'AGENT_PLUGIN_PLUGIN_ID_TAKEN', error: 'This plugin ID is already installed. Choose Replace existing version to upgrade it.' } },`
  - actual: `{ status: 409, body: { code: 'AGENT_PLUGIN_PLUGIN_ID_TAKEN', error: 'This plugin ID is already installed. Choose Replace existing version to upgrade it. (error ERR-0000-0000-0000-0000)' } },`
- **knownInstallRefusal: other upload refusals are 409 with the upload error's own message** — `apps/website/src/server/inbound/admin-http/routes/agent-plugins/__tests__/unit/install-response.unit.test.ts:48:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 409, body: { code: 'AGENT_PLUGIN_PLUGIN_BUNDLED', error: 'A bundled plugin owns this ID.' } },`
  - actual: `{ status: 409, body: { code: 'AGENT_PLUGIN_PLUGIN_BUNDLED', error: 'Could not save the plugin upload. Check the package and try again. (error ERR-0000-0000-0000-0000)' } },`
- **knownInstallRefusal: an installer size refusal is 413** — `apps/website/src/server/inbound/admin-http/routes/agent-plugins/__tests__/unit/install-response.unit.test.ts:54:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 413, body: { code: 'AGENT_PLUGIN_ARCHIVE_TOO_LARGE', error: 'The .zip is larger than the 32 MiB limit.' } },`
  - actual: `{ status: 413, body: { code: 'AGENT_PLUGIN_ARCHIVE_TOO_LARGE', error: 'The .zip is larger than the 32 MiB limit. (error ERR-0000-0000-0000-0000)' } },`
- **knownInstallRefusal: a publish failure is 500 with the fallback text and no host path** — `apps/website/src/server/inbound/admin-http/routes/agent-plugins/__tests__/unit/install-response.unit.test.ts:60:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 500, body: { code: 'AGENT_PLUGIN_PUBLISH_FAILED', error: 'This .zip contains files or links that plugins may not include.' } },`
  - actual: `{ status: 500, body: { code: 'AGENT_PLUGIN_PUBLISH_FAILED', error: 'This .zip contains files or links that plugins may not include. (error ERR-0000-0000-0000-0000)' } },`
- **knownInstallRefusal: a digest mismatch is 400 asking to retry** — `apps/website/src/server/inbound/admin-http/routes/agent-plugins/__tests__/unit/install-response.unit.test.ts:66:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 400, body: { code: 'AGENT_PLUGIN_DIGEST_MISMATCH', error: 'The upload arrived damaged. Try again.' } },`
  - actual: `{ status: 400, body: { code: 'AGENT_PLUGIN_DIGEST_MISMATCH', error: 'The upload arrived damaged. Try again. (error ERR-0000-0000-0000-0000)' } },`
- **knownInstallRefusal: manifest refusals are 400 with their own text** — `apps/website/src/server/inbound/admin-http/routes/agent-plugins/__tests__/unit/install-response.unit.test.ts:72:10`
  - assertion: 'deepStrictEqual',
  - expected: `[ 'No plugin.json found. Put plugin.json at the top of the .zip, or inside one folder.', 'plugin.json is not a valid Agent Plugin manifest.' ],`
  - actual: `[ 'No plugin.json found. Put plugin.json at the top of the .zip, or inside one folder. (error ERR-0000-0000-0000-0000)', 'plugin.json is not a valid Agent Plugin manifest. (error ERR-0000-0000-0000-0000)' ],`
- **knownInstallRefusal: every unpacked-size refusal shares one 400 message** — `apps/website/src/server/inbound/admin-http/routes/agent-plugins/__tests__/unit/install-response.unit.test.ts:80:10`
  - assertion: 'deepStrictEqual',
  - expected: `[ { status: 400, body: [Object] }, { status: 400, body: [Object] }, { status: 400, body: [Object] }, { status: 400, body: [Object] } ],`
  - actual: `[ { status: 400, body: [Object] }, { status: 400, body: [Object] }, { status: 400, body: [Object] }, { status: 400, body: [Object] } ],`
- **knownInstallRefusal: an unsafe entry is 400 with the fallback text** — `apps/website/src/server/inbound/admin-http/routes/agent-plugins/__tests__/unit/install-response.unit.test.ts:84:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 400, body: { code: 'AGENT_PLUGIN_UNSAFE_ENTRY_PATH', error: 'This .zip contains files or links that plugins may not include.' } },`
  - actual: `{ status: 400, body: { code: 'AGENT_PLUGIN_UNSAFE_ENTRY_PATH', error: 'This .zip contains files or links that plugins may not include. (error ERR-0000-0000-0000-0000)' } },`
- **knownInstallRefusal: an unreadable activation record is 409 busy and logs the real cause** — `apps/website/src/server/inbound/admin-http/routes/agent-plugins/__tests__/unit/install-response.unit.test.ts:91:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 409, body: { code: 'AGENT_PLUGIN_ACTIVATIONS_BUSY', error: 'Could not install the plugin. Try again.' }, warning: "[agent-plugins] upload refused — agent-plugin activation: invalid JSON (/ws/activations.json). The file was left untouched and nothing was written, so no recorded enable/disable decision was lost. Until it is repaired, this workspace's Agent Plugin tool calls and plugin-pinn`
  - actual: `{ status: 409, body: { code: 'AGENT_PLUGIN_ACTIVATIONS_BUSY', error: 'Could not install the plugin. Try again. (error ERR-0000-0000-0000-0000)' }, warning: 'Could not install the plugin. Try again. (error ERR-0000-0000-0000-0000)' },`
- **knownInstallRefusal: a held activation lock is 409 busy and logs the real cause** — `apps/website/src/server/inbound/admin-http/routes/agent-plugins/__tests__/unit/install-response.unit.test.ts:100:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 409, body: { code: 'AGENT_PLUGIN_ACTIVATIONS_BUSY', error: 'Could not install the plugin. Try again.' }, warning: '[agent-plugins] upload refused — agent-plugin activation: could not take the write lock (/ws/activations.lock) within 15s — holder unknown. Nothing was written, so no recorded enable/disable decision was changed. This clears by itself when the other host process (server, age`
  - actual: `{ status: 409, body: { code: 'AGENT_PLUGIN_ACTIVATIONS_BUSY', error: 'Could not install the plugin. Try again. (error ERR-0000-0000-0000-0000)' }, warning: 'Could not install the plugin. Try again. (error ERR-0000-0000-0000-0000)' },`
- **knownInstallRefusal: every update refusal is 409 with the lifecycle owner's code and message** — `apps/website/src/server/inbound/admin-http/routes/agent-plugins/__tests__/unit/install-response.unit.test.ts:153:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 409, body: { code: 'PLUGIN_CHANGED', error: 'Refused: PLUGIN_CHANGED.' } },`
  - actual: `{ status: 409, body: { code: 'PLUGIN_CHANGED', error: 'The installed plugin changed. Refresh the plugin list before replacing it. (error ERR-0000-0000-0000-0000)' } },`
- **knownInstallRefusal: an incompatible host is 409 PLUGIN_HOST_INCOMPATIBLE** — `apps/website/src/server/inbound/admin-http/routes/agent-plugins/__tests__/unit/install-response.unit.test.ts:161:10`
  - assertion: 'match',
  - expected: `/future-only/,`
  - actual: `'This plugin is incompatible with this server. Choose a supported version. (error ERR-0000-0000-0000-0000)',`

### api-keys/deps (4 failing cases in log)
- **API-key base permission denied sends its exact status and safe error envelope** — `apps/website/src/server/inbound/admin-http/http/__tests__/assert-admin-response.ts:20:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ statusCode: 403, jsonBody: { error: 'key management denied', code: 'FORBIDDEN', details: [Object] } },`
  - actual: `{ statusCode: 403, jsonBody: { error: 'You do not have permission to make this access change. (error ERR-7E57-0000-0000-0000)', code: 'FORBIDDEN', details: [Object] } },`
- **API-key grant exceeds issuer sends its exact status and safe error envelope** — `apps/website/src/server/inbound/admin-http/http/__tests__/assert-admin-response.ts:20:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ statusCode: 403, jsonBody: { error: 'cannot delegate', code: 'GRANT_EXCEEDS_ISSUER', details: [Object] } },`
  - actual: `{ statusCode: 403, jsonBody: { error: 'Remove permissions that your own account cannot grant. (error ERR-7E57-0000-0000-0000)', code: 'GRANT_EXCEEDS_ISSUER', details: [Object] } },`
- **API-key invalid input sends its exact status and safe error envelope** — `apps/website/src/server/inbound/admin-http/http/__tests__/assert-admin-response.ts:20:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ statusCode: 400, jsonBody: { error: 'expiry is invalid', code: 'VALIDATION_ERROR' } },`
  - actual: `{ statusCode: 400, jsonBody: { error: 'Check the account or permission settings and try again. (error ERR-7E57-0000-0000-0000)', code: 'VALIDATION_ERROR' } },`
- **API-key missing resource sends its exact status and safe error envelope** — `apps/website/src/server/inbound/admin-http/http/__tests__/assert-admin-response.ts:20:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ statusCode: 404, jsonBody: { error: 'key absent', code: 'RESOURCE_NOT_FOUND' } },`
  - actual: `{ statusCode: 404, jsonBody: { error: 'This account or access record could not be found. Refresh the list. (error ERR-7E57-0000-0000-0000)', code: 'RESOURCE_NOT_FOUND' } },`

### api-keys/handler-failures (2 failing cases in log)
- **revoking an unknown key returns RESOURCE_NOT_FOUND rather than a success receipt** — `apps/website/src/server/inbound/admin-http/routes/api-keys/__tests__/handler-failures.test.ts:114:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ statusCode: 404, jsonBody: { error: "api key 'key-missing' was not found", code: 'RESOURCE_NOT_FOUND' } },`
  - actual: `{ statusCode: 404, jsonBody: { error: 'This account or access record could not be found. Refresh the list. (error ERR-7E57-0000-0000-0000)', code: 'RESOURCE_NOT_FOUND' } },`
- **API-key revoke: `req.params.id ?? ""` fallback, forced via a direct handler call, looks up the empty id and answers the ordinary not-found** — `apps/website/src/server/inbound/admin-http/routes/api-keys/__tests__/handler-failures.test.ts:129:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ statusCode: 404, jsonBody: { error: "api key '' was not found", code: 'RESOURCE_NOT_FOUND' } },`
  - actual: `{ statusCode: 404, jsonBody: { error: 'This account or access record could not be found. Refresh the list. (error ERR-7E57-0000-0000-0000)', code: 'RESOURCE_NOT_FOUND' } },`

### consent/routes (2 failing cases in log)
- **dry-run and preview refuse a non-string path; preview renders a supplied candidate config for a real path** — `apps/website/src/server/inbound/admin-http/routes/consent/__tests__/routes.test.ts:99:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ code: 'CONSENT_VALIDATION_FAILED', error: 'path must be one local page path.' },`
  - actual: `{ code: 'CONSENT_VALIDATION_FAILED', error: 'Check the cookie consent settings and try again. (error ERR-23F3-278E-47D0-B116)' },`
- **publish without a draft id is a 400 naming the missing draft, and nothing is published** — `apps/website/src/server/inbound/admin-http/routes/consent/__tests__/routes.test.ts:110:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ code: 'CONSENT_VALIDATION_FAILED', error: 'draftId must name a saved draft.' },`
  - actual: `{ code: 'CONSENT_VALIDATION_FAILED', error: 'Check the cookie consent settings and try again. (error ERR-FD07-13AA-570A-D0D9)' },`

### migrate-forward-errors (1 failing cases in log)
- **migration failure retains typed refusal** — `apps/website/src/server/inbound/admin-http/routes/database/__tests__/migrate-forward-errors.test.ts:26:10`
  - assertion: 'strictEqual',
  - expected: `0,`
  - actual: `2,`

### external-mcp-route-failures.unit (3 failing cases in log)
- **MCP OAuth: provider polling error preserves optional retry delay undefined** — `apps/website/src/server/inbound/admin-http/routes/external-mcp/__tests__/external-mcp-route-failures.unit.test.ts:83:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 400, body: { error: 'poll less often', code: 'OAUTH_SLOW_DOWN', details: [Object] } },`
  - actual: `{ status: 400, body: { error: 'The sign-in provider refused the request. Check its client configuration. (error ERR-0000-0000-0000-0000)', code: 'OAUTH_SLOW_DOWN', details: [Object] } },`
- **MCP OAuth: provider polling error preserves optional retry delay 7** — `apps/website/src/server/inbound/admin-http/routes/external-mcp/__tests__/external-mcp-route-failures.unit.test.ts:83:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 400, body: { error: 'poll less often', code: 'OAUTH_SLOW_DOWN', details: [Object] } },`
  - actual: `{ status: 400, body: { error: 'The sign-in provider refused the request. Check its client configuration. (error ERR-0000-0000-0000-0000)', code: 'OAUTH_SLOW_DOWN', details: [Object] } },`
- **MCP put: `req.params.serverId ?? ""` fallback, forced via a direct handler call, resolves the empty id to a refusal, never a write or probe** — `apps/website/src/server/inbound/admin-http/routes/external-mcp/__tests__/external-mcp-route-failures.unit.test.ts:170:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ statusCode: 400, jsonBody: { error: "mcp-federation: connectionId '' must match /^[a-z0-9][a-z0-9-]{0,39}$/ — it becomes part of every federated tool id, and a '_' in it would blur the 'mcp__<connection>__<tool>' separator", code: 'INVALID_MCP_SERVER', details: [Object] } },`
  - actual: `{ statusCode: 400, jsonBody: { error: 'Check the highlighted server field and try again. (error ERR-7E57-0000-0000-0000)', code: 'INVALID_MCP_SERVER', details: [Object] } },`

### oauth-error-mapping (14 failing cases in log)
- **a revoked authorization is a 409 carrying the reauth code, retryable:false and the settings deep link** — `apps/website/src/server/inbound/admin-http/routes/external-mcp/__tests__/oauth-error-mapping.test.ts:184:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: '"Higgs" is disconnected: its authorization expired or was revoked. Ask the operator to reconnect it in Settings → External MCP. Do not retry this tool.', code: 'EXTERNAL_MCP_REAUTH_REQUIRED', details: { retryable: false, settingsLink: '/addons/integrations?tab=external-mcp&server=higgs' } },`
  - actual: `{ error: 'Sign in to this connection again in settings. (error ERR-0000-0000-0000-0000)', code: 'EXTERNAL_MCP_REAUTH_REQUIRED', details: { retryable: false, settingsLink: '/addons/integrations?tab=external-mcp&server=higgs' } },`
- **an unconfigured secret store is a 503 SECRET_STORE_UNCONFIGURED, the same contract put.ts answers with** — `apps/website/src/server/inbound/admin-http/routes/external-mcp/__tests__/oauth-error-mapping.test.ts:204:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'no site key is configured', code: 'SECRET_STORE_UNCONFIGURED' },`
  - actual: `{ error: 'Set up or restore the site key before reconnecting. (error ERR-0000-0000-0000-0000)', code: 'SECRET_STORE_UNCONFIGURED' },`
- **a validation error is a 400 INVALID_MCP_SERVER naming the offending field** — `apps/website/src/server/inbound/admin-http/routes/external-mcp/__tests__/oauth-error-mapping.test.ts:219:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'authMode must be oauth', code: 'INVALID_MCP_SERVER', details: { field: 'authMode' } },`
  - actual: `{ error: 'Check the highlighted server field and try again. (error ERR-0000-0000-0000-0000)', code: 'INVALID_MCP_SERVER', details: { field: 'authMode' } },`
- **browser sign-in builds the configured callback and preserves provider validation refusals** — `apps/website/src/server/inbound/admin-http/routes/external-mcp/__tests__/oauth-error-mapping.test.ts:244:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'The connection needs OAuth configuration.', code: 'INVALID_MCP_SERVER', details: { field: 'authMode' } },`
  - actual: `{ error: 'Check the highlighted server field and try again. (error ERR-0000-0000-0000-0000)', code: 'INVALID_MCP_SERVER', details: { field: 'authMode' } },`
- **an OAuth slow_down forwards retryable:true and retryAfterSeconds; one without an interval omits the key** — `apps/website/src/server/inbound/admin-http/routes/external-mcp/__tests__/oauth-error-mapping.test.ts:268:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'polling too fast', code: 'OAUTH_SLOW_DOWN', details: { retryable: true, operatorAction: 'Wait, then poll again.', retryAfterSeconds: 15 } },`
  - actual: `{ error: 'The sign-in provider refused the request. Check its client configuration. (error ERR-0000-0000-0000-0000)', code: 'OAUTH_SLOW_DOWN', details: { retryable: true, operatorAction: 'Wait, then poll again.', retryAfterSeconds: 15 } },`
- **connect rejects unsupported destination null before starting OAuth** — `apps/website/src/server/inbound/admin-http/routes/external-mcp/__tests__/oauth-error-mapping.test.ts:313:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 400, body: { error: 'Choose local sign-in or save the connection on this Mac.', code: 'INVALID_MCP_SERVER', details: [Object] } },`
  - actual: `{ status: 400, body: { error: 'Check the highlighted server field and try again. (error ERR-0000-0000-0000-0000)', code: 'INVALID_MCP_SERVER', details: [Object] } },`
- **connect rejects unsupported destination false before starting OAuth** — `apps/website/src/server/inbound/admin-http/routes/external-mcp/__tests__/oauth-error-mapping.test.ts:313:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 400, body: { error: 'Choose local sign-in or save the connection on this Mac.', code: 'INVALID_MCP_SERVER', details: [Object] } },`
  - actual: `{ status: 400, body: { error: 'Check the highlighted server field and try again. (error ERR-0000-0000-0000-0000)', code: 'INVALID_MCP_SERVER', details: [Object] } },`
- **connect rejects unsupported destination 7 before starting OAuth** — `apps/website/src/server/inbound/admin-http/routes/external-mcp/__tests__/oauth-error-mapping.test.ts:313:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 400, body: { error: 'Choose local sign-in or save the connection on this Mac.', code: 'INVALID_MCP_SERVER', details: [Object] } },`
  - actual: `{ status: 400, body: { error: 'Check the highlighted server field and try again. (error ERR-0000-0000-0000-0000)', code: 'INVALID_MCP_SERVER', details: [Object] } },`
- **connect rejects unsupported destination {} before starting OAuth** — `apps/website/src/server/inbound/admin-http/routes/external-mcp/__tests__/oauth-error-mapping.test.ts:313:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 400, body: { error: 'Choose local sign-in or save the connection on this Mac.', code: 'INVALID_MCP_SERVER', details: [Object] } },`
  - actual: `{ status: 400, body: { error: 'Check the highlighted server field and try again. (error ERR-0000-0000-0000-0000)', code: 'INVALID_MCP_SERVER', details: [Object] } },`
- **connect rejects unsupported destination [] before starting OAuth** — `apps/website/src/server/inbound/admin-http/routes/external-mcp/__tests__/oauth-error-mapping.test.ts:313:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 400, body: { error: 'Choose local sign-in or save the connection on this Mac.', code: 'INVALID_MCP_SERVER', details: [Object] } },`
  - actual: `{ status: 400, body: { error: 'Check the highlighted server field and try again. (error ERR-0000-0000-0000-0000)', code: 'INVALID_MCP_SERVER', details: [Object] } },`
- **connect rejects unsupported destination "" before starting OAuth** — `apps/website/src/server/inbound/admin-http/routes/external-mcp/__tests__/oauth-error-mapping.test.ts:313:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 400, body: { error: 'Choose local sign-in or save the connection on this Mac.', code: 'INVALID_MCP_SERVER', details: [Object] } },`
  - actual: `{ status: 400, body: { error: 'Check the highlighted server field and try again. (error ERR-0000-0000-0000-0000)', code: 'INVALID_MCP_SERVER', details: [Object] } },`
- **connect rejects unsupported destination "local" before starting OAuth** — `apps/website/src/server/inbound/admin-http/routes/external-mcp/__tests__/oauth-error-mapping.test.ts:313:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 400, body: { error: 'Choose local sign-in or save the connection on this Mac.', code: 'INVALID_MCP_SERVER', details: [Object] } },`
  - actual: `{ status: 400, body: { error: 'Check the highlighted server field and try again. (error ERR-0000-0000-0000-0000)', code: 'INVALID_MCP_SERVER', details: [Object] } },`
- **switching to local sign-in reports unavailable shared support as a credential refusal** — `apps/website/src/server/inbound/admin-http/routes/external-mcp/__tests__/oauth-error-mapping.test.ts:325:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 400, body: { error: 'Shared connections are unavailable in this profile.', code: 'INVALID_MCP_SERVER', details: [Object] } },`
  - actual: `{ status: 400, body: { error: 'Check the highlighted server field and try again. (error ERR-0000-0000-0000-0000)', code: 'INVALID_MCP_SERVER', details: [Object] } },`
- **selecting a valid saved credential reports missing owner-profile support** — `apps/website/src/server/inbound/admin-http/routes/external-mcp/__tests__/oauth-error-mapping.test.ts:335:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 400, body: { error: 'Shared connections are available only in this Mac owner profile.', code: 'INVALID_MCP_SERVER', details: [Object] } },`
  - actual: `{ status: 400, body: { error: 'Check the highlighted server field and try again. (error ERR-0000-0000-0000-0000)', code: 'INVALID_MCP_SERVER', details: [Object] } },`

### pull-submissions-tw4.unit (3 failing cases in log)
- **pull characterization: failure logs private stack under the response reference** — `apps/website/src/server/inbound/admin-http/http/__tests__/assert-admin-response.ts:84:12`
  - assertion: 'match',
  - expected: `/^ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/,`
  - actual: `undefined,`
- **pull characterization: failure logs private message under the response reference** — `apps/website/src/server/inbound/admin-http/http/__tests__/assert-admin-response.ts:84:12`
  - assertion: 'match',
  - expected: `/^ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/,`
  - actual: `undefined,`
- **pull characterization: failure logs private rejection under the response reference** — `apps/website/src/server/inbound/admin-http/http/__tests__/assert-admin-response.ts:84:12`
  - assertion: 'match',
  - expected: `/^ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/,`
  - actual: `undefined,`

### pull-submissions.unit (1 failing cases in log)
- **forms submissions pull: a thrown pull is a private 500 that names a reference the server log repeats** — `apps/website/src/server/inbound/admin-http/http/__tests__/assert-admin-response.ts:84:12`
  - assertion: 'match',
  - expected: `/^ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/,`
  - actual: `undefined,`

### integrations/create (7 failing cases in log)
- **create: no body at all (req.body undefined) still 400s on the missing-label validation** — `apps/website/src/server/inbound/admin-http/routes/integrations/__tests__/create.test.ts:99:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'label is required' },`
  - actual: `{ error: 'Check the webhook label and destination before saving. (error ERR-7E57-0000-0000-0000)' },`
- **create: empty object body 400s — label is required** — `apps/website/src/server/inbound/admin-http/routes/integrations/__tests__/create.test.ts:106:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'label is required' },`
  - actual: `{ error: 'Check the webhook label and destination before saving. (error ERR-7E57-0000-0000-0000)' },`
- **create: label present, malformed targetUrl 400s** — `apps/website/src/server/inbound/admin-http/routes/integrations/__tests__/create.test.ts:113:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "target_url 'not-a-url' is not a valid URL" },`
  - actual: `{ error: 'Check the webhook label and destination before saving. (error ERR-7E57-0000-0000-0000)' },`
- **create: label + non-https targetUrl 400s** — `apps/website/src/server/inbound/admin-http/routes/integrations/__tests__/create.test.ts:120:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'target_url must use https://' },`
  - actual: `{ error: 'Check the webhook label and destination before saving. (error ERR-7E57-0000-0000-0000)' },`
- **create: label + https targetUrl but disallowed egress target 400s** — `apps/website/src/server/inbound/admin-http/routes/integrations/__tests__/create.test.ts:129:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "target_url 'https://example.com/hook' is not an allowed egress target" },`
  - actual: `{ error: 'Check the webhook label and destination before saving. (error ERR-7E57-0000-0000-0000)' },`
- **create: valid label/url, topics omitted (defaults to []) 400s — at least one topic is required** — `apps/website/src/server/inbound/admin-http/routes/integrations/__tests__/create.test.ts:136:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'at least one topic is required' },`
  - actual: `{ error: 'Check the webhook label and destination before saving. (error ERR-7E57-0000-0000-0000)' },`
- **create: valid label/url, topics is not an array 400s the same way as omitted** — `apps/website/src/server/inbound/admin-http/routes/integrations/__tests__/create.test.ts:143:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'at least one topic is required' },`
  - actual: `{ error: 'Check the webhook label and destination before saving. (error ERR-7E57-0000-0000-0000)' },`

### create-delete-pause.integration (3 failing cases in log)
- **create: missing targetUrl 400s** — `apps/website/src/server/inbound/admin-http/routes/integrations/__tests__/integration/create-delete-pause.integration.test.ts:194:10`
  - assertion: 'strictEqual',
  - expected: `"target_url '' is not a valid URL",`
  - actual: `'Check the webhook label and destination before saving. (error ERR-E4B6-B79D-2440-D2A5)',`
- **delete: `req.params.subscriptionId ?? ""` fallback, forced via a direct handler call on the REAL composed app -- falls through to deleteSubscription with id:"", 404s with the not-found message for an empty id** — `apps/website/src/server/inbound/admin-http/routes/integrations/__tests__/integration/create-delete-pause.integration.test.ts:321:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "webhook subscription '' was not found" },`
  - actual: `{ error: 'This webhook subscription could not be found. Refresh the list. (error ERR-8538-22F0-0A26-DE42)' },`
- **pause: `req.params.subscriptionId ?? ""` fallback, forced via a direct handler call on the REAL composed app -- falls through to pauseSubscription with id:"", 404s with the not-found message for an empty id** — `apps/website/src/server/inbound/admin-http/routes/integrations/__tests__/integration/create-delete-pause.integration.test.ts:479:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "webhook subscription '' was not found" },`
  - actual: `{ error: 'This webhook subscription could not be found. Refresh the list. (error ERR-ED56-2DA8-C39B-F2E6)' },`

### integrations-route-failures.unit (2 failing cases in log)
- **integrations delete: `req.params.subscriptionId ?? ""` fallback, forced via a direct handler call, resolves the empty id to the ordinary not-found** — `apps/website/src/server/inbound/admin-http/routes/integrations/__tests__/integrations-route-failures.unit.test.ts:76:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ statusCode: 404, jsonBody: { error: "webhook subscription '' was not found" } },`
  - actual: `{ statusCode: 404, jsonBody: { error: 'This webhook subscription could not be found. Refresh the list. (error ERR-7E57-0000-0000-0000)' } },`
- **integrations pause: `req.params.subscriptionId ?? ""` fallback, forced via a direct handler call, resolves the empty id to the ordinary not-found** — `apps/website/src/server/inbound/admin-http/routes/integrations/__tests__/integrations-route-failures.unit.test.ts:76:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ statusCode: 404, jsonBody: { error: "webhook subscription '' was not found" } },`
  - actual: `{ statusCode: 404, jsonBody: { error: 'This webhook subscription could not be found. Refresh the list. (error ERR-7E57-0000-0000-0000)' } },`

### members/disable (2 failing cases in log)
- **MEMBER_DISABLE route: direct invoke fallback for nullish params.memberId (`req.params.memberId ?? ""`) answers the member-not-found 404** — `apps/website/src/server/inbound/admin-http/routes/members/__tests__/disable.test.ts:104:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "member '' was not found" },`
  - actual: `{ error: 'This member could not be found. Refresh the member list. (error ERR-7E57-0000-0000-0000)' },`
- **MEMBER_DISABLE route: 404 when the member does not exist** — `apps/website/src/server/inbound/admin-http/routes/members/__tests__/disable.test.ts:184:10`
  - assertion: 'match',
  - expected: `/'does-not-exist' was not found/,`
  - actual: `'This member could not be found. Refresh the member list. (error ERR-7E57-0000-0000-0000)',`

### members/disable.unit (1 failing cases in log)
- **MEMBER_DISABLE route: 400 VALIDATION_ERROR when disableMember throws MemberValidationError (currently dead, defensive)** — `apps/website/src/server/inbound/admin-http/routes/members/__tests__/disable.unit.test.ts:42:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'member cannot be disabled (hypothetical future rule)' },`
  - actual: `{ error: 'Check the member details and try again. (error ERR-7E57-0000-0000-0000)' },`

### members-route-failures.unit (2 failing cases in log)
- **members list: more members than one page answers with nextCursor; a cursor the list did not issue is a 400** — `apps/website/src/server/inbound/admin-http/routes/members/__tests__/members-route-failures.unit.test.ts:49:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 400, body: { error: 'invalid cursor', code: 'VALIDATION_ERROR' } },`
  - actual: `{ status: 400, body: { error: 'The member list cursor is invalid. Refresh the list and try again. (error ERR-7E57-0000-0000-0000)', code: 'VALIDATION_ERROR' } },`
- **members disable: `req.params.memberId ?? ""` fallback, forced via a direct handler call, resolves the empty id to the ordinary not-found** — `apps/website/src/server/inbound/admin-http/routes/members/__tests__/members-route-failures.unit.test.ts:85:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ statusCode: 404, jsonBody: { error: "member '' was not found" } },`
  - actual: `{ statusCode: 404, jsonBody: { error: 'This member could not be found. Refresh the member list. (error ERR-7E57-0000-0000-0000)' } },`

### h4-magic-link.unit (2 failing cases in log)
- **admin magic link maps MemberSignInUnavailableError without leaking delivery details** — `apps/website/src/server/inbound/admin-http/http/__tests__/assert-admin-response.ts:20:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ statusCode: 503, jsonBody: { error: 'Site mail is disabled', code: 'MEMBER_SIGN_IN_UNAVAILABLE' } },`
  - actual: `{ statusCode: 503, jsonBody: { error: 'The site could not send the sign-in link. Check the mail configuration. (error ERR-7E57-0000-0000-0000)', code: 'MEMBER_SIGN_IN_UNAVAILABLE' } },`
- **admin magic link maps MemberValidationError without leaking delivery details** — `apps/website/src/server/inbound/admin-http/http/__tests__/assert-admin-response.ts:20:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ statusCode: 400, jsonBody: { error: 'invalid address' } },`
  - actual: `{ statusCode: 400, jsonBody: { error: 'Check the member details and try again. (error ERR-7E57-0000-0000-0000)' } },`

### create-list (2 failing cases in log)
- **create-list: missing name or slug returns 400** — `apps/website/src/server/inbound/admin-http/routes/newsletter/__tests__/create-list.test.ts:76:10`
  - assertion: 'strictEqual',
  - expected: `400,`
  - actual: `500,`
- **create-list: empty and whitespace-only fields are refused without storing a list** — `apps/website/src/server/inbound/admin-http/routes/newsletter/__tests__/create-list.test.ts:195:12`
  - assertion: 'strictEqual',
  - expected: `'name must not be empty',`
  - actual: `'Check the newsletter settings and try again. (error ERR-7E57-0000-0000-0000)',`

### error-mapping (10 failing cases in log)
- **newsletter validation maps to its exact HTTP contract** — `apps/website/src/server/inbound/admin-http/http/__tests__/assert-admin-response.ts:20:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 400, body: { error: 'bad subject', code: 'NEWSLETTER_VALIDATION_ERROR', details: [Object] } },`
  - actual: `{ status: 400, body: { error: 'Check the newsletter settings and try again. (error ERR-2FA3-6BFC-4DDF-9D68)', code: 'NEWSLETTER_VALIDATION_ERROR', details: [Object] } },`
- **newsletter subscriber missing maps to its exact HTTP contract** — `apps/website/src/server/inbound/admin-http/http/__tests__/assert-admin-response.ts:20:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 400, body: { error: 'member absent', code: 'NEWSLETTER_SUBSCRIBER_NOT_FOUND', details: [Object] } },`
  - actual: `{ status: 400, body: { error: 'The subscriber could not be found. Refresh the subscriber list. (error ERR-2213-F2A9-A00A-A7DD)', code: 'NEWSLETTER_SUBSCRIBER_NOT_FOUND', details: [Object] } },`
- **newsletter campaign not editable maps to its exact HTTP contract** — `apps/website/src/server/inbound/admin-http/http/__tests__/assert-admin-response.ts:20:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 409, body: { error: 'already sent', code: 'NEWSLETTER_CAMPAIGN_NOT_EDITABLE', details: [Object] } },`
  - actual: `{ status: 409, body: { error: 'This campaign can no longer be edited. Create a new draft to make changes. (error ERR-2B20-5599-D48D-DA04)', code: 'NEWSLETTER_CAMPAIGN_NOT_EDITABLE', details: [Object] } },`
- **newsletter default list protected maps to its exact HTTP contract** — `apps/website/src/server/inbound/admin-http/http/__tests__/assert-admin-response.ts:20:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 409, body: { error: 'protected list', code: 'NEWSLETTER_DEFAULT_LIST_PROTECTED', details: [Object] } },`
  - actual: `{ status: 409, body: { error: 'The default newsletter list cannot be removed. (error ERR-00B1-7328-9F03-253E)', code: 'NEWSLETTER_DEFAULT_LIST_PROTECTED', details: [Object] } },`
- **newsletter version conflict maps to its exact HTTP contract** — `apps/website/src/server/inbound/admin-http/http/__tests__/assert-admin-response.ts:20:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 409, body: { error: 'stale campaign', code: 'NEWSLETTER_CONFLICT', details: [Object] } },`
  - actual: `{ status: 409, body: { error: 'The newsletter record changed. Refresh it before trying again. (error ERR-E418-E9D2-B6BD-2B53)', code: 'NEWSLETTER_CONFLICT', details: [Object] } },`
- **newsletter launch gate maps to its exact HTTP contract** — `apps/website/src/server/inbound/admin-http/http/__tests__/assert-admin-response.ts:20:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 409, body: { error: 'launch blocked', code: 'NEWSLETTER_LAUNCH_GATE_BLOCKED', details: [Object] } },`
  - actual: `{ status: 409, body: { error: 'Complete the newsletter sending setup before trying again. (error ERR-D166-B60B-71C9-2D7C)', code: 'NEWSLETTER_LAUNCH_GATE_BLOCKED', details: [Object] } },`
- **newsletter campaign missing maps to its exact HTTP contract** — `apps/website/src/server/inbound/admin-http/http/__tests__/assert-admin-response.ts:20:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 404, body: { error: 'campaign absent', code: 'NEWSLETTER_CAMPAIGN_NOT_FOUND' } },`
  - actual: `{ status: 404, body: { error: 'This campaign could not be found. Refresh the campaign list. (error ERR-8C57-33C6-04EA-C6B5)', code: 'NEWSLETTER_CAMPAIGN_NOT_FOUND' } },`
- **newsletter list missing maps to its exact HTTP contract** — `apps/website/src/server/inbound/admin-http/http/__tests__/assert-admin-response.ts:20:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 404, body: { error: 'list absent', code: 'NEWSLETTER_LIST_NOT_FOUND' } },`
  - actual: `{ status: 404, body: { error: 'This newsletter list could not be found. Refresh the lists. (error ERR-58BB-01BD-64AA-B6A6)', code: 'NEWSLETTER_LIST_NOT_FOUND' } },`
- **newsletter subscription missing maps to its exact HTTP contract** — `apps/website/src/server/inbound/admin-http/http/__tests__/assert-admin-response.ts:20:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 404, body: { error: 'subscription absent', code: 'NEWSLETTER_SUBSCRIPTION_NOT_FOUND' } },`
  - actual: `{ status: 404, body: { error: 'This subscription could not be found. Refresh the subscriber list. (error ERR-F2B4-3842-4993-EE8A)', code: 'NEWSLETTER_SUBSCRIPTION_NOT_FOUND' } },`
- **newsletter forbidden maps to its exact HTTP contract** — `apps/website/src/server/inbound/admin-http/http/__tests__/assert-admin-response.ts:20:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 403, body: { error: 'newsletter denied', code: 'FORBIDDEN' } },`
  - actual: `{ status: 403, body: { error: 'You do not have permission to make this newsletter change. (error ERR-7F82-06D5-BF10-C2C2)', code: 'FORBIDDEN' } },`

### import-subscriptions (1 failing cases in log)
- **import-subscriptions: invalid body returns 400** — `apps/website/src/server/inbound/admin-http/routes/newsletter/__tests__/import-subscriptions.test.ts:75:10`
  - assertion: 'strictEqual',
  - expected: `400,`
  - actual: `500,`

### send-test-campaign (1 failing cases in log)
- **send-test-campaign: registered on an app with no JSON body parser, the absent body is a 400 for testAddresses, not a 500** — `apps/website/src/server/inbound/admin-http/routes/newsletter/__tests__/send-test-campaign.test.ts:346:10`
  - assertion: 'strictEqual',
  - expected: `400,`
  - actual: `500,`

### pages-route-gaps (1 failing cases in log)
- **pages get-by-id / update / delete: `req.params.pageId ?? ""` fallback resolves no page and is the ENTRY_NOT_FOUND 404** — `apps/website/src/server/inbound/admin-http/routes/pages/__tests__/pages-route-gaps.test.ts:195:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "post '' was not found", code: 'ENTRY_NOT_FOUND' },`
  - actual: `{ error: 'This page could not be found. Refresh the page list. (error ERR-7E57-0000-0000-0000)', code: 'ENTRY_NOT_FOUND' },`

### install-route.unit (1 failing cases in log)
- **installer errors map to 409 conflicts, 500 recovery, 400 other refusals and an opaque 500** — `apps/website/src/server/inbound/admin-http/http/__tests__/assert-admin-response.ts:20:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 409, body: { code: 'PLUGIN_SHADOWS_BUILT_IN', error: 'msg PLUGIN_SHADOWS_BUILT_IN' } },`
  - actual: `{ status: 409, body: { code: 'PLUGIN_SHADOWS_BUILT_IN', error: 'Could not install the plugin. Check the package and the installed plugin list. (error ERR-0000-0000-0000-0000)' } },`

### preview-route.unit (1 failing cases in log)
- **a failing filter is 422 PLUGIN_HOOK_FAILED with fixed text, never the plugin's own error** — `apps/website/src/server/inbound/admin-http/routes/plugins/__tests__/unit/preview-route.unit.test.ts:138:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 422, body: { error: 'a site plugin (content-analyzer) failed on this draft; nothing was saved', code: 'PLUGIN_HOOK_FAILED', pluginId: 'content-analyzer' } },`
  - actual: `{ status: 422, body: { error: 'a site plugin (content-analyzer) failed on this draft; nothing was saved (error ERR-0000-0000-0000-0000)', code: 'PLUGIN_HOOK_FAILED', pluginId: 'content-analyzer' } },`

### provider-settings-route.unit (1 failing cases in log)
- **project key use reports a typed unknown-key refusal as 400 and keeps opaque failures private** — `apps/website/src/server/inbound/admin-http/http/__tests__/assert-admin-response.ts:20:10`
  - assertion: 'deepStrictEqual',
  - expected: `[ 400, { error: 'Unknown project key' } ],`
  - actual: `[ 400, { error: 'This project key could not be used. Check that the key is still available. (error ERR-7E57-0000-0000-0000)' } ],`

### posts/author (1 failing cases in log)
- **REST create, update and autosave reject overlong credit with the same error and no writes** — `apps/website/src/server/inbound/admin-http/routes/posts/__tests__/author.test.ts:91:12`
  - assertion: 'strictEqual',
  - expected: `'author must be at most 200 characters',`
  - actual: `'Check the draft author and try saving again. (error ERR-7E57-0000-0000-0000)',`

### posts/read-routes (1 failing cases in log)
- **post read routes (direct invoke): missing :workspaceId 404s both routes; a missing :postId is an ordinary not-found** — `apps/website/src/server/inbound/admin-http/routes/posts/__tests__/read-routes.test.ts:90:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "post '' was not found" },`
  - actual: `{ error: 'This post could not be found. Refresh the post list. (error ERR-D4DD-48A5-9E6E-DEE4)' },`

### h4-autosave.unit (1 failing cases in log)
- **autosave refuses invalid byline {"author":"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"} before a write** — `apps/website/src/server/inbound/admin-http/routes/posts/__tests__/unit/h4-autosave.unit.test.ts:26:12`
  - assertion: 'strictEqual',
  - expected: `'author must be at most 200 characters',`
  - actual: `'Check the draft author and try saving again. (error ERR-7E57-0000-0000-0000)',`

### presentation/get (1 failing cases in log)
- **presentation get: no presentation_settings row for the workspace surfaces PresentationSettingsNotFoundError as a 404** — `apps/website/src/server/inbound/admin-http/routes/presentation/__tests__/get.test.ts:103:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "presentation settings for workspace 'workspace-local' were not found" },`
  - actual: `{ error: 'Presentation settings could not be found. Check that the site has been set up. (error ERR-7E57-0000-0000-0000)' },`

### patch-active-theme (3 failing cases in log)
- **presentation patch: structure drafts use the shared readiness message and cannot save until styled** — `apps/website/src/server/inbound/admin-http/routes/presentation/__tests__/patch-active-theme.test.ts:108:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'This structure copy still needs styling. Ask the assistant to finish its design before activating it.' },`
  - actual: `{ error: 'Choose a valid theme and check its presentation settings. (error ERR-7E57-0000-0000-0000)' },`
- **presentation patch: a body with no activeThemeId falls back to '' via `req.body?.activeThemeId ?? ""`, which is never an allowed theme id -> 400 PresentationSettingsValidationError** — `apps/website/src/server/inbound/admin-http/routes/presentation/__tests__/patch-active-theme.test.ts:127:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "theme '' is not supported" },`
  - actual: `{ error: 'Choose a valid theme and check its presentation settings. (error ERR-7E57-0000-0000-0000)' },`
- **presentation patch: no presentation_settings row for the workspace surfaces PresentationSettingsNotFoundError as a 404, even for a validly-shaped theme id** — `apps/website/src/server/inbound/admin-http/routes/presentation/__tests__/patch-active-theme.test.ts:135:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "presentation settings for workspace 'workspace-local' were not found" },`
  - actual: `{ error: 'Presentation settings could not be found. Check that the site has been set up. (error ERR-7E57-0000-0000-0000)' },`

### backstop.routes.pins (2 failing cases in log)
- **plan to a live site that refuses the connection answers the actionable 502** — `apps/website/src/server/inbound/admin-http/routes/publish-content/__tests__/backstop.routes.pins.test.ts:303:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 502, body: { error: "the peer at 'live.example' could not be reached. The peer refused the connection; check that it is running and reachable.", code: 'PEER_UNREACHABLE' } },`
  - actual: `{ status: 502, body: { error: 'Could not complete the request to the destination. Check the destination and connection. (error ERR-0000-0000-0000-0000)', code: 'PEER_UNREACHABLE' } },`
- **plan with overwrite ticks to an older live site answers its update-live 502** — `apps/website/src/server/inbound/admin-http/routes/publish-content/__tests__/backstop.routes.pins.test.ts:316:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 502, body: { error: "https://live.example is on an older Tovu, so it can't overwrite these yet. Update https://live.example, then publish again.", code: 'PEER_CANNOT_OVERWRITE' } },`
  - actual: `{ status: 502, body: { error: 'Could not complete the request to the destination. Check the destination and connection. (error ERR-0000-0000-0000-0000)', code: 'PEER_CANNOT_OVERWRITE' } },`

### import-errors (5 failing cases in log)
- **disk refusal and a real failure through the same sender (disk then crash): only the real failure is an incident** — `apps/website/src/server/inbound/shared/admin-failure.ts:72:3`
  - assertion: TypeError [Error]: Cannot redefine property: Symbol(jini.route-outcome)
  - expected: ``
  - actual: ``
- **disk refusal and a real failure through the same sender (crash then disk): only the real failure is an incident** — `apps/website/src/server/inbound/shared/admin-failure.ts:72:3`
  - assertion: TypeError [Error]: Cannot redefine property: Symbol(jini.route-outcome)
  - expected: ``
  - actual: ``
- **each known import error maps to its status and code, keeping its message** — `apps/website/src/server/inbound/admin-http/routes/publish-content/__tests__/import-errors.test.ts:105:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 403, body: { error: 'not allowed', code: 'NOT_AUTHORIZED' } },`
  - actual: `{ status: 403, body: { error: 'This account cannot import the selected content. (error ERR-0000-0000-0000-0000)', code: 'NOT_AUTHORIZED' } },`
- **a plugin save-hook refusal mid-import is a 500 PLUGIN_HOOK_FAILED naming the plugin, like the posts routes** — `apps/website/src/server/inbound/admin-http/routes/publish-content/__tests__/import-errors.test.ts:111:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 500, body: { error: 'a site plugin (seo) refused item post:p-2; items applied before it stay saved, so check the import history before retrying', code: 'PLUGIN_HOOK_FAILED', pluginId: 'seo' } },`
  - actual: `{ status: 500, body: { error: 'a site plugin (seo) refused item post:p-2; items applied before it stay saved, so check the import history before retrying (error ERR-0000-0000-0000-0000)', code: 'PLUGIN_HOOK_FAILED', pluginId: 'seo' } },`
- **an explicit 503 override preserves default 507 behavior for other admin callers** — `apps/website/src/server/inbound/shared/admin-failure.ts:72:3`
  - assertion: TypeError [Error]: Cannot redefine property: Symbol(jini.route-outcome)
  - expected: ``
  - actual: ``

### import.routes.pins (3 failing cases in log)
- **import/plan lets an API key send empty ticks: the request reaches the ceremony** — `apps/website/src/server/inbound/admin-http/routes/publish-content/__tests__/import.routes.pins.test.ts:56:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "principal 'owner' is not authorized for 'publish_content.read' (principal_disabled)", code: 'NOT_AUTHORIZED' },`
  - actual: `{ error: 'This account cannot import the selected content. (error ERR-0000-0000-0000-0000)', code: 'NOT_AUTHORIZED' },`
- **import/confirm answers a gateway refusal through the import error mapping: the exact 403** — `apps/website/src/server/inbound/admin-http/routes/publish-content/__tests__/import.routes.pins.test.ts:122:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 403, body: { error: "principal 'owner' is not authorized for 'publish_content.apply' (fixture)", code: 'NOT_AUTHORIZED' } },`
  - actual: `{ status: 403, body: { error: 'This account cannot import the selected content. (error ERR-0000-0000-0000-0000)', code: 'NOT_AUTHORIZED' } },`
- **import/execute answers a gateway failure after the pre-check through the import error mapping** — `apps/website/src/server/inbound/admin-http/routes/publish-content/__tests__/import.routes.pins.test.ts:140:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 409, body: { error: 'confirmation token was not found', code: 'TOKEN_EXPIRED' } },`
  - actual: `{ status: 409, body: { error: 'The import confirmation expired. Review the import and confirm again. (error ERR-0000-0000-0000-0000)', code: 'TOKEN_EXPIRED' } },`

### peer-transport.routes.pins (22 failing cases in log)
- **push/plan maps PublishContentPeerNotFoundError to 404 PEER_NOT_FOUND with its own message** — `apps/website/src/server/inbound/admin-http/routes/publish-content/__tests__/peer-transport.routes.pins.test.ts:55:14`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 404, body: { error: "peer 'peer-1' was not found", code: 'PEER_NOT_FOUND' } },`
  - actual: `{ status: 404, body: { error: 'The destination is no longer connected. Choose a connected site. (error ERR-0000-0000-0000-0000)', code: 'PEER_NOT_FOUND' } },`
- **push/plan maps PublishTrustHandshakeError to 502 PUBLISH_TRUST_HANDSHAKE_FAILED with its own message** — `apps/website/src/server/inbound/admin-http/routes/publish-content/__tests__/peer-transport.routes.pins.test.ts:55:14`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 502, body: { error: 'live.example does not accept publishes from this computer yet', code: 'PUBLISH_TRUST_HANDSHAKE_FAILED' } },`
  - actual: `{ status: 502, body: { error: 'Could not confirm publishing access with the destination. Check the connection on both sites. (error ERR-0000-0000-0000-0000)', code: 'PUBLISH_TRUST_HANDSHAKE_FAILED' } },`
- **push/plan maps PublishContentPeerCredentialMissingError to 409 PEER_CREDENTIAL_MISSING with its own message** — `apps/website/src/server/inbound/admin-http/routes/publish-content/__tests__/peer-transport.routes.pins.test.ts:55:14`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 409, body: { error: "peer 'peer-1' has no saved credential", code: 'PEER_CREDENTIAL_MISSING' } },`
  - actual: `{ status: 409, body: { error: 'Reconnect the destination to restore its publishing credential. (error ERR-0000-0000-0000-0000)', code: 'PEER_CREDENTIAL_MISSING' } },`
- **push/plan maps PublishContentPeerSecretStoreUnconfiguredError to 503 SECRET_STORE_UNCONFIGURED with its own message** — `apps/website/src/server/inbound/admin-http/routes/publish-content/__tests__/peer-transport.routes.pins.test.ts:55:14`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 503, body: { error: "peer 'Live' credential could not be opened", code: 'SECRET_STORE_UNCONFIGURED' } },`
  - actual: `{ status: 503, body: { error: 'Set up or restore the site key before reconnecting the destination. (error ERR-0000-0000-0000-0000)', code: 'SECRET_STORE_UNCONFIGURED' } },`
- **push/plan maps PublishContentPeerTransportError to 502 PEER_REJECTED with its own message** — `apps/website/src/server/inbound/admin-http/routes/publish-content/__tests__/peer-transport.routes.pins.test.ts:55:14`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 502, body: { error: 'peer answered 401', code: 'PEER_REJECTED' } },`
  - actual: `{ status: 502, body: { error: 'Could not complete the request to the destination. Check the destination and connection. (error ERR-0000-0000-0000-0000)', code: 'PEER_REJECTED' } },`
- **push/confirm maps PublishContentPeerNotFoundError to 404 PEER_NOT_FOUND with its own message** — `apps/website/src/server/inbound/admin-http/routes/publish-content/__tests__/peer-transport.routes.pins.test.ts:55:14`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 404, body: { error: "peer 'peer-1' was not found", code: 'PEER_NOT_FOUND' } },`
  - actual: `{ status: 404, body: { error: 'The destination is no longer connected. Choose a connected site. (error ERR-0000-0000-0000-0000)', code: 'PEER_NOT_FOUND' } },`
- **push/confirm maps PublishTrustHandshakeError to 502 PUBLISH_TRUST_HANDSHAKE_FAILED with its own message** — `apps/website/src/server/inbound/admin-http/routes/publish-content/__tests__/peer-transport.routes.pins.test.ts:55:14`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 502, body: { error: 'live.example does not accept publishes from this computer yet', code: 'PUBLISH_TRUST_HANDSHAKE_FAILED' } },`
  - actual: `{ status: 502, body: { error: 'Could not confirm publishing access with the destination. Check the connection on both sites. (error ERR-0000-0000-0000-0000)', code: 'PUBLISH_TRUST_HANDSHAKE_FAILED' } },`
- **push/confirm maps PublishContentPeerCredentialMissingError to 409 PEER_CREDENTIAL_MISSING with its own message** — `apps/website/src/server/inbound/admin-http/routes/publish-content/__tests__/peer-transport.routes.pins.test.ts:55:14`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 409, body: { error: "peer 'peer-1' has no saved credential", code: 'PEER_CREDENTIAL_MISSING' } },`
  - actual: `{ status: 409, body: { error: 'Reconnect the destination to restore its publishing credential. (error ERR-0000-0000-0000-0000)', code: 'PEER_CREDENTIAL_MISSING' } },`
- **push/confirm maps PublishContentPeerSecretStoreUnconfiguredError to 503 SECRET_STORE_UNCONFIGURED with its own message** — `apps/website/src/server/inbound/admin-http/routes/publish-content/__tests__/peer-transport.routes.pins.test.ts:55:14`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 503, body: { error: "peer 'Live' credential could not be opened", code: 'SECRET_STORE_UNCONFIGURED' } },`
  - actual: `{ status: 503, body: { error: 'Set up or restore the site key before reconnecting the destination. (error ERR-0000-0000-0000-0000)', code: 'SECRET_STORE_UNCONFIGURED' } },`
- **push/confirm maps PublishContentPeerTransportError to 502 PEER_REJECTED with its own message** — `apps/website/src/server/inbound/admin-http/routes/publish-content/__tests__/peer-transport.routes.pins.test.ts:55:14`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 502, body: { error: 'peer answered 401', code: 'PEER_REJECTED' } },`
  - actual: `{ status: 502, body: { error: 'Could not complete the request to the destination. Check the destination and connection. (error ERR-0000-0000-0000-0000)', code: 'PEER_REJECTED' } },`
- **push/execute maps PublishContentPeerNotFoundError to 404 PEER_NOT_FOUND with its own message** — `apps/website/src/server/inbound/admin-http/routes/publish-content/__tests__/peer-transport.routes.pins.test.ts:55:14`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 404, body: { error: "peer 'peer-1' was not found", code: 'PEER_NOT_FOUND' } },`
  - actual: `{ status: 404, body: { error: 'The destination is no longer connected. Choose a connected site. (error ERR-0000-0000-0000-0000)', code: 'PEER_NOT_FOUND' } },`
- **push/execute maps PublishTrustHandshakeError to 502 PUBLISH_TRUST_HANDSHAKE_FAILED with its own message** — `apps/website/src/server/inbound/admin-http/routes/publish-content/__tests__/peer-transport.routes.pins.test.ts:55:14`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 502, body: { error: 'live.example does not accept publishes from this computer yet', code: 'PUBLISH_TRUST_HANDSHAKE_FAILED' } },`
  - actual: `{ status: 502, body: { error: 'Could not confirm publishing access with the destination. Check the connection on both sites. (error ERR-0000-0000-0000-0000)', code: 'PUBLISH_TRUST_HANDSHAKE_FAILED' } },`
- **push/execute maps PublishContentPeerCredentialMissingError to 409 PEER_CREDENTIAL_MISSING with its own message** — `apps/website/src/server/inbound/admin-http/routes/publish-content/__tests__/peer-transport.routes.pins.test.ts:55:14`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 409, body: { error: "peer 'peer-1' has no saved credential", code: 'PEER_CREDENTIAL_MISSING' } },`
  - actual: `{ status: 409, body: { error: 'Reconnect the destination to restore its publishing credential. (error ERR-0000-0000-0000-0000)', code: 'PEER_CREDENTIAL_MISSING' } },`
- **push/execute maps PublishContentPeerSecretStoreUnconfiguredError to 503 SECRET_STORE_UNCONFIGURED with its own message** — `apps/website/src/server/inbound/admin-http/routes/publish-content/__tests__/peer-transport.routes.pins.test.ts:55:14`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 503, body: { error: "peer 'Live' credential could not be opened", code: 'SECRET_STORE_UNCONFIGURED' } },`
  - actual: `{ status: 503, body: { error: 'Set up or restore the site key before reconnecting the destination. (error ERR-0000-0000-0000-0000)', code: 'SECRET_STORE_UNCONFIGURED' } },`
- **push/execute maps PublishContentPeerTransportError to 502 PEER_REJECTED with its own message** — `apps/website/src/server/inbound/admin-http/routes/publish-content/__tests__/peer-transport.routes.pins.test.ts:55:14`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 502, body: { error: 'peer answered 401', code: 'PEER_REJECTED' } },`
  - actual: `{ status: 502, body: { error: 'Could not complete the request to the destination. Check the destination and connection. (error ERR-0000-0000-0000-0000)', code: 'PEER_REJECTED' } },`
- **pull maps PublishContentPeerNotFoundError to 404 PEER_NOT_FOUND with its own message** — `apps/website/src/server/inbound/admin-http/routes/publish-content/__tests__/peer-transport.routes.pins.test.ts:55:14`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 404, body: { error: "peer 'peer-1' was not found", code: 'PEER_NOT_FOUND' } },`
  - actual: `{ status: 404, body: { error: 'The destination is no longer connected. Choose a connected site. (error ERR-0000-0000-0000-0000)', code: 'PEER_NOT_FOUND' } },`
- **pull maps PublishTrustHandshakeError to 502 PUBLISH_TRUST_HANDSHAKE_FAILED with its own message** — `apps/website/src/server/inbound/admin-http/routes/publish-content/__tests__/peer-transport.routes.pins.test.ts:55:14`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 502, body: { error: 'live.example does not accept publishes from this computer yet', code: 'PUBLISH_TRUST_HANDSHAKE_FAILED' } },`
  - actual: `{ status: 502, body: { error: 'Could not confirm publishing access with the destination. Check the connection on both sites. (error ERR-0000-0000-0000-0000)', code: 'PUBLISH_TRUST_HANDSHAKE_FAILED' } },`
- **pull maps PublishContentPeerCredentialMissingError to 409 PEER_CREDENTIAL_MISSING with its own message** — `apps/website/src/server/inbound/admin-http/routes/publish-content/__tests__/peer-transport.routes.pins.test.ts:55:14`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 409, body: { error: "peer 'peer-1' has no saved credential", code: 'PEER_CREDENTIAL_MISSING' } },`
  - actual: `{ status: 409, body: { error: 'Reconnect the destination to restore its publishing credential. (error ERR-0000-0000-0000-0000)', code: 'PEER_CREDENTIAL_MISSING' } },`
- **pull maps PublishContentPeerSecretStoreUnconfiguredError to 503 SECRET_STORE_UNCONFIGURED with its own message** — `apps/website/src/server/inbound/admin-http/routes/publish-content/__tests__/peer-transport.routes.pins.test.ts:55:14`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 503, body: { error: "peer 'Live' credential could not be opened", code: 'SECRET_STORE_UNCONFIGURED' } },`
  - actual: `{ status: 503, body: { error: 'Set up or restore the site key before reconnecting the destination. (error ERR-0000-0000-0000-0000)', code: 'SECRET_STORE_UNCONFIGURED' } },`
- **pull maps PublishContentPeerTransportError to 502 PEER_REJECTED with its own message** — `apps/website/src/server/inbound/admin-http/routes/publish-content/__tests__/peer-transport.routes.pins.test.ts:55:14`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 502, body: { error: 'peer answered 401', code: 'PEER_REJECTED' } },`
  - actual: `{ status: 502, body: { error: 'Could not complete the request to the destination. Check the destination and connection. (error ERR-0000-0000-0000-0000)', code: 'PEER_REJECTED' } },`
- **push/plan with no parsed body plans everything and opens the peer** — `apps/website/src/server/inbound/admin-http/routes/publish-content/__tests__/peer-transport.routes.pins.test.ts:120:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 404, body: { error: "peer 'peer-1' was not found", code: 'PEER_NOT_FOUND' } },`
  - actual: `{ status: 404, body: { error: 'The destination is no longer connected. Choose a connected site. (error ERR-0000-0000-0000-0000)', code: 'PEER_NOT_FOUND' } },`
- **peer transport refusal retains the typed code and leaves unknown errors to the incident writer** — `apps/website/src/server/inbound/admin-http/routes/publish-content/__tests__/peer-transport.routes.pins.test.ts:191:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 502, body: { error: 'peer answered 401', code: 'PEER_REJECTED' } },`
  - actual: `{ status: 502, body: { error: 'Could not complete the request to the destination. Check the destination and connection. (error ERR-0000-0000-0000-0000)', code: 'PEER_REJECTED' } },`

### peers.routes (1 failing cases in log)
- **a private-address peer answers 502 with the devHostAllowlist diagnosis intact, never a generic 500** — `apps/website/src/server/inbound/admin-http/routes/publish-content/__tests__/peers.routes.test.ts:265:10`
  - assertion: 'match',
  - expected: `/devHostAllowlist/,`
  - actual: `'The destination address is blocked. Check the allowed development hosts in publishing settings. (error ERR-0000-0000-0000-0000)',`

### comments-provider-protection (4 failing cases in log)
- **a generic provider write returns 403 and leaves comments disabled** — `apps/website/src/server/inbound/admin-http/routes/settings/__tests__/comments-provider-protection.test.ts:72:10`
  - assertion: 'match',
  - expected: `/comments_set_provider/,`
  - actual: `'You do not have permission to change this setting. (error ERR-7E57-0000-0000-0000)',`
- **a settings-only principal cannot reactivate comments by clearing the provider over HTTP** — `apps/website/src/server/inbound/admin-http/routes/settings/__tests__/comments-provider-protection.test.ts:81:10`
  - assertion: 'match',
  - expected: `/comments_set_provider/,`
  - actual: `'You do not have permission to change this setting. (error ERR-7E57-0000-0000-0000)',`
- **an alias of the provider key is refused for clear, and for a reset of the alias's namespace** — `apps/website/src/server/inbound/admin-http/routes/settings/__tests__/comments-provider-protection.test.ts:101:10`
  - assertion: 'match',
  - expected: `/comments_set_provider/,`
  - actual: `'You do not have permission to change this setting. (error ERR-7E57-0000-0000-0000)',`
- **a reset whose keys include the canonical provider is refused; one that clears no provider key is unchanged** — `apps/website/src/server/inbound/admin-http/routes/settings/__tests__/comments-provider-protection.test.ts:111:10`
  - assertion: 'match',
  - expected: `/comments_set_provider/,`
  - actual: `'You do not have permission to change this setting. (error ERR-7E57-0000-0000-0000)',`

### settings/shared.unit (1 failing cases in log)
- **respondToSettingsError: the first matching mapping wins and carries the error's own message** — `apps/website/src/server/inbound/admin-http/routes/settings/__tests__/shared.unit.test.ts:104:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "definition 'x' is gone", code: 'SECOND' },`
  - actual: `{ error: 'The settings request was refused. Check the requested setting and try again.', code: 'SECOND' },`

### visitor-tools-protection.integration (6 failing cases in log)
- **generic HTTP put site.assistant.visitor_tools is denied before a write** — `apps/website/src/server/inbound/admin-http/routes/settings/__tests__/visitor-tools-protection.integration.test.ts:79:14`
  - assertion: 'match',
  - expected: `/visitor-tools management service/,`
  - actual: `'{"error":"You do not have permission to change this setting. (error ERR-7E57-0000-0000-0000)","code":"FORBIDDEN"}',`
- **generic HTTP delete site.assistant.visitor_tools is denied before a write** — `apps/website/src/server/inbound/admin-http/routes/settings/__tests__/visitor-tools-protection.integration.test.ts:79:14`
  - assertion: 'match',
  - expected: `/visitor-tools management service/,`
  - actual: `'{"error":"You do not have permission to change this setting. (error ERR-7E57-0000-0000-0000)","code":"FORBIDDEN"}',`
- **generic HTTP post site.assistant.visitor_tools is denied before a write** — `apps/website/src/server/inbound/admin-http/routes/settings/__tests__/visitor-tools-protection.integration.test.ts:79:14`
  - assertion: 'match',
  - expected: `/visitor-tools management service/,`
  - actual: `'{"error":"You do not have permission to change this setting. (error ERR-7E57-0000-0000-0000)","code":"FORBIDDEN"}',`
- **generic HTTP put site.legacy.tools is denied before a write** — `apps/website/src/server/inbound/admin-http/routes/settings/__tests__/visitor-tools-protection.integration.test.ts:79:14`
  - assertion: 'match',
  - expected: `/visitor-tools management service/,`
  - actual: `'{"error":"You do not have permission to change this setting. (error ERR-7E57-0000-0000-0000)","code":"FORBIDDEN"}',`
- **generic HTTP delete site.legacy.tools is denied before a write** — `apps/website/src/server/inbound/admin-http/routes/settings/__tests__/visitor-tools-protection.integration.test.ts:79:14`
  - assertion: 'match',
  - expected: `/visitor-tools management service/,`
  - actual: `'{"error":"You do not have permission to change this setting. (error ERR-7E57-0000-0000-0000)","code":"FORBIDDEN"}',`
- **generic HTTP post site.legacy.tools is denied before a write** — `apps/website/src/server/inbound/admin-http/routes/settings/__tests__/visitor-tools-protection.integration.test.ts:79:14`
  - assertion: 'match',
  - expected: `/visitor-tools management service/,`
  - actual: `'{"error":"You do not have permission to change this setting. (error ERR-7E57-0000-0000-0000)","code":"FORBIDDEN"}',`

### skills-http.integration (1 failing cases in log)
- **C-001: 500 surfaces the duplicate-skill-name error VERBATIM (INTERNAL_ERROR), not swallowed into a generic message** — `apps/website/src/server/inbound/admin-http/routes/skills/__tests__/integration/skills-http.integration.test.ts:172:12`
  - assertion: '==',
  - expected: `true,`
  - actual: `false,`

### mail-activity.unit (1 failing cases in log)
- **suppression removal refuses a stale reviewed revision without removing the address** — `apps/website/src/server/inbound/admin-http/routes/system/__tests__/mail-activity.unit.test.ts:75:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ statusCode: 400, jsonBody: { code: 'INVALID_INPUT', error: 'Suppression changed or no reviewed revision was supplied. Review and confirm the current suppression.' } },`
  - actual: `{ statusCode: 400, jsonBody: { error: 'Suppression changed or no reviewed revision was supplied. Review and confirm the current suppression. (error ERR-7E57-0000-0000-0000)', code: 'INVALID_INPUT' } },`

### mail-dns-and-test-send.unit (3 failing cases in log)
- **mail-dns: a missing grant is a 403 naming it; another workspace is a 404; a fault is a fixed 500** — `apps/website/src/server/__tests__/helpers/route-incident-reporter.ts:86:10`
  - assertion: 'strictEqual',
  - expected: `1,`
  - actual: `3,`
- **mail-test-send: bad input is a 400 before authorization; a missing grant is a 403; no address is a 400** — `apps/website/src/server/inbound/admin-http/routes/system/__tests__/mail-dns-and-test-send.unit.test.ts:147:10`
  - assertion: 'match',
  - expected: `/Enter a recipient/,`
  - actual: `'Choose a valid recipient address for the test email. Nothing was sent. (error ERR-7E57-0000-0000-0000)',`
- **mail-test-send without a session: a malformed body keeps its old 400, the same answer a signed-in click gets** — `apps/website/src/server/inbound/admin-http/routes/system/__tests__/mail-dns-and-test-send.unit.test.ts:184:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ statusCode: 400, jsonBody: { error: 'Choose a valid recipient address for the test email. Nothing was sent. (error ERR-7E57-0000-0000-0002)', code: 'INVALID_INPUT' } },`
  - actual: `{ statusCode: 400, jsonBody: { error: 'Choose a valid recipient address for the test email. Nothing was sent. (error ERR-7E57-0000-0000-0000)', code: 'INVALID_INPUT' } },`

### publish-site-listing.unit (2 failing cases in log)
- **publish-targets and destinations: a registry load failure is a fixed 500 that never echoes the cause** — `apps/website/src/server/inbound/admin-http/http/__tests__/assert-admin-response.ts:81:10`
  - assertion: 'strictEqual',
  - expected: `1,`
  - actual: `0,`
- **publish preview: refusals are logged; with a configured credential an invalid credentialId is a 400, an absent one inspects the named project** — `apps/website/src/server/inbound/admin-http/routes/system/__tests__/publish-site-listing.unit.test.ts:199:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'credentialId must be a non-empty string naming the selected connection. Reload and choose it again.', code: 'PROVIDER_INSPECTION_FAILED' },`
  - actual: `{ error: 'Could not inspect the hosting provider. Check its configuration and try again. (error ERR-7E57-0000-0000-0000)', code: 'PROVIDER_INSPECTION_FAILED' },`

### site-share-failures (9 failing cases in log)
- **an archive failure returns the actual job step and redacted copyable details** — `apps/website/src/server/inbound/admin-http/routes/system/__tests__/site-share-failures.test.ts:32:10`
  - assertion: 'strictEqual',
  - expected: `'ERR-1234-5678-9ABC-DEF0',`
  - actual: `undefined,`
- **POST / logs unexpected share failures with the public error id** — `apps/website/src/server/inbound/admin-http/routes/system/__tests__/site-share-failures.test.ts:130:12`
  - assertion: 'strictEqual',
  - expected: `'SHARE_FAILED',`
  - actual: `undefined,`
- **GET / logs unexpected share failures with the public error id** — `apps/website/src/server/inbound/admin-http/routes/system/__tests__/site-share-failures.test.ts:130:12`
  - assertion: 'strictEqual',
  - expected: `'SHARE_FAILED',`
  - actual: `undefined,`
- **GET /static/options logs unexpected share failures with the public error id** — `apps/website/src/server/inbound/admin-http/routes/system/__tests__/site-share-failures.test.ts:130:12`
  - assertion: 'strictEqual',
  - expected: `'SHARE_FAILED',`
  - actual: `undefined,`
- **POST /static logs unexpected share failures with the public error id** — `apps/website/src/server/inbound/admin-http/routes/system/__tests__/site-share-failures.test.ts:130:12`
  - assertion: 'strictEqual',
  - expected: `'SHARE_FAILED',`
  - actual: `undefined,`
- **POST /share/acknowledge logs unexpected share failures with the public error id** — `apps/website/src/server/inbound/admin-http/routes/system/__tests__/site-share-failures.test.ts:130:12`
  - assertion: 'strictEqual',
  - expected: `'SHARE_FAILED',`
  - actual: `undefined,`
- **DELETE /share logs unexpected share failures with the public error id** — `apps/website/src/server/inbound/admin-http/routes/system/__tests__/site-share-failures.test.ts:130:12`
  - assertion: 'strictEqual',
  - expected: `'SHARE_FAILED',`
  - actual: `undefined,`
- **DELETE /artifacts/ABCDEFGHIJKLMNOP/site.tovu.zip logs unexpected share failures with the public error id** — `apps/website/src/server/inbound/admin-http/routes/system/__tests__/site-share-failures.test.ts:130:12`
  - assertion: 'strictEqual',
  - expected: `'SHARE_FAILED',`
  - actual: `undefined,`
- **a non-Error share backend rejection is redacted and recorded once** — `apps/website/src/server/inbound/admin-http/routes/system/__tests__/site-share-failures.test.ts:161:10`
  - assertion: 'strictEqual',
  - expected: `'SHARE_FAILED',`
  - actual: `undefined,`

### site-shares.integration (2 failing cases in log)
- **share routes validate sources and authorize before effects, preserve downloads, and sanitize every backend failure** — `apps/website/src/server/inbound/admin-http/routes/system/__tests__/site-shares.integration.test.ts:40:29`
  - assertion: 'strictEqual',
  - expected: `503,`
  - actual: `500,`
- **share artifact routes admit a connected-computer grant, and every route refuses or sanitizes before effects** — `apps/website/src/server/inbound/admin-http/http/__tests__/assert-admin-response.ts:39:10`
  - assertion: 'match',
  - expected: `/^ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/,`
  - actual: `'undefined',`

### site-shares.wire (2 failing cases in log)
- **site-shares wire: RBAC denial, then the missing backend, then a missing session's redacted 500** — `apps/website/src/server/inbound/admin-http/routes/system/__tests__/site-shares.wire.test.ts:119:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ status: 503, type: 'application/json; charset=utf-8', cache: 'no-store', body: { code: 'UNAVAILABLE', message: 'Export history requires a site folder and private artifact storage.' } },`
  - actual: `{ status: 500, type: 'application/json; charset=utf-8', cache: 'no-store', body: { error: [Object] } },`
- **site-shares wire: backend refusals keep their status and step; unexpected failures are tracked SHARE_FAILED 500s** — `apps/website/src/server/inbound/admin-http/routes/system/__tests__/site-shares.wire.test.ts:171:12`
  - assertion: 'strictEqual',
  - expected: `'SHARE_FAILED',`
  - actual: `undefined,`

### h4-publish.unit (1 failing cases in log)
- **publish preview logs registry refusals and redacts credential metadata read failures** — `apps/website/src/server/inbound/admin-http/routes/system/__tests__/unit/h4-publish.unit.test.ts:34:10`
  - assertion: 'strictEqual',
  - expected: `1,`
  - actual: `0,`

### explore-file-reset-route-branches (1 failing cases in log)
- **reset on a compiled theme's generated file with NO catalog at all -> 409 NO_ORIGINAL from restoreBuiltThemeGeneratedTree's own ThemePathError** — `apps/website/src/server/inbound/admin-http/routes/themes/__tests__/explore-file-reset-route-branches.test.ts:111:10`
  - assertion: 'match',
  - expected: `/generated tree cannot be restored/,`
  - actual: `'The theme release has no stored copy to restore. (error ERR-7E57-0000-0000-0000)',`

### l255-characterization (2 failing cases in log)
- **L255 restore preserves ordering, duplicate entries, whitespace, per-row gates and all outcomes** — `apps/website/src/server/inbound/admin-http/routes/trash/__tests__/l255-characterization.test.ts:150:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ statusCode: 200, jsonBody: { restored: 2, results: [Array] } },`
  - actual: `{ statusCode: 500, jsonBody: { code: 'INTERNAL_ERROR', errorId: 'ERR-7E57-0000-0000-0000', details: [Object], error: 'The trash item restore could not be completed. Check the result before repeating this operation. Copy details and report this problem. (error ERR-7E57-0000-0000-0000)' } },`
- **L255 restore accepts the maximum selection and returns 200 when all rows are forbidden** — `apps/website/src/server/inbound/admin-http/routes/trash/__tests__/l255-characterization.test.ts:160:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ statusCode: 200, jsonBody: { restored: 0, results: [Array] } },`
  - actual: `{ statusCode: 500, jsonBody: { code: 'INTERNAL_ERROR', errorId: 'ERR-7E57-0000-0000-0000', details: [Object], error: 'The trash item restore could not be completed. Check the result before repeating this operation. Copy details and report this problem. (error ERR-7E57-0000-0000-0000)' } },`

### assign-role (3 failing cases in log)
- **ASSIGN_ROLE route: direct invoke fallback for nullish params.principalId and null body (`req.body?.roleId ?? ""`)** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/assign-role.test.ts:182:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "principal '' was not found" },`
  - actual: `{ error: 'This account or access record could not be found. Refresh the list. (error ERR-7E57-0000-0000-0000)' },`
- **ASSIGN_ROLE route: 404 NOT_FOUND when the target principal does not exist** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/assign-role.test.ts:232:10`
  - assertion: 'strictEqual',
  - expected: `"principal 'does-not-exist' was not found",`
  - actual: `'This account or access record could not be found. Refresh the list. (error ERR-7E57-0000-0000-0000)',`
- **ASSIGN_ROLE route: 404 NOT_FOUND when roleId is missing or unknown** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/assign-role.test.ts:247:10`
  - assertion: 'strictEqual',
  - expected: `"role '' was not found",`
  - actual: `'This account or access record could not be found. Refresh the list. (error ERR-7E57-0000-0000-0000)',`

### attach-policy (3 failing cases in log)
- **ATTACH_POLICY route: direct invoke fallback for nullish params.principalId and null body (`req.body?.policyId ?? ""`)** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/attach-policy.test.ts:149:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "principal '' was not found" },`
  - actual: `{ error: 'This account or access record could not be found. Refresh the list. (error ERR-7E57-0000-0000-0000)' },`
- **ATTACH_POLICY route: 404 NOT_FOUND when the target principal does not exist** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/attach-policy.test.ts:199:10`
  - assertion: 'strictEqual',
  - expected: `"principal 'does-not-exist' was not found",`
  - actual: `'This account or access record could not be found. Refresh the list. (error ERR-7E57-0000-0000-0000)',`
- **ATTACH_POLICY route: 404 NOT_FOUND when policyId is missing or unknown** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/attach-policy.test.ts:214:10`
  - assertion: 'strictEqual',
  - expected: `"policy '' was not found",`
  - actual: `'This account or access record could not be found. Refresh the list. (error ERR-7E57-0000-0000-0000)',`

### create-policy (1 failing cases in log)
- **CREATE_POLICY route: direct invoke with empty/null rawBody** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/create-policy.test.ts:191:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'policy name is required', code: 'VALIDATION_ERROR' },`
  - actual: `{ error: 'Check the account or permission settings and try again. (error ERR-7E57-0000-0000-0000)', code: 'VALIDATION_ERROR' },`

### create-role (1 failing cases in log)
- **CREATE_ROLE route: omitted or null names are refused without creating a role** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/create-role.test.ts:133:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ code: 'VALIDATION_ERROR', error: 'role name is required' },`
  - actual: `{ error: 'Check the account or permission settings and try again. (error ERR-7E57-0000-0000-0000)', code: 'VALIDATION_ERROR' },`

### users/create (3 failing cases in log)
- **CREATE_USER route: 201 on success, with email provided** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/create.test.ts:153:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ principalId: '97a54ccb-bcb9-4293-bd43-097b1a009daf', workspaceId: 'workspace-local', username: 'newoperator', email: 'newoperator@example.com', status: 'active', createdAt: '2026-12-12T02:17:00.421Z', roleIds: [], policyIds: [] },`
  - actual: `{ principalId: '97a54ccb-bcb9-4293-bd43-097b1a009daf', workspaceId: 'workspace-local', username: 'newoperator', email: 'newoperator@example.com', status: 'active', createdAt: '2026-12-12T02:17:00.421Z', roleIds: [], policyIds: [], version: 1 },`
- **CREATE_USER route: rejects missing or null passwords without creating an account** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/create.test.ts:203:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'username and password are required', code: 'VALIDATION_ERROR' },`
  - actual: `{ error: 'Check the account or permission settings and try again. (error ERR-7E57-0000-0000-0000)', code: 'VALIDATION_ERROR' },`
- **CREATE_USER route: preserves the conflict response when the username is renamed before the Trash recheck** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/create.test.ts:257:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "username 'renamed-conflict' is already in use", code: 'RESOURCE_CONFLICT', details: { field: 'username' } },`
  - actual: `{ error: 'This account or access record conflicts with an existing one. Check the existing records. (error ERR-7E57-0000-0000-0000)', code: 'RESOURCE_CONFLICT', details: { field: 'username' } },`

### delete-policy (1 failing cases in log)
- **DELETE_POLICY route: direct invoke fallback for nullish params.policyId** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/delete-policy.test.ts:96:10`
  - assertion: 'strictEqual',
  - expected: `"policy '' was not found",`
  - actual: `'This account or access record could not be found. Refresh the list. (error ERR-7E57-0000-0000-0000)',`

### delete-role (1 failing cases in log)
- **DELETE_ROLE route: direct invoke fallback for nullish params.roleId** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/delete-role.test.ts:96:10`
  - assertion: 'strictEqual',
  - expected: `"role '' was not found",`
  - actual: `'This account or access record could not be found. Refresh the list. (error ERR-7E57-0000-0000-0000)',`

### users/disable (4 failing cases in log)
- **REQ-13: DISABLE_PRINCIPAL route: 409 OWNER_REQUIRED when the target is the seeded owner** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/disable.test.ts:213:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'the seeded owner principal can never be disabled', code: 'OWNER_REQUIRED' },`
  - actual: `{ error: 'An owner must make this account change. (error ERR-7E57-0000-0000-0000)', code: 'OWNER_REQUIRED' },`
- **INV-08: DISABLE_PRINCIPAL route: 409 OWNER_REQUIRED when disabling the target would drop the active owner-`*` count to zero** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/disable.test.ts:284:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'the workspace must keep at least one active owner-`*` principal', code: 'OWNER_REQUIRED' },`
  - actual: `{ error: 'An owner must make this account change. (error ERR-7E57-0000-0000-0000)', code: 'OWNER_REQUIRED' },`
- **DISABLE_PRINCIPAL route: 404 RESOURCE_NOT_FOUND when the paired users row is missing (defensive check)** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/disable.test.ts:318:10`
  - assertion: 'match',
  - expected: `/e7273c08-3531-46ab-bfeb-8f57c53180d5/,`
  - actual: `'This account or access record could not be found. Refresh the list. (error ERR-7E57-0000-0000-0000)',`
- **DISABLE_PRINCIPAL route: an IdentityValidationError from the transaction maps to 400 VALIDATION_ERROR** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/disable.test.ts:346:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'target is not disableable', code: 'VALIDATION_ERROR' },`
  - actual: `{ error: 'Check the account or permission settings and try again. (error ERR-7E57-0000-0000-0000)', code: 'VALIDATION_ERROR' },`

### users/enable (9 failing cases in log)
- **ENABLE_PRINCIPAL route: an omitted principalId reports an empty missing target** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/enable.test.ts:108:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "principal '' was not found", code: 'RESOURCE_NOT_FOUND' },`
  - actual: `{ error: 'This account or access record could not be found. Refresh the list. (error ERR-7E57-0000-0000-0000)', code: 'RESOURCE_NOT_FOUND' },`
- **ENABLE_PRINCIPAL route: 404 RESOURCE_NOT_FOUND when the paired users row is missing (defensive check)** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/enable.test.ts:196:10`
  - assertion: 'match',
  - expected: `/539ad3a1-e6e5-4946-a1ea-a6b805b6711a/,`
  - actual: `'This account or access record could not be found. Refresh the list. (error ERR-7E57-0000-0000-0000)',`
- **ENABLE_PRINCIPAL pin: USER_IN_TRASH error envelope (Error: trashed)** — `apps/website/src/server/inbound/admin-http/http/__tests__/assert-admin-response.ts:20:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'trashed', code: 'USER_IN_TRASH' },`
  - actual: `{ error: 'Restore the account from Trash before making this change. (error ERR-7E57-0000-0000-0000)', code: 'USER_IN_TRASH' },`
- **ENABLE_PRINCIPAL pin: FORBIDDEN error envelope (Error: denied)** — `apps/website/src/server/inbound/admin-http/http/__tests__/assert-admin-response.ts:20:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'denied', code: 'FORBIDDEN', details: { permission: 'user.manage', reason: 'no grant' } },`
  - actual: `{ error: 'You do not have permission to make this access change. (error ERR-7E57-0000-0000-0000)', code: 'FORBIDDEN', details: { permission: 'user.manage', reason: 'no grant' } },`
- **ENABLE_PRINCIPAL pin: VALIDATION_ERROR error envelope (Error: invalid)** — `apps/website/src/server/inbound/admin-http/http/__tests__/assert-admin-response.ts:20:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'invalid', code: 'VALIDATION_ERROR' },`
  - actual: `{ error: 'Check the account or permission settings and try again. (error ERR-7E57-0000-0000-0000)', code: 'VALIDATION_ERROR' },`
- **ENABLE_PRINCIPAL pin: RESOURCE_NOT_FOUND error envelope (Error: missing)** — `apps/website/src/server/inbound/admin-http/http/__tests__/assert-admin-response.ts:20:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'missing', code: 'RESOURCE_NOT_FOUND' },`
  - actual: `{ error: 'This account or access record could not be found. Refresh the list. (error ERR-7E57-0000-0000-0000)', code: 'RESOURCE_NOT_FOUND' },`
- **ENABLE_PRINCIPAL pin: OWNER_REQUIRED error envelope (Error: owner needed)** — `apps/website/src/server/inbound/admin-http/http/__tests__/assert-admin-response.ts:20:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'owner needed', code: 'OWNER_REQUIRED' },`
  - actual: `{ error: 'An owner must make this account change. (error ERR-7E57-0000-0000-0000)', code: 'OWNER_REQUIRED' },`
- **ENABLE_PRINCIPAL pin: denied permission hides Trash membership (true)** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/enable.test.ts:268:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "principal 'unauthorized-user' is not authorized for any of [user.manage]", code: 'FORBIDDEN', details: { permission: 'user.manage', reason: 'no_grant' } },`
  - actual: `{ error: 'You do not have permission to make this access change. (error ERR-7E57-0000-0000-0000)', code: 'FORBIDDEN', details: { permission: 'user.manage', reason: 'no_grant' } },`
- **ENABLE_PRINCIPAL pin: denied permission hides Trash membership (false)** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/enable.test.ts:268:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "principal 'unauthorized-user' is not authorized for any of [user.manage]", code: 'FORBIDDEN', details: { permission: 'user.manage', reason: 'no_grant' } },`
  - actual: `{ error: 'You do not have permission to make this access change. (error ERR-7E57-0000-0000-0000)', code: 'FORBIDDEN', details: { permission: 'user.manage', reason: 'no_grant' } },`

### owner-protection (4 failing cases in log)
- **owner protection: delegated user.manage/role.manage cannot update, enable, assign or attach to a seeded owner** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/owner-protection.test.ts:93:14`
  - assertion: 'deepStrictEqual',
  - expected: `{ statusCode: 409, jsonBody: { error: 'only an owner can modify an owner principal', code: 'OWNER_REQUIRED' } },`
  - actual: `{ statusCode: 409, jsonBody: { error: 'An owner must make this account change. (error ERR-7E57-0000-0000-0000)', code: 'OWNER_REQUIRED' } },`
- **owner protection: delegated user.manage/role.manage cannot update, enable, assign or attach to a role owner** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/owner-protection.test.ts:93:14`
  - assertion: 'deepStrictEqual',
  - expected: `{ statusCode: 409, jsonBody: { error: 'only an owner can modify an owner principal', code: 'OWNER_REQUIRED' } },`
  - actual: `{ statusCode: 409, jsonBody: { error: 'An owner must make this account change. (error ERR-7E57-0000-0000-0000)', code: 'OWNER_REQUIRED' } },`
- **owner protection: delegated user.manage/role.manage cannot update, enable, assign or attach to a policy owner** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/owner-protection.test.ts:93:14`
  - assertion: 'deepStrictEqual',
  - expected: `{ statusCode: 409, jsonBody: { error: 'only an owner can modify an owner principal', code: 'OWNER_REQUIRED' } },`
  - actual: `{ statusCode: 409, jsonBody: { error: 'An owner must make this account change. (error ERR-7E57-0000-0000-0000)', code: 'OWNER_REQUIRED' } },`
- **owners may edit owner email; delegated user.manage may edit ordinary operator email without changing credentials** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/owner-protection.test.ts:145:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ version: 1, principalId: 'guard-72', workspaceId: 'owner-protection', username: 'admin', email: 'allowed@example.com', passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$QHco2/FK47BeqVm9taOSRA$hMfnr6+KbF4zyKSnkVaBj7n2WrywSTXCQMBIhyRvG5g' },`
  - actual: `{ version: 2, principalId: 'guard-72', workspaceId: 'owner-protection', username: 'admin', email: 'allowed@example.com', passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$QHco2/FK47BeqVm9taOSRA$hMfnr6+KbF4zyKSnkVaBj7n2WrywSTXCQMBIhyRvG5g' },`

### reset-password (2 failing cases in log)
- **RESET_USER_PASSWORD route: a nullish body returns 400 and preserves the target password** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/reset-password.test.ts:299:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'password is required', code: 'VALIDATION_ERROR' },`
  - actual: `{ error: 'Check the account or permission settings and try again. (error ERR-7E57-0000-0000-0000)', code: 'VALIDATION_ERROR' },`
- **RESET_USER_PASSWORD error mapping: SelfDeleteError maps to 409 SELF_DELETE** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/reset-password.test.ts:391:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'you cannot reset your own password here', code: 'SELF_DELETE' },`
  - actual: `{ error: 'You cannot make this change to your own account here. (error ERR-7E57-0000-0000-0000)', code: 'SELF_DELETE' },`

### update-policy (1 failing cases in log)
- **UPDATE_POLICY route: direct invoke fallback for nullish params.policyId** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/update-policy.test.ts:100:10`
  - assertion: 'strictEqual',
  - expected: `"policy '' was not found",`
  - actual: `'This account or access record could not be found. Refresh the list. (error ERR-7E57-0000-0000-0000)',`

### update-role (4 failing cases in log)
- **UPDATE_ROLE route: direct invoke fallback for nullish params.roleId and nullish body** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/update-role.test.ts:110:10`
  - assertion: 'strictEqual',
  - expected: `"role '' was not found",`
  - actual: `'This account or access record could not be found. Refresh the list. (error ERR-7E57-0000-0000-0000)',`
- **UPDATE_ROLE route: omitted or null names are refused without renaming the role** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/update-role.test.ts:126:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ code: 'VALIDATION_ERROR', error: 'role name is required' },`
  - actual: `{ error: 'Check the account or permission settings and try again. (error ERR-7E57-0000-0000-0000)', code: 'VALIDATION_ERROR' },`
- **UPDATE_ROLE route: 400 VALIDATION_ERROR when name is empty (real HTTP, non-built-in target)** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/update-role.test.ts:161:10`
  - assertion: 'match',
  - expected: `/role name is required/,`
  - actual: `'Check the account or permission settings and try again. (error ERR-7E57-0000-0000-0000)',`
- **INV-06: UPDATE_ROLE route: 400 VALIDATION_ERROR when the target role is built-in** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/update-role.test.ts:178:10`
  - assertion: 'match',
  - expected: `/built-in role cannot be renamed/,`
  - actual: `'Check the account or permission settings and try again. (error ERR-7E57-0000-0000-0000)',`

### users/update (4 failing cases in log)
- **UPDATE_USER route: a missing principalId reports an empty user id as not found** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/update.test.ts:114:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ code: 'RESOURCE_NOT_FOUND', error: "user '' was not found" },`
  - actual: `{ error: 'This account or access record could not be found. Refresh the list. (error ERR-7E57-0000-0000-0000)', code: 'RESOURCE_NOT_FOUND' },`
- **UPDATE_USER route: 404 RESOURCE_NOT_FOUND when the principal row is missing after a successful user update** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/update.test.ts:250:10`
  - assertion: 'match',
  - expected: `/principal '765fd15d-aa1c-4e0c-b78f-f9f9b21c356b' was not found/,`
  - actual: `'This account or access record could not be found. Refresh the list. (error ERR-7E57-0000-0000-0000)',`
- **username PATCH gives exact validation and conflict reasons, including Trash reservations** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/update.test.ts:334:53`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: 'username must not be blank', code: 'VALIDATION_ERROR' },`
  - actual: `{ error: 'Check the account or permission settings and try again. (error ERR-7E57-0000-0000-0000)', code: 'VALIDATION_ERROR' },`
- **username PATCH requires user.manage for self and refuses delegated management of owners** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/update.test.ts:356:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ code: 'OWNER_REQUIRED', error: 'only an owner can modify an owner principal' },`
  - actual: `{ error: 'An owner must make this account change. (error ERR-7E57-0000-0000-0002)', code: 'OWNER_REQUIRED' },`

### write-policy-permission (3 failing cases in log)
- **WRITE_POLICY_PERMISSION pin: unknown permission echoes original undefined** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/write-policy-permission.test.ts:358:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "permission '' is not in the registered catalog", code: 'PERMISSION_UNKNOWN', details: { permission: undefined } },`
  - actual: `{ error: 'Choose a permission registered on this site. (error ERR-7E57-0000-0000-0000)', code: 'PERMISSION_UNKNOWN', details: { permission: undefined } },`
- **WRITE_POLICY_PERMISSION pin: unknown permission echoes original null** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/write-policy-permission.test.ts:358:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "permission '' is not in the registered catalog", code: 'PERMISSION_UNKNOWN', details: { permission: null } },`
  - actual: `{ error: 'Choose a permission registered on this site. (error ERR-7E57-0000-0000-0000)', code: 'PERMISSION_UNKNOWN', details: { permission: null } },`
- **WRITE_POLICY_PERMISSION pin: unknown permission echoes original 123** — `apps/website/src/server/inbound/admin-http/routes/users/__tests__/write-policy-permission.test.ts:358:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "permission '123' is not in the registered catalog", code: 'PERMISSION_UNKNOWN', details: { permission: 123 } },`
  - actual: `{ error: 'Choose a permission registered on this site. (error ERR-7E57-0000-0000-0000)', code: 'PERMISSION_UNKNOWN', details: { permission: 123 } },`

### workspace/read-update (2 failing cases in log)
- **missing bound workspace is an empty list, a get 404, and an update RESOURCE_NOT_FOUND** — `apps/website/src/server/inbound/admin-http/routes/workspace/__tests__/read-update.test.ts:37:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ statusCode: 404, jsonBody: { error: "workspace 'ws-7' was not found", code: 'RESOURCE_NOT_FOUND' } },`
  - actual: `{ statusCode: 404, jsonBody: { error: 'This workspace could not be found. Refresh the workspace list. (error ERR-7E57-0000-0000-0001)', code: 'RESOURCE_NOT_FOUND' } },`
- **empty PATCH maps validation to 400 and slug collision maps conflict to 409 without persisting** — `apps/website/src/server/inbound/admin-http/routes/workspace/__tests__/read-update.test.ts:63:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ statusCode: 400, jsonBody: { error: 'at least one of name or slug is required', code: 'VALIDATION_ERROR' } },`
  - actual: `{ statusCode: 400, jsonBody: { error: 'Check the workspace name and URL name and try again. (error ERR-7E57-0000-0000-0000)', code: 'VALIDATION_ERROR' } },`

### agent-daemon-scope.behavior.integration (1 failing cases in log)
- **a site settings read that fails at run start is reported and the run still launches** — `apps/website/src/server/inbound/assistant/__tests__/agent-daemon-scope.behavior.integration.test.ts:858:19`
  - assertion: 'deepStrictEqual',
  - expected: `[`
  - actual: `[ [ '[assistant] Custom instructions could not be read. This run is using no custom instructions. (error ERR-0000-0000-0000-0000)', 'Error' ] ],`

### mail-feedback.unit (4 failing cases in log)
- **a handler failure is a redacted 500 whose error ID matches one redacted server log** — `apps/website/src/server/inbound/public-http/routes/__tests__/mail-feedback.unit.test.ts:95:10`
  - assertion: 'strictEqual',
  - expected: `1,`
  - actual: `0,`
- **a handler failure through the composed reporter is one incident id, one host record, no secret** — `apps/website/src/server/inbound/public-http/routes/__tests__/mail-feedback.unit.test.ts:126:10`
  - assertion: 'strictEqual',
  - expected: `1,`
  - actual: `0,`
- **mail ingest Error rejection uses the injected reporter and returns its exact incident ID** — `apps/website/src/server/inbound/public-http/routes/__tests__/mail-feedback.unit.test.ts:140:40`
  - assertion: 'deepStrictEqual',
  - expected: `[ { required: [Object], optional: {} } ],`
  - actual: `[ { required: [Object], optional: {} }, { required: [Object], optional: undefined } ],`
- **mail ingest non-Error rejection uses the injected reporter and returns its exact incident ID** — `apps/website/src/server/inbound/public-http/routes/__tests__/mail-feedback.unit.test.ts:160:12`
  - assertion: 'deepStrictEqual',
  - expected: `[ { required: [Object], optional: {} } ],`
  - actual: `[ { required: [Object], optional: {} }, { required: [Object], optional: undefined } ],`

### plugin-contributions.unit (3 failing cases in log)
- **an activation lookup failure before auth is 500 PLUGIN_ROUTE_FAILED** — `apps/website/src/server/inbound/public-http/routes/__tests__/plugin-contributions.unit.test.ts:166:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ code: 'PLUGIN_ROUTE_FAILED' },`
  - actual: `{ code: 'PLUGIN_ROUTE_FAILED', message: 'The plugin request could not be completed. Try again, or report this error ID. (error ERR-39F9-6834-43F6-4ACA)', requestId: 'ERR-39F9-6834-43F6-4ACA' },`
- **malformed JSON is 400 INVALID_BODY** — `apps/website/src/server/inbound/public-http/routes/__tests__/plugin-contributions.unit.test.ts:250:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ code: 'INVALID_BODY' },`
  - actual: `{ code: 'INVALID_BODY', message: 'Send a valid JSON request body.' },`
- **an auth port error that is not a parse failure is 500 PLUGIN_ROUTE_FAILED** — `apps/website/src/server/inbound/public-http/routes/__tests__/plugin-contributions.unit.test.ts:276:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ code: 'PLUGIN_ROUTE_FAILED' },`
  - actual: `{ code: 'PLUGIN_ROUTE_FAILED', message: 'The plugin request could not be completed. Try again, or report this error ID. (error ERR-ECCC-292E-BEDA-E76C)', requestId: 'ERR-ECCC-292E-BEDA-E76C' },`

### get-by-slug-errors (2 failing cases in log)
- **post read preserves one private correlated incident** — `apps/website/src/server/inbound/public-http/routes/content/posts/__tests__/get-by-slug-errors.test.ts:27:10`
  - assertion: 'strictEqual',
  - expected: `1,`
  - actual: `2,`
- **post read preserves 404 absence** — `apps/website/src/server/inbound/public-http/routes/content/posts/__tests__/get-by-slug-errors.test.ts:27:10`
  - assertion: 'strictEqual',
  - expected: `0,`
  - actual: `1,`

### member-auth-errors (3 failing cases in log)
- **mounted sign-in returns safe correlated JSON and keeps credential refusal** — `apps/website/src/server/inbound/public-http/routes/members/__tests__/member-auth-errors.test.ts:29:10`
  - assertion: 'strictEqual',
  - expected: `1,`
  - actual: `2,`
- **mounted complete returns safe correlated JSON and keeps credential refusal** — `apps/website/src/server/inbound/public-http/routes/members/__tests__/member-auth-errors.test.ts:29:10`
  - assertion: 'strictEqual',
  - expected: `1,`
  - actual: `2,`
- **site-wide sender setup refusal stays 503 without leaking a provider exception** — `apps/website/src/server/inbound/public-http/routes/members/__tests__/member-auth-errors.test.ts:62:10`
  - assertion: 'strictEqual',
  - expected: `0,`
  - actual: `1,`

### site-title.integration (1 failing cases in log)
- **AC-14 (REQ-08): a padded title is stored and rendered trimmed; a blank or over-200-character write is rejected and the previous title keeps rendering** — `apps/website/src/server/inbound/public-http/routes/site/__tests__/integration/site-title.integration.test.ts:179:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ error: "value for 'core.site.title' must be 1..200 characters after trimming", code: 'VALUE_VALIDATION_FAILED' },`
  - actual: `{ error: 'Check that the value matches the setting type and allowed values. (error ERR-3131-F452-597F-13A1)', code: 'VALUE_VALIDATION_FAILED' },`

### search.route (2 failing cases in log)
- **an unexpected failure is logged and answered with a 500** — `apps/website/src/server/inbound/public-http/routes/site/__tests__/search.route.test.ts:123:10`
  - assertion: 'strictEqual',
  - expected: `1,`
  - actual: `2,`
- **unexpected search error has one redacted incident and preserves private JSON headers** — `apps/website/src/server/inbound/public-http/routes/site/__tests__/search.route.test.ts:136:10`
  - assertion: 'strictEqual',
  - expected: `1,`
  - actual: `2,`

### seo-documents.wire-pins (4 failing cases in log)
- **/sitemap.xml: registration defers readiness reads and a request-time failure uses the document's plain-text reply** — `apps/website/src/server/inbound/public-http/routes/site/__tests__/seo-documents.wire-pins.test.ts:137:12`
  - assertion: 'strictEqual',
  - expected: `1,`
  - actual: `2,`
- **/robots.txt: registration defers readiness reads and a request-time failure uses the document's plain-text reply** — `apps/website/src/server/inbound/public-http/routes/site/__tests__/seo-documents.wire-pins.test.ts:137:12`
  - assertion: 'strictEqual',
  - expected: `1,`
  - actual: `2,`
- **/llms.txt: registration defers readiness reads and a request-time failure uses the document's plain-text reply** — `apps/website/src/server/inbound/public-http/routes/site/__tests__/seo-documents.wire-pins.test.ts:137:12`
  - assertion: 'strictEqual',
  - expected: `1,`
  - actual: `2,`
- **/feed.xml: registration defers readiness reads and a request-time failure uses the document's plain-text reply** — `apps/website/src/server/inbound/public-http/routes/site/__tests__/seo-documents.wire-pins.test.ts:137:12`
  - assertion: 'strictEqual',
  - expected: `1,`
  - actual: `2,`

### h4-newsletter.unit (2 failing cases in log)
- **/newsletter/confirm redacts unexpected dependency failures in its HTML error page** — `apps/website/src/server/inbound/public-http/routes/site/__tests__/unit/h4-newsletter.unit.test.ts:45:12`
  - assertion: 'match',
  - expected: `/couldn’t complete/,`
  - actual: `'{"error":{"code":"INTERNAL_ERROR","message":"The server could not finish this request. Nothing was changed. Try again; if it keeps failing, report the error ID. (error ERR-7E57-0000-0000-0001)","requestId":"ERR-7E57-0000-0000-0001"}}',`
- **/newsletter/unsubscribe redacts unexpected dependency failures in its HTML error page** — `apps/website/src/server/inbound/public-http/routes/site/__tests__/unit/h4-newsletter.unit.test.ts:45:12`
  - assertion: 'match',
  - expected: `/couldn’t complete/,`
  - actual: `'{"error":{"code":"INTERNAL_ERROR","message":"The server could not finish this request. Nothing was changed. Try again; if it keeps failing, report the error ID. (error ERR-7E57-0000-0000-0001)","requestId":"ERR-7E57-0000-0000-0001"}}',`

### observability-error-report (2 failing cases in log)
- **two site compositions do not share incident ownership** — `apps/website/src/server/inbound/shared/__tests__/observability-error-report.test.ts:327:10`
  - assertion: 'strictEqual',
  - expected: `1,`
  - actual: `2,`
- **a canonical incident keeps its reference when the same error crosses the closing responder** — `apps/website/src/server/inbound/shared/__tests__/observability-error-report.test.ts:421:10`
  - assertion: 'strictEqual',
  - expected: `'ERR-FDDB-A939-A927-259C',`
  - actual: `'ERR-8A3E-672A-B0F4-EB98',`

### resolve-mailer.unit (1 failing cases in log)
- **the default SMTP transport and console log are used when none is injected** — `apps/website/src/server/runtime/boot/__tests__/resolve-mailer.unit.test.ts:561:10`
  - assertion: 'strictEqual',
  - expected: `1,`
  - actual: `0,`

### create-app-precedence.pin (1 failing cases in log)
- **createApp binds the same reporter to its middleware and owning app** — `apps/website/src/server/runtime/composition/__tests__/create-app-precedence.pin.test.ts:62:10`
  - assertion: 'strictEqual',
  - expected: `1,`
  - actual: `2,`

### plugin-runtime.provider-plugins (2 failing cases in log)
- **a provider plugin whose setup fails is logged and left on the noop; boot continues** — `apps/website/src/server/runtime/composition/__tests__/plugin-runtime.provider-plugins.test.ts:115:10`
  - assertion: 'match',
  - expected: `/^\[plugin-runtime\] provider plugin 'obs-fake' failed to load; its contract stays on the noop: /,`
  - actual: `"[plugin-runtime] provider plugin 'obs-fake' failed to load. Its provider remains unavailable. (error ERR-0000-0000-0000-0000)",`
- **a provider plugin whose import/setup stalls is bounded: boot continues, and its late setup can never publish a provider** — `apps/website/src/server/runtime/composition/__tests__/plugin-runtime.provider-plugins.test.ts:133:10`
  - assertion: 'match',
  - expected: `/^\[plugin-runtime\] provider plugin 'obs-fake' failed to load; its contract stays on the noop: Error$/,`
  - actual: `"[plugin-runtime] provider plugin 'obs-fake' failed to load. Its provider remains unavailable. (error ERR-0000-0000-0000-0000)",`

### provider-plugins.unit (3 failing cases in log)
- **local HTTP incidents keep their reference when the provider accepts** — `apps/website/src/server/runtime/composition/__tests__/provider-plugins.unit.test.ts:387:12`
  - assertion: 'strictEqual',
  - expected: `1,`
  - actual: `2,`
- **local HTTP incidents keep their reference when the provider declines** — `apps/website/src/server/runtime/composition/__tests__/provider-plugins.unit.test.ts:387:12`
  - assertion: 'strictEqual',
  - expected: `1,`
  - actual: `2,`
- **local HTTP incidents keep their reference when the provider throws** — `apps/website/src/server/runtime/composition/__tests__/provider-plugins.unit.test.ts:387:12`
  - assertion: 'strictEqual',
  - expected: `1,`
  - actual: `2,`

### assistant-routines.integration (2 failing cases in log)
- **web-only / standalone has no routines and the API says "Routines run only while the desktop app is open."** — `apps/website/src/server/runtime/composition/modules/__tests__/assistant-routines.integration.test.ts:192:12`
  - assertion: 'strictEqual',
  - expected: `'Routines run only while the desktop app is open.',`
  - actual: `'Routines run only while the desktop app is open. (error ERR-0000-0000-0000-0000)',`
- **store-open failure answers the plain unavailable refusal with the admin ERR- id it logged the open error under** — `apps/website/src/server/runtime/composition/modules/__tests__/assistant-routines.integration.test.ts:284:12`
  - assertion: 'strictEqual',
  - expected: `'Routines are unavailable because their data file could not be opened.',`
  - actual: `'Routines are unavailable because their data file could not be opened. (error ERR-0000-0000-0000-0000)',`

### assistant-tool-exec.integration (1 failing cases in log)
- **the server's own gates refuse a bare principal and a read-only-constrained one** — `apps/website/src/server/runtime/composition/modules/__tests__/assistant-tool-exec.integration.test.ts:117:10`
  - assertion: 'match',
  - expected: `/'bare-rpc-bare' is not authorized .*no_grant/,`
  - actual: `'The tool could not finish. Share the error reference with support. (error ERR-D014-FE5F-A7A6-B62D)',`

### checkpointer.unit (3 failing cases in log)
- **a log that throws an Error does not stop the backed-off retry of a failed checkpoint** — `apps/website/src/server/runtime/composition/modules/run-finalizer/__tests__/checkpointer.unit.test.ts:67:26`
  - assertion: 'deepStrictEqual',
  - expected: `[`
  - actual: `[ { operation: 'checkpoint', runId: 'run-1', error: 'Could not save the run checkpoint. The next checkpoint can still save the pending progress. (error ERR-0000-0000-0000-0000)' } ],`
- **a log that throws a value that is not an Error does not stop the backed-off retry of a failed checkpoint** — `apps/website/src/server/runtime/composition/modules/run-finalizer/__tests__/checkpointer.unit.test.ts:67:26`
  - assertion: 'deepStrictEqual',
  - expected: `[`
  - actual: `[ { operation: 'checkpoint', runId: 'run-1', error: 'Could not save the run checkpoint. The next checkpoint can still save the pending progress. (error ERR-0000-0000-0000-0000)' } ],`
- **a log that returns a rejected promise does not stop the backed-off retry of a failed checkpoint** — `apps/website/src/server/runtime/composition/modules/run-finalizer/__tests__/checkpointer.unit.test.ts:67:26`
  - assertion: 'deepStrictEqual',
  - expected: `[`
  - actual: `[ { operation: 'checkpoint', runId: 'run-1', error: 'Could not save the run checkpoint. The next checkpoint can still save the pending progress. (error ERR-0000-0000-0000-0000)' } ],`

## Bucket C

### WidgetPickerDialog.hooks.unit (1 failing cases in log)
- **useWidgetPickerDialog > canceling an existing selection creates nothing and reopening restores the draft** — `src/components/__tests__/WidgetPickerDialog.hooks.unit.test.tsx`
  - assertion: AssertionError: Target cannot be null or undefined.
  - expected: ``
  - actual: ``

### WidgetSelectionDialog.unit (1 failing cases in log)
- **native widget selection > a created widget remains available for reuse when the editor rejects placement** — `src/components/__tests__/WidgetSelectionDialog.unit.test.tsx`
  - assertion: Error: expect(element).toHaveTextContent()
  - expected: ``
  - actual: ``

### use-page-editor.unit (3 failing cases in log)
- **usePageEditor — pending-html preview debounce (2026-09-09) > submits an untouched DRAFT's pending html on returning to Preview — the widened branch that replaced the raw fallback** — `src/features/pages/__tests__/use-page-editor.unit.test.ts`
  - assertion: AssertionError: expected "vi.fn()" to be called 1 times, but got 0 times
  - expected: ``
  - actual: ``
- **usePageEditor — pending-html preview debounce (2026-09-09) > re-submits when only the TEMPLATE changes, against the newly chosen template's URL** — `src/features/pages/__tests__/use-page-editor.unit.test.ts`
  - assertion: AssertionError: expected "vi.fn()" to be called 1 times, but got 0 times
  - expected: ``
  - actual: ``
- **usePageEditor — pending-html preview debounce (2026-09-09) > re-submits into a NEWLY attached form when nothing else changed — a remounted iframe starts empty** — `src/features/pages/__tests__/use-page-editor.unit.test.ts`
  - assertion: AssertionError: expected "vi.fn()" to be called 1 times, but got 0 times
  - expected: ``
  - actual: ``

### AgentPlugins.unit (1 failing cases in log)
- **assistant admin navigation regression > handles "bring up the agentic plugin for ui ux design" then "no can you open it for me" with navigation and a published details click** — `src/features/plugins/__tests__/AgentPlugins.unit.test.tsx`
  - assertion: Error: The assistant stopped before replying. Send your message again.
  - expected: ``
  - actual: ``

### PostUrlDialog.chromecheck.unit (1 failing cases in log)
- **binds the real YouTube parser and defers cleanup before final editor focus** — `src/features/posts/__tests__/PostUrlDialog.chromecheck.unit.test.tsx`
  - assertion: AssertionError: expected [ 'editor', 'editor' ] to deeply equal [ 'editor', 'opener', 'editor' ]
  - expected: `-   "opener",`
  - actual: ``

### ask-choice-tool (2 failing cases in log)
- **normalization: real flat mingjie choice succeeds and mixed select shapes fail precisely** — `apps/website/src/assistant/__tests__/ask-choice-tool.test.ts:433:10`
  - assertion: 'match',
  - expected: `/options→singleSelect.options/,`
  - actual: ``{"content":[{"type":"text","text":"A question has been shown to the administrator. NOTHING HAS BEEN ANSWERED YET. Their answer arrives only if they submit that form, which sends it itself. You cannot fill it in yourself: tell them the form is open and wait."},{"type":"resource","resource":{"uri":"ui://tovu/ask-choice/caller/1797040407408","mimeType":"text/html;profile=mcp-app","text":"<!doctype h`
- **delegated normalization: human fallback tickets survive transport and remain single use** — `apps/website/src/assistant/__tests__/ask-choice-tool.test.ts:509:10`
  - assertion: 'strictEqual',
  - expected: `undefined,`
  - actual: `true,`

### automatic-agent-plugins.integration (2 failing cases in log)
- **50 relevant ids are discoverable by paging the existing search tool and all load through the executor** — `apps/website/src/assistant/__tests__/automatic-agent-plugins.integration.test.ts:523:10`
  - assertion: '==',
  - expected: `true,`
  - actual: `false,`
- **a failing guidance preparation is logged without detail and yields no guidance** — `apps/website/src/assistant/__tests__/automatic-agent-plugins.integration.test.ts:623:10`
  - assertion: 'deepStrictEqual',
  - expected: `[ [ '[agent-plugins] automatic tool guidance unavailable', 'Error' ] ],`
  - actual: `[ [ '[agent-plugins] automatic tool guidance unavailable', 'string' ] ],`

### tool-catalog-query.entries (2 failing cases in log)
- **describe_tool HTTP path: content_read.content_region describes the sub-read or points to content_read.widget_region** — `apps/website/src/assistant/__tests__/tool-catalog-query.entries.test.ts:89:14`
  - assertion: 'deepStrictEqual',
  - expected: `{ type: 'object', additionalProperties: false, properties: { id: [Object], items: [Object] } },`
  - actual: `{ type: 'object', properties: {}, additionalProperties: false },`
- **describe_tool HTTP path: content_read.form describes the sub-read or points to content_read.form_definition** — `apps/website/src/assistant/__tests__/tool-catalog-query.entries.test.ts:89:14`
  - assertion: 'deepStrictEqual',
  - expected: `{ type: 'object', additionalProperties: false, properties: { id: [Object], items: [Object] } },`
  - actual: `{ type: 'object', properties: {}, additionalProperties: false },`

### tool-registrations.theme-set-active (1 failing cases in log)
- **switching a theme accepts activeThemeId through the shared execution gate** — `apps/website/src/assistant/__tests__/tool-registrations.theme-set-active.test.ts:144:10`
  - assertion: 'deepStrictEqual',
  - expected: `[ 'activeThemeId→themeId' ],`
  - actual: `undefined,`

### capability-registry (2 failing cases in log)
- **supports the parameterless list_categories capability** — `apps/website/src/assistant/site/__tests__/capability-registry.test.ts:123:14`
  - assertion: 'strictEqual',
  - expected: `'ok',`
  - actual: `'error',`
- **surfaces a thrown error as an error outcome instead of throwing** — `apps/website/src/assistant/site/__tests__/capability-registry.test.ts:141:14`
  - assertion: 'strictEqual',
  - expected: `'boom',`
  - actual: `"list_categories: send one input object containing the tool's fields.",`

### custom-credentials/tool-registrations.model-facing-errors (2 failing cases in log)
- **custom_credential_set_username refuses a smuggled token field by NAME, and never echoes the token value** — `apps/website/src/features/custom-credentials/__tests__/tool-registrations.model-facing-errors.test.ts:260:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ code: 'BAD_REQUEST', message: "Unknown input 'token'. Declared inputs: label (required), username (required). Resend with the declared name." },`
  - actual: `{ code: 'BAD_REQUEST', message: 'Invalid command arguments. Resend the corrected input shown in the command contract.', details: { stage: 'invalid_command_arguments', command: [Object], issues: [Array] } },`
- **custom_credential_set_token refuses a smuggled token field by NAME, and never echoes the token value or the saved one** — `apps/website/src/features/custom-credentials/__tests__/tool-registrations.model-facing-errors.test.ts:276:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ code: 'BAD_REQUEST', message: "Unknown input 'token'. Declared inputs: kind (required), target (optional), label (optional), baseUrl (optional), worksFor (optional), category (optional), reason (optional), prefill (optional). Resend with the declared name." },`
  - actual: `{ code: 'BAD_REQUEST', message: 'Invalid command arguments. Resend the corrected input shown in the command contract.', details: { stage: 'invalid_command_arguments', command: [Object], issues: [Array] } },`

### members/tool-registrations.model-facing-errors (1 failing cases in log)
- **members_list refuses a bad limit and an unknown afterId with the real reason; a valid afterId pages** — `apps/website/src/features/members/__tests__/tool-registrations.model-facing-errors.test.ts:277:12`
  - assertion: 'deepStrictEqual',
  - expected: `{ code: 'BAD_REQUEST', message: "'limit' must be an integer between 1 and 100" },`
  - actual: `{ code: 'BAD_REQUEST', message: 'Invalid command arguments. Resend the corrected input shown in the command contract.', details: { stage: 'invalid_command_arguments', command: [Object], issues: [Array] } },`

### tool-registrations.write-region (4 failing cases in log)
- **normalization: real region alias keeps expectedVersion protection; dual targets fail before writing** — `apps/website/src/features/pages/__tests__/tool-registrations.write-region.test.ts:501:10`
  - assertion: 'deepStrictEqual',
  - expected: `[ 'region→regionId' ],`
  - actual: `undefined,`
- **delegated normalization: region aliases persist; foreign targets in single, shared and per-item inputs make zero writes** — `apps/website/src/features/pages/__tests__/tool-registrations.write-region.test.ts:543:27`
  - assertion: SyntaxError [Error]: Unexpected non-whitespace character after JSON at position 439 (line 2 column 1)
  - expected: ``
  - actual: ``
- **pages_write_region: handle preserves DOM handles, placement and versioning** — `apps/website/src/features/pages/__tests__/tool-registrations.write-region.test.ts:566:41`
  - assertion: 'deepStrictEqual',
  - expected: `[ 'handle→regionId' ],`
  - actual: `undefined,`
- **pages_write_region: region preserves DOM handles, placement and versioning** — `apps/website/src/features/pages/__tests__/tool-registrations.write-region.test.ts:566:41`
  - assertion: 'deepStrictEqual',
  - expected: `[ 'region→regionId' ],`
  - actual: `undefined,`

### permanent-delete/tool-registrations (10 failing cases in log)
- **a run aborted during final reauthorization does not execute a confirmed delete** — `apps/website/src/features/permanent-delete/__tests__/tool-registrations.test.ts:171:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ removed: false, cancelled: false, reason: 'abandoned', note: 'The confirmation dialog was closed because the run ended. Nothing was changed.' },`
  - actual: `{ removed: true, id: 'id-1' },`
- **a prepared delete's specific warning is shown before its effect** — `apps/website/src/features/permanent-delete/__tests__/tool-registrations.test.ts:192:10`
  - assertion: 'match',
  - expected: `/Both saved items will be lost\./,`
  - actual: ``{"resource":{"type":"resource","resource":{"uri":"ui://tovu/trash-empty/4ef951c4-6fc5-4e29-b68d-1ecfdde3fac9","mimeType":"text/html;profile=mcp-app","text":"<!doctype html>\\n<html lang=\\"en\\">\\n<head>\\n<meta charset=\\"utf-8\\">\\n<meta name=\\"viewport\\" content=\\"width=device-width, initial-scale=1\\">\\n<meta http-equiv=\\"Content-Security-Policy\\" content=\\"default-src 'none'; script`
- **trash_purge_item: one card names and confirms the whole batch** — `apps/website/src/features/permanent-delete/__tests__/tool-registrations.test.ts:249:14`
  - assertion: 'match',
  - expected: `/review first/,`
  - actual: ``{"resource":{"type":"resource","resource":{"uri":"ui://tovu/trash-purge-item/c405fa28-00a1-47ad-a28e-280f1d4b2220","mimeType":"text/html;profile=mcp-app","text":"<!doctype html>\\n<html lang=\\"en\\">\\n<head>\\n<meta charset=\\"utf-8\\">\\n<meta name=\\"viewport\\" content=\\"width=device-width, initial-scale=1\\">\\n<meta http-equiv=\\"Content-Security-Policy\\" content=\\"default-src 'none'; s`
- **media_purge_asset: one card names and confirms the whole batch** — `apps/website/src/features/permanent-delete/__tests__/tool-registrations.test.ts:249:14`
  - assertion: 'match',
  - expected: `/review first/,`
  - actual: ``{"resource":{"type":"resource","resource":{"uri":"ui://tovu/media-purge-asset/07a69862-ab66-452f-82fa-f0f444824ce2","mimeType":"text/html;profile=mcp-app","text":"<!doctype html>\\n<html lang=\\"en\\">\\n<head>\\n<meta charset=\\"utf-8\\">\\n<meta name=\\"viewport\\" content=\\"width=device-width, initial-scale=1\\">\\n<meta http-equiv=\\"Content-Security-Policy\\" content=\\"default-src 'none'; `
- **comments_purge_comment: one card names and confirms the whole batch** — `apps/website/src/features/permanent-delete/__tests__/tool-registrations.test.ts:249:14`
  - assertion: 'match',
  - expected: `/review first/,`
  - actual: ``{"resource":{"type":"resource","resource":{"uri":"ui://tovu/comments-purge-comment/7cec6fa5-830d-439e-8e38-096252685861","mimeType":"text/html;profile=mcp-app","text":"<!doctype html>\\n<html lang=\\"en\\">\\n<head>\\n<meta charset=\\"utf-8\\">\\n<meta name=\\"viewport\\" content=\\"width=device-width, initial-scale=1\\">\\n<meta http-equiv=\\"Content-Security-Policy\\" content=\\"default-src 'no`
- **identity_user_delete: one card names and confirms the whole batch** — `apps/website/src/features/permanent-delete/__tests__/tool-registrations.test.ts:249:14`
  - assertion: 'match',
  - expected: `/review first/,`
  - actual: ``{"resource":{"type":"resource","resource":{"uri":"ui://tovu/identity-user-delete/880f23c1-3831-4031-84ad-4f9148fcdd23","mimeType":"text/html;profile=mcp-app","text":"<!doctype html>\\n<html lang=\\"en\\">\\n<head>\\n<meta charset=\\"utf-8\\">\\n<meta name=\\"viewport\\" content=\\"width=device-width, initial-scale=1\\">\\n<meta http-equiv=\\"Content-Security-Policy\\" content=\\"default-src 'none`
- **external_mcp_delete: one card names and confirms the whole batch** — `apps/website/src/features/permanent-delete/__tests__/tool-registrations.test.ts:249:14`
  - assertion: 'match',
  - expected: `/review first/,`
  - actual: ``{"resource":{"type":"resource","resource":{"uri":"ui://tovu/external-mcp-delete/00d01608-bcec-4cae-a4a4-49b2859bf49c","mimeType":"text/html;profile=mcp-app","text":"<!doctype html>\\n<html lang=\\"en\\">\\n<head>\\n<meta charset=\\"utf-8\\">\\n<meta name=\\"viewport\\" content=\\"width=device-width, initial-scale=1\\">\\n<meta http-equiv=\\"Content-Security-Policy\\" content=\\"default-src 'none'`
- **custom_credential_delete: one card names and confirms the whole batch** — `apps/website/src/features/permanent-delete/__tests__/tool-registrations.test.ts:249:14`
  - assertion: 'match',
  - expected: `/review first/,`
  - actual: ``{"resource":{"type":"resource","resource":{"uri":"ui://tovu/custom-credential-delete/427dd5a1-c81d-4144-8c08-561a5be79c2f","mimeType":"text/html;profile=mcp-app","text":"<!doctype html>\\n<html lang=\\"en\\">\\n<head>\\n<meta charset=\\"utf-8\\">\\n<meta name=\\"viewport\\" content=\\"width=device-width, initial-scale=1\\">\\n<meta http-equiv=\\"Content-Security-Policy\\" content=\\"default-src '`
- **deployment_delete_provider_credential: one card names and confirms the whole batch** — `apps/website/src/features/permanent-delete/__tests__/tool-registrations.test.ts:249:14`
  - assertion: 'match',
  - expected: `/review first/,`
  - actual: ``{"resource":{"type":"resource","resource":{"uri":"ui://tovu/deployment-delete-provider-credential/663d8514-8a36-4849-a1a6-fd659cfe890a","mimeType":"text/html;profile=mcp-app","text":"<!doctype html>\\n<html lang=\\"en\\">\\n<head>\\n<meta charset=\\"utf-8\\">\\n<meta name=\\"viewport\\" content=\\"width=device-width, initial-scale=1\\">\\n<meta http-equiv=\\"Content-Security-Policy\\" content=\\"`
- **source_control_delete_credential: one card names and confirms the whole batch** — `apps/website/src/features/permanent-delete/__tests__/tool-registrations.test.ts:249:14`
  - assertion: 'match',
  - expected: `/review first/,`
  - actual: ``{"resource":{"type":"resource","resource":{"uri":"ui://tovu/source-control-delete-credential/1dddf93d-55e7-4bd9-9f29-a95eb20b0622","mimeType":"text/html;profile=mcp-app","text":"<!doctype html>\\n<html lang=\\"en\\">\\n<head>\\n<meta charset=\\"utf-8\\">\\n<meta name=\\"viewport\\" content=\\"width=device-width, initial-scale=1\\">\\n<meta http-equiv=\\"Content-Security-Policy\\" content=\\"defau`

### host-binding.unit (1 failing cases in log)
- **site import retains verified helpers and refuses changed bytes before evaluation** — `apps/website/src/features/plugin-runtime/__tests__/unit/host-binding.unit.test.ts:33:20`
  - assertion: Error: Package changed before loading.
  - expected: ``
  - actual: ``

### data-module-indexes (1 failing cases in log)
- **missing-index verification rolls back index, column and migration writes and settles the journal** — `apps/website/src/features/plugins/__tests__/data-module-indexes.test.ts:284:10`
  - assertion: 'match',
  - expected: `/post-DDL verification failed: index idx_p_idxtest__widgets__by_sku/,`
  - actual: `'The tables for plugin idxtest could not be created or altered; the change was rolled back.',`

### data-module (4 failing cases in log)
- **dataModule: a dbPath naming a different real file warns, still installs, and snapshots the open database** — `apps/website/src/features/plugins/__tests__/data-module.test.ts:101:10`
  - assertion: 'match',
  - expected: `/other\.db is not the database this connection has open .*content\.db.*Fix the configured database path/,`
  - actual: `'[data-module] hello: the configured database path is not the database this connection has open (another file is open). Its tables are installed in the open database, and the safety snapshot and disk-space check use it too. Fix the configured database path.',`
- **dataModule: FAULT INJECTION — a verification failure now rolls back the DDL atomically, so the journal is truthfully ROLLED_BACK and no drift survives** — `apps/website/src/features/plugins/__tests__/data-module.test.ts:274:10`
  - assertion: 'match',
  - expected: `/post-DDL verification failed/,`
  - actual: `'The tables for plugin committest could not be created or altered; the change was rolled back.',`
- **dataModule: FAULT INJECTION, :memory: — a post-commit verification failure rolls the ALTER back too, not just the reported result** — `apps/website/src/features/plugins/__tests__/data-module.test.ts:477:10`
  - assertion: 'match',
  - expected: `/post-DDL verification failed/,`
  - actual: `'The tables for plugin memcommit could not be created or altered; the change was rolled back.',`
- **dataModule rolls back migration bookkeeping when a created table cannot be verified** — `apps/website/src/features/plugins/__tests__/data-module.test.ts:680:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ ok: false, created: [], altered: [], snapshotPath: null, recoveryPoint: undefined, error: { code: 'DDL_FAILED', message: 'post-DDL verification failed: p_hello__products not found after DDL' } },`
  - actual: `{ ok: false, created: [], altered: [], snapshotPath: null, recoveryPoint: undefined, error: { code: 'DDL_FAILED', message: 'The tables for plugin hello could not be created or altered; the change was rolled back.' } },`

### tool-registrations.kind-status-validation-status.integration (3 failing cases in log)
- **content_post_get called with invalid 'kind' is a 400 BAD_REQUEST end to end, not a redacted 500** — `apps/website/src/features/post/__tests__/tool-registrations.kind-status-validation-status.integration.test.ts:86:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ ok: false, error: { code: 'BAD_REQUEST', message: "'kind' must be exactly 'post' or 'page'" } },`
  - actual: `{ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid command arguments. Resend the corrected input shown in the command contract.', details: [Object] } },`
- **content_post_list called with invalid 'kind' is a 400 BAD_REQUEST end to end, not a redacted 500** — `apps/website/src/features/post/__tests__/tool-registrations.kind-status-validation-status.integration.test.ts:100:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ ok: false, error: { code: 'BAD_REQUEST', message: "'kind' must be exactly 'post' or 'page'" } },`
  - actual: `{ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid command arguments. Resend the corrected input shown in the command contract.', details: [Object] } },`
- **content_post_update called with an invalid 'status' is a 400 BAD_REQUEST end to end, not a redacted 500** — `apps/website/src/features/post/__tests__/tool-registrations.kind-status-validation-status.integration.test.ts:119:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ ok: false, error: { code: 'BAD_REQUEST', message: "'status' must be exactly 'draft' or 'published'" } },`
  - actual: `{ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid command arguments. Resend the corrected input shown in the command contract.', details: [Object] } },`

### post/tool-registrations.model-facing-errors (2 failing cases in log)
- **invalid templates reach the model as BAD_REQUEST with valid choices and no writes** — `apps/website/src/features/post/__tests__/tool-registrations.model-facing-errors.test.ts:146:12`
  - assertion: 'match',
  - expected: `/template/,`
  - actual: `'Invalid command arguments. Resend the corrected input shown in the command contract.',`
- **a shape rejection keeps its schema decoration and gains no second code prefix** — `apps/website/src/features/post/__tests__/tool-registrations.model-facing-errors.test.ts:326:10`
  - assertion: '==',
  - expected: `true,`
  - actual: `false,`

### site-exporter.observability.unit (2 failing cases in log)
- **exportSite traces every route, probe and asset fetch as one CLIENT span: host, port and status, never a path or query** — `apps/website/src/features/site-export/__tests__/site-exporter.observability.unit.test.ts:52:10`
  - assertion: 'strictEqual',
  - expected: `14,`
  - actual: `15,`
- **exportSite: a fetch that fails in transport ends its span as ERROR with the error type, and the route is a failure, not a crash** — `apps/website/src/features/site-export/__tests__/site-exporter.observability.unit.test.ts:85:10`
  - assertion: 'strictEqual',
  - expected: `13,`
  - actual: `14,`

### theme-read-file-window (1 failing cases in log)
- **find context above twenty is clamped with a note on only that batch item** — `apps/website/src/features/theme/__tests__/theme-read-file-window.test.ts:402:40`
  - assertion: TypeError [Error]: Cannot read properties of undefined (reading 'some')
  - expected: ``
  - actual: ``

### web-screenshot.unit (1 failing cases in log)
- **off-origin site-path refusal leaks the opened server (reported, not fixed)** — `apps/website/src/features/web-screenshot/__tests__/web-screenshot.unit.test.ts:468:10`
  - assertion: 'strictEqual',
  - expected: `0,`
  - actual: `1,`

### l244-characterization.unit (4 failing cases in log)
- **L244 authoring: absent or ignored patch preserves the definition: undefined** — `apps/website/src/server/inbound/admin-http/http/__tests__/assert-admin-response.ts:20:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ id: 'bb9dd098-f116-4557-8801-cd9aa7177dff', workspaceId: 'workspace-local', name: 'Contact', slug: 'contact', fields: [ [Object] ], notify: { enabled: false, recipients: [] }, status: 'active', createdAt: '1970-01-01T00:00:00.000Z', updatedAt: '1970-01-01T00:00:00.000Z', version: 1 },`
  - actual: `{ id: 'bb9dd098-f116-4557-8801-cd9aa7177dff', workspaceId: 'workspace-local', name: 'Contact', slug: 'contact', fields: [ [Object] ], notify: { enabled: false, recipients: [] }, status: 'active', createdAt: '1970-01-01T00:00:00.000Z', updatedAt: '1970-01-01T00:00:00.000Z', version: 2 },`
- **L244 authoring: absent or ignored patch preserves the definition: null** — `apps/website/src/server/inbound/admin-http/http/__tests__/assert-admin-response.ts:20:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ id: 'a3bbf6d0-6cbe-49fe-b923-8ea8fa29c744', workspaceId: 'workspace-local', name: 'Contact', slug: 'contact', fields: [ [Object] ], notify: { enabled: false, recipients: [] }, status: 'active', createdAt: '1970-01-01T00:00:00.000Z', updatedAt: '1970-01-01T00:00:00.000Z', version: 1 },`
  - actual: `{ id: 'a3bbf6d0-6cbe-49fe-b923-8ea8fa29c744', workspaceId: 'workspace-local', name: 'Contact', slug: 'contact', fields: [ [Object] ], notify: { enabled: false, recipients: [] }, status: 'active', createdAt: '1970-01-01T00:00:00.000Z', updatedAt: '1970-01-01T00:00:00.000Z', version: 2 },`
- **L244 authoring: absent or ignored patch preserves the definition: {}** — `apps/website/src/server/inbound/admin-http/http/__tests__/assert-admin-response.ts:20:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ id: 'f5e727d0-9b38-4cd8-ad74-166fa9c0cac8', workspaceId: 'workspace-local', name: 'Contact', slug: 'contact', fields: [ [Object] ], notify: { enabled: false, recipients: [] }, status: 'active', createdAt: '1970-01-01T00:00:00.000Z', updatedAt: '1970-01-01T00:00:00.000Z', version: 1 },`
  - actual: `{ id: 'f5e727d0-9b38-4cd8-ad74-166fa9c0cac8', workspaceId: 'workspace-local', name: 'Contact', slug: 'contact', fields: [ [Object] ], notify: { enabled: false, recipients: [] }, status: 'active', createdAt: '1970-01-01T00:00:00.000Z', updatedAt: '1970-01-01T00:00:00.000Z', version: 2 },`
- **L244 authoring: absent or ignored patch preserves the definition: {"name":7,"fields":{},"ignored":true}** — `apps/website/src/server/inbound/admin-http/http/__tests__/assert-admin-response.ts:20:10`
  - assertion: 'deepStrictEqual',
  - expected: `{ id: 'a569c238-b2af-4244-9e0b-a8b4eed7be5d', workspaceId: 'workspace-local', name: 'Contact', slug: 'contact', fields: [ [Object] ], notify: { enabled: false, recipients: [] }, status: 'active', createdAt: '1970-01-01T00:00:00.000Z', updatedAt: '1970-01-01T00:00:00.000Z', version: 1 },`
  - actual: `{ id: 'a569c238-b2af-4244-9e0b-a8b4eed7be5d', workspaceId: 'workspace-local', name: 'Contact', slug: 'contact', fields: [ [Object] ], notify: { enabled: false, recipients: [] }, status: 'active', createdAt: '1970-01-01T00:00:00.000Z', updatedAt: '1970-01-01T00:00:00.000Z', version: 2 },`

### media-route-failures.unit (1 failing cases in log)
- **media providers: omitted provider map clears the whole set** — `apps/website/src/server/inbound/admin-http/routes/media/__tests__/media-route-failures.unit.test.ts:190:10`
  - assertion: 'strictEqual',
  - expected: `200,`
  - actual: `409,`

### every-cli-default-settings.contract (1 failing cases in log)
- **an owner who turned personal MCP off in settings still gets ASK** — `apps/website/src/server/inbound/assistant/__tests__/every-cli-default-settings.contract.test.ts:59:14`
  - assertion: 'strictEqual',
  - expected: `'ASK',`
  - actual: `'RUN',`
