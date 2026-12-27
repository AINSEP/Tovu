import assert from "node:assert/strict";
import test from "node:test";

import { createToolExecutor } from "@jini-ai/daemon";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createInMemoryToolAttemptAuditSink } from "@jini-ai/observability/tool-audit/repo.memory";
import { createRandomUuidGenerator, createSystemClock } from "@jini-ai/platform/system";
import type { CapabilityDef } from "@jini-ai/core/contracts/capabilities";
import type { ToolRegistration } from "@jini-ai/core";
import { approvalClassAsks, withDefaultApprovalForUnclassified } from "#src/assistant/assistant-tool-approval-policy";

/**
 * @file BUG-1 (2026-12-10): one page verb with no approval classification threw inside
 * `createScopeToolRegistry`, so the agent daemon exited at start and every chat send got a 503.
 * A newer Jini can always add a verb before Tovu classifies it. Owner rule: only permanent deletes
 * ask, so that verb gets the default (runs without asking) with one info note, and the daemon starts.
 * The capability manifest is mocked before the scope module is imported, spreading the real exports.
 */

const CAPABILITIES_MODULE = "../../../../assistant/frontend-control-capabilities.js";
const UNCLASSIFIED = "page.unclassified_probe";

test("one unclassified frontend tool neither stops the daemon nor asks, and is noted once", async t => {
  const actual = await import(CAPABILITIES_MODULE) as typeof import("../../../../assistant/frontend-control-capabilities.js");
  const probe: CapabilityDef = {
    id: UNCLASSIFIED, description: "A verb a newer Jini added before Tovu classified it.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }, risk: "read", surface: "session",
  };
  t.mock.module(CAPABILITIES_MODULE, { namedExports: { ...actual, FRONTEND_CONTROL_CAPABILITIES: [...actual.FRONTEND_CONTROL_CAPABILITIES, probe] } });
  const notes: string[] = [];
  t.mock.method(console, "info", (...args: unknown[]) => { notes.push(args.map(String).join(" ")); });
  const { createScopeToolRegistry } = await import("../agent-daemon-scope-tools.js");

  const { registry } = createScopeToolRegistry({
    env: { TOVU_SITE_CALLBACK_ORIGIN: "http://127.0.0.1:9" }, siteToolToken: "tok-a",
    routeDeps: { toolAttemptAuditSink: createInMemoryToolAttemptAuditSink(), workspaceId: "ws-unclassified" },
    surfaceExchanges: createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }),
    readSnapshot: () => { throw new Error("chat settings are not read at start"); },
    contextFor: () => { throw new Error("site context is not read at start"); },
    execute: async () => { throw new Error("page approval is not executed at start"); },
  });

  for (const capability of [...actual.FRONTEND_CONTROL_CAPABILITIES, probe]) assert.equal(registry.has({ toolId: capability.id }), true, capability.id);
  assert.deepEqual(notes, ["[agent-daemon] page.unclassified_probe has no approval classification, so it uses the default: it runs without asking."]);
  let cards = 0;
  const result = await createToolExecutor({ registry }).execute({
    principal: { id: "owner" }, run: { id: "run-unclassified" }, toolId: UNCLASSIFIED, input: {},
  }, { emitSurface: async () => { cards++; } });
  // The refusal names the missing tab, so it does not read as a permission denial.
  assert.deepEqual(result, { executionId: result.executionId, status: "denied", errorCode: "TOOL_OPERATION_DENIED",
    error: "frontend_disconnected (retryable): no admin tab is connected to this run, so this tool could not run and nothing was changed. Ask the user to open or reload the admin page, then retry once it reconnects; or use the server-side tool for the same action if one exists (e.g. publish_content_publish instead of admin.publish_content)." });
  assert.equal(cards, 0, "the missing attached session denies the call before any card");
});

test("an unclassified tool that declares it deletes stored data asks first; any other runs directly", () => {
  const registration = (id: string, sideEffects?: "deletes-durable-state" | "mutates-durable-state"): ToolRegistration => ({
    descriptor: { id, ...(sideEffects ? { sideEffects } : {}) }, policy: { authorize: () => "allow" }, handler: async () => ({}),
  });
  const notes: string[] = [];
  const [plain, writes, deletes] = withDefaultApprovalForUnclassified({ registrations: [registration("x.plain"), registration("x.writes", "mutates-durable-state"), registration("x.deletes", "deletes-durable-state")] }, { report: note => notes.push(note) });
  const approvalOf = (tool: ToolRegistration | undefined) => tool?.descriptor.metadata?.approval as { class: string; confirmation: string } | undefined;
  assert.deepEqual([approvalOf(plain), approvalOf(writes)], [{ class: "edit", confirmation: "direct" }, { class: "edit", confirmation: "direct" }]);
  assert.deepEqual(approvalOf(deletes), { class: "delete", confirmation: "policy" });
  assert.deepEqual([plain, writes, deletes].map(tool => approvalClassAsks({ class: approvalOf(tool)?.class ?? "" })), [false, false, true]);
  assert.equal(notes.length, 3);
  // A classified tool keeps its reviewed policy and adds no note.
  const [classified] = withDefaultApprovalForUnclassified({ registrations: [registration("page.click")] }, { report: note => notes.push(note) });
  assert.equal(approvalOf(classified), undefined);
  assert.equal(notes.length, 3);
});
