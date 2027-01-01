import { DesktopIpcRefusal, RecordedDesktopIpcError } from "./desktop-ipc-failure.ts";
/**
 * @file `registerWorkspaceChatIpc` — the main-process half of the desktop chat — driven through a
 * fake `ipcMain` (a handler table), a fake agent runtime (a hand-written `RunLifecycle` slice), and a
 * fake conversation store. No Electron, no daemon, no model.
 *
 * It also holds the drift check `workspace-chat-ipc.ts`'s header promises: that module INLINES its
 * channel literals (main loads `.ts` sources directly and the contracts import a build-only
 * `./sections.js`), so this test imports the contracts through the `.js`→`.ts` resolve hook and fails
 * on any divergence, keeping the contracts the source of truth.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRecordingReporter } from "@jini-ai/core/errors/testing";
import type { RunProtocolEvent } from "@jini-ai/protocol";
import {
  AGENT_INVENTORY_IPC,
  CONVERSATION_IPC,
  DESKTOP_CHAT_INVOKE_CHANNELS,
  WORKING_DIRECTORY_IPC,
  WORKSPACE_CHAT_IPC,
  addresseeForStart,
  registerWorkspaceChatIpc,
} from "./workspace-chat-ipc.ts";
import type { EventSink, WorkspaceChatIpcDeps } from "./workspace-chat-ipc.ts";
import { WORKSPACE_CHAT_CHANNELS } from "./contracts/workspace-chat.ts";
import { RUNNER_AGENT_INVENTORY_CHANNELS } from "./contracts/runtime-inventory.ts";
import { WORKSPACE_CONVERSATION_CHANNELS } from "./contracts/workspace-conversations.ts";
import { RUNNER_WORKING_DIRECTORY_CHANNELS } from "./contracts/working-directory.ts";
import type { WorkspaceChatEventMessage } from "./contracts/workspace-chat.ts";
import { createInMemoryAgentSessionStore } from "@jini-ai/daemon/store/agent-sessions";
import type { StreamSubscribeResult } from "@jini-ai/daemon";

type Handler = (event: { sender: EventSink; senderFrame?: { parent: unknown; url: string } | null }, ...args: unknown[]) => unknown;
const TOP_FRAME = { url: "file:///sites-home.html", parent: null };
/** Jini's real `RunLifecycle.stream` result, so a fake cannot model an outcome the daemon never returns. */
type StreamResult = StreamSubscribeResult;

/** A sender that records every push; `destroyed` flips what `isDestroyed` reports. */
function fakeSender() {
  const sent: WorkspaceChatEventMessage[] = [];
  const sender = {
    destroyed: false,
    send(channel: string, message: WorkspaceChatEventMessage) {
      assert.equal(channel, WORKSPACE_CHAT_IPC.event);
      sent.push(message);
    },
    isDestroyed() { return sender.destroyed; },
  };
  return { sender, sent };
}

const ev = (kind: string): RunProtocolEvent => ({ kind } as unknown as RunProtocolEvent);

function sessionFixturePorts({ cwd }: { cwd: () => string }, _optional = {}): WorkspaceChatIpcDeps["nativeSessions"] {
  return {
    sessions: createInMemoryAgentSessionStore({}),
    carriesOwnMemory: () => true,
    isDesktopTool: () => false,
    prepareScope: async ({ scope }) => ({ cwd: cwd(), scope }),
    fingerprint: ({ transcript }) => transcript,
  };
}

type FixtureStream = (
  input: { runId: string; onEvent: (event: RunProtocolEvent) => void },
  options: { afterCursor: string | null },
) => Promise<StreamResult>;

function fakeLifecycle(
  { calls, startTurn, fail, stream }: {
    calls: Record<string, unknown[]>; startTurn?: (input: { runId: string }) => Promise<void>;
    fail: (channel: string) => void; stream?: FixtureStream;
  },
  _optional = {},
) {
  return {
    stream: async (input: { runId: string; onEvent: (event: RunProtocolEvent) => void }, options: { afterCursor: string | null }): Promise<StreamResult> => {
      calls.stream!.push({ runId: input.runId, afterCursor: options.afterCursor });
      if (stream) return stream(input, options);
      return { kind: "ok", unsubscribe: () => { calls.unsubscribe!.push(input.runId); } };
    },
    cancel: async (input: unknown) => { calls.cancel!.push(input); fail(WORKSPACE_CHAT_IPC.stop); },
    get: async ({ runId }: { runId: string }) => {
      calls.get!.push(runId);
      fail(WORKSPACE_CHAT_IPC.status);
      const started = startTurn && /^run-\d+$/.test(runId) && Number(runId.slice(4)) <= calls.startTurn!.length;
      return runId === "known" || started ? { id: runId, state: "running" } : undefined;
    },
  };
}

/**
 * The whole fixture. `streamBehaviour` decides what `lifecycle.stream` does for a run: replay some
 * events synchronously, then answer one of Jini's real `StreamSubscribeResult`s, or throw.
 */
