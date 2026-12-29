import { createRecordingReporter } from "@jini-ai/core/errors/testing";
import { registerWorkspaceChatIpc, WORKSPACE_CHAT_IPC, type ChatIpcMain, type WorkspaceChatIpcDeps } from "../workspace-chat-ipc.ts";
/**
 * @file Coverage for `workspace-chat-transport.ts` — the demultiplexer/reducer pair described in
 * that file's own header.
 *
 * Every function this module defines except `createWorkspaceChatTransport` is module-private (no
 * `export`), so there is no seam to import them through directly. That is not a testability gap:
 * `createWorkspaceChatTransport(bridge)` is the ONE public entry point, and every private helper is
 * reachable from it in exactly one of two directions —
 *
 *   - renderer -> bridge: `startRun`/`reattachRun`/`fetchRunStatus`/`stopRun` call the bridge, so a
 *     fake bridge that records its own invocations exposes `mintSubscriptionId`, `toChatRunStatus`,
 *     `buildChatStartPayload`, and `wireCancelSignal`'s effects.
 *   - bridge -> renderer: `bridge.onChatEvent(listener)` installs the one shared demux, so calling
 *     that captured `listener` with synthetic `WorkspaceChatEventMessage`s drives `applyRunEvent`,
 *     `applyAgentEvent`, every `translate*` function, `settle`, and `exitDescription` exactly as a
 *     real main-process push would.
 *
 * So every test below drives the transport through its real, public surface — a fake
 * `RunnerInventoryBridge` standing in for Electron IPC — and asserts on what a real caller can see:
 * the promises `startRun`/`reattachRun`/`fetchRunStatus`/`stopRun` return, the `RunHandlers`
 * callbacks they invoke, and the payloads handed to the bridge. Nothing here asserts on private
 * function names or internal state.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createWorkspaceChatTransport, subscriptionRandomPart } from './workspace-chat-transport.js';
import type { RunnerInventoryBridge } from './runner-api.js';
import { mcpToolNameForVerb } from '../contracts/workspace-chat.js';
import type {
  WorkspaceChatEventMessage,
  WorkspaceChatReattachInput,
  WorkspaceChatStartInput,
  WorkspaceChatStartResult,
} from '../contracts/workspace-chat.js';
import type { RunState } from '@jini-ai/protocol';
import type { ChatMessage, ReattachRunOptions, RunHandlers, StartRunInput } from '@jini-ai/chat/core';
import { RUN_PROTOCOL_VERSION } from '@jini-ai/protocol';
import type { RunAgentPayload, RunEndPayload, RunErrorPayload, RunProtocolEvent } from '@jini-ai/protocol';
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

// ---------------------------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------------------------

interface FakeBridgeOverrides {
  chatStart?: (input: WorkspaceChatStartInput) => ReturnType<RunnerInventoryBridge["chatStart"]>;
  chatReattach?: RunnerInventoryBridge["chatReattach"];
  chatDetach?: (required: { subscriptionId: string }, options?: {}) => Promise<void>;
  chatStop?: RunnerInventoryBridge["chatStop"];
  chatStatus?: RunnerInventoryBridge["chatStatus"];
}

interface FakeBridge {
  /** Cast to `RunnerInventoryBridge` — the transport only ever calls the six chat methods below. */
  bridge: RunnerInventoryBridge;
  calls: {
    chatStart: WorkspaceChatStartInput[];
    chatReattach: WorkspaceChatReattachInput[];
    chatDetach: string[];
    chatStop: string[];
  };
  /** Pushes a synthetic main -> renderer message through the ONE listener the transport installed. */
  emit: (message: WorkspaceChatEventMessage) => void;
  /** How many times the transport's teardown unsubscribed from `onChatEvent`. */
  unsubscribeCount: () => number;
  registrationCount: () => number;
  listenerCount: () => number;
}

function createFakeBridge(overrides: FakeBridgeOverrides = {}): FakeBridge {
  const calls = {
    chatStart: [] as WorkspaceChatStartInput[],
    chatReattach: [] as WorkspaceChatReattachInput[],
    chatDetach: [] as string[],
    chatStop: [] as string[],
  };
  const listeners = new Set<(message: WorkspaceChatEventMessage) => void>();
  let registrations = 0;
  let unsubscribed = 0;
  let runSeq = 0;

  const chatMethods = {
    chatStart: (input: WorkspaceChatStartInput): ReturnType<RunnerInventoryBridge["chatStart"]> => {
      calls.chatStart.push(input);
      runSeq += 1;
      return overrides.chatStart ? overrides.chatStart(input) : Promise.resolve({ runId: `run-${runSeq}` });
    },
    chatReattach: (input: WorkspaceChatReattachInput): ReturnType<RunnerInventoryBridge["chatReattach"]> => {
      calls.chatReattach.push(input);
      return overrides.chatReattach ? overrides.chatReattach(input) : Promise.resolve(undefined);
    },
    chatDetach: ({ subscriptionId }: { subscriptionId: string }, _options = {}): Promise<void> => {
      calls.chatDetach.push(subscriptionId);
      return overrides.chatDetach ? overrides.chatDetach({ subscriptionId }) : Promise.resolve(undefined);
    },
    chatStop: ({ runId }: { runId: string }, _options = {}): ReturnType<RunnerInventoryBridge["chatStop"]> => {
      calls.chatStop.push(runId);
      return overrides.chatStop ? overrides.chatStop({ runId }) : Promise.resolve(undefined);
    },
    chatStatus: ({ runId }: { runId: string }, _options = {}): ReturnType<RunnerInventoryBridge["chatStatus"]> =>
      overrides.chatStatus ? overrides.chatStatus({ runId }) : Promise.resolve(null),
    onChatEvent: ({ listener: l }: { listener: (message: WorkspaceChatEventMessage) => void }, _options = {}): (() => void) => {
      registrations += 1;
      listeners.add(l);
      return () => {
        unsubscribed += 1;
        listeners.delete(l);
      };
    },
  };

  return {
    bridge: chatMethods as unknown as RunnerInventoryBridge,
    calls,
    emit: (message: WorkspaceChatEventMessage): void => {
      for (const listener of listeners) listener(message);
    },
    unsubscribeCount: () => unsubscribed,
    registrationCount: () => registrations,
    listenerCount: () => listeners.size,
  };
}

/** A `RunHandlers` set whose `onError` fails the test loudly — override it in tests that expect one. */
function dummyHandlers(overrides: Partial<RunHandlers> = {}): RunHandlers {
  return {
    onEvent: () => {},
    onError: (err) => {
      throw err;
    },
    onDone: () => {},
    ...overrides,
  };
}

let eventSeq = 0;

function agentEvent(payload: RunAgentPayload, runId = 'run-x'): Extract<RunProtocolEvent, { kind: 'agent' }> {
  eventSeq += 1;
  return {
    runId,
    eventId: `evt-${eventSeq}`,
    opaqueCursor: `cursor-${eventSeq}`,
    protocolVersion: RUN_PROTOCOL_VERSION,
    ts: eventSeq,
    kind: 'agent',
    payload,
    durability: 'durable',
  };
}

function endEvent(payload: RunEndPayload, runId = 'run-x'): Extract<RunProtocolEvent, { kind: 'end' }> {
  eventSeq += 1;
  return {
    runId,
    eventId: `evt-${eventSeq}`,
    opaqueCursor: `cursor-${eventSeq}`,
    protocolVersion: RUN_PROTOCOL_VERSION,
    ts: eventSeq,
    kind: 'end',
    payload,
    durability: 'durable',
  };
}

