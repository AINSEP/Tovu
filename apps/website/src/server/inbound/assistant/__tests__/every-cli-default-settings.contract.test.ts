/** Every registered CLI gets a launch decision from the actual fresh-install settings.
 * Owner 2026-12-30: the site assistant never loads the MCP servers set up in a person's own CLI.
 * A CLI either runs with them shut out, or Tovu refuses it before launch; nothing can turn them on.
 * Live isolation proof is deliberately separate from this deterministic contract.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { AGENT_DEFS } from "@jini-ai/agent-runtime";
import { LOCAL_HOST_DEFAULT_PERMISSIONS, planRun, resolveNativeToolPolicy } from "@jini-ai/agent-runtime/native-tool-policy";
import { InMemorySettingsRepo, ensureSettingDefinitions, getEffective } from "@jini-ai/core/settings";
import { ensureExecutionSettingDefinitions } from "#src/assistant/execution-mode-settings";
import { readAssistantCliPermissions } from "#src/assistant/subagent-settings";
import { assistantCliPermissions, resolveAssistantCliPermissions } from "@tovu/contracts/assistant-native-fallbacks";
import { patchCliPermissionLayer } from "#src/assistant/cli-permission-layer";
import { assistantRunPlan } from "../assistant-run-tool-policy.js";

async function readFreshInstall() {
  let id = 0;
  const deps = { settingsRepo: new InMemorySettingsRepo(), clock: { nowMs: () => 0 },
    ids: { newId: () => `mcp-default-${++id}` }, ensureSettingDefinitions,
    principals: { findActiveById: async ({ id }: { id: string }) => ({ id }) } };
  await ensureExecutionSettingDefinitions(deps, { systemPrincipalId: "boot" });
  return readAssistantCliPermissions({ ...deps, getEffective, settingsReady: Promise.resolve(),
    workspaceId: "mcp-contract-site", principalId: "owner" });
}

/** One stored owner snapshot, read through the real parser with a fake effective-setting port. */
function readStored(value: Record<string, unknown>) {
  return readAssistantCliPermissions({ settingsRepo: {} as never, settingsReady: Promise.resolve(), workspaceId: "site", principalId: "owner",
    getEffective: async () => ({ value: value as never, sourceLayer: "user", defVersion: 1 }) });
}
// A site saved before 2026-12-30 with personal MCP servers on, at site level and for every agent.
const SAVED_ON = { enabled: true, capabilities: { ...assistantCliPermissions({ enabled: true }).capabilities, userMcp: true },
  byAgent: Object.fromEntries(AGENT_DEFS.map(def => [def.id, { capabilities: { userMcp: true } }])) };
// CLIs the runtime can keep away from personal MCP servers: per-run isolation flags (Claude Code, Codex)
// or no MCP client at all (Aider, Pi). Every other registered CLI is refused before launch.
const RUNS_ISOLATED = ["claude", "codex"];
const RUNS_WITHOUT_MCP = ["aider", "pi"];

type Settings = Awaited<ReturnType<typeof readFreshInstall>>;
/** Tovu's own launch decision for one CLI under the owner's effective settings. */
function plan(settings: Settings, def: (typeof AGENT_DEFS)[number]) {
  const effective = resolveAssistantCliPermissions({ isOwner: true, env: {}, settings, agentId: def.id });
  const policy = resolveNativeToolPolicy({ def, policy: { nativeToolAccess: effective.enabled, nativeCapabilities: effective.capabilities } });
  const snapshot = { isOwner: true, def, settings, effective, policy, nativeCapabilities: effective.capabilities, lock: undefined, settingsSource: "site" as const };
  return { effective, result: assistantRunPlan({ snapshot, installed: true, auth: "unknown" }) };
}

test("fresh-install defaults keep every owner switch on and personal MCP servers off, unlike the runtime's own default", async () => {
  assert.equal(LOCAL_HOST_DEFAULT_PERMISSIONS.capabilities.userMcp, true, "if the runtime default changes, revisit this contract");
  assert.deepEqual(await readFreshInstall(), { ...LOCAL_HOST_DEFAULT_PERMISSIONS,
    capabilities: { ...LOCAL_HOST_DEFAULT_PERMISSIONS.capabilities, userMcp: false } });
});

