import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { dirname, join } from "node:path";
import { createInMemoryToolAttemptAuditSink } from "@jini-ai/observability/tool-audit/repo.memory";
import { ASSISTANT_LIVE_CHATS_NAMESPACE, ASSISTANT_ALWAYS_ON_KEY } from "@tovu/contracts/assistant-live-chat-policy";
import { createRouteDeps } from "../app.js";
import { coreForSite } from "./helpers/daemon-core.js";

/** Memory composition has local run resources, never a second site or enqueue-only outbox. */
test("TOVU_DB=memory retains daemon resources without creating site tool or outbox dependencies", async t => {
  const server = createRouteDeps();
  const core = await coreForSite({ deps: server, t, env: { TOVU_DB: "memory" } });
  assert.equal(core.workspaceId, server.workspaceId);
  for (const field of ["outbox", "bus", "postRepo", "pluginRuntimeReady"]) assert.equal(field in core, false, field);
  assert.equal(core.siteStoragePaths.chatAttachmentsDir, server.siteStoragePaths.chatAttachmentsDir);
});

test("a persistent daemon uses the site's settings, session, approval and audit stores without database files", async t => {
  const audit = createInMemoryToolAttemptAuditSink({});
  const server = createRouteDeps();
  const siteStoragePaths = { ...server.siteStoragePaths, contentDbPath: join(dirname(server.siteStoragePaths.contentDbPath), "absent.db") };
  const core = await coreForSite({ deps: { ...server, siteStoragePaths, toolAttemptAuditSink: audit }, t, env: { TOVU_DB: "sqlite" } });
  const { workspaceId } = server;
  const principalId = await server.ownerPrincipalId;
  const session = { conversationId: "chat", agentId: "agent" };
  const key = { conversationId: "chat", principalId, connectionId: "connection", toolName: "tool", fingerprint: "current" };
  const setting = { namespace: ASSISTANT_LIVE_CHATS_NAMESPACE, key: ASSISTANT_ALWAYS_ON_KEY, scopeContext: { workspaceId } };

  assert.deepEqual(await core.getEffective({ ...setting, deps: { repo: core.settingsRepo } }),
    await server.getEffective({ ...setting, deps: { repo: server.settingsRepo } }));
  await server.agentSessions.setSessionId({ ...session, sessionId: "saved-by-site" });
  assert.equal(await core.agentSessions.getSessionId(session), "saved-by-site");
  await core.agentSessions.setSessionId({ ...session, sessionId: "next-session" });
  assert.equal(await server.agentSessions.getSessionId(session), "next-session");
  await core.agentSessions.clearSessionId(session);
  assert.equal(await server.agentSessions.getSessionId(session), null);

  assert.equal(await core.conversationToolApprovals.has(key), false);
  await core.conversationToolApprovals.grant({ key, grantedAt: server.clock.nowIso() });
  assert.ok(server.conversationToolApprovals, "The memory server binds conversation tool approvals");
  assert.equal(await server.conversationToolApprovals.has(key), true);
  assert.equal(await core.conversationToolApprovals.has({ ...key, principalId: "other-person" }), false);

  const event = { attemptId: "attempt", executionId: null, workspaceId, runId: "answer", toolId: "tool",
    principalId, phase: "requested" as const, at: server.clock.nowIso(), detail: "event detail" };
  await core.toolAttemptAuditSink.append(event);
  await core.toolAttemptAuditSink.append({ ...event, attemptId: "next" }, { detail: null });
  assert.deepEqual(audit.events, [event, { ...event, attemptId: "next", detail: null }]);
});
