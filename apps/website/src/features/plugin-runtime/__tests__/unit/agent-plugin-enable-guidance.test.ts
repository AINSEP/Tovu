import assert from "node:assert/strict";
import Ajv from "ajv";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { processComposedBundledSourceRootSync } from "../../../agent-plugins/__tests__/fixtures/bundled-source-root.js";

import { agentPluginOverlaysDir } from "../../../agent-plugins/host-overlays-dir.js";
import { FS_ROOT_DESCRIPTORS } from "../../../fs-files/layout.js";
import { pluginAgentToolCatalog } from "../../plugin-host-copy.js";

/**
 * @file Guards agent-facing guidance against telling the model that no tool can enable an Agent
 * Plugin. `plugins_set_enabled` has covered the Agent Plugin family (`family: "agent-plugin"`) since
 * 2026-09-09, behind a human confirmation dialog — but guidance written without checking kept saying
 * the admin screen was the only way, so a model following it never offers the tool that exists.
 *
 * The first test pins the premise against the real catalog; if the Agent Plugin family is ever
 * removed from `plugins_set_enabled`, it fails, and the other two must be revisited with it rather
 * than left asserting guidance about a tool that no longer does this.
 */

// Guidance belongs to the whole shipped bundle, including selected Jini plugin packages.
const AGENT_PLUGINS_ROOT = processComposedBundledSourceRootSync();

/** Phrasings of "no tool can enable an Agent Plugin" found in shipped guidance. */
const CANNOT_ENABLE_CLAIMS = [
  /no tool call (?:that )?enables an agent plugin/i,
  /no assistant tool wraps/i,
  /must be enabled, and you cannot do it/i,
];

function claimsIn(text: string): string[] {
  return CANNOT_ENABLE_CLAIMS.filter((claim) => claim.test(text)).map((claim) => claim.source);
}

test("the guidance scanner reports every known forbidden enablement claim", () => {
  // Positive controls keep clean shipped guidance from hiding a detector that matches nothing.
  const cases: ReadonlyArray<{ text: string; expected: string[] }> = [
    { text: "No tool call enables an Agent Plugin.", expected: ["no tool call (?:that )?enables an agent plugin"] },
    { text: "NO TOOL CALL THAT ENABLES AN AGENT PLUGIN exists.", expected: ["no tool call (?:that )?enables an agent plugin"] },
    { text: "No assistant tool wraps this operation.", expected: ["no assistant tool wraps"] },
    { text: "It must be enabled, and you cannot do it from chat.", expected: ["must be enabled, and you cannot do it"] },
    {
      text: "No tool call enables an Agent Plugin. No assistant tool wraps it. It must be enabled, and you cannot do it.",
      expected: ["no tool call (?:that )?enables an agent plugin", "no assistant tool wraps", "must be enabled, and you cannot do it"],
    },
  ];
  for (const { text, expected } of cases) {
    assert.deepEqual(claimsIn(text), expected, text);
  }
});

test("the guidance scanner gives repeatable diagnostics and accepts confirmed enablement guidance", () => {
  assert.deepEqual(claimsIn("No assistant tool wraps this operation."), ["no assistant tool wraps"]);
  assert.deepEqual(claimsIn("No assistant tool wraps this operation."), ["no assistant tool wraps"]);
  assert.deepEqual(claimsIn("Enable the plugin with confirmation using plugins_set_enabled, family: 'agent-plugin'."), []);
  assert.deepEqual(claimsIn("No assistant tool wraps this operation."), ["no assistant tool wraps"]);
});

test("premise: plugins_set_enabled accepts the 'agent-plugin' family", () => {
  const tool = pluginAgentToolCatalog.find((entry) => entry.name === "plugins_set_enabled");
  assert.ok(tool, "plugins_set_enabled is missing from pluginAgentToolCatalog");
  const schema = tool.inputSchema as { required: string[]; properties: { family: { type: string; enum: string[] } } };
  assert.equal(schema.properties.family.type, "string");
  assert.deepEqual(schema.properties.family.enum, ["site-runtime", "agent-plugin"]);
  assert.ok(schema.required.includes("family"));
  const validate = new Ajv().compile(schema);
  assert.equal(validate({ family: "agent-plugin", pluginId: "composio", enabled: true }), true);
  assert.equal(validate({ pluginId: "composio", enabled: true }), false);
  assert.equal(validate({ family: "unknown", pluginId: "composio", enabled: true }), false);
});

test("the custom fs root's description names plugins_set_enabled for enabling tovu-theme, and never claims no tool can", () => {
  const custom = FS_ROOT_DESCRIPTORS.find((descriptor) => descriptor.id === "custom");
  assert.ok(custom, "no 'custom' root descriptor");
  assert.deepEqual(claimsIn(custom.description), []);
  assert.match(custom.description, /plugins_set_enabled/);
  assert.match(custom.description, /family 'agent-plugin'/);
  // The named plugin must be one Tovu still ships — a retired id would send the model to a plugin
  // that no longer exists.
  assert.match(custom.description, /pluginId 'tovu-theme'/);
  assert.ok(fs.existsSync(path.join(AGENT_PLUGINS_ROOT, "tovu-theme", "plugin.json")), "tovu-theme is not bundled");
});

test("no bundled Agent Plugin markdown tells the model it cannot enable a plugin", () => {
  const markdownFiles = (fs.readdirSync(AGENT_PLUGINS_ROOT, { recursive: true }) as string[]).filter((file) =>
    file.endsWith(".md"),
  );
  assert.ok(markdownFiles.length > 0, `no markdown found under ${AGENT_PLUGINS_ROOT}`);
  const offenders = markdownFiles.flatMap((file) =>
    claimsIn(fs.readFileSync(path.join(AGENT_PLUGINS_ROOT, file), "utf8")).map((claim) => `${file}: ${claim}`),
  );
  assert.deepEqual(offenders, []);
});

test("bundled cold-start guidance names confirmed enablement and Agent Plugin family", () => {
  // The bundled skills are vendor-neutral; how to enable a plugin here is in this product's overlay,
  // which every guidance answer carries.
  for (const pluginId of ["composio", "higgsfield-media"]) {
    const guidance = fs.readFileSync(path.join(agentPluginOverlaysDir(), pluginId, "GUIDANCE.md"), "utf8");
    assert.match(guidance, /plugins_set_enabled[\s\S]*?family: "agent-plugin"/);
    assert.match(guidance, new RegExp(`pluginId: "${pluginId}"\`, \`enabled: true[\\s\\S]*?dialog`));
  }
});