test("all 28 registered CLIs either run without personal MCP servers or are refused, whatever was saved", async t => {
  assert.equal(AGENT_DEFS.length, 28, "Review new CLI definitions against the personal-MCP contract");
  for (const [name, settings] of [["fresh", await readFreshInstall()], ["saved on", await readStored(SAVED_ON)]] as const) {
    for (const def of AGENT_DEFS) {
      const { effective, result } = plan(settings, def);
      assert.equal(effective.capabilities.userMcp, false, `${name} ${def.id}`);
      if (result.verdict === "RUN") assert.equal(result.loadsOwn, false, `${name} ${def.id} must not load its own MCP servers`);
      if (result.verdict === "ASK") assert.ok(!result.keys.includes("userMcp"), `${name} ${def.id} must never offer personal MCP`);
      if (RUNS_ISOLATED.includes(def.id)) assert.deepEqual(result, { verdict: "RUN", loadsOwn: false, bridged: true }, `${name} ${def.id}`);
      else if (RUNS_WITHOUT_MCP.includes(def.id)) assert.deepEqual(result, { verdict: "RUN", loadsOwn: false, bridged: false }, `${name} ${def.id}`);
      else assert.ok(result.verdict === "SETUP" && result.reason === "personal_mcp", `${name} ${def.id} is refused`);
      t.diagnostic(`${name} ${def.id}: ${result.verdict}${result.verdict === "SETUP" ? ` ${result.reason}` : ""}`);
    }
  }
});

test("a CLI that cannot be kept away from personal MCP servers is refused, not offered a consent card", async () => {
  const settings = await readFreshInstall();
  for (const id of ["antigravity", "opencode", "kimi"]) {
    const def = AGENT_DEFS.find(item => item.id === id)!;
    const { result } = plan(settings, def);
    assert.equal(result.verdict, "SETUP", id);
    assert.equal(result.verdict === "SETUP" && result.reason, "personal_mcp", id);
    // The bare runtime plan would have asked for consent; Tovu turns that into a refusal.
    const effective = resolveAssistantCliPermissions({ isOwner: true, env: {}, settings, agentId: id });
    const bare = planRun({ def, policy: { nativeToolAccess: effective.enabled, nativeCapabilities: effective.capabilities }, host: { installed: true, auth: "unknown" } });
    assert.ok(bare.verdict === "ASK" && bare.keys.includes("userMcp"), id);
  }
});

test("turning personal MCP off at agent level, from an older save, changes nothing: it is already off", async () => {
  for (const def of AGENT_DEFS.filter(item => RUNS_ISOLATED.includes(item.id))) {
    const agentOff = patchCliPermissionLayer({ raw: SAVED_ON, defaults: assistantCliPermissions({ enabled: true }), agentId: def.id, capabilities: { userMcp: false } });
    assert.deepEqual(plan(await readStored(agentOff), def).result, { verdict: "RUN", loadsOwn: false, bridged: true });
  }
});

test("host restrictions override per-agent grants and never offer Allow", async () => {
  const settings = await readFreshInstall();
  settings.byAgent = { antigravity: { enabled: true, capabilities: { userMcp: true } } };
  const def = AGENT_DEFS.find(def => def.id === "antigravity")!;
  for (const [isOwner, env, locked] of [[false, {}, "not_owner"], [true, { TOVU_HOSTED: "1" }, "hosted"]] as const) {
    const effective = resolveAssistantCliPermissions({ isOwner, env, settings, agentId: def.id });
    assert.ok(Object.values(effective.capabilities).every(value => value === false));
    assert.equal(planRun({ def, policy: { nativeToolAccess: effective.enabled, nativeCapabilities: effective.capabilities },
      host: { installed: true, auth: "unknown", locked } }).verdict, "SETUP");
  }
});
