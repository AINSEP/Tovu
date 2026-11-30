import assert from "node:assert/strict";
import test from "node:test";
import { InMemorySettingsRepo, type SettingDefinitionRecord } from "@jini-ai/core/settings";
import { ADMIN_INTERFACE_NAMESPACE, CHAT_AGENT_PLUGINS_KEY } from "@jini-ai/cms/settings/site/admin-interface";
import { createInMemoryToolAttemptAuditSink } from "@jini-ai/diagnostics/tool-audit/repo.memory";
import { TOOL_GAP_AUDIT_ID } from "@jini-ai/daemon/tool-audit";
import type { ToolGapEntry } from "@jini-ai/core/contracts/site/daemon-tool-audit";
import { memoryCommentsPluginDeps, memoryContentModelDeps } from "../route-deps/model-comments-plugins.js";
import { memoryAssistantCredentialDeps } from "../route-deps/assistant-and-site.js";
import type { MemoryRootContext, MemoryRouteDeps } from "../route-deps/context.js";
import { set } from "#src/features/settings/index";

test("memory plugin preferences save Auto through the current root writer and persist the personal setting", async () => {
  const at = "2026-11-06T00:00:00.000Z";
  const definition: SettingDefinitionRecord = {
    settingId: "plugin-mode", version: 1, workspaceId: null, namespace: ADMIN_INTERFACE_NAMESPACE,
    key: CHAT_AGENT_PLUGINS_KEY, ownerKind: "core", ownerId: null,
    schema: { type: "enum", values: ["auto", "ask", "off"] }, defaultValue: "auto", scopes: 6,
    secret: false, status: "active", aliasOfNamespace: null, aliasOfKey: null, coercionTag: null,
    createdAt: at, updatedAt: at,
  };
  const repo = new InMemorySettingsRepo({ definitions: [definition] });
  let id = 0;
  const clock = { nowMs: () => Date.parse(at), nowIso: () => at };
  const ids = { newId: () => `preference-${++id}` };
  const authorize = async () => ({ allowed: true, reason: "fixture" });
  const principals = { findActiveById: async ({ id }: { id: string }) => ({ id }) };
  const scope = { workspaceId: "site-one", principalId: "alice" };
  const settings = { repo, clock, ids, authorize, principals };
  const writes: Array<{ writer: string; input: unknown; optional: unknown }> = [];
  let writer: typeof set = (required, optional) => {
    writes.push({ writer: "first", input: required.input, optional }); return set(required, optional);
  };
  const deps = memoryAssistantCredentialDeps({ settingsRepo: repo, clock, idGen: ids, identity: { authorize }, settingsPrincipals: principals,
    routeDeps: () => ({ set: writer }) as unknown as MemoryRouteDeps } as unknown as MemoryRootContext);
  const input = { ...scope, namespace: ADMIN_INTERFACE_NAMESPACE, key: CHAT_AGENT_PLUGINS_KEY, scope: "user" as const,
    callerPrincipalId: scope.principalId, authWorkspaceId: scope.workspaceId };
  const initial = await set({ deps: settings, input: { ...input, value: "off" } });
  assert.equal(await deps.preferences.mode(scope), "off");
  await deps.preferences.saveAuto({ ...scope, expectedRevisionSeq: initial.revisionSeq });
  assert.equal(await deps.preferences.mode(scope), "auto");
  const changed = await set({ deps: settings, input: { ...input, value: "ask" } });
  writer = (required, optional) => { writes.push({ writer: "second", input: required.input, optional }); return set(required, optional); };
  await deps.preferences.saveAuto({ ...scope, expectedRevisionSeq: changed.revisionSeq });
  assert.equal(await deps.preferences.mode(scope), "auto");
  assert.deepEqual(writes, [
    { writer: "first", input: { ...input, value: "auto" }, optional: { expectedRevisionSeq: initial.revisionSeq } },
    { writer: "second", input: { ...input, value: "auto" }, optional: { expectedRevisionSeq: changed.revisionSeq } },
  ]);
});

test("memory chart snapshots read the current admitted provider generation on every call", async () => {
  let generation = 7;
  const requests: unknown[] = [];
  const deps = memoryCommentsPluginDeps({
    settingsRepo: new InMemorySettingsRepo(), commentsModule: {}, commentsCapability: {},
    pluginRuntime: { browserProviders: (input: unknown) => { requests.push(input); return { generation, providers: [] }; } },
  } as unknown as MemoryRootContext);

  assert.deepEqual(await deps.chartProviderSnapshot(), {
    generation: '[7,"plugin.recharts",[]]', siteProvider: "plugin.recharts", providers: [],
  });
  generation = 8;
  assert.deepEqual(await deps.chartProviderSnapshot(), {
    generation: '[8,"plugin.recharts",[]]', siteProvider: "plugin.recharts", providers: [],
  });
  assert.deepEqual(requests, [{}, {}]);
});

test("memory tool gaps read new audit events and preserve principal, workspace and limit filters", async () => {
  const toolAttemptAuditSink = createInMemoryToolAttemptAuditSink({});
  const deps = memoryContentModelDeps({ toolAttemptAuditSink, identity: { ownerPrincipalId: Promise.resolve("owner") } } as unknown as MemoryRootContext);
  const scope = { workspaceId: "site-one", principalId: "owner" };
  const at = "2026-10-17T00:00:00.000Z";
  const base = { ...scope, executionId: null, runId: "run-one", toolId: TOOL_GAP_AUDIT_ID, phase: "requested" as const, at };
  const first: ToolGapEntry = { id: "gap-one", at, site: "Bakery", chatId: "chat-one", runId: "run-one",
    provider: "claude", toolUsed: "Bash", summary: "list uploads", type: "tool_gap", gapLine: null };
  assert.deepEqual(await deps.toolGaps.list(scope), []);
  await toolAttemptAuditSink.append({ ...base, attemptId: first.id }, { detail: JSON.stringify(first) });
  assert.deepEqual(await deps.toolGaps.list(scope), [first]);

  const second = { ...first, id: "gap-two", at: "2026-10-18T00:00:00.000Z", summary: "inspect upload sizes" };
  await toolAttemptAuditSink.append({ ...base, at: second.at, attemptId: second.id }, { detail: JSON.stringify(second) });
  await toolAttemptAuditSink.append({ ...base, workspaceId: "other-site", attemptId: "foreign-site" }, { detail: JSON.stringify({ ...second, id: "foreign-site" }) });
  await toolAttemptAuditSink.append({ ...base, principalId: "other-admin", attemptId: "foreign-person" }, { detail: JSON.stringify({ ...second, id: "foreign-person" }) });
  assert.deepEqual(await deps.toolGaps.list(scope, { limit: 1 }), [second]);
  assert.deepEqual(await deps.toolGaps.list(scope), [second, first]);
});
