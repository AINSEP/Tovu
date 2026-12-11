Do not read AGENTS.md, CLAUDE.md or AI-Dev-Shop bootstrap files. Go straight to the task.

# Task: verify and fix a Savant code audit of Tovu (server half)

Repo: AINSEP/Tovu. First fetch origin and base your work on origin/fix/jini-0715-wiring (main + 4 commits, Jini 0.7.15 installed). Your cloud checkout may be stale.

Subquadratic Savant (a long-context model) read a snapshot of apps/website/src and reported the findings below. It could not run anything, so some may be wrong.

For EACH finding:
1. VERIFY against the real code (read the file, its callers, and its tests). Verdict: REAL / NOT REAL / ALREADY FIXED, with one line of evidence (file:line).
2. For each REAL finding, fix the ROOT, not the symptom. Add a 5 Whys "Root:" line to development/open-bugs.md (append under a new heading "2026-12-11 Savant audit (server)").
3. Write a regression test that would fail without the fix (node:test, next to the existing tests for that module).
4. Rules: small functions; keep options a caller passes in (never silently drop them); plain-language user messages; no re-export shims; no weakened checks; short why-comments. Don't change node_modules. If a fix needs Jini, list it instead.
5. Don't run full suites (CI does). You may run oxlint, the typecheck, and the single test files you changed.

Final message: (1) verdict table; (2) files changed per fix; (3) Jini asks; (4) risks for the reviewer.

<savant-audit>
**Note on references:** the supplied excerpts carry no line numbers. Each reference below is therefore `file` plus the exact function/constant that owns the code; I do not invent line numbers.

## Task 1 — Errors made generic or recorded twice

### 1. Public assistant setup errors become a generic 503 and a false incident
`apps/website/src/assistant/site/public-errors.ts` (`PUBLIC_MESSAGES`, `VISITOR_CAUSED_CODES`)

The availability owner returns specific, actionable codes (`NOT_CONFIGURED`, `PROVIDER_UNSUPPORTED`, `MODEL_NOT_CONFIGURED`) from `apps/website/src/assistant/public-assistant-availability.ts`. `createSiteAssistantErrorReporter` then replaces each with `DEFAULT_PUBLIC_MESSAGE` and, because none is in `VISITOR_CAUSED_CODES`, `siteAssistantIncident` reports it as a real incident.

Why it matters: a visitor to an unconfigured site sees “The assistant couldn't answer right now” plus a random error ID instead of “save a provider key and model”; the operator gets an incident on every request for a normal setup state.

```diff
 const PUBLIC_MESSAGES: Readonly<Record<string, string>> = {
   RATE_LIMIT_EXCEEDED: "Too many messages. Please wait before trying again.",
   TOO_LARGE: "Your message is too long. Please shorten it and try again.",
   PAYLOAD_TOO_LARGE: "Your message and chat history are too long. Please shorten them and try again.",
   VALIDATION: "Please enter a message and try again.",
+  NOT_CONFIGURED: "The site assistant is not set up yet. Ask the site owner to save a usable provider key and model in AI Assistant.",
+  PROVIDER_UNSUPPORTED: "The site assistant's provider is not supported. Ask the site owner to choose anthropic, openai, azure or google in AI Assistant.",
+  MODEL_NOT_CONFIGURED: "The site assistant has no model yet. Ask the site owner to choose one in AI Assistant.",
   // The reply to the first attempt may have been lost on the way; nothing is stored to resend it.
   [VISITOR_TURN_DUPLICATE_CODE]: "The site already received this message.",
 };
@@
-const VISITOR_CAUSED_CODES: ReadonlySet<string> = new Set(["ASSISTANT_DISABLED", "VALIDATION", "TOO_LARGE", "PAYLOAD_TOO_LARGE", "RATE_LIMIT_EXCEEDED", VISITOR_TURN_DUPLICATE_CODE]);
+const VISITOR_CAUSED_CODES: ReadonlySet<string> = new Set(["ASSISTANT_DISABLED", "NOT_CONFIGURED", "PROVIDER_UNSUPPORTED", "MODEL_NOT_CONFIGURED", "VALIDATION", "TOO_LARGE", "PAYLOAD_TOO_LARGE", "RATE_LIMIT_EXCEEDED", VISITOR_TURN_DUPLICATE_CODE]);
```

### 2. Template-preview failure is recorded twice
`apps/website/src/server/inbound/admin-http/routes/posts/template-preview.ts` (`registerAdminPostTemplatePreviewRoute`, `failureWriter`)

`adminFailureResponse` already records an incident, but the writer sends the response directly and never marks it terminal. The request-tracking middleware then sees an unmarked 500 and records the same failure again.

