import assert from "node:assert/strict";
import test from "node:test";
import type { ProviderTurnEvent } from "@jini-ai/agent-runtime/providers/tool-turn";
import { createByokRunUsage } from "../assistant-byok-run-usage.js";
import { createByokTurnEvents } from "../assistant-byok-turn-events.js";

function recordingEvents(_required: Record<string, never>, { protocol = "anthropic", baseUrl, sendFailure, traceEnabled = true }: {
  protocol?: string; baseUrl?: string; sendFailure?: Error; traceEnabled?: boolean;
} = {}) {
  const abort = new AbortController();
  const liveToolRun = { lowered: false };
  const runUsage = createByokRunUsage();
  const observed: Record<string, unknown>[] = [];
  const reports: Error[] = [];
  const sent: Array<{ event: string; data: unknown }> = [];
  const order: string[] = [];
  let time = 1_000;
  const events = createByokTurnEvents({
    abort, liveToolRun, credential: { protocol, ...(baseUrl ? { baseUrl } : {}) },
    runUsage: { observe: event => { runUsage.observe(event); order.push("usage"); } },
    aiTrace: traceEnabled ? { observe: event => { observed.push(event); order.push("trace"); } } : undefined,
    reportRunFailure: ({ error }) => { reports.push(error); order.push("report"); },
    send: frame => {
      order.push("send");
      if (sendFailure) throw sendFailure;
      sent.push(frame);
    },
  }, { now: () => time });
  return { abort, liveToolRun, runUsage, observed, reports, sent, order, events, setTime: ({ value }: { value: number }, _optional = {}) => { time = value; } };
}

test("BYOK event forwarding observes original events and stamps only streamed usage durations", () => {
  const probe = recordingEvents({});
  const first = { type: "usage", usage: { input_tokens: 3, output_tokens: 1 } } as const;
  const second = { type: "usage", usage: { input_tokens: 3, output_tokens: 4 } } as const;
  const text = { type: "text_delta", delta: "Answer" } as const;
  probe.setTime({ value: 1_400 }); probe.events.onEvent(first);
  probe.events.onEvent(text);
  probe.setTime({ value: 2_000 }); probe.events.onEvent(second);
  assert.deepEqual(probe.sent, [
    { event: "agent", data: { ...first, durationMs: 400 } },
    { event: "agent", data: text },
    { event: "agent", data: { ...second, durationMs: 600 } },
  ]);
  assert.equal(probe.observed[0], first);
  assert.equal(probe.observed[1], text);
  assert.equal(probe.observed[2], second);
  assert.equal("durationMs" in first, false);
  assert.deepEqual(probe.runUsage.total(), { inputTokens: 3, outputTokens: 4 });
  assert.deepEqual(probe.order, ["trace", "usage", "send", "trace", "usage", "send", "trace", "usage", "send"]);
  assert.equal(probe.events.hasReportedError({}), false);
});

test("BYOK provider errors report once before sending safe errors on the error channel", () => {
  const probe = recordingEvents({});
  const first = { type: "error", message: "private provider detail" } as const;
  const second = { type: "error", message: "another private detail" } as const;
  probe.events.onEvent(first); probe.events.onEvent(second);
  assert.deepEqual(probe.order, ["trace", "usage", "report", "send", "trace", "usage", "send"]);
  assert.deepEqual(probe.observed, [first, second]);
  assert.equal(probe.reports.length, 1);
  assert.equal(probe.reports[0]?.message, first.message);
  assert.equal(probe.events.hasReportedError({}), true);
  assert.deepEqual(probe.sent, [first, second].map(() => ({ event: "error", data: {
    type: "error", message: "The assistant could not finish that request. Check your API provider settings and send it again.",
  } })));
  assert.doesNotMatch(JSON.stringify(probe.sent), /private/);
});

test("BYOK records a reported error before a stream write throws", () => {
  const failure = new Error("stream closed while writing");
  const probe = recordingEvents({}, { sendFailure: failure });
  assert.throws(() => probe.events.onEvent({ type: "error", message: "provider failure" }), error => error === failure);
  assert.equal(probe.events.hasReportedError({}), true);
  assert.equal(probe.reports.length, 1);
  assert.deepEqual(probe.order, ["trace", "usage", "report", "send"]);
});

test("BYOK disconnect errors still stream safely without reporting an incident", () => {
  const probe = recordingEvents({});
  probe.abort.abort();
  const event = { type: "error", message: "AbortError from provider" } as const;
  probe.events.onEvent(event);
  assert.deepEqual(probe.observed, [event]);
  assert.deepEqual(probe.reports, []);
  assert.equal(probe.events.hasReportedError({}), false);
  assert.equal(probe.sent[0]?.event, "error");
  assert.doesNotMatch(JSON.stringify(probe.sent), /AbortError/);
});

test("BYOK access lowering suppresses all late provider events and their side effects", () => {
  const probe = recordingEvents({});
  probe.liveToolRun.lowered = true;
  const events: ProviderTurnEvent[] = [
    { type: "error", message: "late error" },
    { type: "usage", usage: { input_tokens: 99 } },
    { type: "text_delta", delta: "late answer" },
  ];
  for (const event of events) probe.events.onEvent(event);
  assert.deepEqual(probe.observed, []);
  assert.deepEqual(probe.reports, []);
  assert.deepEqual(probe.sent, []);
  assert.deepEqual(probe.order, []);
  assert.equal(probe.runUsage.total(), undefined);
  assert.equal(probe.events.hasReportedError({}), false);
});

test("BYOK Azure errors use only the known endpoint explanation when no endpoint was configured", () => {
  for (const baseUrl of [undefined, "https://resource.example"]) {
    const probe = recordingEvents({}, { protocol: "azure", baseUrl });
    probe.events.onEvent({ type: "error", message: "private Azure response" });
    assert.deepEqual(probe.sent, [{ event: "error", data: { type: "error", message: baseUrl
      ? "The assistant could not finish that request. Check your API provider settings and send it again."
      : "the azure protocol requires a base URL (each Azure OpenAI resource has its own endpoint)",
    } }]);
    assert.doesNotMatch(JSON.stringify(probe.sent), /private/);
  }
});

test("BYOK forwards events and usage when AI tracing is disabled", () => {
  const probe = recordingEvents({}, { traceEnabled: false });
  probe.setTime({ value: 1_250 });
  probe.events.onEvent({ type: "usage", usage: { input_tokens: 0, output_tokens: 2 } });
  assert.deepEqual(probe.runUsage.total(), { inputTokens: 0, outputTokens: 2 });
  assert.deepEqual(probe.observed, []);
  assert.deepEqual(probe.sent, [{ event: "agent", data: {
    type: "usage", usage: { input_tokens: 0, output_tokens: 2 }, durationMs: 250,
  } }]);
  assert.deepEqual(probe.order, ["usage", "send"]);
  assert.equal(probe.events.hasReportedError({}), false);
});