function setup({ stream, ready, fault, reporter, allowedSender = () => true, answerSiteSurface, startTurn, cwd }: { startTurn?: (input: { runId: string }) => Promise<void>; cwd?: () => string; fault?: string; reporter?: WorkspaceChatIpcDeps["reporter"]; ready?: Promise<void>; allowedSender?: (input: { sender: EventSink }) => boolean; answerSiteSurface?: WorkspaceChatIpcDeps["answerSiteSurface"]; stream?: FixtureStream } = {}) {
  const handlers = new Map<string, Handler>();
  const fail = (channel: string): void => { if (fault === channel) throw new Error("PRIVATE_CHAT_PORT"); };
  const calls: Record<string, unknown[]> = { startTurn: [], stream: [], cancel: [], get: [], unsubscribe: [], listAgents: [], pick: [], resolve: [] };
  const store = {
    list: () => { fail(CONVERSATION_IPC.list); calls.list = [true]; return [{ id: "c1", title: "One", messageCount: 0, createdAt: 1, updatedAt: 1 }]; },
    create: () => { fail(CONVERSATION_IPC.create); calls.create = [true]; return { id: "c2", title: "New", messageCount: 0, createdAt: 2, updatedAt: 2 }; },
    rename: (input: unknown) => { fail(CONVERSATION_IPC.rename); calls.rename = [input]; },
    remove: (input: unknown) => { fail(CONVERSATION_IPC.delete); calls.remove = [input]; },
    loadMessages: (input: unknown) => { fail(CONVERSATION_IPC.loadMessages); calls.loadMessages = [input]; return [{ id: "m1" }]; },
    saveMessage: (input: unknown) => { fail(CONVERSATION_IPC.saveMessage); calls.saveMessage = [input]; },
    appendToolGap: () => undefined,
    listToolGaps: () => [],
  };
  const lifecycle = fakeLifecycle({ calls, startTurn, fail, stream });
  const runtime = {
    lifecycle,
    startTurn: async (required: unknown, optional: unknown) => {
      calls.startTurn!.push({ required, optional });
      fail(WORKSPACE_CHAT_IPC.start);
      const runId = startTurn ? `run-${calls.startTurn!.length}` : "run-1";
      await startTurn?.({ runId });
      return { runId };
    },
  };
  const deps = {
    answerSiteSurface, reporter,
    ipcMain: { handle: (channel: string, listener: Handler) => { assert.ok(!handlers.has(channel), `duplicate ${channel}`); handlers.set(channel, listener); } },
    runtime: (ready ?? Promise.resolve()).then(() => runtime),
    allowedSender,
    statDirectory: ({ directory }: { directory: string }) => { fail("stat"); return fs.statSync(directory).isDirectory(); },
    conversations: store,
    nativeSessions: cwd && sessionFixturePorts({ cwd }),
    resolveAddressee: ({ siteDir }: { siteDir: string }, _options = {}) => { calls.resolve!.push(siteDir); return siteDir === "/tracked" ? { siteDir, name: "Tracked" } : null; },
    listAgents: async (required: { rescan: boolean }) => { calls.listAgents!.push(required); fail(required.rescan ? AGENT_INVENTORY_IPC.rescan : AGENT_INVENTORY_IPC.list); return []; },
    pickDirectory: async (_required: Record<string, never> = {}, { currentDirectory }: { currentDirectory?: string } = {}) => { calls.pick!.push(currentDirectory); fail(WORKING_DIRECTORY_IPC.pick); return fault === "cancel-picker" ? null : "/picked"; },
  } as unknown as WorkspaceChatIpcDeps;
  const registered = registerWorkspaceChatIpc(deps);
  // The trusted shell's main frame: every handler admits only a top-level senderFrame (B115).
  const invoke = (channel: string, sender: EventSink, ...args: unknown[]) => handlers.get(channel)!({ sender, senderFrame: TOP_FRAME }, ...args);
  return { handlers, calls, invoke, ...registered };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(complete => { resolve = complete; });
  return { promise, resolve };
}

test("every workspace invoke refuses a foreign top frame and an absent or nested shell frame", async () => {
  const { sender } = fakeSender();
  const foreign = fakeSender().sender;
  const { handlers, calls } = setup({ allowedSender: ({ sender: candidate }) => candidate === sender });
  const cases: [string, unknown?][] = [
    [WORKSPACE_CHAT_IPC.start, { subscriptionId: "s1", prompt: "hi", agentId: "claude" }],
    [WORKSPACE_CHAT_IPC.reattach, { subscriptionId: "s1", runId: "known" }],
    [WORKSPACE_CHAT_IPC.detach, { subscriptionId: "s1" }],
    [WORKSPACE_CHAT_IPC.stop, { runId: "known" }], [WORKSPACE_CHAT_IPC.status, { runId: "known" }],
    [AGENT_INVENTORY_IPC.list], [AGENT_INVENTORY_IPC.rescan], [AGENT_INVENTORY_IPC.daemonOnline],
    [CONVERSATION_IPC.list], [CONVERSATION_IPC.create],
    [CONVERSATION_IPC.rename, { id: "c1", title: "Renamed" }], [CONVERSATION_IPC.delete, { id: "c1" }],
    [CONVERSATION_IPC.loadMessages, { conversationId: "c1" }],
    [CONVERSATION_IPC.saveMessage, { conversationId: "c1", message: { id: "m1" } }],
    [WORKING_DIRECTORY_IPC.pick, "/current"],
    [WORKING_DIRECTORY_IPC.exists, "/current"], [WORKING_DIRECTORY_IPC.normalize, "/current"],
  ];
  assert.deepEqual(cases.map(([channel]) => channel).sort(), [...handlers.keys()].sort());
  for (const event of [{ sender: foreign, senderFrame: TOP_FRAME }, ...[undefined, null, { url: TOP_FRAME.url, parent: TOP_FRAME }].map(senderFrame => ({ sender, senderFrame }))]) {
    for (const [channel, input] of cases) {
      await assert.rejects(async () => handlers.get(channel)!(event, input), /Chat is only available in the main window\./);
    }
  }
  assert.deepEqual(calls, { startTurn: [], stream: [], cancel: [], get: [], unsubscribe: [], listAgents: [], pick: [], resolve: [] });
});

test("the inlined channel literals match the contracts exactly", () => {
  assert.deepEqual({ ...WORKSPACE_CHAT_IPC }, { ...WORKSPACE_CHAT_CHANNELS });
  assert.deepEqual({ ...AGENT_INVENTORY_IPC }, { ...RUNNER_AGENT_INVENTORY_CHANNELS });
  assert.deepEqual({ ...CONVERSATION_IPC }, { ...WORKSPACE_CONVERSATION_CHANNELS });
  assert.deepEqual({ ...WORKING_DIRECTORY_IPC }, { ...RUNNER_WORKING_DIRECTORY_CHANNELS });
});

test("every claimed invoke channel gets exactly one handler, and push-only channels get none", () => {
  const { handlers } = setup();
  assert.deepEqual([...handlers.keys()].sort(), [...DESKTOP_CHAT_INVOKE_CHANNELS].sort());
  assert.equal(handlers.has(WORKSPACE_CHAT_IPC.event), false);
  assert.equal(handlers.has(WORKSPACE_CHAT_IPC.navigate), false);
});

test("site approval answers require the embedded chat's admitted live top frame", async () => {
  const { sender } = fakeSender();
  const answers: unknown[] = [];
  const { handlers } = setup({
    allowedSender: ({ sender: candidate }) => candidate === sender,
    answerSiteSurface: async input => { answers.push(input); return { accepted: true }; },
  });
  const answer = handlers.get("workspace:chat:site-surface-answer")!;
  const input = { toolName: "content.write", params: { __exchangeId: "approval-1" } };
  for (const event of [
    { sender: fakeSender().sender, senderFrame: TOP_FRAME },
    { sender, senderFrame: null },
    { sender, senderFrame: { ...TOP_FRAME, parent: TOP_FRAME } },
  ]) {
    await assert.rejects(async () => answer(event, input), /only available in the main window/);
  }
  assert.deepEqual(answers, []);
  assert.deepEqual(await answer({ sender, senderFrame: TOP_FRAME }, input), { accepted: true });
  assert.deepEqual(answers, [input]);
  sender.destroyed = true;
  await assert.rejects(async () => answer({ sender, senderFrame: TOP_FRAME }, input), /only available in the main window/);
  assert.equal(answers.length, 1);
});

