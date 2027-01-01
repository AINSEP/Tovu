import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test, { type TestContext } from "node:test";
import { createNoopObservabilityPort, type ObservabilityPort } from "@jini-ai/core/contracts/observability";
import { createTracker } from "@jini-ai/observability/node";

import { listAssistantAgents, setAgentModelProberForTesting } from "#src/assistant/agents";
import { ownerChatRunHandler, routineCatchUpText } from "../serving-routines.js";

/**
 * @file P3-T2.T production wiring: the serving bindings install the real owner-chat run handler only
 * when the serving deps carry a durable run store, keep the not-ready fallback otherwise, and resolve
 * the routine's creator through the existing owner access (never a stored role).
 */
const routeDeps = { workspaceId: "ws-1" } as never;
const acceptanceDeps = (durable: unknown) => ({ chatRunLedger: { durable }, tracker: { capture: () => {} }, observability: {}, chatHistory: () => ({}) }) as never;

test("no acceptance deps keeps the not-ready fallback", () => {
  assert.deepEqual(ownerChatRunHandler({ routeDeps, access: async () => true }, {}), {});
});

test("no durable run store keeps the not-ready fallback", () => {
  assert.deepEqual(ownerChatRunHandler({ routeDeps, access: async () => true }, { acceptanceDeps: acceptanceDeps(undefined) }), {});
});

test("an explicit test runStarter wins over the production handler", () => {
  assert.deepEqual(ownerChatRunHandler({ routeDeps, access: async () => true }, { acceptanceDeps: acceptanceDeps({}), runStarter: (async () => ({})) as never }), {});
});

test("a durable store installs the real handler, and a creator who is no longer an owner starts nothing", async () => {
  const asked: unknown[] = [];
  const wiring = ownerChatRunHandler({ routeDeps, access: async ({ actor }) => { asked.push(actor); return false; } }, { acceptanceDeps: acceptanceDeps({}) });
  assert.ok(wiring.createRunHandler);
  const handler = wiring.createRunHandler({ approvals: {
    track: () => assert.fail("a refused routine must not track approval"),
    untrack: async () => assert.fail("a refused routine must not untrack approval"),
  }, updateRun: () => assert.fail("a refused routine must not update the run") });
  const handle = await handler({ routine: { id: "r1", name: "Digest", prompt: "hi", creatorId: "owner-1", agentId: null, model: null,
    schedule: { kind: "hourly", minute: 0 }, target: { mode: "create_each_run" }, skillId: null, context: {}, enabled: true,
    nextRunAt: 0, lastRun: null, createdAt: 0, updatedAt: 0 }, trigger: "scheduled", startedAt: 0, runId: "run1" });
  const { prepare } = handle;
  assert.ok(prepare);
  await assert.rejects(async () => prepare({ id: "run1", routineId: "r1", status: "queued",
    trigger: "scheduled", projectId: "", conversationId: handle.conversationId, agentRunId: "", startedAt: 0,
    completedAt: null, summary: null, error: null, errorCode: null }), /no longer manages this site/);
  assert.deepEqual(asked, [{ principalId: "owner-1", workspaceId: "ws-1" }]);
});

test("the catch-up copy matches the handler's contract", () => {
  assert.equal(routineCatchUpText({ localTime: "9:00" }), "Tovu was closed or asleep at 9:00.");
});

