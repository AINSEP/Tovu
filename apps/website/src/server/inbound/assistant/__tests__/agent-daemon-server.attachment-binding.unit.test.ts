import { prepareByokMessageAttachments, AttachmentUnavailableError } from "../byok-message-attachments.js";
import { readOwnerChatAttachment as readChatAttachmentForOwner } from "#src/features/media/chat-attachment-reader-host";
import ts from "typescript";
import { createAttachmentRunFieldsResolver } from "../agent-daemon-scope-attachments.js";
import assert from "node:assert/strict";
import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createToolRegistry, type Principal, type ToolRegistration } from "@jini-ai/core";
import { getAgentDef } from "@jini-ai/agent-runtime";
import { sniffContentType } from "@jini-ai/cms/media";
import { createInMemoryEventLog, createRunLifecycle, createToolExecutor, prepareMessageAttachments } from "@jini-ai/daemon";
import { createDiskAttachmentStore, stageAttachmentClaim, delegatedToolExecuteRoute, type AttachmentLookup, type DelegatedToolsHttpDeps } from "@jini-ai/daemon/http";
import { constrainPrincipalToReadOnlyTools } from "#src/assistant/read-only-tool-constraint";
import { runWithDaemonCallContext, type DaemonCallContext } from "@jini-ai/daemon/daemon-call-context";
import { buildDaemonAttachmentTools } from "#src/server/runtime/composition/modules/assistant-tool-exec";
import { waitForStoppingRuns } from "../../../../assistant/agent-session-preset.js";
import { createLiveRunTracker, failRunBeforeStart, STOPPING_RUN_WAIT_MS, extractSessionRefFromEndEvent, shouldClearSessionOnFailedResume } from "@jini-ai/daemon/session-coordination";
import { agentReceivesImageAttachments } from "@jini-ai/daemon/run-start-decisions";
import { statementsFor, captureDaemonRun, daemonFunction, daemonInitializer, evaluateDaemonExpression } from "./helpers/daemon-source.js";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";

/** ADR-070 moved discovery to the server. Evaluate the daemon's real outgoing binding and feed it
 * through the server's real context/registration owners, without booting a listener or daemon. */
function discoveryRegistration({ attachmentStore, ...bindings }: Record<string, unknown>): ToolRegistration {
  const statement = statementsFor("agent-daemon-scope.ts", "createSiteScope.try").find(node =>
    ts.isVariableStatement(node) && node.declarationList.declarations.some(declaration =>
      declaration.initializer && ts.isCallExpression(declaration.initializer) && declaration.initializer.expression.getText() === "createScopeToolRegistry"));
  assert.ok(statement && ts.isVariableStatement(statement));
  const initializer = statement.declarationList.declarations[0]!.initializer;
  assert.ok(initializer && ts.isCallExpression(initializer));
  const config = initializer.arguments[0];
  assert.ok(config && ts.isObjectLiteralExpression(config));
  const context = config.properties.find(property => ts.isPropertyAssignment(property) && property.name.getText() === "contextFor");
  assert.ok(context && ts.isPropertyAssignment(context));
  const contextFor = evaluateDaemonExpression<(input: { runId: string }) => DaemonCallContext>(context.initializer, bindings);
  const registration = buildDaemonAttachmentTools({ deps: {} as never, registrations: [] },
    { getLookup: () => attachmentStore as AttachmentLookup })
    .find(tool => tool.descriptor.id === "chat_list_pending_attachments");
  assert.ok(registration, "the server must register attachment discovery");
  return { ...registration, handler: (ctx, options) => runWithDaemonCallContext({ context: contextFor({ runId: ctx.run.id }),
    fn: () => registration.handler(ctx, options) }) };
}