test("addresseeForStart trusts only a tracked site, never a bare renderer-reported path", () => {
  const resolve = ({ siteDir }: { siteDir: string }) => (siteDir === "/tracked" ? { siteDir, name: "Tracked" } as never : null);
  assert.deepEqual(addresseeForStart({ input: { subscriptionId: "s", prompt: "p", agentId: "a", activeSiteDir: "/tracked" }, resolve }), { siteDir: "/tracked", name: "Tracked" });
  assert.equal(addresseeForStart({ input: { subscriptionId: "s", prompt: "p", agentId: "a", activeSiteDir: "/etc" }, resolve }), null);
  for (const activeSiteDir of [undefined, null, ""]) {
    assert.equal(addresseeForStart({ input: { subscriptionId: "s", prompt: "p", agentId: "a", activeSiteDir }, resolve: () => assert.fail("must not resolve") }), null);
  }
});

test("start forwards allowed turn fields, does not forward renderer paths, and attaches before returning", async () => {
  const { invoke, calls, activeSubscriptions } = setup();
  const { sender } = fakeSender();

  const minimal = await invoke(WORKSPACE_CHAT_IPC.start, sender, { subscriptionId: "s1", prompt: "hi", agentId: "claude" });
  const full = await invoke(WORKSPACE_CHAT_IPC.start, sender, {
    subscriptionId: "s2", prompt: "hi", agentId: "claude", conversationId: "c1", model: "haiku", reasoning: "low",
    attachmentPaths: ["/a.png"], activeSiteDir: "/tracked",
    attachments: { imagePaths: ["/etc/private.png"], extraAllowedDirs: ["/etc"], uploadRoot: "/" },
    extraAllowedDirs: ["/etc"], cwd: "/etc", resumeSessionId: "untrusted-renderer-id",
  });

  assert.deepEqual(minimal, { runId: "run-1" });
  assert.deepEqual(full, { runId: "run-1" });
  assert.deepEqual(calls.startTurn, [
    { required: { prompt: "hi", agentId: "claude" }, optional: { scope: { addressee: null } } },
    { required: { prompt: "hi", agentId: "claude" },
      optional: { conversationId: "c1", model: "haiku", reasoning: "low", scope: { addressee: { siteDir: "/tracked", name: "Tracked" } } } },
  ]);
  assert.deepEqual(calls.stream, [{ runId: "run-1", afterCursor: null }, { runId: "run-1", afterCursor: null }]);
  assert.equal(activeSubscriptions(), 2);
});

test("events are pushed tagged with the subscription; a terminal end closes and detaches it", async () => {
  let onEvent!: (event: RunProtocolEvent) => void;
  const unsubscribed: string[] = [];
  const { invoke, activeSubscriptions } = setup({
    stream: async (input) => { onEvent = input.onEvent; return { kind: "ok", unsubscribe: () => unsubscribed.push(input.runId) }; },
  });
  const { sender, sent } = fakeSender();
  await invoke(WORKSPACE_CHAT_IPC.start, sender, { subscriptionId: "s1", prompt: "hi", agentId: "claude" });

  onEvent(ev("text"));
  onEvent(ev("end"));
  await tick();

  assert.deepEqual(sent, [
    { subscriptionId: "s1", kind: "event", event: ev("text") },
    { subscriptionId: "s1", kind: "event", event: ev("end") },
    { subscriptionId: "s1", kind: "closed", reason: "terminal" },
  ]);
  assert.deepEqual(unsubscribed, ["run-1"]);
  assert.equal(activeSubscriptions(), 0);
});

// Encodes a bug this test found: the real `RunLifecycle.stream` delivers an already-finished run's
// `end` synchronously during replay, so the deferred detach used to run BEFORE the registration and
// every reattach to a finished run left a dead entry in the subscription table.
test("a replayed end delivered before stream() returns does not leave a stale subscription behind", async () => {
  const released: string[] = [];
  const { invoke, activeSubscriptions } = setup({
    stream: async (input) => { input.onEvent(ev("end")); return { kind: "ok", unsubscribe: () => released.push(input.runId) }; },
  });
  const { sender, sent } = fakeSender();
  await invoke(WORKSPACE_CHAT_IPC.reattach, sender, { subscriptionId: "s1", runId: "done-run", afterCursor: "c7" });
  await tick();

  assert.deepEqual(sent.map((message) => message.kind), ["event", "closed"]);
  assert.equal(activeSubscriptions(), 0);
  assert.deepEqual(released, ["done-run"], "the lifecycle subscription is released, not leaked");
});

test("reattach passes the cursor through (null when absent) and reports a replay gap or an unknown run as closed", async () => {
  const outcomes: Array<() => Promise<StreamResult>> = [
    async () => ({ kind: "replay-gap", requestedCursor: "c3", oldestAvailableCursor: "c5" }),
    async () => ({ kind: "unknown-run" }),
    async () => ({ kind: "invalid-cursor", requestedCursor: "zz" }),
    async () => ({ kind: "ok", unsubscribe: () => undefined }),
  ];
  const { invoke, calls, activeSubscriptions } = setup({ stream: () => outcomes.shift()!() });
  const { sender, sent } = fakeSender();

  await invoke(WORKSPACE_CHAT_IPC.reattach, sender, { subscriptionId: "gap", runId: "r1", afterCursor: "c3" });
  await invoke(WORKSPACE_CHAT_IPC.reattach, sender, { subscriptionId: "lost", runId: "r2" });
  await invoke(WORKSPACE_CHAT_IPC.reattach, sender, { subscriptionId: "bad-cursor", runId: "r3", afterCursor: "zz" });
  await invoke(WORKSPACE_CHAT_IPC.reattach, sender, { subscriptionId: "live", runId: "r5" });

  assert.deepEqual(calls.stream, [
    { runId: "r1", afterCursor: "c3" },
    { runId: "r2", afterCursor: null },
    { runId: "r3", afterCursor: "zz" },
    { runId: "r5", afterCursor: null },
  ]);
  assert.deepEqual(sent, [
    { subscriptionId: "gap", kind: "closed", reason: "replay-gap" },
    { subscriptionId: "lost", kind: "closed", reason: "unknown-run" },
    { subscriptionId: "bad-cursor", kind: "closed", reason: "replay-gap" },
  ]);
  assert.equal(activeSubscriptions(), 1);
});

test("detach unsubscribes and is a no-op for an unknown subscription", async () => {
  const { invoke, calls, activeSubscriptions } = setup();
  const { sender } = fakeSender();
  await invoke(WORKSPACE_CHAT_IPC.start, sender, { subscriptionId: "s1", prompt: "hi", agentId: "claude" });

  await invoke(WORKSPACE_CHAT_IPC.detach, sender, { subscriptionId: "s1" });
  await invoke(WORKSPACE_CHAT_IPC.detach, sender, { subscriptionId: "never-attached" });

  assert.deepEqual(calls.unsubscribe, ["run-1"]);
  assert.equal(activeSubscriptions(), 0);
});

