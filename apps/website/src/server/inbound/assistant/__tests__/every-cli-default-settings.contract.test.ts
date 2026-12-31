import assert from "node:assert/strict";
import test from "node:test";
import { AGENT_DEFS } from "@jini-ai/agent-runtime";
import { LOCAL_HOST_DEFAULT_PERMISSIONS, planRun, resolveNativeToolPolicy } from "@jini-ai/agent-runtime/native-tool-policy";
import { InMemorySettingsRepo, ensureSettingDefinitions, getEffective } from "@jini-ai/core/settings";
import { ensureExecutionSettingDefinitions } from "#src/assistant/execution-mode-settings";
import { readAssistantCliPermissions } from "#src/assistant/subagent-settings";
import { assistantCliPermissions, resolveAssistantCliPermissions } from "@tovu/contracts/assistant-native-fallbacks";
import { assistantRunPlan, readAssistantRunToolPolicy } from "../assistant-run-tool-policy.js";

async function readFreshInstall() {
  let id = 0;
  const deps = { settingsRepo: new InMemorySettingsRepo(), clock: { nowMs: () => 0 },
    ids: { newId: () => `mcp-default-${++id}` }, ensureSettingDefinitions,
    principals: { findActiveById: async ({ id }: { id: string }) => ({ id }) } };
  await ensureExecutionSettingDefinitions(deps, { systemPrincipalId: "boot" });
  return readAssistantCliPermissions({ ...deps, getEffective, settingsReady: Promise.resolve(),
    workspaceId: "mcp-contract-site", principalId: "owner" });
}

const LOCAL_DEFAULTS = assistantCliPermissions({ enabled: true });

async function snapshot({ def, principalId, saved, env = {} }: {
  def: (typeof AGENT_DEFS)[number]; principalId: string; saved?: boolean; env?: NodeJS.ProcessEnv;
}) {
  return readAssistantRunToolPolicy({
    deps: {
      settingsRepo: new InMemorySettingsRepo(), settingsUiTabsReady: Promise.resolve(),
      workspaceId: "site", ownerPrincipalId: Promise.resolve("owner"),
      getEffective: async () => saved === undefined ? null : ({ value: { ...LOCAL_DEFAULTS,
        capabilities: { ...LOCAL_DEFAULTS.capabilities, userMcp: saved },
        byAgent: { [def.id]: { capabilities: { userMcp: saved } } } },
      sourceLayer: "user", defVersion: 1 }),
    },
    principalId, agentId: def.id, env, getDef: () => def,
  });
}

test("fresh-install defaults keep every owner switch on and omit a personal MCP grant from settings", async () => {
  assert.equal(LOCAL_HOST_DEFAULT_PERMISSIONS.capabilities.userMcp, true, "if the runtime default changes, revisit this contract");
  assert.deepEqual(await readFreshInstall(), { ...LOCAL_HOST_DEFAULT_PERMISSIONS,
    capabilities: { ...LOCAL_HOST_DEFAULT_PERMISSIONS.capabilities, userMcp: false } });
});

test("every registered CLI can run with the default owner permissions, independent of old MCP settings", async () => {
  assert.equal(AGENT_DEFS.length, 28, "Review new CLI definitions against the personal-MCP contract");
  for (const def of AGENT_DEFS) {
    const isolated = planRun({ def, policy: resolveNativeToolPolicy({ def, policy: { nativeCapabilities: { userMcp: false } } }) });
    const loadsOwn = isolated.verdict === "ASK" && isolated.keys.includes("userMcp");
    for (const saved of [undefined, false, true]) {
      const access = await snapshot({ def, principalId: "owner", saved });
      assert.equal(access.nativeCapabilities.userMcp, loadsOwn, def.id);
      assert.deepEqual(assistantRunPlan({ snapshot: access, installed: true }), {
        verdict: "RUN", loadsOwn, bridged: Boolean(def.externalMcpInjection || def.mcpHttp),
      }, def.id);
    }
  }
});

test("a hosted owner cannot run a CLI that needs access to its own servers", async () => {
  const def = AGENT_DEFS.find(def => def.id === "antigravity");
  assert.ok(def);
  const denied = await snapshot({ def, principalId: "owner", saved: true, env: { TOVU_HOSTED: "1" } });
  assert.equal(denied.nativeCapabilities.userMcp, false);
  assert.equal(assistantRunPlan({ snapshot: denied, installed: true }).verdict, "SETUP");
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
