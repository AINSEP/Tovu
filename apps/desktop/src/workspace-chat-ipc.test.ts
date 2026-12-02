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

/**
 * The whole fixture. `streamBehaviour` decides what `lifecycle.stream` does for a run: replay some
 * events synchronously, then answer one of Jini's real `StreamSubscribeResult`s, or throw.
 */
function setup({ stream, ready, allowedSender = () => true }: { ready?: Promise<void>; allowedSender?: (input: { sender: EventSink }) => boolean; stream?: (input: { runId: string; onEvent: (event: RunProtocolEvent) => void }, options: { afterCursor: string | null }) => Promise<StreamResult> } = {}) {
  const handlers = new Map<string, Handler>();
  const calls: Record<string, unknown[]> = { startTurn: [], stream: [], cancel: [], get: [], unsubscribe: [], listAgents: [], pick: [], resolve: [] };
  const store = {
    list: () => { calls.list = [true]; return [{ id: "c1", title: "One", messageCount: 0, createdAt: 1, updatedAt: 1 }]; },
    create: () => { calls.create = [true]; return { id: "c2", title: "New", messageCount: 0, createdAt: 2, updatedAt: 2 }; },
    rename: (input: unknown) => { calls.rename = [input]; },
    remove: (input: unknown) => { calls.remove = [input]; },
    loadMessages: (input: unknown) => { calls.loadMessages = [input]; return [{ id: "m1" }]; },
    saveMessage: (input: unknown) => { calls.saveMessage = [input]; },
    appendToolGap: () => undefined,
    listToolGaps: () => [],
  };
  const lifecycle = {
    stream: async (input: { runId: string; onEvent: (event: RunProtocolEvent) => void }, options: { afterCursor: string | null }): Promise<StreamResult> => {
      calls.stream!.push({ runId: input.runId, afterCursor: options.afterCursor });
      if (stream) return stream(input, options);
      return { kind: "ok", unsubscribe: () => { calls.unsubscribe!.push(input.runId); } };
    },
    cancel: async (input: unknown) => { calls.cancel!.push(input); },
    get: async ({ runId }: { runId: string }) => { calls.get!.push(runId); return runId === "known" ? { id: "known", state: "running" } : undefined; },
  };
  const runtime = {
    lifecycle,
    startTurn: async (required: unknown, optional: unknown) => { calls.startTurn!.push({ required, optional }); return { runId: "run-1" }; },
  };
  const deps = {
    ipcMain: { handle: (channel: string, listener: Handler) => { assert.ok(!handlers.has(channel), `duplicate ${channel}`); handlers.set(channel, listener); } },
    runtime: (ready ?? Promise.resolve()).then(() => runtime),
    allowedSender,
    statDirectory: ({ directory }: { directory: string }) => fs.statSync(directory).isDirectory(),
    conversations: store,
    resolveAddressee: ({ siteDir }: { siteDir: string }, _options = {}) => { calls.resolve!.push(siteDir); return siteDir === "/tracked" ? { siteDir, name: "Tracked" } : null; },
    listAgents: async (required: { rescan: boolean }) => { calls.listAgents!.push(required); return []; },
    pickDirectory: async (_required: Record<string, never> = {}, { currentDirectory }: { currentDirectory?: string } = {}) => { calls.pick!.push(currentDirectory); return "/picked"; },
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
    [WORKING_DIRECTORY_IPC.pick, "/current"], [WORKING_DIRECTORY_IPC.recent],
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
    extraAllowedDirs: ["/etc"], cwd: "/etc",
  });

  assert.deepEqual(minimal, { runId: "run-1" });
  assert.deepEqual(full, { runId: "run-1" });
  assert.deepEqual(calls.startTurn, [
    { required: { prompt: "hi", agentId: "claude" }, optional: { scope: null } },
    { required: { prompt: "hi", agentId: "claude" },
      optional: { conversationId: "c1", model: "haiku", reasoning: "low", scope: { siteDir: "/tracked", name: "Tracked" } } },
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
    async () => { throw new Error("lifecycle crashed"); },
    async () => ({ kind: "ok", unsubscribe: () => undefined }),
  ];
  const { invoke, calls, activeSubscriptions } = setup({ stream: () => outcomes.shift()!() });
  const { sender, sent } = fakeSender();

  await invoke(WORKSPACE_CHAT_IPC.reattach, sender, { subscriptionId: "gap", runId: "r1", afterCursor: "c3" });
  await invoke(WORKSPACE_CHAT_IPC.reattach, sender, { subscriptionId: "lost", runId: "r2" });
  await invoke(WORKSPACE_CHAT_IPC.reattach, sender, { subscriptionId: "bad-cursor", runId: "r3", afterCursor: "zz" });
  await invoke(WORKSPACE_CHAT_IPC.reattach, sender, { subscriptionId: "broken", runId: "r4" });
  await invoke(WORKSPACE_CHAT_IPC.reattach, sender, { subscriptionId: "live", runId: "r5" });

  assert.deepEqual(calls.stream, [
    { runId: "r1", afterCursor: "c3" },
    { runId: "r2", afterCursor: null },
    { runId: "r3", afterCursor: "zz" },
    { runId: "r4", afterCursor: null },
    { runId: "r5", afterCursor: null },
  ]);
  assert.deepEqual(sent, [
    { subscriptionId: "gap", kind: "closed", reason: "replay-gap" },
    { subscriptionId: "lost", kind: "closed", reason: "unknown-run" },
    { subscriptionId: "bad-cursor", kind: "closed", reason: "replay-gap" },
    { subscriptionId: "broken", kind: "closed", reason: "unknown-run" },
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

test("only the owning sender can detach; neither sender can replace an active subscription", async () => {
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
  for (const { sender } of [first, second]) {
    await assert.rejects(async () => invoke(WORKSPACE_CHAT_IPC.reattach, sender, { subscriptionId: "s1", runId: "other" }), /subscription ID is already in use/);
    await assert.rejects(async () => invoke(WORKSPACE_CHAT_IPC.start, sender, { subscriptionId: "s1", prompt: "hi", agentId: "claude" }), /subscription ID is already in use/);
  }
  assert.deepEqual(calls.startTurn, []);
  assert.deepEqual(calls.stream, [{ runId: "first", afterCursor: null }]);
  assert.deepEqual(released, []);
  events[0]!(ev("text"));
  assert.deepEqual(first.sent, [{ kind: "event", subscriptionId: "s1", event: ev("text") }]);
  assert.deepEqual(second.sent, []);
  await invoke(WORKSPACE_CHAT_IPC.detach, first.sender, { subscriptionId: "s1" });
  assert.deepEqual(released, ["first"]);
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

for (const failure of [{ label: "Error", value: new Error("frame disappeared") }, { label: "non-Error", value: "frame disappeared" }]) {
  test(`a send failure (${failure.label}) releases the live stream and permits subscription ID reuse`, async () => {
    const listeners = new Map<string, Set<(event: RunProtocolEvent) => void>>();
    const released: string[] = [];
    const attempts: { channel: string; message: WorkspaceChatEventMessage }[] = [];
    const { invoke, calls, activeSubscriptions } = setup({ stream: async ({ runId, onEvent }) => {
      const callbacks = listeners.get(runId) ?? new Set<(event: RunProtocolEvent) => void>();
      callbacks.add(onEvent);
      listeners.set(runId, callbacks);
      return { kind: "ok", unsubscribe: () => {
        released.push(runId);
        callbacks.delete(onEvent);
        if (callbacks.size === 0) listeners.delete(runId);
      } };
    } });
    const brokenSender: EventSink = {
      isDestroyed: () => false,
      // Electron can lose the frame after admission succeeds but before send returns.
      send: (channel, message) => { attempts.push({ channel, message }); throw failure.value; },
    };
    await invoke(WORKSPACE_CHAT_IPC.reattach, brokenSender, { subscriptionId: "s-send", runId: "broken" });
    assert.deepEqual([...listeners.keys()], ["broken"]);
    assert.equal(activeSubscriptions(), 1);

    for (const onEvent of listeners.get("broken")!) onEvent(ev("text"));

    assert.deepEqual(attempts, [{ channel: "workspace:chat:event", message: { subscriptionId: "s-send", kind: "event", event: ev("text") } }]);
    assert.deepEqual(released, ["broken"]);
    assert.deepEqual([...listeners.keys()], []);
    assert.equal(activeSubscriptions(), 0);
    const replacement = fakeSender();
    await invoke(WORKSPACE_CHAT_IPC.reattach, replacement.sender, { subscriptionId: "s-send", runId: "replacement", afterCursor: "c9" });
    assert.deepEqual(calls.stream, [{ runId: "broken", afterCursor: null }, { runId: "replacement", afterCursor: "c9" }]);
    assert.deepEqual([...listeners.keys()], ["replacement"]);
    for (const onEvent of listeners.get("replacement")!) onEvent(ev("text"));
    assert.deepEqual(replacement.sent, [{ subscriptionId: "s-send", kind: "event", event: ev("text") }]);
    await invoke(WORKSPACE_CHAT_IPC.detach, replacement.sender, { subscriptionId: "s-send" });
    assert.deepEqual(released, ["broken", "replacement"]);
    assert.deepEqual([...listeners.keys()], []);
    assert.equal(activeSubscriptions(), 0);
  });
}

test("a send failure during synchronous replay releases the handle returned after closure", async () => {
  const released: string[] = [];
  const attempts: { channel: string; message: WorkspaceChatEventMessage }[] = [];
  const { invoke, calls, activeSubscriptions } = setup({ stream: async ({ runId, onEvent }) => {
    onEvent(ev("end"));
    return { kind: "ok", unsubscribe: () => { released.push(runId); } };
  } });
  const sender: EventSink = {
    isDestroyed: () => false,
    send: (channel, message) => { attempts.push({ channel, message }); throw new Error("replay frame disappeared"); },
  };

  await invoke(WORKSPACE_CHAT_IPC.reattach, sender, { subscriptionId: "s-replay", runId: "finished", afterCursor: "c8" });

  assert.deepEqual(attempts, [{ channel: "workspace:chat:event", message: { subscriptionId: "s-replay", kind: "event", event: ev("end") } }]);
  assert.deepEqual(calls.stream, [{ runId: "finished", afterCursor: "c8" }]);
  assert.deepEqual(released, ["finished"]);
  assert.equal(activeSubscriptions(), 0);
  await invoke(WORKSPACE_CHAT_IPC.detach, sender, { subscriptionId: "s-replay" });
  assert.deepEqual(released, ["finished"], "a second detach cannot release the late handle twice");
});

for (const channel of [WORKSPACE_CHAT_IPC.start, WORKSPACE_CHAT_IPC.reattach]) {
  test(`detach before runtime readiness prevents ${channel} from opening a stream`, async () => {
    const ready = deferred<void>();
    const { invoke, calls, activeSubscriptions } = setup({ ready: ready.promise });
    const { sender, sent } = fakeSender();
    const input = channel === WORKSPACE_CHAT_IPC.start
      ? { subscriptionId: "s-boot", prompt: "queued prompt", agentId: "claude" }
      : { subscriptionId: "s-boot", runId: "queued-run", afterCursor: "c4" };
    const waiting = invoke(channel, sender, input);
    assert.equal(activeSubscriptions(), 1);
    assert.deepEqual(calls.stream, []);

    await invoke(WORKSPACE_CHAT_IPC.detach, sender, { subscriptionId: "s-boot" });
    assert.equal(activeSubscriptions(), 0);
    ready.resolve(undefined);
    const result = await waiting;

    assert.deepEqual(result, channel === WORKSPACE_CHAT_IPC.start ? { runId: "run-1" } : undefined);
    // Detach drops the renderer subscription; cancelling a turn is the separate stop contract.
    assert.deepEqual(calls.startTurn, channel === WORKSPACE_CHAT_IPC.start
      ? [{ required: { prompt: "queued prompt", agentId: "claude" }, optional: { scope: null } }] : []);
    assert.deepEqual(calls.stream, []);
    assert.deepEqual(calls.unsubscribe, []);
    assert.deepEqual(calls.cancel, []);
    assert.deepEqual(sent, []);
    await invoke(WORKSPACE_CHAT_IPC.reattach, sender, { subscriptionId: "s-boot", runId: "replacement", afterCursor: "c9" });
    assert.deepEqual(calls.stream, [{ runId: "replacement", afterCursor: "c9" }]);
    assert.equal(activeSubscriptions(), 1);
    await invoke(WORKSPACE_CHAT_IPC.detach, sender, { subscriptionId: "s-boot" });
    assert.deepEqual(calls.unsubscribe, ["replacement"]);
    assert.equal(activeSubscriptions(), 0);
  });
}

for (const failure of [{ label: "Error", value: new Error("bind failed") }, { label: "non-Error", value: "bind failed" }]) {
  test(`a runtime ${failure.label} rejection stays offline and releases failed start and reattach reservations`, async () => {
    const { invoke, calls, activeSubscriptions } = setup({ ready: Promise.reject(failure.value) });
    const { sender, sent } = fakeSender();
    const requests: [string, unknown][] = [
      [WORKSPACE_CHAT_IPC.start, { subscriptionId: "s-offline", prompt: "hi", agentId: "claude" }],
      [WORKSPACE_CHAT_IPC.reattach, { subscriptionId: "s-offline", runId: "known" }],
      [WORKSPACE_CHAT_IPC.start, { subscriptionId: "s-offline", prompt: "retry", agentId: "claude" }],
      [WORKSPACE_CHAT_IPC.stop, { runId: "known" }],
      [WORKSPACE_CHAT_IPC.status, { runId: "known" }],
    ];

    for (const [channel, input] of requests) {
      await assert.rejects(async () => invoke(channel, sender, input), (error: unknown) => {
        assert(error instanceof Error);
        assert.equal(error.message, "The desktop assistant is offline.");
        return true;
      });
      assert.equal(activeSubscriptions(), 0);
    }

    assert.equal(await invoke(AGENT_INVENTORY_IPC.daemonOnline, sender), false);
    assert.deepEqual(calls, { startTurn: [], stream: [], cancel: [], get: [], unsubscribe: [], listAgents: [], pick: [], resolve: [] });
    assert.deepEqual(sent, []);
  });
}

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

test("working directory: pick delegates, recent is empty, exists/normalize accept only a real directory", async () => {
  const { invoke, calls } = setup();
  const { sender } = fakeSender();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-chat-ipc-wd-"));
  const file = path.join(dir, "file.txt");
  fs.writeFileSync(file, "x");

  assert.equal(await invoke(WORKING_DIRECTORY_IPC.pick, sender, "/current"), "/picked");
  assert.deepEqual(calls.pick, ["/current"]);
  assert.deepEqual(await invoke(WORKING_DIRECTORY_IPC.recent, sender), []);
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