function errorEvent(payload: RunErrorPayload, runId = 'run-x'): Extract<RunProtocolEvent, { kind: 'error' }> {
  eventSeq += 1;
  return {
    runId,
    eventId: `evt-${eventSeq}`,
    opaqueCursor: `cursor-${eventSeq}`,
    protocolVersion: RUN_PROTOCOL_VERSION,
    ts: eventSeq,
    kind: 'error',
    payload,
    durability: 'durable',
  };
}

/** `start`/`stdout`/`stderr` — the three kinds `NOOP_RUN_EVENT_KINDS` drops before they reach the reducer. */
function noopEvent(kind: 'start' | 'stdout' | 'stderr', runId = 'run-x'): RunProtocolEvent {
  eventSeq += 1;
  // Annotated so the literal fields (protocolVersion, durability) are contextually checked against
  // `RunProtocolEvent`'s literal types instead of being independently widened to `number`/`string`.
  const base: Pick<RunProtocolEvent, 'runId' | 'eventId' | 'opaqueCursor' | 'protocolVersion' | 'ts' | 'durability'> = {
    runId,
    eventId: `evt-${eventSeq}`,
    opaqueCursor: `cursor-${eventSeq}`,
    protocolVersion: RUN_PROTOCOL_VERSION,
    ts: eventSeq,
    durability: 'durable',
  };
  if (kind === 'start') return { ...base, kind: 'start', payload: { runId, contextRef: 'ctx' } };
  return { ...base, kind, payload: { chunk: 'x' } };
}

function startInput(overrides: Partial<StartRunInput> = {}): StartRunInput {
  return { history: [], agentId: 'a', signal: new AbortController().signal, ...overrides };
}

async function flushMicrotasks(times = 5): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

/** Fails if `action` leaves behind an unhandled promise rejection — the regression this guards
 *  against is a removed `.catch(() => {})` on a fire-and-forget teardown call. */
async function assertNoUnhandledRejection(action: () => Promise<void>): Promise<void> {
  let caught: unknown;
  const onUnhandledRejection = (reason: unknown): void => {
    caught = reason;
  };
  process.once('unhandledRejection', onUnhandledRejection);
  try {
    await action();
    await flushMicrotasks();
  } finally {
    process.removeListener('unhandledRejection', onUnhandledRejection);
  }
  assert.equal(caught, undefined, `unexpected unhandled rejection: ${String(caught)}`);
}

// ---------------------------------------------------------------------------------------------
// startRun validation, subscription minting, and the chatStart payload (buildChatStartPayload)
// ---------------------------------------------------------------------------------------------

test('startRun refuses before contacting main when no agent is chosen', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  await assert.rejects(
    transport.startRun(startInput({ agentId: undefined }), dummyHandlers()),
    (err: unknown) => err instanceof Error && err.message === 'Choose an agent runtime before sending a message.',
  );
  assert.equal(fake.calls.chatStart.length, 0);
});

test('startRun also refuses an empty-string agentId', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  await assert.rejects(
    transport.startRun(startInput({ agentId: '' }), dummyHandlers()),
    (err: unknown) => err instanceof Error && err.message === 'Choose an agent runtime before sending a message.',
  );
  assert.equal(fake.calls.chatStart.length, 0);
});

test('every startRun mints a distinct subscription id, shaped sub-<seq>-<random>', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  for (let i = 0; i < 5; i += 1) {
    await transport.startRun(startInput(), dummyHandlers());
  }
  const ids = fake.calls.chatStart.map((c) => c.subscriptionId);
  assert.equal(new Set(ids).size, 5, `expected 5 distinct subscription ids, got: ${ids.join(', ')}`);
  for (const id of ids) assert.match(id, /^sub-\d+-.+$/);
});

test('a rejected chatStart invoke removes the subscription and rethrows the SAME error', async () => {
  const failure = new Error('daemon offline');
  const fake = createFakeBridge({ chatStart: () => Promise.reject(failure) });
  const transport = createWorkspaceChatTransport(fake.bridge);
  await assert.rejects(transport.startRun(startInput(), dummyHandlers()), (err: unknown) => err === failure);

  // The dead subscription is not routable: an event tagged with its id must not throw or render.
  const subscriptionId = fake.calls.chatStart[0]!.subscriptionId;
  fake.emit({ subscriptionId, kind: 'event', event: agentEvent({ type: 'raw', line: 'x' }) });

  // And dispose has nothing left to detach for it.
  transport.dispose();
  assert.deepEqual(fake.calls.chatDetach, []);
});

test('buildChatStartPayload flattens history through the REAL buildTranscript, scoped to the target agent', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);

  await transport.startRun(startInput({ history: [] }), dummyHandlers());
  assert.equal(fake.calls.chatStart[0]!.prompt, '');

  // A prior assistant turn from a DIFFERENT agent family must be dropped from the transcript —
  // this only happens if `agentId` really reaches `buildTranscript`'s `targetAgentId` option.
  const history: ChatMessage[] = [
    { id: '1', role: 'assistant', content: 'old reply', agentId: 'agent-A' },
    { id: '0', role: 'user', content: 'earlier question' },
    { id: 'own', role: 'assistant', content: 'agent B reply', agentId: 'agent-B' },
    { id: '2', role: 'user', content: 'hello agent B' },
  ];
  await transport.startRun(startInput({ history, agentId: 'agent-B' }), dummyHandlers());
  assert.equal(fake.calls.chatStart[1]!.prompt, '## user\nearlier question\n\n## assistant\nagent B reply\n\n## user\nhello agent B');
});

test('buildChatStartPayload carries model/reasoning from context, coerced to strings, and omits them when absent', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);

  await transport.startRun(startInput({ context: { model: 5, reasoning: 'high' } }), dummyHandlers());
  const withContext = fake.calls.chatStart[0]!;
  assert.equal(withContext.model, '5');
  assert.equal(withContext.reasoning, 'high');

  await transport.startRun(startInput(), dummyHandlers());
  const withoutContext = fake.calls.chatStart[1]!;
  assert.ok(!('model' in withoutContext), 'model must be omitted, not sent as undefined');
  assert.ok(!('reasoning' in withoutContext), 'reasoning must be omitted, not sent as undefined');
});

test('buildChatStartPayload omits attachmentPaths for both undefined and empty attachments', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  await transport.startRun(startInput({ attachments: undefined }), dummyHandlers());
  await transport.startRun(startInput({ attachments: [] }), dummyHandlers());
  for (const payload of fake.calls.chatStart) {
    assert.ok(!('attachmentPaths' in payload), `attachmentPaths leaked: ${JSON.stringify(payload)}`);
  }
});

test('buildChatStartPayload maps attachments to their bare paths only, in order', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  await transport.startRun(
    startInput({
      attachments: [
        { path: '/tmp/a.png', name: 'a.png', kind: 'image' },
        { path: '/tmp/b.txt', name: 'b.txt', kind: 'file', size: 10 },
      ],
    }),
    dummyHandlers(),
  );
  assert.deepEqual(fake.calls.chatStart[0]!.attachmentPaths, ['/tmp/a.png', '/tmp/b.txt']);
});

