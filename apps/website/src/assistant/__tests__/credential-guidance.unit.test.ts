import assert from "node:assert/strict";
import test from "node:test";
import { CREDENTIAL_GUIDANCE } from "../credential-guidance.js";
import { buildBaseSystemOverlay } from "../../server/inbound/assistant/assistant-system-overlay.js";
import { SYSTEM_PREAMBLE } from "../../server/runtime/composition/modules/assistant-byok-preflight.js";

test("daemon and BYOK pin the same credential-card policy", () => {
  for (const prompt of [buildBaseSystemOverlay({ bashProhibitionEnabled: false }), buildBaseSystemOverlay({ bashProhibitionEnabled: true }), SYSTEM_PREAMBLE]) {
    assert.equal(prompt.includes(CREDENTIAL_GUIDANCE), true);
    for (const clause of [
      "Never ask the human to type or paste a key, token, password or connection string into chat, assistant_ask_choice or a question-form.",
      "Open credential_save with kind media-provider for AI image/video keys, source-control for git host credentials, publish-host for static hosting, or api for any other API (a payments or email API, registrar, or hosting provider).",
      "After a successful card save, retry the original request exactly once; never start a second recovery cycle.",
      "Only notify about a secret removed from the current user message when this turn carries an explicit redaction notice.",
    ]) assert.equal(prompt.includes(clause), true);
  }
});

test("credential how-to defers the first step to the always-on rules", () => {
  assert.match(CREDENTIAL_GUIDANCE, /follow the always-on house rules before opening the matching secure card/);
  assert.doesNotMatch(CREDENTIAL_GUIDANCE, /then open the matching secure card/);
});
