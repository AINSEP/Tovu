Do not read AGENTS.md, CLAUDE.md or AI-Dev-Shop bootstrap files. Go straight to the task.

# Task: verify and fix a Savant code audit of Tovu (admin + desktop half)

Repo: AINSEP/Tovu. First fetch origin and base your work on origin/fix/jini-0715-wiring (latest head, Jini 0.7.15 installed; it already contains the server-half audit fixes from commit 10a330b9c1). Your cloud checkout may be stale.

Subquadratic Savant (a long-context model) read a snapshot of apps/admin/src and apps/desktop/src and reported the findings below. It could not run anything, so some may be wrong, and its diffs are suggestions only.

For EACH finding:
1. VERIFY against the real code (read the file, its callers, and its tests). Verdict: REAL / NOT REAL / ALREADY FIXED, with one line of evidence (file:line).
2. For each REAL finding, fix the ROOT, not the symptom. Add a 5 Whys "Root:" line to development/open-bugs.md (append under a new heading "2026-12-11 Savant audit (admin/desktop)").
3. Write a regression test that would fail without the fix (next to the existing tests for that module, same runner they use).
4. Task 3 (hooks called directly in components): the house rule is that a component takes its hooks as injectable props with the real hook as the default (e.g. `useAdminLocaleHook = useAdminLocale`) and passes the injected hook down to children. Fix the listed components only; do not sweep the whole app. Skip a component if the change would ripple into more than ~3 files, and list it instead.
5. Task 2.1 (personal-MCP checkbox rewriting capabilities) is believed to be the root of the owner-reported "toggling one MCP checkbox clears the others" bug. Confirm with a test that toggles one checkbox and asserts the other capabilities survive.
6. Rules: small functions; keep options a caller passes in (never silently drop them); plain-language user messages; no re-export shims; no weakened checks; short why-comments. Don't change node_modules. If a fix needs Jini, list it instead.
7. Don't run full suites (CI does). You may run oxlint, the typecheck, and the single test files you changed.

Final message: (1) verdict table; (2) files changed per fix; (3) Jini asks; (4) risks for the reviewer.

Note: owner rules — times in Pacific; no new dependencies. When done, commit and push your branch to origin as codex/audit2 (no PR).

<savant-audit>
## TASK 1 — Errors made generic or recorded twice

### 1. A sentinel “unavailable” error id is printed to the user as a real incident reference
**Files:** `apps/desktop/src/desktop-ipc-failure.ts:29`, `apps/desktop/src/contracts/desktop-ipc-failure.ts:51`

**Bug:** When no error reporter is bound, `recordDesktopIpcFailure` stores `UNAVAILABLE_ERROR_ID`, and `desktopIpcFailureError` then formats it as `Reference <id>` exactly like a real incident.

**Why it matters to a user:** They copy a reference into a GitHub issue or support request that identifies no incident, so the report cannot be traced.

```diff
--- a/apps/desktop/src/contracts/desktop-ipc-failure.ts
+++ b/apps/desktop/src/contracts/desktop-ipc-failure.ts
@@ -1,3 +1,5 @@
+import { UNAVAILABLE_ERROR_ID } from "@jini-ai/core/errors/reporter";
+
 /** Incident replies contain only a closed code, the recorded reference and any retained run ID. */
 const COPY = {
@@ -50,3 +52,4 @@
 export function desktopIpcFailureError({ failure }: { failure: DesktopIpcFailure }, _optional = {}): Error {
-  return new Error(`${COPY[failure.code]} Reference ${failure.errorId}.`);
+  const reference = failure.errorId === UNAVAILABLE_ERROR_ID ? "" : ` Reference ${failure.errorId}.`;
+  return new Error(`${COPY[failure.code]}${reference}`);
 }
```

### 2. Import write failures flatten a typed `ApiError` to its message and drop the server reference
**File:** `apps/admin/src/features/sites/hooks/site-import-actions.ts:25,59`

**Bug:** Both the owner-password write and the archive import catch `ApiError`, call `describeApiError`, and discard the `errorId` the server sent.

**Why it matters to a user:** A 5xx during import gives them no incident id, so “Import failed” cannot be correlated with the server failure.

