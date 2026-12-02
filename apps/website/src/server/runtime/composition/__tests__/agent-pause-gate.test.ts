/**
 * @file The assistant switch's resume hold (owner decision 11-23, H4): while the admin assistant is
 * off, agent-created work is held; turning it back on does NOT resume that work by itself, only an
 * approved resume card does. Pinned on memory, SQLite and PGlite; SQL holds must survive a restart
 * (the switch is an env var, so "turning it back on" IS a restart).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { eachDialect } from "#src/platform/db/kernel/__tests__/dialect-matrix";
import { createAgentPauseGate, sqlAgentPauseHoldStore, type AgentPauseHoldStore } from "../agent-pause-gate.js";
import { createMemoryAgentPauseHoldStore } from "./fixtures/memory-agent-pause-hold-store.js";
import type { HumanConfirmOutcome } from "@jini-ai/daemon/surface-exchanges/human-confirm";

const clock = { nowIso: () => "2026-11-24T00:00:00.000Z" };
const gateOn = (store: AgentPauseHoldStore, assistantEnabled: boolean) =>
  createAgentPauseGate({ store, workspaceId: "w", assistantEnabled: () => assistantEnabled, clock });
const answering = (outcome: HumanConfirmOutcome) => {
  const calls: number[] = [];
  return { calls, confirm: async () => { calls.push(1); return outcome; } };
};

const adapters = [
  { name: "memory", make: createMemoryAgentPauseHoldStore },
  ...eachDialect({ tables: ["agent_pause_holds"], make: db => sqlAgentPauseHoldStore({ kernel: db as KyselyKernel<unknown> }) }),
];

for (const adapter of adapters) {
  test(`[${adapter.name}] switch off holds agent work; back on stays held until an approved resume`, async () => {
    const store = adapter.make();
    assert.equal(await gateOn(store, false).isAgentWorkAllowed(), false);
    assert.equal(await store.heldSince({ workspaceId: "w" }), clock.nowIso(), "the hold store records when the switch was off");

    const restarted = gateOn(store, true);
    assert.equal(await restarted.isAgentWorkAllowed(), false, "turning the assistant back on resumes nothing silently");

    const declined = answering({ confirmed: false, reason: "declined" });
    assert.deepEqual(await restarted.resume({ confirm: declined.confirm }), { resumed: false, reason: "declined" });
    assert.equal(await restarted.isAgentWorkAllowed(), false, "a declined card leaves the work paused");

    const approved = answering({ confirmed: true });
    assert.deepEqual(await restarted.resume({ confirm: approved.confirm }), { resumed: true });
    assert.equal(approved.calls.length, 1);
    assert.equal(await gateOn(store, true).isAgentWorkAllowed(), true, "an approved resume survives a restart");
  });

  test(`[${adapter.name}] resume is refused while the switch is still off, without showing a card`, async () => {
    const store = adapter.make();
    const off = gateOn(store, false);
    await off.isAgentWorkAllowed();
    const card = answering({ confirmed: true });
    assert.deepEqual(await off.resume({ confirm: card.confirm }), { resumed: false, reason: "assistant-off" });
    assert.equal(card.calls.length, 0);
    assert.equal(await gateOn(store, true).isAgentWorkAllowed(), false);
  });

  test(`[${adapter.name}] an assistant that was never off holds nothing and has nothing to resume`, async () => {
    const store = adapter.make();
    const on = gateOn(store, true);
    assert.equal(await on.isAgentWorkAllowed(), true);
    const card = answering({ confirmed: true });
    assert.deepEqual(await on.resume({ confirm: card.confirm }), { resumed: false, reason: "not-held" });
    assert.equal(card.calls.length, 0);
    assert.equal(await store.heldSince({ workspaceId: "w" }), null);
  });

  test(`[${adapter.name}] approved resume releases only its workspace and a later pause starts a fresh hold`, async () => {
    const store = adapter.make();
    await store.hold({ workspaceId: "w", sinceIso: "2026-11-24T01:00:00.000Z" });
    await store.hold({ workspaceId: "other", sinceIso: "2026-11-24T02:00:00.000Z" });
    const on = gateOn(store, true);
    const other = createAgentPauseGate({ store, workspaceId: "other", assistantEnabled: () => true, clock });
    assert.equal(await on.isAgentWorkAllowed(), false);
    assert.equal(await other.isAgentWorkAllowed(), false);

    const approved = answering({ confirmed: true });
    assert.deepEqual(await on.resume({ confirm: approved.confirm }), { resumed: true });
    assert.equal(approved.calls.length, 1);
    assert.equal(await store.heldSince({ workspaceId: "w" }), null);
    assert.equal(await on.isAgentWorkAllowed(), true);
    assert.equal(await store.heldSince({ workspaceId: "other" }), "2026-11-24T02:00:00.000Z");
    assert.equal(await other.isAgentWorkAllowed(), false);

    const offAgain = createAgentPauseGate({ store, workspaceId: "w", assistantEnabled: () => false,
      clock: { nowIso: () => "2026-11-25T03:00:00.000Z" } });
    await offAgain.recordSwitchState();
    assert.equal(await store.heldSince({ workspaceId: "w" }), "2026-11-25T03:00:00.000Z");
    assert.equal(await on.isAgentWorkAllowed(), false);
    assert.equal(await store.heldSince({ workspaceId: "other" }), "2026-11-24T02:00:00.000Z");
    assert.equal(await other.isAgentWorkAllowed(), false);
  });
}

test("an off boot records the first hold before any worker checks, without touching another workspace", async () => {
  const store = createMemoryAgentPauseHoldStore();
  const bind = (workspaceId: string, enabled: boolean, nowIso: string) =>
    createAgentPauseGate({ store, workspaceId, assistantEnabled: () => enabled, clock: { nowIso: () => nowIso } });
  assert.equal(await store.heldSince({ workspaceId: "editorial" }), null);
  await bind("editorial", false, "2026-11-24T06:00:00.000Z").recordSwitchState();
  assert.equal(await store.heldSince({ workspaceId: "editorial" }), "2026-11-24T06:00:00.000Z");
  await bind("editorial", false, "2026-11-25T06:00:00.000Z").recordSwitchState();
  await bind("storefront", true, "2026-11-25T06:00:00.000Z").recordSwitchState();
  assert.equal(await store.heldSince({ workspaceId: "editorial" }), "2026-11-24T06:00:00.000Z");
  assert.equal(await bind("storefront", true, "2026-11-25T06:00:00.000Z").isAgentWorkAllowed(), true);
  assert.equal(await bind("editorial", true, "2026-11-25T06:00:00.000Z").isAgentWorkAllowed(), false);
});
