import assert from "node:assert/strict";
import test from "node:test";

import { SpanStatusCode } from "@opentelemetry/api";
import { InMemorySpanExporter, SimpleSpanProcessor, type ReadableSpan } from "@opentelemetry/sdk-trace-base";

import { createNoopObservabilityPort } from "@jini-ai/core/contracts/observability";
import { createOtelObservabilityPort } from "../fixtures/otel-sdk.js";
import type { ObservabilityConfigEnabled } from "@jini-ai/diagnostics/observability";
import type {
  ObservabilityPort,
  RequestTrackingInput,
  RequestTrackingOutcome,
} from "@jini-ai/core/contracts/observability";

/**
 * @file Table-driven proof that every adapter satisfies `ObservabilityPort`'s CONTRACT (not just
 * its TypeScript shape — `tsc` already guarantees that at compile time). Every case below is run
 * against BOTH adapters from the same table; a case a real caller (`observability-middleware.ts`)
 * actually exercises, expressed once and checked identically against every implementation.
 */

const OTEL_CONFIG: ObservabilityConfigEnabled = {
  enabled: true,
  serviceName: "tovu-test",
  tracerName: "tovu.observability",
  endpoint: "http://collector.test/v1/traces",
};

interface AdapterUnderTest {
  name: string;
  build(): ObservabilityPort;
}

const ADAPTERS: AdapterUnderTest[] = [
  { name: "noop", build: () => createNoopObservabilityPort({ }) },
  {
    name: "otel",
    build: () => createOtelObservabilityPort({ config: OTEL_CONFIG }, { spanProcessors: [new SimpleSpanProcessor(new InMemorySpanExporter())] }),
  },
];

const REQUESTS: RequestTrackingInput[] = [
  { method: "GET", path: "/welcome" },
  { method: "POST", path: "/api/admin/posts" },
  { method: "DELETE", path: "/api/admin/posts/507f191e810c19729de860ea" },
];

const OUTCOMES: RequestTrackingOutcome[] = [
  { statusCode: 200, routePattern: "/welcome" },
  { statusCode: 201, routePattern: "/api/admin/posts" },
  { statusCode: 404, routePattern: "unmatched" },
  { statusCode: 500, routePattern: "/api/admin/posts/:id" },
];

for (const adapter of ADAPTERS) {
  test(`${adapter.name}: trackRequest() returns a tracker whose end() never throws, for every (request, outcome) pair`, () => {
    const port = adapter.build();
    for (const input of REQUESTS) {
      for (const outcome of OUTCOMES) {
        const tracker = port.trackRequest(input);
        assert.equal(typeof tracker.end, "function", `${adapter.name}: trackRequest() must return an object with an end() function`);
        assert.doesNotThrow(() => tracker.end(outcome), `${adapter.name}: end(${JSON.stringify(outcome)}) after trackRequest(${JSON.stringify(input)})`);
      }
    }
  });

  test(`${adapter.name}: trackRequest() itself never throws, independent of whether end() is ever called`, () => {
    const port = adapter.build();
    for (const input of REQUESTS) {
      assert.doesNotThrow(() => port.trackRequest(input));
    }
  });

}

test("noop: ending concurrent request trackers never throws", () => {
  const port = createNoopObservabilityPort({});
  const first = port.trackRequest(REQUESTS[0]!);
  const second = port.trackRequest(REQUESTS[1]!);
  assert.doesNotThrow(() => second.end(OUTCOMES[1]!));
  assert.doesNotThrow(() => first.end(OUTCOMES[0]!));
});

function exportedRequest({ span }: { span: ReadableSpan }, _optional = {}) {
  return {
    requestId: span.attributes["http.request.id"],
    route: span.attributes["http.route"],
    statusCode: span.attributes["http.status_code"],
    spanStatus: span.status.code,
    duration: span.duration,
  };
}

test("otel exports each concurrent request only on its own completion", () => {
  const exporter = new InMemorySpanExporter();
  let now = 1_700_000_000_000;
  const port = createOtelObservabilityPort({ config: OTEL_CONFIG }, {
    spanProcessors: [new SimpleSpanProcessor(exporter)],
    now: () => now,
  });
  const first = port.trackRequest(REQUESTS[0]!, { requestId: "request-first" });
  now += 5;
  const second = port.trackRequest(REQUESTS[1]!, { requestId: "request-second" });
  now += 7;
  second.end(OUTCOMES[3]!);
  const failed = { requestId: "request-second", route: "/api/admin/posts/:id", statusCode: 500, spanStatus: SpanStatusCode.ERROR, duration: [0, 7_000_000] };
  assert.deepEqual(exporter.getFinishedSpans().map(span => exportedRequest({ span })), [failed]);
  now += 11;
  first.end(OUTCOMES[0]!);
  assert.deepEqual(exporter.getFinishedSpans().map(span => exportedRequest({ span })), [
    failed,
    { requestId: "request-first", route: "/welcome", statusCode: 200, spanStatus: SpanStatusCode.UNSET, duration: [0, 23_000_000] },
  ]);
});
