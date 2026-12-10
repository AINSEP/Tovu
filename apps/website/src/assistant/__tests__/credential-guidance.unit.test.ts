import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { CREDENTIAL_GUIDANCE } from "../credential-guidance.js";
import { bundledAgentPluginsDir } from "../../platform/site-dir/product-root.js";
import { buildBaseSystemOverlay } from "../../server/inbound/assistant/assistant-system-overlay.js";
import { SYSTEM_PREAMBLE } from "../../server/runtime/composition/modules/assistant-byok-preflight.js";

test("daemon and BYOK pin the same credential safety rules", () => {
  for (const prompt of [buildBaseSystemOverlay({ bashProhibitionEnabled: false }), buildBaseSystemOverlay({ bashProhibitionEnabled: true }), SYSTEM_PREAMBLE]) {
    assert.equal(prompt.includes(CREDENTIAL_GUIDANCE), true);
    for (const clause of [
      "Never ask the human to type or paste a key, token, password or connection string into chat, assistant_ask_choice or a question-form",
      "After a successful card save, retry the original request exactly once; never start a second recovery cycle.",
      "Only notify about a secret removed from the current user message when this turn carries an explicit redaction notice.",
    ]) assert.equal(prompt.includes(clause), true, clause);
  }
});

test("which credential card to open is routing, carried by the how-tovu-works playbook", () => {
  const playbook = readFileSync(path.join(bundledAgentPluginsDir({}, { env: {} }), "how-tovu-works", "skills", "how-tovu-works", "SKILL.md"), "utf8");
  assert.match(playbook, /media-provider, source-control, publish-host or api/);
  assert.match(playbook, /`deployment_ops_set_secret` with source \{kind:'typed'\}/);
  assert.doesNotMatch(CREDENTIAL_GUIDANCE, /media-provider|publish-host/);
});