// ---------------------------------------------------------------------------------------------
// fetchRunStatus / toChatRunStatus
// ---------------------------------------------------------------------------------------------

test('fetchRunStatus resolves null when the daemon has no snapshot for the run', async () => {
  const fake = createFakeBridge({ chatStatus: () => Promise.resolve(null) });
  const transport = createWorkspaceChatTransport(fake.bridge);
  assert.equal(await transport.fetchRunStatus('missing'), null);
});

const RUN_STATE_MAP = [
  ['queued', 'queued'],
  ['starting', 'queued'],
  ['running', 'running'],
  ['succeeded', 'succeeded'],
  ['failed', 'failed'],
  ['cancelled', 'canceled'], // protocol spells it with two Ls; chat-core spells it with one.
] as const;

for (const [daemonState, chatStatus] of RUN_STATE_MAP) {
  test(`fetchRunStatus maps daemon state "${daemonState}" to chat status "${chatStatus}"`, async () => {
    const fake = createFakeBridge({ chatStatus: () => Promise.resolve({ runId: 'run-1', state: daemonState }) });
    const transport = createWorkspaceChatTransport(fake.bridge);
    assert.equal(await transport.fetchRunStatus('run-1'), chatStatus);
  });
}

test('fetchRunStatus passes a state outside the protocol vocabulary (a newer main) through as undefined', async () => {
  // IPC is untyped at runtime: a main that grew a new state must not be shown as some other status.
  const futureState = 'paused' as unknown as RunState;
  const fake = createFakeBridge({ chatStatus: () => Promise.resolve({ runId: 'run-1', state: futureState }) });
  const transport = createWorkspaceChatTransport(fake.bridge);
  assert.equal(await transport.fetchRunStatus('run-1'), undefined);
});

// ---------------------------------------------------------------------------------------------
// stopRun
// ---------------------------------------------------------------------------------------------

test('stopRun delegates straight to the bridge with the given run id', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  await transport.stopRun('run-5');
  assert.deepEqual(fake.calls.chatStop, ['run-5']);
});

// ---------------------------------------------------------------------------------------------
// wireCancelSignal (StartRunInput.cancelSignal) vs. the pane-lifetime signal (StartRunInput.signal)
// ---------------------------------------------------------------------------------------------

test('an already-aborted cancelSignal stops the run the moment its run id is known', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  const cancelController = new AbortController();
  cancelController.abort();
  const { runId } = await transport.startRun(startInput({ cancelSignal: cancelController.signal }), dummyHandlers());
  assert.deepEqual(fake.calls.chatStop, [runId]);
});

test('a cancelSignal aborted later stops the run exactly once, not before', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  const cancelController = new AbortController();
  const { runId } = await transport.startRun(startInput({ cancelSignal: cancelController.signal }), dummyHandlers());
  assert.deepEqual(fake.calls.chatStop, []);
  cancelController.abort();
  assert.deepEqual(fake.calls.chatStop, [runId]);
  cancelController.abort(); // a second dispatch on an already-fired AbortSignal is a no-op anyway
  assert.deepEqual(fake.calls.chatStop, [runId]);
});

test('a rejecting chatStop from an ALREADY-aborted cancelSignal never surfaces as an unhandled rejection', async () => {
  await assertNoUnhandledRejection(async () => {
    const fake = createFakeBridge({ chatStop: () => Promise.reject(new Error('offline')) });
    const transport = createWorkspaceChatTransport(fake.bridge);
    const cancelController = new AbortController();
    cancelController.abort();
    await transport.startRun(startInput({ cancelSignal: cancelController.signal }), dummyHandlers());
  });
});

test('a rejecting chatStop from a cancelSignal aborted LATER also never surfaces as an unhandled rejection', async () => {
  // Distinct code path from the "already aborted" case above: this one exercises the
  // `addEventListener('abort', ...)` branch's own `.catch(() => {})`, not the immediate branch's.
  await assertNoUnhandledRejection(async () => {
    const fake = createFakeBridge({ chatStop: () => Promise.reject(new Error('offline')) });
    const transport = createWorkspaceChatTransport(fake.bridge);
    const cancelController = new AbortController();
    await transport.startRun(startInput({ cancelSignal: cancelController.signal }), dummyHandlers());
    cancelController.abort();
  });
});

test('aborting the pane-lifetime signal detaches the browser side WITHOUT stopping the run', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  const controller = new AbortController();
  const callbacks: string[] = [];
  await transport.startRun(startInput({ signal: controller.signal }), dummyHandlers({
    onEvent: () => callbacks.push('event'), onError: () => callbacks.push('error'), onDone: () => callbacks.push('done'),
  }));
  const subscriptionId = fake.calls.chatStart[0]!.subscriptionId;
  controller.abort();
  assert.deepEqual(fake.calls.chatDetach, [subscriptionId]);
  assert.deepEqual(fake.calls.chatStop, []); // the run keeps going in main — only the listener leaves
  fake.emit({ subscriptionId, kind: 'event', event: agentEvent({ type: 'text_delta', delta: 'late' }) });
  fake.emit({ subscriptionId, kind: 'event', event: errorEvent({ message: 'late error' }) });
  fake.emit({ subscriptionId, kind: 'closed', reason: 'unknown-run' });
  assert.deepEqual(callbacks, [], 'an unmounted pane must receive no callbacks');
});

test('the renderer logs a redacted reason when canceling a chat fails', async (t) => {
  const logs = t.mock.method(console, 'debug', () => {});
  const fake = createFakeBridge({
    chatStop: async () => { throw new Error('Stop failed: offline (Bearer test-credential)'); },
  });
  const transport = createWorkspaceChatTransport(fake.bridge);
  const cancel = new AbortController();
  await transport.startRun(startInput({ cancelSignal: cancel.signal }), dummyHandlers());

  cancel.abort();
  await new Promise(resolve => setImmediate(resolve));

  const message = JSON.stringify(logs.mock.calls.map(call => call.arguments));
  assert.match(message, /Stop failed: offline/);
  assert.doesNotMatch(message, /test-credential/);
});

test('the renderer logs the reason when releasing a chat subscription fails', async (t) => {
  const logs = t.mock.method(console, 'debug', () => {});
  const fake = createFakeBridge({
    chatDetach: async () => { throw new Error('IPC disconnected during detach'); },
  });
  const transport = createWorkspaceChatTransport(fake.bridge);
  const pane = new AbortController();
  await transport.startRun(startInput({ signal: pane.signal }), dummyHandlers());

  pane.abort();
  await new Promise(resolve => setImmediate(resolve));

  assert.match(JSON.stringify(logs.mock.calls.map(call => call.arguments)), /IPC disconnected during detach/);
});

test('an already-aborted pane lifetime leaves no routable subscription', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  const controller = new AbortController();
  controller.abort();
  const callbacks: string[] = [];
  await transport.startRun(startInput({ signal: controller.signal }), dummyHandlers({
    onEvent: () => callbacks.push('event'), onError: () => callbacks.push('error'), onDone: () => callbacks.push('done'),
  }));
  const subscriptionId = fake.calls.chatStart[0]!.subscriptionId;
  fake.emit({ subscriptionId, kind: 'event', event: agentEvent({ type: 'text_delta', delta: 'late' }) });
  fake.emit({ subscriptionId, kind: 'event', event: errorEvent({ message: 'late error' }) });
  fake.emit({ subscriptionId, kind: 'closed', reason: 'unknown-run' });
  assert.deepEqual(callbacks, []);
  assert.deepEqual(fake.calls.chatDetach, [subscriptionId]);
  assert.deepEqual(fake.calls.chatStop, []);
  transport.dispose();
  assert.deepEqual(fake.calls.chatDetach, [subscriptionId], 'dispose must not find a leaked subscription');
});

