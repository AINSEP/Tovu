import assert from "node:assert/strict";
import test from "node:test";
import { designPluginInstruction, prioritizeDesignPlugins } from "../../design-intent.js";

const candidate = (pluginId: string) => ({ pluginId, enabled: true, keywords: [], skills: [], mcpServerIds: [], score: 1 });

for (const request of ["Redesign this site", "Build a landing page", "Create a theme", "Make a new website"]) {
  test(`prioritizes both design plugins for "${request}"`, () => {
    const candidates = [candidate("other"), candidate("tovu-theme"), candidate("ui-ux-design")];
    const matches = prioritizeDesignPlugins({ query: request, candidates, ranked: candidates.slice(0, 1), limit: 3 });
    assert.deepEqual(matches.map(match => match.pluginId), ["ui-ux-design", "tovu-theme", "other"]);
    assert.deepEqual(matches[0]?.companions, ["tovu-theme"]);
    assert.match(designPluginInstruction({ query: request }), /Load ui-ux-design and tovu-theme before building/);
  });
}

test("preserves normal ranking and never adds plugins absent from the admitted candidates", () => {
  const ranked = [candidate("other")];
  assert.equal(prioritizeDesignPlugins({ query: "List pages", candidates: ranked, ranked, limit: 3 }), ranked);
  assert.deepEqual(prioritizeDesignPlugins({ query: "Redesign this site", candidates: ranked, ranked, limit: 3 }), ranked);
});