test("reattach scopes subscription IDs and detach to each sender while rejecting that sender's duplicates", async () => {
  const events: ((event: RunProtocolEvent) => void)[] = [];
  const released: string[] = [];
  const { invoke, calls, activeSubscriptions } = setup({ stream: async ({ onEvent, runId }) => {
    events.push(onEvent);
    return { kind: "ok", unsubscribe: () => released.push(runId) };
  } });
  const first = fakeSender();
  const second = fakeSender();
  await invoke(WORKSPACE_CHAT_IPC.reattach, first.sender, { subscriptionId: "s1", runId: "first" });
  await invoke(WORKSPACE_CHAT_IPC.detach, second.sender, { subscriptionId: "s1" });
  assert.deepEqual(released, [], "another sender cannot detach the first subscription");
  assert.deepEqual(calls.stream, [{ runId: "first", afterCursor: null }]);
  await invoke(WORKSPACE_CHAT_IPC.reattach, second.sender, { subscriptionId: "s1", runId: "second" });
  for (const { sender } of [first, second]) {
    await assert.rejects(async () => invoke(WORKSPACE_CHAT_IPC.reattach, sender, { subscriptionId: "s1", runId: "other" }), /subscription ID is already in use/);
    await assert.rejects(async () => invoke(WORKSPACE_CHAT_IPC.start, sender, { subscriptionId: "s1", prompt: "hi", agentId: "claude" }), /subscription ID is already in use/);
  }
  assert.deepEqual(calls.startTurn, []);
  assert.deepEqual(calls.stream, [{ runId: "first", afterCursor: null }, { runId: "second", afterCursor: null }]);
  assert.deepEqual(released, []);
  assert.equal(activeSubscriptions(), 2);
  events[0]!(ev("text"));
  assert.deepEqual(first.sent, [{ kind: "event", subscriptionId: "s1", event: ev("text") }]);
  assert.deepEqual(second.sent, []);
  await invoke(WORKSPACE_CHAT_IPC.detach, first.sender, { subscriptionId: "s1" });
  assert.deepEqual(released, ["first"]);
  assert.equal(activeSubscriptions(), 1);
  events[0]!(ev("end"));
  events[1]!(ev("text"));
  assert.deepEqual(first.sent, [{ kind: "event", subscriptionId: "s1", event: ev("text") }]);
  assert.deepEqual(second.sent, [{ kind: "event", subscriptionId: "s1", event: ev("text") }]);
  events[1]!(ev("end"));
  assert.deepEqual(released, ["first", "second"]);
  assert.deepEqual(second.sent.slice(1), [
    { kind: "event", subscriptionId: "s1", event: ev("end") },
    { kind: "closed", subscriptionId: "s1", reason: "terminal" },
  ]);
  assert.equal(activeSubscriptions(), 0);
});

test("start reserves equal subscription IDs independently across senders while the runtime boots", async () => {
  const ready = deferred<void>();
  const { invoke, calls, activeSubscriptions } = setup({ ready: ready.promise });
  const first = fakeSender();
  const second = fakeSender();
  const input = { subscriptionId: "s1", prompt: "hi", agentId: "claude" };
  const starting = Promise.all([
    invoke(WORKSPACE_CHAT_IPC.start, first.sender, input),
    invoke(WORKSPACE_CHAT_IPC.start, second.sender, input),
  ]);
  ready.resolve(undefined);
  assert.deepEqual(await starting, [{ runId: "run-1" }, { runId: "run-1" }]);
  assert.equal(calls.startTurn!.length, 2);
  assert.equal(activeSubscriptions(), 2);
  await invoke(WORKSPACE_CHAT_IPC.detach, first.sender, { subscriptionId: "s1" });
  assert.deepEqual(calls.unsubscribe, ["run-1"]);
  assert.equal(activeSubscriptions(), 1);
  await invoke(WORKSPACE_CHAT_IPC.detach, second.sender, { subscriptionId: "s1" });
  assert.deepEqual(calls.unsubscribe, ["run-1", "run-1"]);
  assert.equal(activeSubscriptions(), 0);
});

test("detach during stream setup releases the late handle and cannot drop a replacement", async () => {
  const late = deferred<StreamResult>();
  const entered = deferred<void>();
  const released: string[] = [];
  const events = new Map<string, (event: RunProtocolEvent) => void>();
  const { invoke, activeSubscriptions } = setup({ stream: async ({ runId, onEvent }) => {
    events.set(runId, onEvent);
    if (runId !== "late") return { kind: "ok", unsubscribe: () => released.push(runId) };
    entered.resolve(undefined);
    return late.promise;
  } });
  const { sender, sent } = fakeSender();
  const attaching = invoke(WORKSPACE_CHAT_IPC.reattach, sender, { subscriptionId: "s1", runId: "late" });
  await entered.promise;
  await assert.rejects(async () => invoke(WORKSPACE_CHAT_IPC.reattach, sender, { subscriptionId: "s1", runId: "replacement" }), /subscription ID is already in use/);
  await invoke(WORKSPACE_CHAT_IPC.detach, sender, { subscriptionId: "s1" });
  await invoke(WORKSPACE_CHAT_IPC.reattach, sender, { subscriptionId: "s1", runId: "replacement" });
  events.get("late")!(ev("end"));
  late.resolve({ kind: "ok", unsubscribe: () => released.push("late") });
  await attaching;
  assert.deepEqual(sent, []);
  assert.deepEqual(released, ["late"]);
  assert.equal(activeSubscriptions(), 1);
  events.get("replacement")!(ev("text"));
  assert.deepEqual(sent, [{ kind: "event", subscriptionId: "s1", event: ev("text") }]);
});

test("invalid subscription IDs are refused before starting a turn or opening a stream", async () => {
  const { invoke, calls, activeSubscriptions } = setup();
  const { sender } = fakeSender();
  for (const subscriptionId of [null, "", {}, 1]) {
    await assert.rejects(async () => invoke(WORKSPACE_CHAT_IPC.start, sender, { subscriptionId, prompt: "hi", agentId: "claude" }), /valid subscription ID/);
    await assert.rejects(async () => invoke(WORKSPACE_CHAT_IPC.reattach, sender, { subscriptionId, runId: "known" }), /valid subscription ID/);
  }
  assert.deepEqual([calls.startTurn, calls.stream, activeSubscriptions()], [[], [], 0]);
});