test('a rejecting chatDetach during pane-lifetime teardown never surfaces as an unhandled rejection', async () => {
  await assertNoUnhandledRejection(async () => {
    const fake = createFakeBridge({ chatDetach: () => Promise.reject(new Error('window gone')) });
    const transport = createWorkspaceChatTransport(fake.bridge);
    const controller = new AbortController();
    await transport.startRun(startInput({ signal: controller.signal }), dummyHandlers());
    controller.abort();
  });
});

// ---------------------------------------------------------------------------------------------
// The demultiplexer: one shared onChatEvent listener, fanned out by subscriptionId
// ---------------------------------------------------------------------------------------------

test('createWorkspaceChatTransport installs exactly ONE onChatEvent listener, however many runs start', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  assert.equal(fake.registrationCount(), 1);
  assert.equal(fake.listenerCount(), 1);
  await transport.startRun(startInput(), dummyHandlers());
  assert.equal(fake.registrationCount(), 1);
  assert.equal(fake.listenerCount(), 1);
  await transport.startRun(startInput(), dummyHandlers());
  assert.equal(fake.registrationCount(), 1);
  assert.equal(fake.listenerCount(), 1);
  transport.dispose();
  assert.equal(fake.unsubscribeCount(), 1);
  assert.equal(fake.listenerCount(), 0);
});

test('startRun delivers pushed events while the chatStart invoke is still pending', async () => {
  let resolve!: (result: WorkspaceChatStartResult) => void;
  const fake = createFakeBridge({ chatStart: () => new Promise((done) => { resolve = done; }) });
  const transport = createWorkspaceChatTransport(fake.bridge);
  const events: AgentEvent[] = [];
  const starting = transport.startRun(startInput(), dummyHandlers({ onEvent: (event) => events.push(event) }));
  const subscriptionId = fake.calls.chatStart[0]!.subscriptionId;
  fake.emit({ subscriptionId, kind: 'event', event: agentEvent({ type: 'text_delta', delta: 'first token' }) });
  assert.deepEqual(events, [{ kind: 'text', text: 'first token' }]);
  resolve({ runId: 'early-run' });
  assert.deepEqual(await starting, { runId: 'early-run' });
  transport.dispose();
});

test('one shared push channel demultiplexes by subscription id and never bleeds one run into another', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  const eventsA: AgentEvent[] = [];
  const eventsB: AgentEvent[] = [];
  await transport.startRun(
    startInput(),
    dummyHandlers({ onEvent: (e) => eventsA.push(e) }),
  );
  await transport.startRun(
    startInput(),
    dummyHandlers({ onEvent: (e) => eventsB.push(e) }),
  );
  const subA = fake.calls.chatStart[0]!.subscriptionId;
  const subB = fake.calls.chatStart[1]!.subscriptionId;
  assert.notEqual(subA, subB);

  fake.emit({ subscriptionId: subA, kind: 'event', event: agentEvent({ type: 'text_delta', delta: 'to A' }) });
  fake.emit({ subscriptionId: subB, kind: 'event', event: agentEvent({ type: 'text_delta', delta: 'to B' }) });
  // A message for a subscription nobody holds (already torn down, or simply bogus) is silently ignored.
  fake.emit({ subscriptionId: 'no-such-subscription', kind: 'event', event: agentEvent({ type: 'text_delta', delta: 'nobody' }) });

  assert.deepEqual(eventsA, [{ kind: 'text', text: 'to A' }]);
  assert.deepEqual(eventsB, [{ kind: 'text', text: 'to B' }]);
});

// ---------------------------------------------------------------------------------------------
// translateAgentPayload's dispatch table — one realistic turn exercising every wire variant
// ---------------------------------------------------------------------------------------------

test('a full turn translates every RunAgentPayload variant to its exact AgentEvent, in order', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  const events: AgentEvent[] = [];
  const toolInputDeltas: Array<[string, string, string]> = [];
  const doneCalls: AgentEvent[][] = [];
  await transport.startRun(
    startInput(),
    dummyHandlers({
      onEvent: (e) => events.push(e),
      onToolInputDelta: (id, name, delta) => toolInputDeltas.push([id, name, delta]),
      onDone: (e) => doneCalls.push(e),
    }),
  );
  const sub = fake.calls.chatStart[0]!.subscriptionId;
  const desktopStatusToolName = mcpToolNameForVerb({ verb: 'desktop.status' }); // a real desktop.* verb, real mapping

  const push = (payload: RunAgentPayload): void => fake.emit({ subscriptionId: sub, kind: 'event', event: agentEvent(payload) });

  push({ type: 'status', label: 'Reticulating splines' });
  push({ type: 'status', label: 'Thinking', detail: 'about ants' });
  push({ type: 'thinking_start' }); // a bracket with no content — renders nothing
  push({ type: 'thinking_delta', delta: 'Hmm' });
  push({ type: 'text_delta', delta: 'Hello ' });
  push({ type: 'text_delta', delta: 'world' });
  push({ type: 'tool_use', id: 'toolu_1', name: 'Read', input: { path: '/a' } });
  // At-least-once delivery: the identical tool_use id arrives again and must be deduped, not doubled.
  push({ type: 'tool_use', id: 'toolu_1', name: 'Read', input: { path: '/a' } });
  push({ type: 'tool_input_delta', id: 'toolu_2', name: 'Bash', delta: '{"cmd":"ls' });
  push({ type: 'tool_result', toolUseId: 'toolu_1', content: 'file contents' }); // isError omitted -> false
  // A desktop.* verb is mirrored: its own tool_use AND the tool_result that follows are both dropped.
  push({ type: 'tool_use', id: 'toolu_3', name: desktopStatusToolName, input: {} });
  push({ type: 'tool_result', toolUseId: 'toolu_3', content: '{"ok":true}' });
  push({
    type: 'tool_result',
    toolUseId: 'toolu_4',
    content: 'see attached',
    isError: true,
    media: [
      { type: 'text', text: 'caption' },
      { type: 'image', mimeType: 'image/png', data: 'ZmFrZQ==' },
      { type: 'bogus' }, // not a recognised block — filtered out, not trusted through
    ],
  });
  push({ type: 'usage', usage: { input_tokens: 100, output_tokens: 50 }, costUsd: 0.12, durationMs: 3400 });
  push({ type: 'usage' }); // no fields at all -> {kind:'usage'} exactly, nothing defaulted in
  push({ type: 'raw', line: '[debug] tick' });
  // Unrecognised variant: carried through the `ext` escape hatch rather than dropped.
  push({ type: 'stage_start', stageId: 's1', label: 'Build' });

  assert.deepEqual(events, [
    { kind: 'status', label: 'Reticulating splines' },
    { kind: 'status', label: 'Thinking', detail: 'about ants' },
    { kind: 'thinking', text: 'Hmm' },
    { kind: 'text', text: 'Hello ' },
    { kind: 'text', text: 'world' },
    { kind: 'tool_use', id: 'toolu_1', name: 'Read', input: { path: '/a' } },
    { kind: 'tool_result', toolUseId: 'toolu_1', content: 'file contents', isError: false },
    {
      kind: 'tool_result',
      toolUseId: 'toolu_4',
      content: 'see attached',
      isError: true,
      media: [
        { type: 'text', text: 'caption' },
        { type: 'image', mimeType: 'image/png', data: 'ZmFrZQ==' },
      ],
    },
    { kind: 'usage', inputTokens: 100, outputTokens: 50, costUsd: 0.12, durationMs: 3400 },
    { kind: 'usage' },
    { kind: 'raw', line: '[debug] tick' },
    { kind: 'ext', name: 'stage_start', data: { type: 'stage_start', stageId: 's1', label: 'Build' } },
  ]);
  assert.deepEqual(toolInputDeltas, [['toolu_2', 'Bash', '{"cmd":"ls']]);

  fake.emit({ subscriptionId: sub, kind: 'event', event: endEvent({ code: 0, signal: null, status: 'succeeded' }) });
  assert.equal(doneCalls.length, 1);
  assert.deepEqual(doneCalls[0], events);
});

