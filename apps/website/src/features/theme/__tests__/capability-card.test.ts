import assert from "node:assert/strict";
import test from "node:test";
import { capabilityCard } from "../capability-card.js";

test("the core themes guide surfaces design guidance without the optional guide plugin", () => {
  for (const pluginId of ["ui-ux-design", "tovu-theme"]) {
    assert.ok(capabilityCard.summary.includes(pluginId), `${pluginId} must be visible in overview`);
    assert.ok(capabilityCard.explanation.includes(pluginId), `${pluginId} must be explained before building`);
    assert.ok(capabilityCard.pointers.some(pointer => "tool" in pointer
      && pointer.tool === "load_agent_plugin" && pointer.label.includes(pluginId)), "The capability card should link to the design plugin");
  }
  assert.match(capabilityCard.explanation, /Before creating pages or themes/);
  assert.match(capabilityCard.explanation, /page.*HTML/);
  assert.match(capabilityCard.explanation, /active assistant run, use load_agent_plugin/);
  assert.ok(capabilityCard.pointers.some(pointer => "tool" in pointer
    && pointer.tool === "content_read.plugin" && pointer.label === "Find installed design guidance"), 'the card points at a tool');
});

test("the core themes guide discovers navigation through the current menu reader", () => {
  assert.ok(capabilityCard.explanation.includes("content_read.menu"), 'the card names the menu read');
  assert.ok(!capabilityCard.explanation.includes("menus_list_menus"), 'the card omits the retired menu tool');
});
