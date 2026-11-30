import assert from "node:assert/strict";
import test from "node:test";
import type { ChatMessage } from "@jini-ai/chat/core";
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";
import { interruptionEvents, makeWatch, stopWatch } from "../watch-state.js";

function fixture({ message }: { message: ChatMessage }, _optional = {}) {
  return makeWatch({ principalId: "owner-7", conversationId: "chat-8", runId: "run-9", message,
    daemon: { openEvents: async () => assert.fail("state bookkeeping must not open a stream"),
      runStatus: async () => assert.fail("state bookkeeping must not probe the daemon") },
    attemptBase: [], now: 23, resolutionTimeoutMs: 71 });
}

const message: ChatMessage = { id: "answer-3", role: "assistant", content: "", runId: "run-9", runStatus: "running" };

test("a watch with no saved events starts empty and stopping it cancels its trailing write only once", () => {
  const watch = fixture({ message });
  assert.equal(watch.resolutionDeadline, 94);
  assert.deepEqual(interruptionEvents({ watch }), []);
  assert.equal(watch.checkpointedTextCharacters, 0);
  assert.equal(watch.checkpointedExtensionEvents, 0);
  assert.deepEqual([...watch.checkpointedTools], []);
  assert.equal(watch.terminal, false);
  assert.equal(watch.abortStream.signal.aborted, false);
  let cancels = 0;
  watch.trailing = () => { cancels += 1; };
  stopWatch({ watch });
  stopWatch({ watch });
  assert.equal(cancels, 1);
  assert.equal(watch.trailing, undefined);
  assert.equal(watch.terminal, true);
  assert.equal(watch.abortStream.signal.aborted, true);
});

const cases: Array<{ name: string; replay: AgentEvent[]; keepSaved: boolean }> = [
  { name: "more replay events with shorter text retain the complete saved answer", keepSaved: true,
    replay: [{ kind: "text", text: "Saved" }, { kind: "status", label: "Reconnecting" }, { kind: "status", label: "Working" }] },
  { name: "fewer replay events retain saved events even when text has caught up", keepSaved: true,
    replay: [{ kind: "text", text: "Saved complete answer plus new text" }] },
  { name: "a replay that catches up in both event count and text becomes the interruption output", keepSaved: false,
    replay: [{ kind: "text", text: "Saved complete answer plus new text" }, { kind: "status", label: "New progress" }] },
  { name: "an equal-length replay replaces the saved status once both lengths match", keepSaved: false,
    replay: [{ kind: "text", text: "Saved complete answer" }, { kind: "status", label: "Replayed progress" }] },
];

for (const scenario of cases) {
  test(scenario.name, () => {
    const saved: AgentEvent[] = [{ kind: "text", text: "Saved complete answer" }, { kind: "status", label: "Tool finished" }];
    const watch = fixture({ message: { ...message, events: saved } });
    watch.events = scenario.replay;
    assert.deepEqual(interruptionEvents({ watch }), scenario.keepSaved ? saved : scenario.replay);
    assert.deepEqual(saved, [{ kind: "text", text: "Saved complete answer" }, { kind: "status", label: "Tool finished" }]);
  });
}