```diff
--- a/apps/admin/src/features/sites/hooks/site-import-actions.ts
+++ b/apps/admin/src/features/sites/hooks/site-import-actions.ts
@@ -1,1 +1,1 @@
-import { describeApiError } from "@/lib/admin-http/request";
+import { apiErrorIdOf, describeApiError } from "@/lib/admin-http/request";
@@ -4,0 +5,6 @@
+
+/** `describeApiError` keeps only the message; a 5xx must still carry its incident reference. */
+function withIncidentReference({ message, error }: { message: string; error: unknown }): string {
+  const reference = apiErrorIdOf({ error });
+  return reference === undefined ? message : `${message} Reference ${reference}.`;
+}
@@ -24,1 +30,1 @@
-    setOwnerError(describeApiError({ e: failure, fallback: t("Couldn't create the site.") }));
+    setOwnerError(withIncidentReference({ message: describeApiError({ e: failure, fallback: t("Couldn't create the site.") }), error: failure }));
@@ -58,1 +64,1 @@
-    setImportError(describeApiError({ e: failure, fallback: t("Import failed. No site was changed.") }));
+    setImportError(withIncidentReference({ message: describeApiError({ e: failure, fallback: t("Import failed. No site was changed.") }), error: failure }));
```

## TASK 2 — Props and options dropped between layers

### 1. Toggling one personal-MCP checkbox rewrites `capabilities` to only `{ userMcp }`
**File:** `apps/admin/src/features/ai-assistant/hooks/use-admin-subagents.hooks.ts:43`

**Bug:** `setAgentMcp` saves `capabilities: { userMcp: enabled }` instead of preserving the current capability map, unlike `setCapability` two lines below.

**Why it matters to a user:** Turning one MCP switch on or off silently clears every other granted capability, so other tools/agents stop working.

```diff
--- a/apps/admin/src/features/ai-assistant/hooks/use-admin-subagents.hooks.ts
+++ b/apps/admin/src/features/ai-assistant/hooks/use-admin-subagents.hooks.ts
@@ -41,8 +41,9 @@
   }, setAgentMcp: async ({ agentId, enabled }: { agentId: string; enabled: boolean }, _options = {}) => {
     if (!state.settings) return;
-    await state.save({ settings: { enabled: state.settings.enabled, agentId, capabilities: { userMcp: enabled } },
+    const current = assistantCliPermissions(state.settings);
+    await state.save({ settings: { enabled: current.enabled, agentId, capabilities: { ...current.capabilities, userMcp: enabled } },
       ...(enabled ? { confirmation: personalMcpConfirmation({ agentId, settings: state.settings, t: required.t ?? (key => key) }) } : {}) });
   }, setCapability: async ({ key, enabled }: { key: AssistantCliCapability; enabled: boolean }, _options = {}) => {
```

### 2. `SourceControl` accepts an injectable locale hook but hands the real one to `ProvidersTab`
**File:** `apps/admin/src/features/source-control/source-control-panel.tsx:51`

**Bug:** The shell gets `useAdminLocaleHook`, but the providers tab is passed the directly imported `useAdminLocale`.

**Why it matters to a user:** A host/test that injects a different locale hook sees the shell and the provider tab disagree, and the tab cannot be tested with a fake locale.

```diff
--- a/apps/admin/src/features/source-control/source-control-panel.tsx
+++ b/apps/admin/src/features/source-control/source-control-panel.tsx
@@ -51,1 +51,1 @@
-      providers={<ProvidersTab useSourceControlCredentialsHook={useSourceControlCredentialsHook} useAdminLocaleHook={useAdminLocale} navigate={navigate} viewerTimeZone={VIEWER_TIME_ZONE} CredentialHint={CredentialHint} kit={{ SecretInput, Icon }} lineIcon={LINE_ICON} fieldHelpText={fieldHelpText} fieldNameHandleSegment={({ fieldName }) => fieldNameHandleSegment({ fieldName, asciiSlug })} copy={{ providersRegionLabel: "Connect a source-control account so Tovu can read and later push to your repositories", storedTokenHint: "Stored encrypted on the server. Once saved, Tovu never displays it again." }} />}
+      providers={<ProvidersTab useSourceControlCredentialsHook={useSourceControlCredentialsHook} useAdminLocaleHook={useAdminLocaleHook} navigate={navigate} viewerTimeZone={VIEWER_TIME_ZONE} CredentialHint={CredentialHint} kit={{ SecretInput, Icon }} lineIcon={LINE_ICON} fieldHelpText={fieldHelpText} fieldNameHandleSegment={({ fieldName }) => fieldNameHandleSegment({ fieldName, asciiSlug })} copy={{ providersRegionLabel: "Connect a source-control account so Tovu can read and later push to your repositories", storedTokenHint: "Stored encrypted on the server. Once saved, Tovu never displays it again." }} />}
```

## TASK 3 — Hooks called directly in React components

### Pattern A: component calls `useAdminLocale()` itself instead of taking `useAdminLocaleHook = useAdminLocale`
**Example file:** `apps/admin/src/components/status-labels.ts:11`

