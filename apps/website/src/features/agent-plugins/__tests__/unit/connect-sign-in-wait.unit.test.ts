import assert from "node:assert/strict";
import test from "node:test";
import { getEventListeners } from "node:events";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import type { AgentPluginConnectResult } from "@jini-ai/agent-plugins/connect";
import { waitAtAgentPluginSignInCard } from "../../connect-sign-in-wait.js";

function signInFixture(_required: Record<string, never>, _optional = {}) {
  const timers = new Set<() => void>();
  const surfaceExchanges = createSurfaceExchangeStore({
    clock: { nowMs: () => 0 }, idGenerator: { newId: () => "sign-in-1" }, defaultChannel: "mcp-ui",
    scheduler: { schedule: ({ callback }) => { timers.add(callback); return () => { timers.delete(callback); }; } },
  });
  const controller = new AbortController();
  const required = { surfaces: { surfaceExchanges },
    ctx: { executionId: "execution", principal: { id: "owner" }, run: { id: "run" }, input: {}, signal: controller.signal },
    pluginId: "office", pluginDisplayName: "Office",
  };
  return { required, surfaceExchanges, timers, controller };
}

test("Skip returns Tovu's complete continuation guidance and cancels only the connection watcher", async () => {
  const f = signInFixture({});
  const emissions: string[] = [];
  const channels: unknown[] = [];
  let watcher: AbortSignal | undefined;
  let cancelledBeforeConnectReturned = false;
  const result = await waitAtAgentPluginSignInCard({ ...f.required, connect: async ({ signal, showSignIn }) => {
    watcher = signal;
    await showSignIn({ signInUrl: "https://office.example/sign-in" });
    cancelledBeforeConnectReturned = signal.aborted;
    return { status: "waiting-for-sign-in", connectionRef: "office-account" };
  } }, { emitSurface: async emission => {
    channels.push(emission.channel);
    const html = (emission.payload.resource as { resource: { text: string } }).resource.text;
    emissions.push(html);
    if (emissions.length === 1) {
      assert.deepEqual(f.surfaceExchanges.deliver({ exchangeId: "sign-in-1", principalId: "owner", params: { __dismissed: true } }, {
        toolId: "agent_plugin_connect", channel: "mcp-ui",
      }), { ok: true });
    }
  } });
  assert.deepEqual(result, { status: "not-connected", reason: "cancelled",
    next: "The person skipped this sign-in. Continue without this plugin; do not ask them to sign in again unless they request it." });
  assert.ok(watcher);
  assert.equal(watcher.aborted, true);
  assert.equal(cancelledBeforeConnectReturned, true);
  assert.equal(f.controller.signal.aborted, false);
  assert.equal(emissions.length, 2);
  assert.deepEqual(channels, ["mcp-ui", "mcp-ui"]);
  assert.match(emissions[1]!, /Sign-in skipped/);
  assert.equal(f.surfaceExchanges.size(), 0);
  assert.equal(f.timers.size, 0);
  assert.equal(getEventListeners(f.controller.signal, "abort").length, 0);
});

test("a completed sign-in returns the connection owner's result and replaces the waiting card", async () => {
  const f = signInFixture({});
  const connected: AgentPluginConnectResult = { status: "connected", connectionRef: "office-account", note: "Ready for use" };
  const emissions: Array<{ uri: string; html: string }> = [];
  const result = await waitAtAgentPluginSignInCard({ ...f.required, connect: async ({ showSignIn }) => {
    await showSignIn({ signInUrl: "https://office.example/sign-in" });
    return connected;
  } }, { emitSurface: async emission => {
    const resource = emission.payload.resource as { resource: { uri: string; text: string } };
    emissions.push({ uri: resource.resource.uri, html: resource.resource.text });
  } });
  assert.equal(result, connected);
  assert.deepEqual(emissions.map(emission => emission.uri), ["ui://tovu/agent-plugins-connect/office", "ui://tovu/agent-plugins-connect/office"]);
  assert.match(emissions[0]!.html, /Sign in to Office/);
  assert.match(emissions[1]!.html, /Office connected/);
  assert.doesNotMatch(emissions[1]!.html, /data-mcpui-action="open-link"/);
  assert.equal(f.surfaceExchanges.size(), 0);
  assert.equal(f.timers.size, 0);
  assert.equal(getEventListeners(f.controller.signal, "abort").length, 0);
});