test('a status event with an EMPTY detail string still carries it — not a falsy-string omission', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  const events: AgentEvent[] = [];
  await transport.startRun(startInput(), dummyHandlers({ onEvent: (e) => events.push(e) }));
  const sub = fake.calls.chatStart[0]!.subscriptionId;
  fake.emit({ subscriptionId: sub, kind: 'event', event: agentEvent({ type: 'status', label: 'X', detail: '' }) });
  assert.deepEqual(events, [{ kind: 'status', label: 'X', detail: '' }]);
});

test('usage zeros are kept, not dropped as falsy', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  const events: AgentEvent[] = [];
  await transport.startRun(startInput(), dummyHandlers({ onEvent: (e) => events.push(e) }));
  const sub = fake.calls.chatStart[0]!.subscriptionId;
  fake.emit({
    subscriptionId: sub,
    kind: 'event',
    event: agentEvent({ type: 'usage', usage: { input_tokens: 0, output_tokens: 0 }, costUsd: 0, durationMs: 0 }),
  });
  assert.deepEqual(events, [{ kind: 'usage', inputTokens: 0, outputTokens: 0, costUsd: 0, durationMs: 0 }]);
});

test('a tool_input_delta with no onToolInputDelta handler wired is a harmless no-op', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  const events: AgentEvent[] = [];
  // dummyHandlers() supplies no onToolInputDelta at all — exercises the `?.()` undefined branch.
  await transport.startRun(startInput(), dummyHandlers({ onEvent: (e) => events.push(e) }));
  const sub = fake.calls.chatStart[0]!.subscriptionId;
  fake.emit({
    subscriptionId: sub,
    kind: 'event',
    event: agentEvent({ type: 'tool_input_delta', id: 't1', name: 'Bash', delta: 'x' }),
  });
  assert.deepEqual(events, []);
});

test('a tool_result carrying no media, or non-array media, renders with no media key at all', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  const events: AgentEvent[] = [];
  await transport.startRun(startInput(), dummyHandlers({ onEvent: (e) => events.push(e) }));
  const sub = fake.calls.chatStart[0]!.subscriptionId;
  fake.emit({
    subscriptionId: sub,
    kind: 'event',
    event: agentEvent({ type: 'tool_result', toolUseId: 't1', content: 'ok', media: { not: 'an array' } }),
  });
  assert.deepEqual(events, [{ kind: 'tool_result', toolUseId: 't1', content: 'ok', isError: false }]);
  assert.ok(!('media' in events[0]!));
});

test('isMediaBlock rejects a non-object entry and a null entry, not just a wrong-shaped object', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  const events: AgentEvent[] = [];
  await transport.startRun(startInput(), dummyHandlers({ onEvent: (e) => events.push(e) }));
  const sub = fake.calls.chatStart[0]!.subscriptionId;
  fake.emit({
    subscriptionId: sub,
    kind: 'event',
    event: agentEvent({
      type: 'tool_result',
      toolUseId: 't2',
      content: 'ok',
      media: [42, 'a string', null, { type: 'text', text: 'kept' }],
    }),
  });
  assert.deepEqual(events, [
    { kind: 'tool_result', toolUseId: 't2', content: 'ok', isError: false, media: [{ type: 'text', text: 'kept' }] },
  ]);
});

test('isMediaBlock drops a block of an unknown type even with well-formed fields, and keeps an empty text block', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  const events: AgentEvent[] = [];
  await transport.startRun(startInput(), dummyHandlers({ onEvent: (e) => events.push(e) }));
  const sub = fake.calls.chatStart[0]!.subscriptionId;
  fake.emit({
    subscriptionId: sub,
    kind: 'event',
    event: agentEvent({
      type: 'tool_result',
      toolUseId: 't3',
      content: 'ok',
      media: [
        // Non-string text/mimeType/data are covered by 'malformed text and image blocks ...' below.
        { type: 'video', mimeType: 'video/mp4', data: 'dmlk' },
        { type: 'IMAGE', mimeType: 'image/png', data: 'cG5n' },
        { type: 'image', mimeType: 'image/gif', data: 'Z2lm' },
        { type: 'text', text: '' },
      ],
    }),
  });
  assert.deepEqual(events, [
    {
      kind: 'tool_result',
      toolUseId: 't3',
      content: 'ok',
      isError: false,
      media: [{ type: 'image', mimeType: 'image/gif', data: 'Z2lm' }, { type: 'text', text: '' }],
    },
  ]);
});

// ---------------------------------------------------------------------------------------------
// applyRunEvent: NOOP kinds, error/end interplay, exitDescription, and settle idempotency
// ---------------------------------------------------------------------------------------------

test('start/stdout/stderr are diagnostics-only and never render, per NOOP_RUN_EVENT_KINDS', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  const events: AgentEvent[] = [];
  const doneCalls: AgentEvent[][] = [];
  await transport.startRun(
    startInput(),
    dummyHandlers({ onEvent: (e) => events.push(e), onDone: (e) => doneCalls.push(e) }),
  );
  const sub = fake.calls.chatStart[0]!.subscriptionId;
  fake.emit({ subscriptionId: sub, kind: 'event', event: noopEvent('start') });
  fake.emit({ subscriptionId: sub, kind: 'event', event: noopEvent('stdout') });
  fake.emit({ subscriptionId: sub, kind: 'event', event: noopEvent('stderr') });
  assert.deepEqual(events, []);
  assert.equal(doneCalls.length, 0);

  // The record is still alive afterward — these three did not accidentally settle it.
  fake.emit({ subscriptionId: sub, kind: 'event', event: agentEvent({ type: 'raw', line: 'still alive' }) });
  assert.deepEqual(events, [{ kind: 'raw', line: 'still alive' }]);
});

test('exitDescription names the signal when the process was terminated by one', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  const errors: string[] = [];
  await transport.startRun(startInput(), dummyHandlers({ onError: (e) => errors.push(e.message) }));
  const sub = fake.calls.chatStart[0]!.subscriptionId;
  fake.emit({ subscriptionId: sub, kind: 'event', event: endEvent({ code: null, signal: 'SIGKILL', status: 'failed' }) });
  assert.deepEqual(errors, ['The agent process was terminated by SIGKILL.']);
});