test("a shell that loses admission during boot cannot launch its queued turn", async () => {
  const ready = deferred<void>();
  let allowed = true;
  const { invoke, calls, activeSubscriptions } = setup({ ready: ready.promise, allowedSender: () => allowed });
  const { sender } = fakeSender();
  const waiting = invoke(WORKSPACE_CHAT_IPC.start, sender, { subscriptionId: "s1", prompt: "hi", agentId: "claude" });
  allowed = false;
  ready.resolve(undefined);
  await assert.rejects(async () => waiting, /Chat is only available in the main window/);
  assert.deepEqual([calls.startTurn, calls.stream, activeSubscriptions()], [[], [], 0]);
});

test("a live stream stops pushing after its sender loses admission", async () => {
  let admitted = true;
  let push!: (event: RunProtocolEvent) => void;
  let released = false;
  const { invoke, activeSubscriptions } = setup({ allowedSender: () => admitted, stream: async ({ onEvent }) => {
    push = onEvent;
    return { kind: "ok", unsubscribe: () => { released = true; } };
  } });
  const { sender, sent } = fakeSender();
  await invoke(WORKSPACE_CHAT_IPC.reattach, sender, { subscriptionId: "s1", runId: "known" });
  admitted = false;
  push(ev("text"));
  assert.deepEqual(sent, []);
  assert.equal(released, true);
  assert.equal(activeSubscriptions(), 0);
});

test("a destroyed window stops receiving pushes and its subscription is dropped", async () => {
  let onEvent!: (event: RunProtocolEvent) => void;
  const { invoke, calls, activeSubscriptions } = setup({
    stream: async (input) => { onEvent = input.onEvent; return { kind: "ok", unsubscribe: () => { calls.unsubscribe!.push(input.runId); } }; },
  });
  const { sender, sent } = fakeSender();
  await invoke(WORKSPACE_CHAT_IPC.start, sender, { subscriptionId: "s1", prompt: "hi", agentId: "claude" });

  sender.destroyed = true;
  onEvent(ev("text"));

  assert.deepEqual(sent, []);
  assert.deepEqual(calls.unsubscribe, ["run-1"]);
  assert.equal(activeSubscriptions(), 0);
});

test("stop cancels the run with the operator reason; status maps a known run and answers null otherwise", async () => {
  const { invoke, calls } = setup();
  const { sender } = fakeSender();

  await invoke(WORKSPACE_CHAT_IPC.stop, sender, { runId: "r9" });
  assert.deepEqual(calls.cancel, [{ runId: "r9", reason: "Stopped by the operator." }]);
  assert.deepEqual(await invoke(WORKSPACE_CHAT_IPC.status, sender, { runId: "known" }), { runId: "known", state: "running" });
  assert.equal(await invoke(WORKSPACE_CHAT_IPC.status, sender, { runId: "missing" }), null);
});

test("agent inventory: list and rescan differ only in the rescan flag; the bound in-process daemon is online", async () => {
  const { invoke, calls } = setup();
  const { sender } = fakeSender();
  assert.deepEqual(await invoke(AGENT_INVENTORY_IPC.list, sender), []);
  assert.deepEqual(await invoke(AGENT_INVENTORY_IPC.rescan, sender), []);
  assert.equal(await invoke(AGENT_INVENTORY_IPC.daemonOnline, sender), true);
  assert.deepEqual(calls.listAgents, [{ rescan: false }, { rescan: true }]);
});

test("daemon readiness stays false during startup, then becomes true after bind", async () => {
  let complete!: () => void;
  const ready = new Promise<void>(resolve => { complete = resolve; });
  const { invoke } = setup({ ready });
  const { sender } = fakeSender();
  assert.equal(await invoke(AGENT_INVENTORY_IPC.daemonOnline, sender), false);
  complete();
  await tick();
  assert.equal(await invoke(AGENT_INVENTORY_IPC.daemonOnline, sender), true);
});

test("conversation channels delegate to the store with the renderer's input", async () => {
  const { invoke, calls } = setup();
  const { sender } = fakeSender();
  const message = { conversationId: "c1", message: { id: "m1" } };

  assert.equal(((await invoke(CONVERSATION_IPC.list, sender)) as { id: string }[])[0]!.id, "c1");
  assert.equal(((await invoke(CONVERSATION_IPC.create, sender)) as { id: string }).id, "c2");
  await invoke(CONVERSATION_IPC.rename, sender, { id: "c1", title: "Renamed" });
  await invoke(CONVERSATION_IPC.delete, sender, { id: "c1", extra: "ignored" });
  assert.deepEqual(await invoke(CONVERSATION_IPC.loadMessages, sender, { conversationId: "c1" }), [{ id: "m1" }]);
  await invoke(CONVERSATION_IPC.saveMessage, sender, message);

  assert.deepEqual(calls.rename, [{ id: "c1", title: "Renamed" }]);
  assert.deepEqual(calls.remove, [{ id: "c1" }], "only the id reaches the store");
  assert.deepEqual(calls.loadMessages, [{ conversationId: "c1" }]);
  assert.deepEqual(calls.saveMessage, [message]);
});

test("working directory: pick delegates, exists/normalize accept only a real directory", async () => {
  const { invoke, calls } = setup();
  const { sender } = fakeSender();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-chat-ipc-wd-"));
  const file = path.join(dir, "file.txt");
  fs.writeFileSync(file, "x");

  assert.equal(await invoke(WORKING_DIRECTORY_IPC.pick, sender, "/current"), "/picked");
  assert.deepEqual(calls.pick, ["/current"]);
  assert.equal(await invoke(WORKING_DIRECTORY_IPC.exists, sender, dir), true);
  for (const bad of [file, path.join(dir, "missing"), "", 42, undefined]) {
    assert.equal(await invoke(WORKING_DIRECTORY_IPC.exists, sender, bad), false, `exists(${String(bad)})`);
    assert.equal(await invoke(WORKING_DIRECTORY_IPC.normalize, sender, bad), null, `normalize(${String(bad)})`);
  }
  assert.equal(await invoke(WORKING_DIRECTORY_IPC.normalize, sender, `${dir}${path.sep}.${path.sep}`), path.resolve(dir));
});

test("a non-top-frame chat invocation does not reach the runtime", async () => {
  const { handlers, calls } = setup();
  const { sender } = fakeSender();
  const subframe = { url: "file:///sites-home.html", parent: { url: "file:///sites-home.html", parent: null } };
  const start = handlers.get(WORKSPACE_CHAT_IPC.start)! as (event: unknown, input: unknown) => unknown;
  await assert.rejects(async () => start({ sender, senderFrame: subframe }, { subscriptionId: "s-frame", prompt: "hi", agentId: "claude" }), /only available in the main window/);
  // A frame torn down mid-flight arrives with no senderFrame at all: unknown origin, same refusal.
  await assert.rejects(async () => start({ sender, senderFrame: null }, { subscriptionId: "s-gone", prompt: "hi", agentId: "claude" }), /only available in the main window/);
  assert.equal(calls.startTurn!.length, 0, "a subframe must not start an agent turn");
  assert.equal(calls.stream!.length, 0, "a subframe must not attach a run stream");
});

