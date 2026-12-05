import assert from "node:assert/strict";
import test from "node:test";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createRandomUuidGenerator, createSystemClock } from "@jini-ai/platform/system";
import { buildSitesAdminRegistrations } from "../tool-registrations.js";
import type { SitesAdminToolDeps } from "../deps.js";

function fixture() {
  const writes: unknown[] = [];
  let grant = false;
  const reads: string[] = [];
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const deps: SitesAdminToolDeps = {
    authorize: async () => ({ allowed: true, reason: "matched" }), workspaceId: "ws",
    settingsEnabled: () => true,
    getConfig: async () => ({}),
    validateSettings: ({ input }) => input,
    saveSettings: async ({ input }) => { writes.push(input); return input; },
    lifecycle: async ({ action, id }) => { writes.push(action); return { id }; },
    readTrashTarget: ({ id }) => { reads.push(id); return { id, name: "alpha", displayName: "Alpha", fingerprint: "folder-1" }; },
  };
  const tools = buildSitesAdminRegistrations({ deps, surfaces: { surfaceExchanges, assertChatDeleteAllowed: async () => {
    if (!grant) throw new Error("owner grant is off");
  } } });
  const call = (id: string, input: unknown, { click = true } = {}) => tools.find(tool => tool.descriptor.id === id)!.handler({
    executionId: "e", run: { id: "r" }, principal: { id: "owner" }, input, signal: new AbortController().signal,
  }, { emitSurface: async () => {
    assert.deepEqual(writes, [], "the write must wait for the human click");
    const exchangeId = surfaceExchanges.findTypedAnswerTarget({ principalId: "owner", toolId: id })!;
    const result = surfaceExchanges.deliver({ exchangeId, principalId: "owner", params: { decision: click ? "confirm" : "cancel" } }, { toolId: id });
    assert.equal(result.ok, true);
  } });
  return { call, writes, reads, grant: () => { grant = true; } };
}

test("sites config and home changes ask for approval", async () => {
  for (const [tool, input] of [
    ["sites_update_config", { siteRoots: ["/new/root"] }],
    ["sites_set_home", { path: "/new/home" }],
  ] as const) {
    const f = fixture();
    await f.call(tool, input, { click: false });
    assert.deepEqual(f.writes, []);
    await f.call(tool, input);
    assert.deepEqual(f.writes, [input]);
  }
});

test("site purge requires the owner grant and a human click, and rejects model-supplied confirmation", async () => {
  const f = fixture();
  const id = "alpha--00000000-0000-0000-0000-000000000000";
  const tool = "sites_delete_trashed_site";
  await assert.rejects(f.call(tool, { id, checked: true, confirmed: true }), /checked/);
  await assert.rejects(f.call(tool, { id }), /owner grant is off/);
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.reads, []);
  f.grant();
  await f.call(tool, { id }, { click: false });
  assert.deepEqual(f.writes, []);
  await f.call(tool, { id });
  assert.deepEqual(f.writes, ["delete"]);
});