test('exitDescription names the exit code when there is no signal', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  const errors: string[] = [];
  await transport.startRun(startInput(), dummyHandlers({ onError: (e) => errors.push(e.message) }));
  const sub = fake.calls.chatStart[0]!.subscriptionId;
  fake.emit({ subscriptionId: sub, kind: 'event', event: endEvent({ code: 2, signal: null, status: 'failed' }) });
  assert.deepEqual(errors, ['The agent process exited with code 2.']);
});

test('exitDescription falls back to a generic message with neither code nor signal', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  const errors: string[] = [];
  await transport.startRun(startInput(), dummyHandlers({ onError: (e) => errors.push(e.message) }));
  const sub = fake.calls.chatStart[0]!.subscriptionId;
  fake.emit({ subscriptionId: sub, kind: 'event', event: endEvent({ code: null, status: 'failed' }) });
  assert.deepEqual(errors, ['The agent run failed before producing a result.']);
});

test('a run that already reported its own "error" event does not get a second, generic one from "end"', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  const errors: string[] = [];
  const doneCalls: AgentEvent[][] = [];
  await transport.startRun(
    startInput(),
    dummyHandlers({ onError: (e) => errors.push(e.message), onDone: (e) => doneCalls.push(e) }),
  );
  const sub = fake.calls.chatStart[0]!.subscriptionId;
  fake.emit({ subscriptionId: sub, kind: 'event', event: errorEvent({ message: 'stream broke' }) });
  fake.emit({ subscriptionId: sub, kind: 'event', event: endEvent({ code: 1, signal: null, status: 'failed' }) });
  assert.deepEqual(errors, ['stream broke']);
  assert.equal(doneCalls.length, 1);
});

test('a succeeded end settles quietly, with no error at all', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  const errors: string[] = [];
  const doneCalls: AgentEvent[][] = [];
  await transport.startRun(
    startInput(),
    dummyHandlers({ onError: (e) => errors.push(e.message), onDone: (e) => doneCalls.push(e) }),
  );
  const sub = fake.calls.chatStart[0]!.subscriptionId;
  fake.emit({ subscriptionId: sub, kind: 'event', event: endEvent({ code: 0, signal: null, status: 'succeeded' }) });
  assert.deepEqual(errors, []);
  assert.equal(doneCalls.length, 1);
});

test('once settled, further protocol events for the same subscription are inert', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  const events: AgentEvent[] = [];
  const doneCalls: AgentEvent[][] = [];
  await transport.startRun(
    startInput(),
    dummyHandlers({ onEvent: (e) => events.push(e), onDone: (e) => doneCalls.push(e) }),
  );
  const sub = fake.calls.chatStart[0]!.subscriptionId;
  fake.emit({ subscriptionId: sub, kind: 'event', event: endEvent({ code: 0, signal: null, status: 'succeeded' }) });
  assert.equal(doneCalls.length, 1);
  fake.emit({ subscriptionId: sub, kind: 'event', event: agentEvent({ type: 'raw', line: 'too late' }) });
  assert.deepEqual(events, []);
  assert.equal(doneCalls.length, 1);
});

// ---------------------------------------------------------------------------------------------
// The 'closed' push message (WorkspaceChatEventMessage, not a RunProtocolEvent)
// ---------------------------------------------------------------------------------------------

test('closed:terminal settles quietly — the "end" event already told the story', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  const errors: string[] = [];
  const doneCalls: AgentEvent[][] = [];
  await transport.startRun(
    startInput(),
    dummyHandlers({ onError: (e) => errors.push(e.message), onDone: (e) => doneCalls.push(e) }),
  );
  const sub = fake.calls.chatStart[0]!.subscriptionId;
  fake.emit({ subscriptionId: sub, kind: 'closed', reason: 'terminal' });
  assert.deepEqual(errors, []);
  assert.equal(doneCalls.length, 1);
  assert.deepEqual(doneCalls[0], []);
});

test('closed:unknown-run reports a specific, actionable error before settling', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  const errors: string[] = [];
  const order: string[] = [];
  const doneCalls: AgentEvent[][] = [];
  await transport.startRun(
    startInput(),
    dummyHandlers({ onError: (e) => { order.push('error'); errors.push(e.message); }, onDone: (e) => { order.push('done'); doneCalls.push(e); } }),
  );
  const sub = fake.calls.chatStart[0]!.subscriptionId;
  fake.emit({ subscriptionId: sub, kind: 'closed', reason: 'unknown-run' });
  assert.deepEqual(errors, ['Runner no longer has this run; send the message again.']);
  assert.equal(doneCalls.length, 1);
  assert.deepEqual(order, ['error', 'done']);
});

test('closed:replay-gap reports the replay-specific error before settling', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  const errors: string[] = [];
  const order: string[] = [];
  const doneCalls: AgentEvent[][] = [];
  await transport.startRun(
    startInput(),
    dummyHandlers({ onError: (e) => { order.push('error'); errors.push(e.message); }, onDone: (e) => { order.push('done'); doneCalls.push(e); } }),
  );
  const sub = fake.calls.chatStart[0]!.subscriptionId;
  fake.emit({ subscriptionId: sub, kind: 'closed', reason: 'replay-gap' });
  assert.deepEqual(errors, ["Runner couldn't replay this run's history; send the message again."]);
  assert.equal(doneCalls.length, 1);
  assert.deepEqual(order, ['error', 'done']);
});

test('a "closed" message after the run already ended does not double-fire onDone or invent an error', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  const errors: string[] = [];
  const doneCalls: AgentEvent[][] = [];
  await transport.startRun(
    startInput(),
    dummyHandlers({ onError: (e) => errors.push(e.message), onDone: (e) => doneCalls.push(e) }),
  );
  const sub = fake.calls.chatStart[0]!.subscriptionId;
  fake.emit({ subscriptionId: sub, kind: 'event', event: endEvent({ code: 0, signal: null, status: 'succeeded' }) });
  assert.equal(doneCalls.length, 1);
  fake.emit({ subscriptionId: sub, kind: 'closed', reason: 'unknown-run' }); // arrives late — must be inert
  assert.deepEqual(errors, []);
  assert.equal(doneCalls.length, 1);
});

// ---------------------------------------------------------------------------------------------
// reattachRun
// ---------------------------------------------------------------------------------------------

test(
  'reattachRun stays pending until the stream ends, like an SSE reader, then delivers the full log',
  { timeout: 2000 },
  async () => {
    const fake = createFakeBridge();
    const transport = createWorkspaceChatTransport(fake.bridge);
    let resolved = false;
    const events: AgentEvent[] = [];
    const donePromise = transport
      .reattachRun('run-99', dummyHandlers({ onEvent: (e) => events.push(e) }))
      .then(() => {
        resolved = true;
      });

    await flushMicrotasks();
    assert.equal(resolved, false, 'reattachRun resolved before the run ended');
    const subscriptionId = fake.calls.chatReattach[0]!.subscriptionId;

    fake.emit({ subscriptionId, kind: 'event', event: agentEvent({ type: 'text_delta', delta: 'hi' }) });
    assert.equal(resolved, false);
    fake.emit({ subscriptionId, kind: 'closed', reason: 'terminal' });
    await donePromise;
    assert.equal(resolved, true);
    assert.deepEqual(events, [{ kind: 'text', text: 'hi' }]);
  },
);