test("a non-top-frame invocation cannot reattach to, stop or read a run either", async () => {
  const { handlers, calls } = setup();
  const { sender } = fakeSender();
  const subframe = { url: "file:///sites-home.html", parent: { url: "file:///sites-home.html", parent: null } };
  const call = (channel: string, event: unknown, input: unknown) => (handlers.get(channel)! as (event: unknown, input: unknown) => unknown)(event, input);
  for (const senderFrame of [subframe, null]) {
    await assert.rejects(async () => call(WORKSPACE_CHAT_IPC.reattach, { sender, senderFrame }, { subscriptionId: "s-frame", runId: "known", afterCursor: null }), /only available in the main window/);
    await assert.rejects(async () => call(WORKSPACE_CHAT_IPC.stop, { sender, senderFrame }, { runId: "known" }), /only available in the main window/);
    await assert.rejects(async () => call(WORKSPACE_CHAT_IPC.status, { sender, senderFrame }, { runId: "known" }), /only available in the main window/);
  }
  assert.deepEqual([calls.stream, calls.cancel, calls.get], [[], [], []], "no subframe call reaches the run lifecycle");
});


test("a tab switch after start cannot change the captured run scope", async () => {
  const { invoke, calls } = setup();
  const { sender } = fakeSender();
  const input = { subscriptionId: "site-a", prompt: "hi", agentId: "claude", activeSiteDir: "/tracked" };
  await invoke(WORKSPACE_CHAT_IPC.start, sender, input);
  input.activeSiteDir = "/different-tab";
  await invoke(WORKSPACE_CHAT_IPC.status, sender, { runId: "known" });
  assert.deepEqual((calls.startTurn![0] as { optional: { scope: unknown } }).optional.scope, { addressee: { siteDir: "/tracked", name: "Tracked" } });
});

const INCIDENT = "ERR-0000-0000-0000-0001";
const recording = () => createRecordingReporter({ ids: [INCIDENT], iso: "2026-11-28T00:00:00Z" });

test("failed start and failed attach release the reservation and distinguish an allocated run", async () => {
  const { sender, sent } = fakeSender();
  const input = { subscriptionId: "s1", agentId: "claude", prompt: "PRIVATE_PROMPT" };
  const startRecord = recording();
  const failed = setup({ reporter: startRecord.reporter, fault: WORKSPACE_CHAT_IPC.start });
  assert.deepEqual(await failed.invoke(WORKSPACE_CHAT_IPC.start, sender, input), {
    kind: "desktop-failure", code: "CHAT_START_FAILED", errorId: INCIDENT,
  });
  assert.equal(failed.activeSubscriptions(), 0);
  assert.equal(failed.calls.stream?.length, 0);
  assert.equal(startRecord.reports[0]?.context.incidentId, INCIDENT);

  const attachRecord = recording();
  const disconnected = setup({ reporter: attachRecord.reporter, stream: async () => { throw new Error("PRIVATE_STREAM"); } });
  assert.deepEqual(await disconnected.invoke(WORKSPACE_CHAT_IPC.start, sender, input), {
    kind: "desktop-failure", code: "CHAT_ATTACH_FAILED", runId: "run-1", errorId: INCIDENT,
  });
  assert.equal(disconnected.activeSubscriptions(), 0);
  assert.equal(disconnected.calls.startTurn?.length, 1);
  assert.equal(attachRecord.reports[0]?.context.incidentId, INCIDENT);
  assert.deepEqual(sent, []);
});

test("reattach failure releases the same reservation for a later reattach with its cursor", async () => {
  const { sender } = fakeSender();
  const { reporter, reports } = recording();
  let attempts = 0;
  const h = setup({ reporter, stream: async () => {
    if (++attempts === 1) throw new Error("PRIVATE_STREAM");
    return { kind: "ok", unsubscribe() {} };
  } });
  const input = { subscriptionId: "same", runId: "known", afterCursor: "c7" };
  assert.deepEqual(await h.invoke(WORKSPACE_CHAT_IPC.reattach, sender, input), {
    kind: "desktop-failure", code: "CHAT_ATTACH_FAILED", errorId: INCIDENT,
  });
  assert.equal(h.activeSubscriptions(), 0);
  assert.equal(await h.invoke(WORKSPACE_CHAT_IPC.reattach, sender, input), undefined);
  assert.deepEqual(h.calls.stream, [{ runId: "known", afterCursor: "c7" }, { runId: "known", afterCursor: "c7" }]);
  assert.equal(h.activeSubscriptions(), 1);
  assert.deepEqual(h.calls.startTurn, []);
  assert.equal(reports[0]?.context.incidentId, INCIDENT);
});

test("admitted chat I/O returns stable incident replies and usual missing or cancellation outcomes", async () => {
  const { sender } = fakeSender();
  for (const [channel, code, input, fault] of [
    [WORKSPACE_CHAT_IPC.stop, "CHAT_STOP_FAILED", { runId: "known" }],
    [WORKSPACE_CHAT_IPC.status, "CHAT_STATUS_FAILED", { runId: "known" }],
    [AGENT_INVENTORY_IPC.list, "CHAT_INVENTORY_FAILED", undefined],
    [AGENT_INVENTORY_IPC.rescan, "CHAT_INVENTORY_FAILED", undefined],
    [CONVERSATION_IPC.list, "CHAT_CONVERSATION_FAILED", undefined],
    [CONVERSATION_IPC.create, "CHAT_CONVERSATION_FAILED", undefined],
    [CONVERSATION_IPC.rename, "CHAT_CONVERSATION_FAILED", { id: "c1", title: "Changed" }],
    [CONVERSATION_IPC.delete, "CHAT_CONVERSATION_FAILED", { id: "c1" }],
    [CONVERSATION_IPC.loadMessages, "CHAT_CONVERSATION_FAILED", { conversationId: "c1" }],
    [CONVERSATION_IPC.saveMessage, "CHAT_CONVERSATION_FAILED", { conversationId: "c1" }],
    [WORKING_DIRECTORY_IPC.pick, "CHAT_DIRECTORY_FAILED", undefined],
    [WORKING_DIRECTORY_IPC.exists, "CHAT_DIRECTORY_FAILED", "/private", "stat"],
    [WORKING_DIRECTORY_IPC.normalize, "CHAT_DIRECTORY_FAILED", "/private", "stat"],
  ] as const) {
    const { reporter, reports, entries } = recording();
    const h = setup({ fault: fault ?? channel, reporter });
    const result = await h.invoke(channel, sender, input);
    assert.deepEqual(result, { kind: "desktop-failure", code, errorId: INCIDENT }, channel);
    assert.equal(reports.length, 1, channel);
    assert.equal(reports[0]?.context.incidentId, INCIDENT, channel);
    assert.ok(JSON.stringify(entries[0]).includes(INCIDENT), channel);
  }
  const canceled = setup({ fault: "cancel-picker" });
  assert.equal(await canceled.invoke(WORKING_DIRECTORY_IPC.pick, sender), null);
  assert.equal(await canceled.invoke(WORKSPACE_CHAT_IPC.status, sender, { runId: "missing" }), null);
});