Why it matters: one broken preview produces two incidents and two error IDs; the ID in the text/plain body is not the only record.

```diff
 import { adminFailureResponse } from "#src/server/inbound/shared/admin-failure";
+import { markTerminalResponse } from "#src/server/inbound/shared/request-admissions";
@@
     failureWriter: ({ res, error }: { res: express.Response; error: unknown }) => {
       const failure = adminFailureResponse({ error, reporter: errors.reporter }, { message: "preview render failed" });
+      markTerminalResponse({ res }, { ...(failure.body.errorId ? { errorId: failure.body.errorId } : {}) });
       res.status(failure.status).type("text/plain").send(failure.body.error);
     },
```

### 3. Any non-404 analytics refusal is labelled FORBIDDEN
`apps/website/src/server/inbound/admin-http/routes/analytics/recent-hits.ts` (`writeAnalyticsRefusal`)

The refusal writer maps every status except 404 to `FORBIDDEN`. A 400 from an invalid query, a 429, or a 409 is reported to the client as a permission denial with the wrong error code.

Why it matters: the user is told they lack permission when the actual problem is their input or a rate limit.

```diff
-  respondToApiError({ res, code: status === 404 ? "NOT_FOUND" : "FORBIDDEN", message }, details === undefined ? {} : { details });
+  const code = status === 404 ? "NOT_FOUND" : status === 401 ? "UNAUTHORIZED" : status === 403 ? "FORBIDDEN"
+    : status === 409 ? "CONFLICT" : status === 429 ? "RATE_LIMITED" : status >= 500 ? "INTERNAL_ERROR" : "VALIDATION_FAILED";
+  respondToApiError({ res, code, message }, details === undefined ? {} : { details });
```

### 4. Agent-daemon startup failure exits without an incident ID
`apps/website/src/server/inbound/assistant/agent-daemon-server.ts` (`startup.catch`)

A failed daemon startup is only logged with redacted text and then the process exits. `processIncidents` is already bound in this process, but its reporter is never used.

Why it matters: the desktop/operator sees a dead daemon with no reference to give support, exactly the “raw exception still gets an id” case.

```diff
 void startup.catch(error => {
   // Never forward a bootstrap/control payload (which contains per-site secrets) into diagnostics.
-  console.error("[agent-daemon] failed to start", redactSecretShapes({ text: error instanceof Error ? error.message : "startup failed" }).text);
+  const { errorId } = processIncidents.reporter.record(
+    { error, operation: "daemon.scope.open", step: "Start the agent daemon" },
+    { attributes: { process: "daemon" } },
+  );
+  console.error("[agent-daemon] failed to start", redactSecretShapes({ text: error instanceof Error ? error.message : "startup failed" }).text,
+    `Reference ${errorId}.`);
   void exitDaemon({ exitCode: (error as NodeJS.ErrnoException).code === "EADDRINUSE" ? AGENT_DAEMON_EXIT_CODE.PORT_IN_USE : 1 });
 });
```

## Task 2 — Props and options dropped between layers

### 1. Host approval warning replaces the package warning
`apps/website/src/assistant/external-mcp-call-confirmation.ts` (`actionConfirmSpec`)

For trash/publish/restore-over-existing actions, the host builds its own `warning` and overwrites `spec.warning` instead of appending to it. Jini’s warning carries the connection label and protected input-field disclosure.

Why it matters: the approval card can stop naming the write-shaped input fields the person is approving.

```diff
-  return action ? { ...spec, danger: request.approvalClass !== 'publish',
-    warning: `This action ${action} in ${request.connectionLabel}. Approval applies to this call only.`,
-  } : spec;
+  if (!action) return spec;
+  const actionWarning = `This action ${action} in ${request.connectionLabel}. Approval applies to this call only.`;
+  return {
+    ...spec,
+    danger: request.approvalClass !== 'publish',
+    warning: spec.warning ? `${spec.warning}\n${actionWarning}` : actionWarning,
+  };
```

### 2. Default federation connect drops the desktop bearer supplier
`apps/website/src/assistant/mcp-federation/bootstrap.ts` (`resolveFederationAttachInputs`)

`createDefaultConnect` accepts `bearerToken`, and the desktop runtime exposes `desktopMcpRuntime.bearerToken`, but this default path passes only `logger`.

Why it matters: on any path that relies on the default connect, the desktop-provided MCP endpoint is dialed without its bearer and answers 401.

```diff
-  const connect = params.connect ?? createDefaultConnect({ resolver: params.stdioLaunchResolver, env }, { logger });
+  const connect = params.connect ?? createDefaultConnect({ resolver: params.stdioLaunchResolver, env }, {
+    logger,
+    bearerToken: desktopMcpRuntime.bearerToken,
+  });
```

