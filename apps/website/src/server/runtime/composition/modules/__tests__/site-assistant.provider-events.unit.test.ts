import assert from "node:assert/strict";
import test from "node:test";

import type { SiteAssistantErrorReporter } from "#src/assistant/index";
import type { VisitorTurnWriter } from "../site-assistant-ag-ui.js";
import { createVisitorProviderEvents } from "../site-assistant-turn.js";

type Outcome = Parameters<VisitorTurnWriter["finish"]>[0]["outcome"];

function fixture() {
  const outcomes: Outcome[] = [];
  const writer: VisitorTurnWriter = {
    start: () => {}, text: () => {}, directive: () => {}, settle: () => {},
    finish: ({ outcome }) => { outcomes.push(outcome); },
  };
  const reportError: SiteAssistantErrorReporter = ({ code }) => ({ message: "The assistant is unavailable.", code, errorId: "test-error" });
  const events = createVisitorProviderEvents(
    { abort: new AbortController(), writer, reportError, navigation: { terminalNavigation: false } }, {},
  );
  return { events, outcomes };
}

test("a reply cut off at the output limit still finishes as a normal turn that names the limit", () => {
  const { events, outcomes } = fixture();
  events.observe({ type: "end", reason: "output_limit" });
  assert.deepEqual(outcomes, [{ kind: "ok", reason: "output_limit" }]);
  assert.equal(events.failed(), false);
});

test("a dropped provider connection ends the visitor turn once, as an error", () => {
  const { events, outcomes } = fixture();
  events.observe({ type: "error", message: "connection reset" });
  events.observe({ type: "end", reason: "error" });
  assert.equal(outcomes.length, 1, "the end event after the error adds no second terminal");
  assert.equal(outcomes[0]?.kind, "error");
  assert.equal(events.failed(), true);
});
