import assert from "node:assert/strict";
import { createLogBuffer } from "#src/platform/server-logs/log-buffer";
import { redactSecretShapes } from "@tovu/contracts/secret-redaction";
import { EventEmitter } from "node:events";
import test from "node:test";
import type { ToolRegistration } from "@jini-ai/core";
import { InMemoryExternalMcpToolApprovalRepo } from "#src/assistant/external-mcp-tool-approval-adapters";
import { ensureAssistantDaemonReady, resetAssistantDaemonSingletonForTests, startAssistantDaemon } from "../../lifecycle/daemon-supervisor.js";
import { recordAssistantDaemonFailure, setReadinessSnapshot } from "../../lifecycle/readiness-state.js";
import { buildAccessTools, buildDiagnostics } from "../admin-operations.js";

const base = { workspaceId: "site", authorize: async () => ({ allowed: true, reason: "owner" }) };
function call(tools: readonly ToolRegistration[], id: string, input = {}) {
  const tool = tools.find(item => item.descriptor.id === id);
  assert.ok(tool);
  return tool.handler({ input, principal: { id: "owner" }, executionId: "call", run: { id: "run" }, signal: new AbortController().signal });
}

test("Always allow revisions bind one grant and refuse a replacement", async () => {
  const repo = new InMemoryExternalMcpToolApprovalRepo();
  const grant = { workspaceId: "site", serverId: "docs", toolName: "read", grantedByPrincipalId: "owner", grantedAt: "today", fingerprint: "private" };
  await repo.upsert(grant);
  await repo.upsert({ ...grant, toolName: "list" });
  const tools = buildAccessTools({ ...base, externalMcpToolApprovalRepo: repo, externalMcpServerRepo: { listByWorkspaceId: async () => [] } });
  const read = async () => {
    const result = await call(tools, "external_mcp_list_grants") as { approvals: {toolName: string; revision: string}[] };
    assert.doesNotMatch(JSON.stringify(result), /private/);
    const approval = result.approvals.find(a => a.toolName === "read");
    assert.ok(approval);
    return approval.revision;
  };
  const input = { serverId: "docs", toolName: "read", action: "revoke", revision: await read() };
  await repo.upsert({ ...grant, fingerprint: "replacement" });
  await assert.rejects(call(tools, "external_mcp_revoke", input), /changed/);
  await call(tools, "external_mcp_revoke", { ...input, revision: await read() });
  assert.deepEqual((await repo.listByWorkspaceId("site")).map(a => a.toolName), ["list"]);
});

test("disconnect checks the saved server revision and never exposes credentials", async () => {
  const row = { serverId: "docs", authMode: "oauth", oauthStatus: "connected", version: 1, updatedAt: "today", sealedOAuth: "private" };
  const disconnected: string[] = [];
  const tools = buildAccessTools({ ...base, externalMcpServerRepo: { listByWorkspaceId: async () => [row] },
    externalMcpOAuth: { disconnect: async ({ serverId }) => { disconnected.push(serverId); } } });
  const read = async () => {
    const result = await call(tools, "external_mcp_list_grants") as { servers: {revision: string}[] };
    assert.doesNotMatch(JSON.stringify(result), /private/);
    assert.ok(result.servers[0]);
    return result.servers[0].revision;
  };
  const input = { action: "disconnect", serverId: "docs", revision: await read() };
  row.version++;
  await assert.rejects(call(tools, "external_mcp_revoke", input), /changed/);
  assert.deepEqual(disconnected, []);
  await call(tools, "external_mcp_revoke", { ...input, revision: await read() });
  assert.deepEqual(disconnected, ["docs"]);
});

const logs = { read: () => ({ entries: [], capturing: true }) };
test("combined log read uses live telemetry and omits failure details", async t => {
  recordAssistantDaemonFailure({ reasonCode: "password=private" });
  t.after(() => setReadinessSnapshot({ ok: true, modules: [] }));
  let enabled = false;
  const tools = buildDiagnostics({ ...base, serverLogs: logs, observabilityEnabled: () => enabled });
  const read = () => call(tools, "system_read_server_logs", { includeStatus: true });
  assert.deepEqual(await call(tools, "system_read_server_logs"), { entries: [], capturing: true, buffered: 0, matched: 0, truncated: false });
  assert.match(JSON.stringify(await read()), /"enabled":false/);
  enabled = true;
  const result = await read();
  assert.partialDeepStrictEqual(result, { capturing: true, telemetry: { enabled: true }, modules: [{ name: "assistant-daemon", status: "failed" }], daemon: { restartAvailable: false } });
  assert.doesNotMatch(JSON.stringify(result), /private/);
});

