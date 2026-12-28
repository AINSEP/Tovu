import assert from "node:assert/strict";
import test from "node:test";
import { bundledPluginIdSet, isBundledPluginTestPath } from "../bundled-test-files.js";

const DIGEST = "a".repeat(64);
const installed = ({ plugin, rest }: { plugin: string; rest: string }): string => `agent-plugins/ws/site-1/${plugin}/package/sha256/${DIGEST}/${rest}`;
const bundledPluginIds = bundledPluginIdSet({ packagedIds: ["github", "resend"] });

test("a bundled plugin's installed test folder stays out of an export, at any depth of its package", () => {
  for (const rest of ["__tests__/unit.test.ts", "lib/__tests__/deep/fixture.json", "__tests__/a.mjs"]) {
    assert.equal(isBundledPluginTestPath({ path: installed({ plugin: "github", rest }), bundledPluginIds }), true, `${rest} belongs to a bundled plugin's own tests`);
  }
});

test("a plugin the owner installed keeps its test folder, and a bundled plugin keeps every other file", () => {
  assert.equal(isBundledPluginTestPath({ path: installed({ plugin: "my-own-plugin", rest: "__tests__/unit.test.ts" }), bundledPluginIds }), false, "an owner-installed plugin is exported as it is");
  for (const rest of ["SKILL.md", "plugin.json", "tovu-deploy-targets.json", "lib/helper.ts"]) {
    assert.equal(isBundledPluginTestPath({ path: installed({ plugin: "github", rest }), bundledPluginIds }), false, `${rest} is not a test file`);
  }
});

test("only an installed package revision is judged, so memory and other folders named like tests stay", () => {
  for (const path of [
    `agent-plugins/ws/site-1/github/memory/__tests__/notes.md`,
    "themes/starter/__tests__/theme.test.js",
    "agent-plugins/github/package/__tests__/unit.test.ts",
  ]) {
    assert.equal(isBundledPluginTestPath({ path, bundledPluginIds }), false, `${path} is not an installed bundled package file`);
  }
});

test("the repository's own plugins and retired packaged ids all count as bundled", () => {
  const ids = bundledPluginIdSet({ packagedIds: ["retired-packaged"] });
  for (const plugin of ["retired-packaged", "how-tovu-works", "tovu-theme"]) {
    assert.equal(ids.has(plugin), true, `${plugin} is a bundled plugin id`);
    assert.equal(isBundledPluginTestPath({ path: installed({ plugin, rest: "__tests__/x.test.ts" }), bundledPluginIds: ids }), true, `${plugin} test folder is left out`);
  }
});