test('reattachRun resolves immediately without contacting main when the caller aborted before it started', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  const controller = new AbortController();
  controller.abort();
  const options: ReattachRunOptions = { signal: controller.signal };
  await transport.reattachRun('run-1', dummyHandlers(), options);
  assert.equal(fake.calls.chatReattach.length, 0, 'chatReattach must not be called for a pre-aborted reattach');
});

test(
  'aborting mid-reattach detaches AND resolves the pending promise, so a caller awaiting it is never stuck',
  { timeout: 2000 },
  async () => {
    const fake = createFakeBridge();
    const transport = createWorkspaceChatTransport(fake.bridge);
    const controller = new AbortController();
    const donePromise = transport.reattachRun('run-7', dummyHandlers(), { signal: controller.signal });
    await flushMicrotasks();
    const subscriptionId = fake.calls.chatReattach[0]!.subscriptionId;
    controller.abort();
    await donePromise; // must resolve, not hang
    assert.deepEqual(fake.calls.chatDetach, [subscriptionId]);
  },
);

test('a rejected chatReattach invoke removes the subscription and rethrows the SAME error', async () => {
  const failure = new Error('daemon unreachable');
  const fake = createFakeBridge({ chatReattach: () => Promise.reject(failure) });
  const transport = createWorkspaceChatTransport(fake.bridge);
  const callbacks: string[] = [];
  await assert.rejects(transport.reattachRun('run-1', dummyHandlers({
    onEvent: () => callbacks.push('event'), onError: () => callbacks.push('error'), onDone: () => callbacks.push('done'),
  })), (err: unknown) => err === failure);
  const subscriptionId = fake.calls.chatReattach[0]!.subscriptionId;
  // The dead subscription is unrouteable — must not throw.
  fake.emit({ subscriptionId, kind: 'event', event: agentEvent({ type: 'raw', line: 'x' }) });
  fake.emit({ subscriptionId, kind: 'event', event: errorEvent({ message: 'late error' }) });
  fake.emit({ subscriptionId, kind: 'closed', reason: 'unknown-run' });
  assert.deepEqual(callbacks, []);
  transport.dispose();
  assert.deepEqual(fake.calls.chatDetach, []);
});

// ---------------------------------------------------------------------------------------------
// dispose
// ---------------------------------------------------------------------------------------------

test('dispose tears down the shared listener and detaches every still-open subscription', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  await transport.startRun(startInput(), dummyHandlers());
  await transport.startRun(startInput(), dummyHandlers());
  const subs = fake.calls.chatStart.map((c) => c.subscriptionId);
  transport.dispose();
  assert.equal(fake.unsubscribeCount(), 1);
  assert.deepEqual([...fake.calls.chatDetach].sort(), [...subs].sort());
});

test('dispose does not re-detach a subscription the demux already closed out', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  await transport.startRun(startInput(), dummyHandlers());
  const sub = fake.calls.chatStart[0]!.subscriptionId;
  fake.emit({ subscriptionId: sub, kind: 'closed', reason: 'terminal' });
  transport.dispose();
  assert.deepEqual(fake.calls.chatDetach, []);
});

test('a pane-unmount detach that loses the race with the demux is a harmless no-op, not a second chatDetach', async () => {
  // The demux already deleted this subscription (run finished naturally) by the time the pane's
  // OWN unmount signal fires — `detach`'s `!records.delete(...)` guard must make the second call inert.
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  const controller = new AbortController();
  await transport.startRun(startInput({ signal: controller.signal }), dummyHandlers());
  const sub = fake.calls.chatStart[0]!.subscriptionId;
  fake.emit({ subscriptionId: sub, kind: 'closed', reason: 'terminal' });
  controller.abort();
  assert.deepEqual(fake.calls.chatDetach, []);
});


test('cumulative usage preserves session identity and rejects malformed metadata over IPC', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  const events: AgentEvent[] = [];
  await transport.startRun(startInput(), dummyHandlers({ onEvent: (event) => events.push(event) }));
  const subscriptionId = fake.calls.chatStart[0]!.subscriptionId;
  for (const payload of [
    { type: 'usage', costUsd: null, cumulativeCostUsd: 25.6, costSessionId: 'claude-session-a' },
    { type: 'usage', cumulativeCostUsd: 0, costSessionId: 'zero-session' },
    { type: 'usage', cumulativeCostUsd: 'bad', costSessionId: 17 },
  ]) fake.emit({ subscriptionId, kind: 'event', event: agentEvent(payload as RunAgentPayload) });
  assert.deepEqual(events, [
    { kind: 'usage', cumulativeCostUsd: 25.6, costSessionId: 'claude-session-a' },
    { kind: 'usage', cumulativeCostUsd: 0, costSessionId: 'zero-session' },
    { kind: 'usage' },
  ]);
  transport.dispose();
});

test('subscriptionRandomPart prefers the runtime UUID and falls back to a base-36 time+random token', () => {
  assert.equal(subscriptionRandomPart({}, { crypto: { randomUUID: () => 'uuid-1' } }), 'uuid-1');
  const fallback = { now: () => 36 ** 2, random: () => 0.5 };
  assert.equal(subscriptionRandomPart({}, { crypto: null, ...fallback }), '100-i');
  assert.equal(subscriptionRandomPart({}, { crypto: {}, ...fallback }), '100-i', 'a crypto without randomUUID falls back too');
  assert.match(subscriptionRandomPart(), /^[0-9a-f-]{36}$/, 'the default port is the real crypto.randomUUID');
});

test('buildChatStartPayload sends model and reasoning independently of each other', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  await transport.startRun(startInput({ context: { model: 'm1' } }), dummyHandlers());
  await transport.startRun(startInput({ context: { reasoning: 'low' } }), dummyHandlers());
  const [modelOnly, reasoningOnly] = fake.calls.chatStart;
  assert.equal(modelOnly!.model, 'm1');
  assert.ok(!('reasoning' in modelOnly!));
  assert.equal(reasoningOnly!.reasoning, 'low');
  assert.ok(!('model' in reasoningOnly!));
});

test('a rejecting chatDetach for a pane that was already gone at start never surfaces as an unhandled rejection', async () => {
  await assertNoUnhandledRejection(async () => {
    const fake = createFakeBridge({ chatDetach: () => Promise.reject(new Error('window gone')) });
    const transport = createWorkspaceChatTransport(fake.bridge);
    const controller = new AbortController();
    controller.abort();
    const { runId } = await transport.startRun(startInput({ signal: controller.signal }), dummyHandlers());
    assert.equal(runId, 'run-1');
    assert.equal(fake.calls.chatDetach.length, 1, 'main is told to detach the subscription it just attached');
  });
});

test('buildChatStartPayload forwards a conversation id and omits a null or absent one', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  await transport.startRun(startInput({ conversationId: 'conv-7' }), dummyHandlers());
  await transport.startRun(startInput({ conversationId: null as unknown as undefined }), dummyHandlers());
  await transport.startRun(startInput(), dummyHandlers());
  const [withId, nullId, absent] = fake.calls.chatStart;
  assert.equal(withId!.conversationId, 'conv-7');
  assert.ok(!('conversationId' in nullId!));
  assert.ok(!('conversationId' in absent!));
});

