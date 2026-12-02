import assert from "node:assert/strict";
import test from "node:test";

import { createInMemoryEventLog, createRunLifecycle } from "@jini-ai/daemon";
import { createLiveRunTracker } from "@jini-ai/daemon/session-coordination";
import type { AgentSessionStore } from "@jini-ai/daemon/store/agent-sessions";
import { CONCURRENT_RUN_REFUSAL_MESSAGE } from "../../../../assistant/agent-session-preset.js";
import { captureDaemonRun } from "./helpers/daemon-source.js";

/**
 * @file Session-locator branches of `agent-daemon-run-session.ts` not pinned elsewhere: a durable
 * attempt reads its own attempt locator instead of the conversation's, and a dead-session clear
 * that fails is logged rather than lost. Drives the real `createRunStartHandler` and a real lifecycle.
 */

const CONVERSATION = "conv-session";

function conversationBindings(agentSessions: AgentSessionStore, errors: string[], extraDeps: Record<string, unknown> = {}) {
  return {
    liveRunTracker: createLiveRunTracker({}, {}), waitForStoppingRuns: async () => {}, STOPPING_RUN_WAIT_MS: 0, CONCURRENT_RUN_REFUSAL_MESSAGE,
    RUN_OWNER_RETENTION_MS: 1,
    routeDeps: { workspaceId: "ws-session", agentSessions, chatRunLedger: { durable: { find: async () => null } }, getSessionForAttempt: async () => null, ...extraDeps },
    console: { error: (...args: unknown[]) => { errors.push(args.map(String).join(" ")); }, log() {}, warn() {} },
  };
}