test("a sign-in needing an emitter reports the host's exact interactive-channel error and opens no exchange", async () => {
  const f = signInFixture({});
  await assert.rejects(waitAtAgentPluginSignInCard({ ...f.required, connect: async ({ showSignIn }) => {
    await showSignIn({ signInUrl: "https://office.example/sign-in" });
    return { status: "connected" };
  } }), { name: "Error", message: "agent_plugin_connect: this execution context has no interactive channel (no emitSurface), so no sign-in card can be shown." });
  assert.equal(f.surfaceExchanges.size(), 0);
  assert.equal(f.timers.size, 0);
  assert.equal(getEventListeners(f.controller.signal, "abort").length, 0);
});

test("a pre-aborted run never starts a connection or emits a sign-in card", async () => {
  const f = signInFixture({});
  const stopped = new Error("run was cancelled before sign-in");
  f.controller.abort(stopped);
  let connects = 0;
  let emissions = 0;
  await assert.rejects(waitAtAgentPluginSignInCard({ ...f.required, connect: async () => {
    connects += 1;
    return { status: "connected" };
  } }, { emitSurface: async () => { emissions += 1; } }), error => error === stopped);
  assert.equal(connects, 0);
  assert.equal(emissions, 0);
  assert.equal(f.surfaceExchanges.size(), 0);
  assert.equal(f.timers.size, 0);
  assert.equal(getEventListeners(f.controller.signal, "abort").length, 0);
});

test("a connection failure after showing sign-in preserves the error and releases the card exchange", async () => {
  const f = signInFixture({});
  const failure = new Error("office provider disconnected");
  const cards: string[] = [];
  await assert.rejects(waitAtAgentPluginSignInCard({ ...f.required, connect: async ({ showSignIn }) => {
    await showSignIn({ signInUrl: "https://office.example/sign-in" });
    throw failure;
  } }, { emitSurface: async emission => {
    cards.push((emission.payload.resource as { resource: { text: string } }).resource.text);
  } }), error => error === failure);
  assert.equal(cards.length, 1);
  assert.match(cards[0]!, /Sign in to Office/);
  assert.equal(f.surfaceExchanges.size(), 0);
  assert.equal(f.timers.size, 0);
  assert.equal(getEventListeners(f.controller.signal, "abort").length, 0);
});

test("aborting an open sign-in cancels its watcher, preserves the abort reason and releases the exchange", async () => {
  const f = signInFixture({});
  const stopped = new Error("run cancelled while sign-in was open");
  let watcher: AbortSignal | undefined;
  let abortedWhileCardOpen = false;
  let emissions = 0;
  await assert.rejects(waitAtAgentPluginSignInCard({ ...f.required, connect: async ({ signal, showSignIn }) => {
    watcher = signal;
    await showSignIn({ signInUrl: "https://office.example/sign-in" });
    f.controller.signal.throwIfAborted();
    return { status: "connected" };
  } }, { emitSurface: async () => {
    emissions += 1;
    f.controller.abort(stopped);
    assert.ok(watcher);
    abortedWhileCardOpen = watcher.aborted;
  } }), error => error === stopped);
  assert.ok(watcher);
  assert.equal(watcher.aborted, true);
  assert.equal(abortedWhileCardOpen, true);
  assert.equal(emissions, 1);
  assert.equal(f.surfaceExchanges.size(), 0);
  assert.equal(f.timers.size, 0);
  assert.equal(getEventListeners(f.controller.signal, "abort").length, 0);
});