test("a live approval answer fault returns its reference without retrying the answer", async () => {
  const { sender } = fakeSender();
  const { reporter, reports } = recording();
  let requests = 0;
  const h = setup({ reporter, answerSiteSurface: async () => {
    requests++;
    throw new Error("PRIVATE_APPROVAL");
  } });
  const result = await h.invoke("workspace:chat:site-surface-answer", sender, { toolName: "content.write", params: { __exchangeId: "live" } });
  assert.deepEqual(result, { kind: "desktop-failure", code: "CHAT_ANSWER_FAILED", errorId: INCIDENT });
  assert.equal(requests, 1);
  assert.equal(reports[0]?.context.incidentId, INCIDENT);
});

test("approval IPC preserves a trusted upstream reference and keeps expired approvals incident-free", async () => {
  const { sender } = fakeSender();
  const { reporter, reports } = recording();
  const upstreamId = "ERR-0000-0000-0000-0002";
  const h = setup({ reporter, answerSiteSurface: async ({ toolName }) => {
    if (toolName === "expired") throw new DesktopIpcRefusal("Unknown or expired site approval");
    throw new RecordedDesktopIpcError({ errorId: upstreamId });
  } });
  const reply = await h.invoke("workspace:chat:site-surface-answer", sender, { toolName: "valid", params: { __exchangeId: "live" } });
  assert.deepEqual(reply, { kind: "desktop-failure", code: "CHAT_ANSWER_FAILED", errorId: upstreamId });
  const expired = h.invoke("workspace:chat:site-surface-answer", sender, { toolName: "expired", params: {} });
  assert.ok(expired instanceof Promise);
  await assert.rejects(expired, /Unknown or expired site approval/);
  assert.deepEqual(reports, []);
});

type StartInput = import("./contracts/workspace-chat.ts").WorkspaceChatStartInput & { activeSiteDir?: string };
const FIRST = {
  subscriptionId: "first", conversationId: "resume-chat", assistantMessageId: "a1",
  agentId: "codex", model: "model-a", latestPrompt: "First question", prompt: "## user\nFirst question",
};
const SECOND = {
  ...FIRST, subscriptionId: "second", previousAssistantMessageId: "a1", assistantMessageId: "a2",
  latestPrompt: "Follow up", prompt: FIRST.prompt + "\n\n## assistant\nFirst answer\n\n## user\nFollow up",
};
const RESUME_NOTICE = "The agent couldn’t reopen its session. Continuing from chat history.";

function resumeFixture({ retryStarting, failAttach }: { retryStarting?: Promise<void>; failAttach?: boolean } = {}) {
  const replay = new Map<string, RunProtocolEvent[]>();
  const listeners = new Map<string, Set<(event: RunProtocolEvent) => void>>();
  const { sender, sent } = fakeSender();
  let cwd = "/work";
  const h = setup({
    startTurn: async ({ runId }) => {
      if (runId === "run-3") await retryStarting;
      replay.set(runId, []);
      listeners.set(runId, new Set());
    },
    stream: async ({ runId, onEvent }) => {
      const list = listeners.get(runId);
      if (!list) return { kind: "unknown-run" };
      if (failAttach && runId === "run-2" && list.size === 1) throw new Error("IPC_STREAM_FAILURE");
      for (const event of replay.get(runId) ?? []) onEvent(event);
      list.add(onEvent);
      return { kind: "ok", unsubscribe: () => { list.delete(onEvent); } };
    },
    cwd: () => cwd,
  });
  const emit = ({ runId, event }: { runId: string; event: RunProtocolEvent }) => {
    replay.get(runId)!.push(event);
    for (const listener of listeners.get(runId)!) listener(event);
  };
  const start = (input: StartInput) => h.invoke(WORKSPACE_CHAT_IPC.start, sender, input);
  const seed = async () => {
    await start(FIRST);
    await h.invoke(WORKSPACE_CHAT_IPC.detach, sender, { subscriptionId: FIRST.subscriptionId });
    emit({ runId: "run-1", event: agentWire({ type: "text_delta", delta: "First answer" }) });
    emit({ runId: "run-1", event: runEnd({ status: "succeeded", code: 0, sessionRef: "native-1" }) });
    await tick();
  };
  return { ...h, sender, sent, start, seed, emit, setCwd: (next: string) => { cwd = next; } };
}

function agentWire(payload: import("@jini-ai/protocol").RunAgentPayload): RunProtocolEvent {
  return { kind: "agent", payload } as RunProtocolEvent;
}

function runEnd(payload: import("@jini-ai/protocol").RunEndPayload): RunProtocolEvent {
  return { kind: "end", payload } as RunProtocolEvent;
}

function refuseResume({ emit }: Pick<ReturnType<typeof resumeFixture>, "emit">): void {
  emit({ runId: "run-2", event: { kind: "error", payload: { message: "No session found" } } as RunProtocolEvent });
  emit({ runId: "run-2", event: runEnd({ status: "failed", code: 1 }) });
}

function lastStart({ calls }: Pick<ReturnType<typeof resumeFixture>, "calls">) {
  return calls.startTurn!.at(-1) as { required: { prompt: string }; optional: { scope: { resumeSessionId?: string } } };
}

test("captures a session after pane detach and resumes the next matching turn", async () => {
  const h = resumeFixture();
  await h.seed();
  assert.deepEqual(h.sent, []);
  await h.start(SECOND);
  assert.equal(lastStart(h).required.prompt, "Follow up");
  assert.equal(lastStart(h).optional.scope.resumeSessionId, "native-1");
});

