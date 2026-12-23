import { describe, expect, test } from "vitest";
import { terminalOutcomeNotice } from "@tovu/assistant-run-events";
import { durableSubscriptionFixture } from "./durable-subscription.fixture";

/** CLI stderr and terminal diagnoses must stay visible. Daemon end is attempt-level evidence;
 * it no longer permits a browser to write a logical run as succeeded or failed. */
function endFrame(payload: Record<string, unknown>): string {
  return JSON.stringify({ runId: "old", kind: "end", payload });
}

describe("terminalOutcomeNotice", () => {
  test("a failed end gives the user recovery guidance", () => {
    const notice = terminalOutcomeNotice({ raw: endFrame({ status: "failed", code: 1, signal: null, resumable: false }) });
    expect(notice).toEqual({ kind: "status", label: "Run failed — the agent process exited without answering", detail: "Check what finished before trying again. Details: exit code 1, resumable no." });
  });

  test("a failed end that a signal stopped names the signal and no exit code", () => {
    const notice = terminalOutcomeNotice({ raw: endFrame({ status: "failed", code: null, signal: "SIGKILL", resumable: true }) });
    expect(notice).toEqual({ kind: "status", label: "Run failed — the agent process exited without answering", detail: "Check what finished before asking the assistant to continue. Details: signal SIGKILL, resumable yes." });
  });

  test("a canceled end payload is labelled as a cancellation, not a failure", () => {
    const notice = terminalOutcomeNotice({ raw: endFrame({ status: "canceled", code: null, signal: "SIGTERM" }) });
    expect(notice).toEqual({ kind: "status", label: "Run canceled", detail: "Any changes already made are still in place." });
  });

  test("a resumable failure suggests continuing the session", () => {
    const notice = terminalOutcomeNotice({ raw: endFrame({ status: "failed", code: 2, signal: null, resumable: true }) });
    expect(notice).toEqual({ kind: "status", label: "Run failed — the agent process exited without answering", detail: "Check what finished before asking the assistant to continue. Details: exit code 2, resumable yes." });
  });

  test("a succeeded run produces no extra event — a normal turn is unchanged", () => {
    expect(terminalOutcomeNotice({ raw: endFrame({ status: "succeeded", code: 0, signal: null }) })).toBeNull();
  });

  test("an absent, malformed, or status-less payload never throws and never fabricates a failure", () => {
    expect(terminalOutcomeNotice({ raw: undefined })).toBeNull();
    expect(terminalOutcomeNotice({ raw: "not json at all" })).toBeNull();
    expect(terminalOutcomeNotice({ raw: endFrame({ code: 0 }) })).toBeNull();
  });
});

test("legacy subscribers still receive stderr, but a failed attempt end never finalizes their message", async () => {
  const h = durableSubscriptionFixture({ checkpoint: false }, {});
  h.opened[0]!.frame("stderr", JSON.stringify({ payload: { chunk: "Not logged in" } }), "1");
  h.opened[0]!.frame("end", endFrame({ status: "failed", code: 1 }), "2");
  await h.flush();
  expect(h.events).toEqual([{ kind: "raw", line: "Not logged in" }]);
  expect(h.done).toEqual([]); expect(h.errors).toEqual([]);
  h.abort.abort();
});

test("a persisted failed answer completes once with its saved diagnosis and partial text", async () => {
  const h = durableSubscriptionFixture();
  const events = [{ kind: "text" as const, text: "Partial" }, { kind: "status" as const, label: "Not logged in. Saved work is above." }];
  h.save({ id: "answer", role: "assistant", content: "Partial", runId: "old", runStatus: "failed", events });
  await h.tick(); await h.tick();
  expect(h.done).toEqual([events]); expect(h.errors).toEqual([]);
});
