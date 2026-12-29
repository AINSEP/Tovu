import assert from "node:assert/strict";
import test from "node:test";
import { createTimedRunState } from "../run-startup-timing.js";

function timedRun(times: number[]) {
  const lines: string[] = [];
  const state = createTimedRunState(
    { runId: "run-1", initial: { startupStage: "custom instructions", agentId: "claude" }, console: { log: line => { lines.push(String(line)); } } },
    { now: () => times.shift()! },
  );
  return { lines, state };
}

test("a slow start records each preparation step's time once the CLI is about to run", () => {
  const { lines, state } = timedRun([0, 1_200, 13_700]);
  state.startupStage = "attachment preparation";
  state.startupStage = "CLI execution";
  state.startupStage = "CLI execution";
  assert.equal(state.startupStage, "CLI execution");
  assert.equal(state.agentId, "claude");
  assert.deepEqual(lines, [
    "[agent-daemon] run run-1 slow start, 13700ms before the CLI ran: custom instructions 1200ms, attachment preparation 12500ms",
  ]);
});

test("a quick start adds nothing to the log", () => {
  const { lines, state } = timedRun([0, 100, 400]);
  state.startupStage = "attachment preparation";
  state.startupStage = "CLI execution";
  assert.deepEqual(lines, []);
});
