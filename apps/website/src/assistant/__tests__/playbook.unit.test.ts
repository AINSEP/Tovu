import assert from "node:assert/strict";
import test from "node:test";
import { PLAYBOOK_MAX_BYTES, PLAYBOOK_PLUGIN_ID, PLAYBOOK_POINTER, omitPlaybook, readPlaybook } from "../playbook.js";

const layout = { root: "/ws", packages: "/ws/packages" };

test("readPlaybook asks the trusted resolver for how-tovu-works in inject mode and returns its guidance", async () => {
  const calls: unknown[] = [];
  const body = "# How Tovu works\nUse Tovu tools first.";
  const result = await readPlaybook({ workspaceLayout: layout, resolve: async (required, optional) => {
    calls.push({ required, optional });
    return { ok: true as const, promptPrefix: body };
  } });
  assert.equal(result, body);
  assert.deepEqual(calls, [{ required: { pluginRefIds: [PLAYBOOK_PLUGIN_ID], workspaceLayout: layout }, optional: { deliveryMode: "inject" } }]);
});

test("readPlaybook falls back to the load pointer, and says why, when the plugin is off, missing, empty or over the cap", async () => {
  const cases = [
    async () => ({ ok: false as const }),
    async () => ({ ok: true as const, promptPrefix: "" }),
    // Jini appends the owner's "User notes", so an owner edit alone can push the playbook over the cap.
    async () => ({ ok: true as const, promptPrefix: "x".repeat(PLAYBOOK_MAX_BYTES + 1) }),
  ];
  const warn = console.warn;
  const warnings: unknown[][] = [];
  console.warn = (...args: unknown[]) => { warnings.push(args); };
  try {
    for (const resolve of cases) assert.equal(await readPlaybook({ workspaceLayout: layout, resolve }), PLAYBOOK_POINTER);
  } finally { console.warn = warn; }
  assert.equal(warnings.length, cases.length, "every fallback is logged, not only a throw");
  assert.equal(await readPlaybook({ workspaceLayout: layout, resolve: async () => ({ ok: true as const, promptPrefix: "x".repeat(PLAYBOOK_MAX_BYTES) }) }), "x".repeat(PLAYBOOK_MAX_BYTES));
});

test("readPlaybook returns the pointer when the resolver throws, so a run never fails on it", async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.equal(await readPlaybook({ workspaceLayout: layout, resolve: async () => { throw new Error("disk gone"); } }), PLAYBOOK_POINTER);
  } finally { console.warn = warn; }
});

test("the pointer names the exact load call for the playbook", () => {
  assert.match(PLAYBOOK_POINTER, /load_agent_plugin\(\{"pluginId":"how-tovu-works"\}\)/);
});

test("omitPlaybook drops the playbook from pin ids and ranked matches, keeping order", () => {
  assert.deepEqual(omitPlaybook({ items: ["ui-ux-design", PLAYBOOK_PLUGIN_ID, "tovu-theme"] }), ["ui-ux-design", "tovu-theme"]);
  const ranked = [{ pluginId: PLAYBOOK_PLUGIN_ID, score: 9 }, { pluginId: "ui-ux-design", score: 3 }];
  assert.deepEqual(omitPlaybook({ items: ranked }), [{ pluginId: "ui-ux-design", score: 3 }]);
});
