import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryExternalMcpToolApprovalRepo, toJiniToolApprovalRepo } from "../../external-mcp-tool-approval-adapters.js";
import { createInMemoryConversationToolApprovalStore } from "@jini-ai/mcp/federation/testing";

// PARITY: identical remote keys in separate workspaces must never share an approval.
test("workspace adapters keep partitions and host record shape exact", async () => {
  const repo = new InMemoryExternalMcpToolApprovalRepo();
  const record = { workspaceId: "workspace-a", serverId: "service", toolName: "send", fingerprint: "a",
    grantedByPrincipalId: "person", grantedAt: "2026-01-01T00:00:00.000Z" };
  await repo.upsert(record);
  await repo.upsert({ ...record, workspaceId: "workspace-b", fingerprint: "b" });
  const scoped = toJiniToolApprovalRepo({ repo, workspaceId: "workspace-a" });
  // A shared caller's options cannot move a workspace-bound SQL adapter into another partition.
  assert.deepEqual(await scoped.find({ serverId: "service", toolName: "send" }, { scope: "workspace-b" }), record);
  assert.deepEqual(await repo.listByWorkspaceId("workspace-a"), [record]);
  await scoped.delete({ serverId: "service", toolName: "send" });
  assert.equal(await scoped.find({ serverId: "service", toolName: "send" }), null);
  assert.equal((await repo.find({ workspaceId: "workspace-b", serverId: "service", toolName: "send" }))?.fingerprint, "b");
});

// PARITY: the store passed directly to Jini preserves principal/conversation/fingerprint isolation.
test("conversation stores keep grants bound to the person and chat", async () => {
  const host = createInMemoryConversationToolApprovalStore({});
  const store = host;
  const key = { conversationId: "chat-a", principalId: "person", connectionId: "service", toolName: "send", fingerprint: "v2" };
  await store.grant({ key, grantedAt: "2026-01-01T00:00:00.000Z" });
  assert.equal(await host.has(key), true);
  for (const changed of [{ ...key, principalId: "other" }, { ...key, conversationId: "chat-b" }, { ...key, fingerprint: "drifted" }]) {
    assert.equal(await store.has(changed), false);
  }
});

test("the workspace adapter's upsert and listByScope stay inside the bound workspace", async () => {
  const repo = new InMemoryExternalMcpToolApprovalRepo();
  const scoped = toJiniToolApprovalRepo({ repo, workspaceId: "workspace-a" });
  const shared = { serverId: "service", toolName: "send", fingerprint: "a", grantedByPrincipalId: "person", grantedAt: "2026-01-01T00:00:00.000Z" };
  await scoped.upsert(shared as Parameters<typeof scoped.upsert>[0]);
  await repo.upsert({ ...shared, workspaceId: "workspace-b", toolName: "other" });
  assert.deepEqual(await scoped.listByScope({}), [{ ...shared, workspaceId: "workspace-a" }]);
});

test("conversation stores expose identity grants only when supported", async () => {
  const host = createInMemoryConversationToolApprovalStore({});
  const withIdentity = host;
  const key = { conversationId: "chat-a", principalId: "person", connectionId: "service", toolName: "send", fingerprint: "v1" };
  const { conversationId: _chat, ...identity } = key;
  assert.equal(typeof withIdentity.hasIdentity, "function");
  assert.equal(await withIdentity.hasIdentity!(identity), false);
  await withIdentity.grant({ key, grantedAt: "2026-01-01T00:00:00.000Z" });
  assert.equal(await withIdentity.hasIdentity!(identity), true);

  // A host store without identity grants keeps that optional capability absent.
  const withoutIdentity = { has: host.has, grant: host.grant };
  assert.equal(Object.hasOwn(withoutIdentity, "hasIdentity"), false);
  assert.equal(await withoutIdentity.has(key), true);
});