test("restart verifies the child and refuses a replay", { timeout: 5000 }, async t => {
  resetAssistantDaemonSingletonForTests();
  t.after(resetAssistantDaemonSingletonForTests);
  let pid = 99000000;
  startAssistantDaemon({ workspaceId: "site", siteDir: "/unused" }, {
    parentIpc: false, registerProcessSignalHandlers: false, refreshPort: async () => {},
    readDiscovery: async () => ({ pid, url: "http://localhost" }),
    spawnDaemonProcess: () => {
      const child = new EventEmitter();
      return Object.assign(child, { pid: ++pid, kill: () => child.emit("exit", 0, null) });
    },
  });
  await ensureAssistantDaemonReady({}, {});
  const tools = buildDiagnostics({ ...base, serverLogs: logs });
  const { daemon } = await call(tools, "system_read_server_logs", { includeStatus: true }) as { daemon: { revision: string; pid: number } };
  assert.equal(daemon.pid, pid);
  const input = { pid, revision: daemon.revision };
  const result = await call(tools, "system_restart_assistant_daemon", input);
  assert.partialDeepStrictEqual(result, { pid: 99000002, ready: true });
  await assert.rejects(call(tools, "system_restart_assistant_daemon", input), /changed/);
  assert.equal(pid, 99000002);
});

test("permission denial prevents reads and writes before accessing storage", async () => {
  let reads = 0;
  const denied = { ...base, authorize: async () => ({ allowed: false, reason: "missing permission" }) };
  const access = buildAccessTools({ ...denied, externalMcpServerRepo: { listByWorkspaceId: async () => { reads++; return []; } } });
  const diagnostics = buildDiagnostics({ ...denied, serverLogs: { read: () => { reads++; return logs.read(); } } });
  await assert.rejects(call(access, "external_mcp_list_grants"), /authorized/);
  await assert.rejects(call(access, "external_mcp_revoke", { action: "disconnect", serverId: "docs", revision: "old" }), /authorized/);
  await assert.rejects(call(diagnostics, "system_read_server_logs", { includeStatus: true }), /authorized|permission/i);
  await assert.rejects(call(diagnostics, "system_restart_assistant_daemon", { revision: "old" }), /authorized/);
  assert.equal(reads, 0);
});

test("telemetry failures and unrecognized OAuth status strings cannot disclose raw secrets", async () => {
  const access = buildAccessTools({ ...base, externalMcpServerRepo: { listByWorkspaceId: async () => [
    { serverId: "docs", authMode: "oauth", oauthStatus: "token=private", version: 2, updatedAt: "today" },
  ] } });
  assert.doesNotMatch(JSON.stringify(await call(access, "external_mcp_list_grants")), /private/);
  const diagnostics = buildDiagnostics({ ...base, serverLogs: logs,
    telemetryStatus: () => { throw new Error("password=private"); } });
  await assert.rejects(call(diagnostics, "system_read_server_logs", { includeStatus: true }), (error: Error) => {
    assert.match(error.message, /telemetry/i);
    assert.doesNotMatch(error.message, /private/);
    return true;
  });
});

test("combined diagnostics retain log filters and only report safe delivery fields", async () => {
  const buffer = createLogBuffer({ redact: input => redactSecretShapes(input).text });
  buffer.append({ source: "server", level: "info", message: "noise" });
  buffer.append({ source: "daemon", level: "error", message: "export failed password=PrivateValue1234" });
  const tools = buildDiagnostics({ ...base, serverLogs: { read: () => ({ entries: buffer.entries(), capturing: true }) },
    telemetryStatus: () => [{ providerId: "trace", exportEnabled: false, lastShutdown: null,
      lastExport: { phase: "export", at: "today", outcome: "failed", statusCode: 401, host: "PrivateValue1234" } }] });
  const result = await call(tools, "system_read_server_logs", { includeStatus: true, level: "error", limit: 1 });
  assert.partialDeepStrictEqual(result, { matched: 1, buffered: 2, entries: [{ source: "daemon" }],
    telemetry: { providers: [{ providerId: "trace", exportEnabled: false, lastExport: { outcome: "failed", statusCode: 401 } }] } });
  assert.match(JSON.stringify(result), /export failed/);
  assert.doesNotMatch(JSON.stringify(result), /PrivateValue1234|noise/);
});