/** A CI runner has no agent CLI installed, so model one on PATH; the fake prober keeps it from being launched. */
function installFakeAgent(t: TestContext): void {
  const dir = mkdtempSync(join(tmpdir(), "tovu-routine-agent-"));
  writeFileSync(join(dir, "claude"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const originalPath = process.env.PATH;
  process.env.PATH = [dir, originalPath].filter(Boolean).join(delimiter);
  setAgentModelProberForTesting({ prober: async ({ def }) => ({ models: def.fallbackModels, source: "fallback" }) });
  t.after(() => {
    setAgentModelProberForTesting({ prober: null });
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    rmSync(dir, { recursive: true, force: true });
  });
}

test("a late run for a creator who still owns the site is prepared with an installed agent and the catch-up copy in local time", async (t) => {
  installFakeAgent(t);
  const slotAt = Date.UTC(2026, 0, 5, 9, 30);
  const asked: unknown[] = [];
  const stores: unknown[] = [];
  const messages: Array<{ id: string; role: string; content: string }> = [];
  const patches: unknown[] = [];
  const completed: unknown[] = [];
  const observability: ObservabilityPort = { ...createNoopObservabilityPort({}),
    trackOperation(input) { return { run: work => work(), end: outcome => completed.push({ input, outcome }) }; },
  };
  const deps = { chatRunLedger: { durable: {} }, tracker: createTracker({ observability }), observability,
    chatHistory: (scope: unknown) => { stores.push(scope); return {
      create: async () => ({}),
      appendMessage: async ({ message }: { message: { id: string; role: string; content: string } }) => { messages.push(message); return message; },
    }; } } as never;
  // A fixed inventory: which CLIs are installed is a property of the machine, and a CI runner has none.
  const agentList = async () => [
    { id: "codex", name: "Codex", available: true },
    { id: "claude", name: "Claude Code", available: false },
    { id: "gemini", name: "Gemini", available: true, authStatus: "ok" },
  ] as never;
  const wiring = ownerChatRunHandler({ routeDeps, access: async ({ actor }) => { asked.push(actor); return true; } }, { acceptanceDeps: deps, agentList });
  assert.ok(wiring.createRunHandler);
  const handler = wiring.createRunHandler({ approvals: { track: () => {}, untrack: async () => {} }, updateRun: ({ patch }) => { patches.push(patch); } });
  const handle = await handler({ routine: { id: "r1", name: "Digest", prompt: "Summarise the week.", creatorId: "owner-1", agentId: null, model: null,
    schedule: { kind: "hourly", minute: 0 }, target: { mode: "create_each_run" }, skillId: null, context: {}, enabled: true,
    nextRunAt: 0, lastRun: null, createdAt: 0, updatedAt: 0 }, trigger: "scheduled", startedAt: 0, runId: "run1", catchUp: true, slotAt });
  const run = { id: "run1", routineId: "r1", status: "queued" as const, trigger: "scheduled" as const, projectId: "", conversationId: handle.conversationId,
    agentRunId: "", startedAt: 0, completedAt: null, summary: null, error: null, errorCode: null } as Parameters<NonNullable<typeof handle.prepare>>[0];
  assert.deepEqual(completed, [], "claim losers never start job processing");
  await handle.prepare!(run);
  assert.equal(completed.length, 1);
  assert.match(JSON.stringify(completed), /routine\.job\.prepare.*"failed":false/);
  assert.doesNotMatch(JSON.stringify(completed), /owner-1|Summarise|run1/);
  assert.deepEqual(asked, [{ principalId: "owner-1", workspaceId: "ws-1" }]);
  assert.deepEqual(stores, [{ kind: "user", workspaceId: "ws-1", userId: "owner-1" }], "the conversation is the still-current owner's");
  assert.equal(run.agentId, "gemini", "the first agent that is available, signed in and not refused for routines");
  assert.equal((patches[0] as { agentId?: unknown }).agentId, run.agentId);
  assert.equal(messages[0]?.role, "user");
  assert.equal(messages[0]?.content, `Tovu was closed or asleep at ${new Date(slotAt).toLocaleString()}.\n\nSummarise the week.`);
});

test("the production handler stores a routine's prompt without a site key", async () => {
  const tail = "aB0_-".repeat(6);
  const messages: Array<{ content: string }> = [];
  const store = { create: async () => ({}), appendMessage: async ({ message }: { message: { content: string } }) => { messages.push(message); return message; } };
  const wiring = ownerChatRunHandler({ routeDeps, access: async () => true }, {
    acceptanceDeps: { chatRunLedger: { durable: {} }, tracker: { capture: () => {} }, observability: {}, chatHistory: () => store } as never,
    agentList: async () => [{ id: "claude", name: "Claude Code", available: true, authStatus: "ok" }] as never,
  });
  const handler = wiring.createRunHandler!({ approvals: { track: () => {}, untrack: async () => {} } as never, updateRun: () => {} });
  const handle = await handler({ routine: { id: "r1", name: "Digest", prompt: `Use tovu_ak_0123456789ab.${tail}`, creatorId: "owner-1", agentId: null, model: null } as never,
    trigger: "scheduled", startedAt: 0, runId: "run1" });
  await handle.prepare!({ id: "run1", routineId: "r1" } as never);
  assert.equal(messages[0]?.content, "Use tovu_ak_0123456789ab.[token removed]");
  assert.equal(JSON.stringify(messages).includes(tail), false);
});