```diff
--- a/apps/admin/src/components/status-labels.ts
+++ b/apps/admin/src/components/status-labels.ts
@@ -11,6 +11,8 @@
-export function ServerLabel({ value }: { value: string }) {
-  return serverLabel({ value, locale: useAdminLocale() });
+export function ServerLabel({ value, useAdminLocaleHook = useAdminLocale }: { value: string; useAdminLocaleHook?: typeof useAdminLocale }) {
+  return serverLabel({ value, locale: useAdminLocaleHook() });
 }
-export function RecipientLabel({ count }: { count: number }) {
-  return recipientLabel({ count, locale: useAdminLocale() });
+export function RecipientLabel({ count, useAdminLocaleHook = useAdminLocale }: { count: number; useAdminLocaleHook?: typeof useAdminLocale }) {
+  return recipientLabel({ count, locale: useAdminLocaleHook() });
 }
```

### Pattern B: component hardcodes a wired hook into a child instead of accepting it as an injectable prop
**Example file:** `apps/admin/src/features/posts/editor/PostSavedPanels.tsx:14-15`

```diff
--- a/apps/admin/src/features/posts/editor/PostSavedPanels.tsx
+++ b/apps/admin/src/features/posts/editor/PostSavedPanels.tsx
@@ -11,8 +11,15 @@
-export function PostSavedPanels({ post, title, bodyJson }: { post: AdminPost; title: string; bodyJson: unknown }) {
+export function PostSavedPanels({ post, title, bodyJson,
+  useContentAnalysisHook = useWiredContentAnalysis,
+  useTermPickerHook = useWiredTermPicker,
+  useTermListRevealHook = useTermListReveal,
+}: {
+  post: AdminPost; title: string; bodyJson: unknown;
+  useContentAnalysisHook?: typeof useWiredContentAnalysis;
+  useTermPickerHook?: typeof useWiredTermPicker;
+  useTermListRevealHook?: typeof useTermListReveal;
+}) {
   return post.id ? (
     <>
-      <ContentAnalysisCard post={post} title={title} bodyJson={bodyJson} useContentAnalysisHook={useWiredContentAnalysis} />
-      <TermPicker contentType={post.kind} contentId={post.id} useTermPickerHook={useWiredTermPicker} useTermListRevealHook={useTermListReveal} SuggestInput={SuggestInput} />
+      <ContentAnalysisCard post={post} title={title} bodyJson={bodyJson} useContentAnalysisHook={useContentAnalysisHook} />
+      <TermPicker contentType={post.kind} contentId={post.id} useTermPickerHook={useTermPickerHook} useTermListRevealHook={useTermListRevealHook} SuggestInput={SuggestInput} />
     </>
   ) : null;
 }
```

**File:line list**
- `apps/admin/src/components/status-labels.ts:11,15` — `ServerLabel`, `RecipientLabel` call `useAdminLocale()` directly.
- `apps/admin/src/components/WidgetConfigFields/WidgetConfigFields.tsx:30` — calls `useAdminLocale()` directly.
- `apps/admin/src/features/collections/collection-entry-panel.tsx:28` — `BodyEditor` calls `useAdminLocale()` directly.
- `apps/admin/src/integrations/jini-admin/widgets-module.hooks.ts:18` — `WidgetsConfigFieldsSlot` calls `useWidgetsOptions()` directly.
- `apps/admin/src/features/deployment/deployment-panel.tsx:26` — `DeploymentHistoryTab` passes `useWiredAdminLocale` directly.
- `apps/admin/src/features/taxonomy/TaxonomyScreen.tsx:29-33` — `Taxonomy` hardcodes `useWiredNewTermForm`, `useWiredNewTaxonomyForm`, `useWiredMergeTermSection`, `useWiredTermDetailPanel`, `useTaxonomyRowMenu`.
- `apps/admin/src/features/posts/editor/PostSavedPanels.tsx:14-15` — hardcodes `useWiredContentAnalysis`, `useWiredTermPicker`, `useTermListReveal`.

## TASK 4 — Known bug causes

- **a)** not present
- **b)** not present
- **c)** not present
- **d)** present, `apps/admin/src/features/ai-assistant/hooks/use-admin-subagents.hooks.ts:43` — toggling one MCP box saves `capabilities: { userMcp: enabled }`, wiping all other capabilities. The “starts with Full CLI access and all personal MCP servers ON” half is not established by the provided code.
- **e)** not present
- **f)** not present
- **g)** not present
- **h)** not present
- **i)** not present
- **j)** not present
- **k)** not present
- **l)** not present
- **m)** not present</savant-audit>