### 3. Approval-class validation is skipped when content-read collapse is disabled
`apps/website/src/server/runtime/composition/modules/...` → `apps/website/src/assistant/tool-registrations.ts` (`buildAssistantToolRegistrations`)

The final `toolApprovalPolicyFor` guard runs only after the `includeContentReadCollapse === false` early return. That option is used by the peer-site registration path and retrieval evals, so an unclassified tool can be returned instead of failing closed.

Why it matters: the invariant “every registered tool has an approval classification” silently stops holding in exactly the alternate composition used to test it.

```diff
   const batchedRegistrations = batchAssistantRegistrations(scopedRegistrations, options);
+  // A new collapsed card is a new registered tool too: never exempt it from the guard.
+  for (const registration of batchedRegistrations) toolApprovalPolicyFor({ registration });
   if (options.includeContentReadCollapse === false) return batchedRegistrations;
-  const finalRegistrations = batchedRegistrations;
-  // A new collapsed card is a new registered tool too: never exempt it from the guard.
-  for (const registration of finalRegistrations) toolApprovalPolicyFor({ registration });
-  return finalRegistrations;
+  return batchedRegistrations;
 }
```

## Task 3 — Hooks called directly in React components

No React component files are present in the supplied text. No component in the provided code calls an app hook directly, so there is nothing to list or diff.

## Task 4 — Known bug causes

a) **Not present.** `apps/website/src/assistant/assistant-tool-approval-policy.ts` (`withDefaultApprovalForUnclassified`) is applied to every frontend/page registration in `apps/website/src/server/inbound/assistant/agent-daemon-scope-tools.ts` before `applyToolApprovalPolicy`. An unclassified verb gets the default `edit/direct` classification and a log line, not a startup refusal.

b) **Partly present.** The jargon/wrong-advice text is in `apps/website/src/contracts/core/assistant-run-events.ts` (`RUN_NOTICES.terminalDetail`: “exit code … signal … resumable … check the server log”). Whether it is shown twice cannot be established: no chat failure-card component is in the supplied files.

c) **Partly present.** The saved model keys are declared in `apps/website/src/assistant/execution-mode-settings.ts` (`localCli.model`, `localCli.reasoning`, `byok.model`), while the supplied launch path takes the model from the run envelope (`apps/website/src/server/inbound/assistant/agent-daemon-run-launch.ts`, `executeRun`) or from the stored BYOK credential (`apps/website/src/server/runtime/composition/modules/assistant-byok-preflight.ts`). The model list is projected unchanged in `apps/website/src/assistant/agents.ts` (`projectAssistantAgent`), so duplicate labels are not removed. The composer itself is in `apps/admin`, not supplied.

d) **Partly present.** `apps/website/src/assistant/subagent-settings.ts` makes a missing subagent setting default to `true` (`readAssistantSubagentsEnabled`) and falls back to `assistantCliPermissions({ enabled: true })`; `parseCliPermissionsSnapshot` also rewrites an old saved `userMcp: false` as unset unless `userMcpDefaultOn` is set. Whether toggling one MCP checkbox clears all of them is decided in Jini’s `patchNativePermissionLayer`, which is not supplied.

e) **Not present in the supplied code.** `apps/website/src/features/agent-plugins/lifecycle.ts` delegates locking to the injected `createTovuAgentPluginLock` / `withFileLock`. No stale 0-byte lock reclamation logic is shown.

f) **Not present in the supplied code.** No dev-start script or command documentation is supplied. `apps/website/src/platform/site-dir/active-site.ts` reads only `TOVU_SITE` from `.env`, and `apps/website/src/platform/test-home-isolation.ts` actively refuses the real owner home in test processes.

g) **Not present.** No chat Markdown renderer is supplied.

h) **Not present.** No chat composer code is supplied.

i) **Not present.** No chat tool-card renderer is supplied; the recovery server code exists, but not the UI state that would leave an error looking unresolved.

j) **Not present.** No credential-card UI is supplied.

k) **Present for federated tools.** `apps/website/src/assistant/tool-registrations.ts` (`withHostInputExample`, `hostInputExamples`) supplies examples only for native tool ids, while federated registrations are built in `apps/website/src/assistant/mcp-federation/registrations.ts` (`withHostPolicy`) without an example. The host comment records Jini’s quarantine rule for a command whose required id/URL field has no authored example.

l) **Not present.** No UI toggle code is supplied.

m) **Not present in the supplied server code.** `apps/website/src/features/deployments/publish-credentials/store.ts` and `@jini-ai/devops/deploy/site/static-publish` bindings keep `credentialConfigured` separate from `ready`/verified; no supplied server path converts a local credential save into publish permission. The admin UI decision is not supplied.
</savant-audit>