test('malformed text and image blocks do not erase valid sibling attachments from the same tool result', async (t) => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  t.after(() => transport.dispose());
  const events: AgentEvent[] = [];
  await transport.startRun(startInput(), dummyHandlers({ onEvent: (event) => events.push(event) }));
  const subscriptionId = fake.calls.chatStart[0]!.subscriptionId;
  fake.emit({ subscriptionId, kind: 'event', event: agentEvent({
    type: 'tool_result', toolUseId: 'media-check', content: 'Rendered files',
    media: [
      { type: 'text', text: 42 },
      { type: 'image', mimeType: 42, data: 'cG5n' },
      { type: 'image', mimeType: 'image/png', data: null },
      { type: 'text', text: 'Preview' },
      { type: 'image', mimeType: 'image/png', data: 'cG5n' },
    ],
  }) });
  assert.deepEqual(events, [{
    kind: 'tool_result', toolUseId: 'media-check', content: 'Rendered files', isError: false,
    media: [{ type: 'text', text: 'Preview' }, { type: 'image', mimeType: 'image/png', data: 'cG5n' }],
  }]);
});

test("the transport surfaces the reference and keeps the ID of an already accepted run", async () => {
  const errorId = "ERR-0000-0000-0000-0001";
  const accepted = createFakeBridge({ chatStart: async () => ({ kind: "desktop-failure", code: "CHAT_ATTACH_FAILED", errorId, runId: "already-running" }) });
  const alerts: Error[] = [];
  const transport = createWorkspaceChatTransport(accepted.bridge);
  assert.deepEqual(await transport.startRun(startInput(), { ...dummyHandlers(), onError: error => alerts.push(error) }), { runId: "already-running" });
  assert.equal(accepted.calls.chatStart.length, 1);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0]!.message, new RegExp(errorId));
  transport.dispose();
  assert.deepEqual(accepted.calls.chatDetach, []);

  const refused = createFakeBridge({ chatStart: async () => ({ kind: "desktop-failure", code: "CHAT_START_FAILED", errorId }) });
  const other = createWorkspaceChatTransport(refused.bridge);
  await assert.rejects(() => other.startRun(startInput(), dummyHandlers()), new RegExp(errorId));
  other.dispose();
  assert.deepEqual(refused.calls.chatDetach, []);
});

test("an accepted run still honors Stop after its pane detaches during a failed attach", async () => {
  const pane = new AbortController();
  const cancel = new AbortController();
  const fake = createFakeBridge({
    chatStart: async () => {
      pane.abort();
      cancel.abort();
      return { kind: "desktop-failure", code: "CHAT_ATTACH_FAILED", errorId: "ERR-0000-0000-0000-0001", runId: "accepted" };
    },
  });
  const transport = createWorkspaceChatTransport(fake.bridge);
  const handlers = dummyHandlers({ onError: () => assert.fail("the detached pane received an error") });
  assert.deepEqual(await transport.startRun(startInput({ signal: pane.signal, cancelSignal: cancel.signal }), handlers), { runId: "accepted" });
  transport.dispose();
  assert.deepEqual(fake.calls.chatStop, ["accepted"]);
  assert.deepEqual(fake.calls.chatDetach, [fake.calls.chatStart[0]!.subscriptionId]);
});

test("a failed stop keeps the last run state and never fabricates a terminal event", async () => {
  const errorId = "ERR-0000-0000-0000-0001";
  const { reporter, reports } = createRecordingReporter({ ids: [errorId], iso: "2026-11-28T00:00:00Z" });
  const channels = new Map<string, Parameters<ChatIpcMain["handle"]>[1]>();
  const lifecycle = {
    cancel: async () => { throw new Error("PRIVATE_CANCEL"); },
    get: async () => ({ id: "run-1", state: "running" }),
  };
  const runtime = Promise.resolve({ lifecycle }) as unknown as WorkspaceChatIpcDeps["runtime"];
  registerWorkspaceChatIpc({
    reporter, runtime, allowedSender: () => true,
    ipcMain: { handle: (channel, handler) => { channels.set(channel, handler); } },
    conversations: {} as WorkspaceChatIpcDeps["conversations"],
    statDirectory: () => false, resolveAddressee: () => null, listAgents: async () => [], pickDirectory: async () => null,
  });
  const event = { sender: { send: () => assert.fail("no synthetic run events"), isDestroyed: () => false },
    senderFrame: { url: "file:///shell", parent: null } };
  const fake = createFakeBridge({
    chatStop: async input => channels.get(WORKSPACE_CHAT_IPC.stop)!(event, input) as ReturnType<RunnerInventoryBridge["chatStop"]>,
    chatStatus: async input => channels.get(WORKSPACE_CHAT_IPC.status)!(event, input) as ReturnType<RunnerInventoryBridge["chatStatus"]>,
  });
  const transport = createWorkspaceChatTransport(fake.bridge);
  const handlers = { ...dummyHandlers(), onDone: () => assert.fail("no fabricated cancellation") };
  await transport.startRun(startInput(), handlers);
  await assert.rejects(() => transport.stopRun("run-1"), new RegExp(errorId));
  assert.equal(await transport.fetchRunStatus("run-1"), "running");
  assert.deepEqual(reports.map(row => row.context.incidentId), [errorId]);
  transport.dispose();
});

test('sends the redacted latest message and preserves the transcript fallback', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  const history: ChatMessage[] = [
    { id: 'u1', role: 'user', content: 'Remember this' },
    { id: 'a1', role: 'assistant', content: 'Remembered' },
    { id: 'u2', role: 'user', content: 'Please save api_key=abcdef1234567890' },
  ];
  await transport.startRun(startInput({ history, assistantMessageId: 'a2' }), dummyHandlers());
  const payload = fake.calls.chatStart[0]!;
  assert.equal(payload.latestPrompt, 'Please save api_key=[token removed]');
  assert.equal(payload.prompt, '## user\nRemember this\n\n## assistant\nRemembered\n\n## user\n' + payload.latestPrompt);
  assert.equal(payload.previousAssistantMessageId, 'a1');
  assert.equal(payload.assistantMessageId, 'a2');
  assert.ok(!('resumeSessionId' in payload));
});

test('Stop reaches main while a conversation start is still pending', async () => {
  let accept!: (reply: WorkspaceChatStartResult) => void;
  const pending = new Promise<WorkspaceChatStartResult>(resolve => { accept = resolve; });
  const fake = createFakeBridge({ chatStart: () => pending });
  const transport = createWorkspaceChatTransport(fake.bridge);
  const cancel = new AbortController();
  const started = transport.startRun(startInput({
    conversationId: 'c1', assistantMessageId: 'a1', cancelSignal: cancel.signal,
  }), dummyHandlers());
  cancel.abort();
  assert.deepEqual(fake.calls.chatStop, [fake.calls.chatStart[0]!.subscriptionId]);
  accept({ runId: 'accepted' });
  assert.deepEqual(await started, { runId: 'accepted' });
});

test('a resume notice stays on its subscription without becoming reply text or an error', async () => {
  const fake = createFakeBridge();
  const transport = createWorkspaceChatTransport(fake.bridge);
  const events: AgentEvent[] = [];
  const handlers = dummyHandlers({ onEvent: event => events.push(event), onError: () => assert.fail('notice is not an error') });
  await transport.startRun(startInput(), handlers);
  const subscriptionId = fake.calls.chatStart[0]!.subscriptionId;
  const message = 'The agent couldn’t reopen its session. Continuing from chat history.';
  fake.emit({ subscriptionId, kind: 'notice', message });
  assert.deepEqual(events, [{ kind: 'ext', name: 'desktop-resume-notice', data: message }]);
});