test("a failed resume whose dead-session clear rejects is logged with the run id", async () => {
  const runId = "resume-clear-fails";
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  await lifecycle.start({ contextRef: "fixture" }, { runId });
  const errors: string[] = [];
  const clears: unknown[] = [];
  const agentSessions: AgentSessionStore = {
    getSessionId: async () => "dead-locator", setSessionId: async () => {},
    clearSessionId: async (input) => { clears.push(input); throw new Error("store offline"); },
  };
  const launch = await captureDaemonRun({ conversationId: CONVERSATION, prompt: "Continue" },
    { runId, lifecycle, bindings: conversationBindings(agentSessions, errors) });
  assert.equal(launch.resumeSessionId, "dead-locator");
  await lifecycle.finish({ runId, status: "failed", code: 1, signal: null, resumable: false });
  const deadline = Date.now() + 2000;
  while (!errors.some(line => line.includes("failed to clear")) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(clears, [{ conversationId: CONVERSATION, agentId: "claude" }]);
  assert.ok(errors.includes(`[agent-daemon] run ${runId}: failed to clear dead agent session id Error: store offline`), JSON.stringify(errors));
});

test("a durable attempt resumes its own attempt locator, not the conversation's stored session", async () => {
  const attemptLookups: unknown[] = [];
  const conversationLookups: unknown[] = [];
  const agentSessions: AgentSessionStore = {
    getSessionId: async (input) => { conversationLookups.push(input); return "conversation-locator"; },
    setSessionId: async () => {}, clearSessionId: async () => {},
  };
  const durable = { find: async () => ({ cancelReason: null, message: { runStatus: "running" as const } }), captureSession: async () => true };
  const launch = await captureDaemonRun({ conversationId: CONVERSATION, prompt: "Continue", assistantMessageId: "answer-7" }, {
    runId: "durable-attempt", lifecycle: { waitForTerminal: () => new Promise(() => {}), stream: async () => {}, onCancelRequested: () => () => {} },
    bindings: conversationBindings(agentSessions, [], {
      chatRunLedger: { durable },
      getSessionForAttempt: async (input: unknown) => { attemptLookups.push(input); return "attempt-locator"; },
    }),
  });
  assert.equal(launch.resumeSessionId, "attempt-locator");
  assert.deepEqual(attemptLookups, [{ runId: "durable-attempt" }]);
  assert.deepEqual(conversationLookups, []);
});

test('an early session-save failure releases its hold and a later locator is still persisted', async () => {
  const runId = 'session-save-retry';
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  await lifecycle.start({ contextRef: 'fixture' }, { runId });
  const errors: string[] = [];
  const writes: unknown[] = [];
  let stored = 'old-locator';
  let failSave = true;
  let holds = 0;
  const sessions: AgentSessionStore = {
    getSessionId: async () => stored,
    setSessionId: async input => {
      writes.push(input);
      if (failSave) throw new Error('session store offline');
      stored = input.sessionId;
    },
    clearSessionId: async () => assert.fail('a status event must not clear the session'),
  };
  await captureDaemonRun({ conversationId: CONVERSATION, prompt: 'Continue' }, { runId, lifecycle,
    bindings: { ...conversationBindings(sessions, errors), idlePark: { hold: () => { holds++; return () => { holds--; }; } } },
  });
  await new Promise<void>(resolve => setImmediate(resolve));
  const baselineHolds = holds;
  await lifecycle.emit({ runId, input: { event: 'agent', data: { type: 'status', label: 'initializing', sessionId: 'failed-locator' } } });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(holds, baselineHolds);
  assert.equal(await sessions.getSessionId({ conversationId: CONVERSATION, agentId: 'claude' }), 'old-locator');
  assert.deepEqual(errors, [`[agent-daemon] run ${runId}: failed to persist agent session id Error: session store offline`]);
  failSave = false;
  await lifecycle.emit({ runId, input: { event: 'agent', data: { type: 'status', label: 'ready', sessionId: 'confirmed-locator' } } });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(await sessions.getSessionId({ conversationId: CONVERSATION, agentId: 'claude' }), 'confirmed-locator');
  assert.deepEqual(writes, [
    { conversationId: CONVERSATION, agentId: 'claude', sessionId: 'failed-locator' },
    { conversationId: CONVERSATION, agentId: 'claude', sessionId: 'confirmed-locator' },
  ]);
  assert.equal(holds, baselineHolds);
  await lifecycle.finish({ runId, status: 'succeeded', code: 0, signal: null, resumable: true }, { sessionRef: 'confirmed-locator' });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(holds, 0);
});

test('session subscriptions send protocol errors to stderr and successful terminal outcomes to stdout', async () => {
  const runId = 'session-protocol-log';
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  await lifecycle.start({ contextRef: 'fixture' }, { runId });
  const errors: string[] = [];
  const logs: string[] = [];
  const sessions: AgentSessionStore = {
    getSessionId: async () => null, setSessionId: async () => {}, clearSessionId: async () => assert.fail('successful session must not be cleared'),
  };
  await captureDaemonRun({ conversationId: CONVERSATION, prompt: 'Continue' }, { runId, lifecycle,
    bindings: { ...conversationBindings(sessions, errors), console: {
      error: (...args: unknown[]) => { errors.push(args.map(String).join(' ')); },
      log: (line: string) => { logs.push(line); }, warn() {},
    } },
  });
  await lifecycle.emit({ runId, input: { event: 'error', data: {
    message: 'Bridge failed\nSee diagnostics', error: { code: 'MCP_BRIDGE_UNAVAILABLE', message: 'Bridge failed', details: { stderrTail: 'missing package\nbridge stopped' } },
  } } });
  await lifecycle.finish({ runId, status: 'succeeded', code: 0, signal: null, resumable: true }, { sessionRef: 'confirmed-locator' });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(errors, ['[agent-daemon] run session-protocol-log error: MCP_BRIDGE_UNAVAILABLE: Bridge failed | See diagnostics | missing package | bridge stopped']);
  assert.deepEqual(logs, ['[agent-daemon] run session-protocol-log ended: succeeded (code=0, signal=none, resumable=true, agent=claude, conversation=conv-session, resumeAttempted=false)']);
});
