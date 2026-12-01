import assert from "node:assert/strict";
import test from "node:test";
import { loadDesktopHouseRules } from "./desktop-house-rules.ts";

test("packaged desktop reads house rules from the same payload root as its bundled plugins", () => {
  const reads: string[] = [];
  const text = loadDesktopHouseRules({ env: {} }, {
    resourcesPath: "/Applications/Tovu.app/Contents/Resources",
    pathExists: file => file.endsWith("/tovu/dist/content/agent-plugins"),
    readText: file => { reads.push(file); return "Packaged rules\n"; },
    warn: () => assert.fail("the packaged content exists"),
  });
  assert.equal(text, "Packaged rules");
  assert.deepEqual(reads, ["/Applications/Tovu.app/Contents/Resources/tovu/dist/content/agent-plugins/how-tovu-works/house-rules.md"]);
});

test("development desktop honors the plugin loader's composed bundle override", () => {
  const reads: string[] = [];
  const text = loadDesktopHouseRules({ env: { TOVU_BUNDLED_AGENT_PLUGINS_DIR: "/composed" } }, {
    resourcesPath: "/unpackaged-electron", pathExists: () => false,
    readText: file => { reads.push(file); return "Development rules"; },
    warn: () => assert.fail("the composed content exists"),
  });
  assert.equal(text, "Development rules");
  assert.deepEqual(reads, ["/composed/how-tovu-works/house-rules.md"]);
});

test("the shipped block reaches real desktop policy without an injected replacement", async () => {
  const { bindDesktopTurnPolicy } = await import("./desktop-agent-turn-policy.ts");
  const houseRules = loadDesktopHouseRules({ env: {} });
  assert.ok(houseRules);
  const signals = { hosted: false, nativeToolsRestricted: false, labels: [] };
  const policy = bindDesktopTurnPolicy({
    hostEnv: {}, resolveSignals: () => signals, readFullCliAccess: async () => false,
    readLoginShellEnvironment: async () => assert.fail("disabled"),
  });
  for (const agentId of ["claude", "codex", "pi"]) {
    const plan = await policy.plan({ input: { agentId, prompt: "Hi" }, scope: null, signals, workDir: "/work" });
    assert.ok(plan.runOptions.systemPromptOverlay!.startsWith(houseRules + "\n\n"));
    assert.equal(plan.runOptions.systemPromptOverlay!.split(houseRules).length - 1, 1);
  }
});