test("starts cold for missing refs, runtime or model switches, forks, and edits", async () => {
  const cases = [
    { input: SECOND, skipSeed: true },
    { input: { ...SECOND, agentId: "claude" } },
    { input: { ...SECOND, model: "model-b" } },
    { input: { ...SECOND, previousAssistantMessageId: "other-reply" } },
    { input: { ...SECOND, prompt: SECOND.prompt.replace("First question", "Changed question") } },
    { input: { ...SECOND, prompt: SECOND.prompt.replace("First answer", "Manually edited answer") } },
    { input: SECOND, cwd: "/different-work-directory" },
    { input: { ...SECOND, activeSiteDir: "/tracked" } },
    { input: SECOND, deleted: true },
  ];
  for (const { input, skipSeed, cwd, deleted } of cases) {
    const h = resumeFixture();
    if (!skipSeed) await h.seed();
    if (cwd) h.setCwd(cwd);
    if (deleted) await h.invoke(CONVERSATION_IPC.delete, h.sender, { id: FIRST.conversationId });
    await h.start(input);
    assert.equal(lastStart(h).required.prompt, input.prompt);
    assert.equal(lastStart(h).optional.scope.resumeSessionId, undefined);
    assert.deepEqual(h.sent, []);
  }
});

test("a concurrent start runs cold", async () => {
  const h = resumeFixture();
  await h.seed();
  await Promise.all([h.start(SECOND), h.start({ ...SECOND, subscriptionId: "third", assistantMessageId: "a3" })]);
  assert.deepEqual(h.calls.startTurn!.slice(1).map(call => (call as ReturnType<typeof lastStart>).required.prompt), [
    SECOND.latestPrompt, SECOND.prompt,
  ]);
});

test("retries an explicit resume refusal once with one notice and one completion", async () => {
  const h = resumeFixture();
  await h.seed();
  assert.deepEqual(await h.start(SECOND), { runId: "run-2" });
  refuseResume(h);
  await tick();
  assert.equal(lastStart(h).required.prompt, SECOND.prompt);
  assert.equal(lastStart(h).optional.scope.resumeSessionId, undefined);
  h.emit({ runId: "run-3", event: runEnd({ status: "failed", code: 1 }) });
  await tick();
  assert.equal(h.calls.startTurn!.length, 3);
  assert.deepEqual(h.sent.flatMap(push => push.kind === "notice" ? [push.message] : []), [RESUME_NOTICE]);
  const terminal = h.sent.flatMap(push => push.kind === "event" && push.event.kind === "end" ? [push.event] : []);
  assert.equal(terminal.length, 1);
  assert.equal(h.sent.filter(push => push.kind === "closed").length, 1);
  assert.equal(h.sent.some(push => push.kind === "event" && push.event.kind === "error"), false);
});

test("never retries after activity or Stop", async () => {
  const activity = [
    { type: "tool_use", id: "tool", name: "site.call_tool", input: {} },
    { type: "tool_result", toolUseId: "tool", content: "done" },
    { type: "text_delta", delta: "I started" },
    { type: "a2ui", message: {} },
    { type: "mcp-ui", toolUseId: "tool", resource: {} },
  ] satisfies import("@jini-ai/protocol").RunAgentPayload[];
  for (const output of [...activity, undefined]) {
    const h = resumeFixture();
    await h.seed();
    await h.start(SECOND);
    if (output) h.emit({ runId: "run-2", event: agentWire(output) });
    else await h.invoke(WORKSPACE_CHAT_IPC.stop, h.sender, { runId: "run-2" });
    refuseResume(h);
    await tick();
    assert.equal(h.calls.startTurn!.length, 2);
    assert.ok(h.sent.some(push => push.kind === "closed"));
  }
});

test("does not retry a resume when its stream attach failed", async () => {
  const h = resumeFixture({ failAttach: true });
  await h.seed();
  await h.start(SECOND);
  refuseResume(h);
  await tick();
  assert.equal(h.calls.startTurn!.length, 2);
});

test("Stop during the retry stops the retried run", async () => {
  const retry = deferred<void>();
  const h = resumeFixture({ retryStarting: retry.promise });
  await h.seed();
  await h.start(SECOND);
  refuseResume(h);
  await tick();
  assert.equal(h.calls.startTurn!.length, 3);
  const stopped = h.invoke(WORKSPACE_CHAT_IPC.stop, h.sender, { runId: "run-2" });
  await tick();
  retry.resolve();
  await stopped;
  assert.deepEqual(h.calls.cancel, [{ runId: "run-3", reason: "Stopped by the operator." }]);
});

test("reattach after a reload finds the retried run", async () => {
  const h = resumeFixture();
  await h.seed();
  await h.start(SECOND);
  refuseResume(h);
  await tick();
  await h.invoke(WORKSPACE_CHAT_IPC.detach, h.sender, { subscriptionId: SECOND.subscriptionId });
  const window = fakeSender();
  await h.invoke(WORKSPACE_CHAT_IPC.reattach, window.sender, { subscriptionId: "new-pane", runId: "run-2" });
  assert.deepEqual(await h.invoke(WORKSPACE_CHAT_IPC.status, window.sender, { runId: "run-2" }),
    { runId: "run-2", state: "running" });
  assert.equal(h.calls.get!.at(-1), "run-3");
  const text = agentWire({ type: "text_delta", delta: "Second answer" });
  const end = runEnd({ status: "succeeded", code: 0, sessionRef: "native-3" });
  h.emit({ runId: "run-3", event: text });
  h.emit({ runId: "run-3", event: end });
  await tick();
  assert.deepEqual(window.sent.flatMap(push => push.kind === "notice" ? [push.message] : []), [RESUME_NOTICE]);
  assert.deepEqual(window.sent.flatMap(push => push.kind === "event" ? [push.event] : []), [text, end]);
  await h.start({
    ...SECOND, subscriptionId: "third", previousAssistantMessageId: "a2", assistantMessageId: "a3",
    latestPrompt: "One more", prompt: SECOND.prompt + "\n\n## assistant\nSecond answer\n\n## user\nOne more",
  });
  assert.equal(lastStart(h).optional.scope.resumeSessionId, "native-3");
});

test("a startup Stop cancels the accepted run even if the pane already detached", async () => {
  const entered = deferred<void>();
  const accept = deferred<void>();
  const h = setup({ startTurn: async () => { entered.resolve(); await accept.promise; } });
  const { sender } = fakeSender();
  const startup = h.invoke(WORKSPACE_CHAT_IPC.start, sender, FIRST);
  await entered.promise;
  await h.invoke(WORKSPACE_CHAT_IPC.detach, sender, { subscriptionId: FIRST.subscriptionId });
  await h.invoke(WORKSPACE_CHAT_IPC.stop, sender, { runId: FIRST.subscriptionId });
  accept.resolve();
  assert.deepEqual(await startup, { runId: "run-1" });
  assert.deepEqual(h.calls.cancel, [{ runId: "run-1", reason: "Stopped by the operator." }]);
});