test("Claude Local-CLI claiming and delegated discovery share the actual accepted-message binding", async () => {
  const root = await mkdtemp(join(tmpdir(), "tovu-cli-attachment-binding-"));
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const principalByRunId = new Map<string, Principal>();
  const messageAttachmentRefsByRunId = new Map<string, readonly string[]>();
  const liveRunTracker = createLiveRunTracker({}, {});
  try {
    const store = await createDiskAttachmentStore({ uploadDirectory: root }, { retainAcrossRestarts: true });
    const bytes = new Uint8Array(334);
    bytes.set([0x1a, 0x45, 0xdf, 0xa3]); // A file-kind WebM, matching the live upload's generic claim path.
    const stage = async (batchId: string, ownerId: string) => {
      const directory = await store.createBatchDirectory({ batchId }, {});
      const path = join(directory, "clip.webm");
      await writeFile(path, bytes);
      return store.register({ input: { batchId, path, name: "clip.webm", kind: "file", size: bytes.length, ownerId } }, {});
    };
    const video = await stage("accepted-message", "uploading-admin");
    const unrelated = await stage("other-conversation", "uploading-admin");
    const otherOwner = await stage("other-admin-message", "other-admin");
    const otherClaim = await stage("other-run-message", "uploading-admin");
    await store.claim({ attachments: [otherClaim], runId: "other-run" }, {});

    const context = { prompt: "describe this video", principalId: "uploading-admin", conversationId: "current-chat",
      assistantMessageId: "durable-answer-id", attachmentIds: [video.path] };
    const { run } = await lifecycle.start({ contextRef: JSON.stringify(context) }, { runId: "daemon-test-run", agentId: "claude" });
    // This is the contract the old unit test bypassed: get() exposes status, never contextRef.
    assert.equal("contextRef" in (await lifecycle.get({ runId: run.id }))!, false);
    const registration = discoveryRegistration({ attachmentStore: store, messageAttachmentRefsByRunId, liveRunTracker });
    const stagedAttachmentCleanupByRunId = new Map<string, () => Promise<void>>();
    const resolveAttachmentRunFields = createAttachmentRunFieldsResolver({ getAttachmentStore: () => store, stageAttachmentClaim, routeDeps: { siteBinding: { dir: root } }, stagedAttachmentCleanupByRunId, defaultAgentId: "claude", getAgentDef, prepareMessageAttachments, openFile: open, sniffContentType, failRunBeforeStart, agentReceivesImageAttachments },
    );
    const launched = await captureDaemonRun(context, {
      lifecycle, request: { agentId: "claude" }, bindings: {
        principalByRunId, messageAttachmentRefsByRunId, attachmentStore: store, resolveAttachmentRunFields, stagedAttachmentCleanupByRunId,
        liveRunTracker, waitForStoppingRuns, STOPPING_RUN_WAIT_MS,
        extractSessionRefFromEndEvent, shouldClearSessionOnFailedResume,
        runCredentials: { revoke() {} }, runOwners: { record() {}, forget() {} }, RUN_OWNER_RETENTION_MS: 0,
        routeDeps: { workspaceId: "ws-attachment-regression", siteBinding: { dir: root }, getSessionForAttempt: async () => null,
          chatRunLedger: { durable: { find: async () => ({ cancelReason: null, message: { runStatus: "running" } }), captureSession: async () => true } }, agentSessions: {
          getSessionId: async () => null, setSessionId: async () => {}, clearSessionId: async () => {},
        } },
      },
    });
    assert.equal(launched.runId, run.id);
    assert.equal(launched.agentId, "claude");
    assert.match(launched.prompt, /clip\.webm/u);
    assert.ok(launched.uploadRoot, "the real claim/preparation path must grant the batch directory");
    assert.equal((await store.listPendingForOwner({ ownerId: context.principalId }, {})).some(item => item.ref === video.path), false,
      "startup must have claimed the video before delegated tools run");

    const registry = createToolRegistry({});
    registry.register(registration);
    const resolve = evaluateDaemonExpression<(required: { principalByRunId: typeof principalByRunId; request: Parameters<DelegatedToolsHttpDeps["resolvePrincipal"]>[0]["request"] }) => Principal>(daemonFunction("resolvePrincipal"),
      { constrainPrincipalToReadOnlyTools });
    const resolvePrincipal: DelegatedToolsHttpDeps["resolvePrincipal"] = input => resolve({ ...input, principalByRunId });
    const deps = { lifecycle, resolvePrincipal, toolRegistry: registry, toolExecutor: createToolExecutor({ registry }) };
    const result = await delegatedToolExecuteRoute.handle({ input: {
      runId: launched.runId, toolUseId: "claude-discover", toolId: registration.descriptor.id, input: {}, requireReadOnly: true,
    }, deps: { ...deps, reportInternalError: createRouteIncidentReporter().reportInternalError } });
    if (!result.ok) assert.fail(result.error.message);
    const output = result.value.result.output as { attachments: { attachmentRef: string }[] };
    assert.deepEqual(output.attachments.map(item => item.attachmentRef), [video.path]);
    const read = await readChatAttachmentForOwner({ uploadDirectory: root, ref: output.attachments[0]!.attachmentRef, ownerId: context.principalId }, {  });
    assert.deepEqual(read, { ok: true, bytes: Buffer.from(bytes) },
      "the discovered opaque ref must pass the video tool's actual owner-scoped reader and return the accepted bytes");
    assert.equal((await readChatAttachmentForOwner({ uploadDirectory: root, ref: otherOwner.path, ownerId: context.principalId }, {  })).ok, false);

    // Unknown bindings fail closed even while this owner has other pending uploads.
    assert.deepEqual(await registration.handler({ executionId: "unbound", principal: { id: context.principalId },
      run: { id: "unbound-run" }, input: {}, signal: new AbortController().signal }), { attachments: [] });
    await lifecycle.finish({ runId: run.id, status: "succeeded", code: 0, signal: null, resumable: false });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(messageAttachmentRefsByRunId.has(run.id), false, "terminal cleanup must release the message binding");
    assert.equal(principalByRunId.has(run.id), false);
    assert.deepEqual(await registration.handler({ executionId: "terminal", principal: { id: context.principalId },
      run: { id: run.id }, input: {}, signal: new AbortController().signal }), { attachments: [] });
    assert.ok((await store.listPendingForOwner({ ownerId: context.principalId }, {})).some(item => item.ref === unrelated.path));
  } finally {
    // Release lifecycle subscriptions/watchdogs even if the regression assertion fails.
    await lifecycle.finish({ runId: "daemon-test-run", status: "failed", code: null, signal: null, resumable: false }).catch(() => {});
    await new Promise<void>(resolve => setImmediate(resolve));
    await rm(root, { recursive: true, force: true });
  }
});


test("unavailable bytes keep the same public refusal", async () => {
  await assert.rejects(prepareByokMessageAttachments({ refs: ["attachment:11111111-2222-3333-4444-555555555555"], principalId: "owner", uploadDirectory: "/unused" }, {
    read: async () => ({ ok: false, refusal: "not-owner" }),
  }), error => error instanceof AttachmentUnavailableError && error.message === "Attachment is unavailable. Reattach it before sending.");
});
