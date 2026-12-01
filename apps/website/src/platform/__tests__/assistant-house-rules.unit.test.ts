import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { bundledAgentPluginsDir } from "../site-dir/product-root.js";
import { loadAssistantHouseRules, prependAssistantHouseRules } from "../assistant-house-rules.js";

test("the shipped house rules contain all ten instructions within 1,200 characters", () => {
  const text = readFileSync(path.join(bundledAgentPluginsDir(), "how-tovu-works/house-rules.md"), "utf8");
  assert.ok(text.length > 0 && text.length <= 1200, `${text.length} characters`);
  assert.equal(text.match(/^\d+\./gm)?.length, 10);
  for (const name of ["credential_copy_from_project", "search_tools", "describe_tool", "web_screenshot_page", "site_guide"]) {
    assert.ok(text.includes(name), name);
  }
  for (const fact of ["Shared Keys", "other sites", "Enter a new key", "permanent deletes", "desktop", "mobile", "Vercel Deployment Protection"]) {
    assert.ok(text.includes(fact), fact);
  }
});

test("one boot read supplies repeated prompts without plugin activation or per-run file reads", () => {
  const reads: string[] = [];
  const houseRules = loadAssistantHouseRules({
    resolveBundledRoot: () => "/shipped/content/agent-plugins",
    readText: file => { reads.push(file); return "Always-on rules.\n"; },
    warn: () => assert.fail("a readable file must not warn"),
  });
  for (const prompt of ["First run", "Next run"]) {
    assert.equal(prependAssistantHouseRules({ prompt, houseRules }), `Always-on rules.\n\n${prompt}`);
  }
  assert.deepEqual(reads, ["/shipped/content/agent-plugins/how-tovu-works/house-rules.md"]);
});

test("a missing file or unavailable bundle logs a plain warning and leaves a usable prompt", () => {
  for (const missingRoot of [false, true]) {
    const warnings: string[] = [];
    const houseRules = loadAssistantHouseRules({
      resolveBundledRoot: () => { if (missingRoot) throw new Error("no bundle"); return "/missing"; },
      readText: () => { throw new Error("ENOENT"); },
      warn: message => warnings.push(message),
    });
    assert.equal(houseRules, "");
    assert.equal(prependAssistantHouseRules({ prompt: "Run still starts", houseRules }), "Run still starts");
    assert.equal(warnings.length, 1);
    assert.match(warnings[0]!, /house rules.*continue/i);
  }
});
